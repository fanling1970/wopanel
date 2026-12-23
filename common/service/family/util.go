package family

import (
	"archive/tar"
	"errors"
	"io"
	"log/slog"
	"os"
	"path"
	"sort"
	"strconv"
	"strings"

	"github.com/docker/docker/api/types/container"
	"github.com/donknap/dpanel/app/common/logic"
	"github.com/donknap/dpanel/common/accessor"
	"github.com/donknap/dpanel/common/entity"
	"github.com/donknap/dpanel/common/function"
	"github.com/donknap/dpanel/common/service/docker"
	"github.com/donknap/dpanel/common/types/define"
	fsdata "github.com/donknap/dpanel/common/types/fs"
	"github.com/gin-gonic/gin"
)

// notSupportedApi 是 ce.go 注册的 /pro/* 通配拦截器
// 按 path 分发三类处理：
//  1. /pro/theme/save-theme-user-config → 真正的 handler，存 setting 表
//  2. 只读/无害的 Pro API（登录信息、授权信息、passkey 占位）→ 返回空成功响应，
//     避免伪装成 Pe 后前端在登录页、授权弹窗、用户设置保存时反复弹错误提示
//  3. 其余真正不可用的 Pro API（用户管理、备份下载、2FA 等）→ 保持 500 报错
func notSupportedApi(http *gin.Context) {
	switch http.Request.URL.Path {
	case "/dpanel/api/pro/theme/save-theme-user-config":
		saveThemeUserConfig(http)
	case "/dpanel/api/pro/home/login-info":
		// 登录页在 feature 含 canSeeEnableThemeUser 时会调此接口，
		// 期望从 data.themeUserConfig 读取登录页 Logo / 背景图 / 站点标题
		getThemeUserConfig(http)
	case "/dpanel/api/pro/home/get-license-info",
		"/dpanel/api/pro/home/upload-license-file",
		"/dpanel/api/pro/passkey/save-setting",
		// 详情抽屉 mount 时会调这些 Pro API（权限/状态/重置 token 等），
		// 全部只读无害，空成功让前端静默通过
		"/dpanel/api/pro/user/get-list",
		"/dpanel/api/pro/user/permission",
		"/dpanel/api/pro/user/reset-info",
		"/dpanel/api/pro/user/get-reset-token",
		"/dpanel/api/pro/user/change-status",
		// 权限查询类（Pe 模式下前端会在打开抽屉时按资源校验按钮权限）
		"/dpanel/api/pro/user/permission/get-cur-user-menu-list",
		"/dpanel/api/pro/user/permission/get-data-list",
		"/dpanel/api/pro/user/permission/get-menu-list",
		"/dpanel/api/pro/user/permission/get-users-by-uri",
		// 只读查询类：快照列表、定时升级列表、镜像远程 tag 等，返回空数据即可
		"/dpanel/api/pro/container-rollback/get-list",
		"/dpanel/api/pro/container-upgrade/cron/get-list",
		"/dpanel/api/pro/container-upgrade/cron/get-detail",
		"/dpanel/api/pro/tag/get-url-detail",
		"/dpanel/api/pro/image/get-remote-tag":
		emptySuccess(http)
	case "/dpanel/api/pro/image/get-rootfs":
		// 镜像详情「目录」需要真实列出镜像内文件，社区版用临时容器读取 rootfs 实现
		getImageRootfs(http)
	case "/dpanel/api/pro/home/get-machine-id":
		http.JSON(200, map[string]interface{}{"code": 0, "data": ""})
	case "/dpanel/api/pro/passkey/get-list":
		http.JSON(200, map[string]interface{}{"code": 0, "data": []interface{}{}})
	case "/dpanel/api/pro/two-fa/enable":
		twoFaPlaceholder(http)
	default:
		// 记录未放行的 Pro 路径，便于定位前端在某个页面额外调用了哪些 Pro 接口
		slog.Warn("pro api not supported", "path", http.Request.URL.Path)
		http.JSON(500, map[string]interface{}{
			"error": function.ErrorMessage(define.ErrorMessageProLicenseParseErr).Error(),
			"code":  500,
		})
		http.Abort()
	}
}

// emptySuccess 返回空成功响应，让前端静默继续（data 为 {}，字段均为 undefined，
// 前端格式化函数对空值有保护，如 expireTime 显示为 "-"）
func emptySuccess(http *gin.Context) {
	http.JSON(200, map[string]interface{}{"code": 0, "data": map[string]interface{}{}})
}

// twoFaPlaceholder 处理 "用户登录配置" 页面对 /pro/two-fa/enable 的调用
// enable=false 是读取双因素验证状态（返回邮箱与二维码），返回空数据即可让页面正常渲染；
// enable=true 是真正开启双因素验证，本仓库没有 Pro 版实现，返回明确错误而不是静默成功
func twoFaPlaceholder(http *gin.Context) {
	var body struct {
		Enable bool `json:"enable"`
	}
	_ = http.ShouldBindJSON(&body)
	if body.Enable {
		http.JSON(500, map[string]interface{}{
			"error": "双因素验证需要专业版实现，当前版本不可用",
			"code":  500,
		})
		return
	}
	http.JSON(200, map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{"email": "", "qrCode": ""},
	})
}

// getThemeUserConfig 从 setting 表读取主题配置并返回
// 供 /pro/home/login-info 分发调用（登录页在 feature 含 canSeeEnableThemeUser 时
// 通过该接口拿 data.themeUserConfig，用于登录页 Logo / 背景图 / 站点标题）
func getThemeUserConfig(http *gin.Context) {
	config := accessor.ThemeUserConfig{}
	_ = logic.Setting{}.GetByKey(logic.SettingGroupSetting, logic.SettingGroupSettingThemeUserConfig, &config)
	http.JSON(200, gin.H{
		"code": 0,
		"data": gin.H{"themeUserConfig": config},
	})
}

// saveThemeUserConfig 处理前端 "自定义主题风格" 页面的保存请求
// 前端调的是 /pro/theme/save-theme-user-config（Pro 专属 API 路径）
// 但后端用的是通用 setting 表存储（GroupName=setting, Name=themeUserConfig）
func saveThemeUserConfig(http *gin.Context) {
	var config accessor.ThemeUserConfig
	if err := http.ShouldBindJSON(&config); err != nil {
		http.JSON(500, map[string]interface{}{"error": err.Error(), "code": 500})
		http.Abort()
		return
	}

	settingRow := &entity.Setting{
		GroupName: logic.SettingGroupSetting,
		Name:      logic.SettingGroupSettingThemeUserConfig,
		Value: &accessor.SettingValueOption{
			ThemeUserConfig: &config,
		},
	}

	settingLogic := logic.Setting{}
	if err := settingLogic.Save(settingRow); err != nil {
		slog.Error("saveThemeUserConfig failed", "error", err)
		http.JSON(500, map[string]interface{}{"error": err.Error(), "code": 500})
		http.Abort()
		return
	}

	http.JSON(200, map[string]interface{}{"success": true, "code": 0})
}

// getImageRootfs 列出镜像 rootfs 下指定目录的文件
// 前端「镜像详情 - 目录」调用 /pro/image/get-rootfs，这里用临时容器读取镜像文件系统，
// 返回的字段与文件管理（Explorer）一致，前端可直接复用文件列表渲染
func getImageRootfs(http *gin.Context) {
	var params struct {
		Md5  string `json:"md5" binding:"required"`
		Path string `json:"path"`
	}
	if err := http.ShouldBindJSON(&params); err != nil {
		http.JSON(500, map[string]interface{}{"error": err.Error(), "code": 500})
		return
	}
	dir := params.Path
	if dir == "" {
		dir = "/"
	}
	if !path.IsAbs(dir) || path.Clean(dir) != dir {
		http.JSON(500, map[string]interface{}{"error": "invalid image path", "code": 500})
		return
	}
	dockerSdk, err := docker.NewClientWithUser(http)
	if err != nil {
		http.JSON(500, map[string]interface{}{"error": err.Error(), "code": 500})
		return
	}
	fileList, err := listImageRootfs(dockerSdk, params.Md5, dir)
	if err != nil {
		http.JSON(500, map[string]interface{}{"error": err.Error(), "code": 500})
		return
	}
	http.JSON(200, gin.H{"code": 0, "data": gin.H{"info": fileList}})
}

// listImageRootfs 以临时容器为载体读取镜像目录内容。
// 镜像不存在运行中的进程，无法复用文件管理助手的 pid:host 方式，
// 因此创建不启动的临时容器，通过 Docker 归档接口读取目录，结束后立即删除。
func listImageRootfs(dockerSdk *docker.Client, imageId, dir string) ([]*fsdata.FileData, error) {
	ctx := dockerSdk.Ctx
	created, err := dockerSdk.Client.ContainerCreate(ctx, &container.Config{
		Image: imageId,
		// 容器不会启动，仅用于满足部分镜像没有默认命令时的创建校验
		Cmd: []string{"/bin/true"},
	}, &container.HostConfig{}, nil, nil, "")
	if err != nil {
		return nil, err
	}
	defer func() {
		_ = dockerSdk.Client.ContainerRemove(ctx, created.ID, container.RemoveOptions{
			Force:         true,
			RemoveVolumes: true,
		})
	}()

	archive, _, err := dockerSdk.Client.CopyFromContainer(ctx, created.ID, dir)
	if err != nil {
		return nil, err
	}
	defer func() {
		_ = archive.Close()
	}()

	result := make([]*fsdata.FileData, 0)
	base := path.Base(dir)
	includeBase := false
	firstEntry := true
	tarReader := tar.NewReader(archive)
	for {
		header, err := tarReader.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, err
		}
		name := strings.TrimPrefix(strings.ReplaceAll(header.Name, "\\", "/"), "./")
		name = strings.TrimLeft(name, "/")
		name = strings.TrimSuffix(name, "/")
		if firstEntry {
			firstEntry = false
			// 归档可能包含被复制目录本身（位于根目录时 base 为 /，无需处理）
			includeBase = base != "/" && (name == base || strings.HasPrefix(name, base+"/"))
		}
		if includeBase {
			if name == base {
				continue
			}
			name = strings.TrimPrefix(name, base+"/")
		}
		// 只保留当前目录的直接子项
		if name == "" || name == "." || strings.Contains(name, "/") {
			continue
		}

		mode := os.FileMode(header.Mode & 0o777)
		switch header.Typeflag {
		case tar.TypeDir:
			mode |= os.ModeDir
		case tar.TypeSymlink:
			mode |= os.ModeSymlink
		}
		if header.Mode&0o4000 != 0 {
			mode |= os.ModeSetuid
		}
		if header.Mode&0o2000 != 0 {
			mode |= os.ModeSetgid
		}
		if header.Mode&0o1000 != 0 {
			mode |= os.ModeSticky
		}
		user := header.Uname
		if user == "" {
			user = strconv.Itoa(header.Uid)
		}
		group := header.Gname
		if group == "" {
			group = strconv.Itoa(header.Gid)
		}
		fullPath := path.Join(dir, name)
		result = append(result, &fsdata.FileData{
			Path:      fullPath,
			Name:      fullPath,
			Mod:       mode,
			ModStr:    mode.String(),
			ModTime:   header.ModTime,
			Change:    fsdata.ChangeDefault,
			Size:      header.Size,
			UID:       uint32(header.Uid),
			GID:       uint32(header.Gid),
			User:      user,
			Group:     group,
			LinkName:  header.Linkname,
			IsDir:     header.Typeflag == tar.TypeDir,
			IsSymlink: header.Typeflag == tar.TypeSymlink,
		})
	}

	sort.Slice(result, func(i, j int) bool {
		if result[i].IsDir != result[j].IsDir {
			return result[i].IsDir
		}
		return result[i].Name < result[j].Name
	})
	return result, nil
}
