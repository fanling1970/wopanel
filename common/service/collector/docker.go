package collector

import (
	"context"
	"errors"
	"sort"
	"strings"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/image"
	"github.com/docker/docker/api/types/network"
	"github.com/docker/docker/api/types/system"
	"github.com/docker/docker/api/types/volume"
	applogic "github.com/donknap/dpanel/app/application/logic"
	logic2 "github.com/donknap/dpanel/app/common/logic"
	"github.com/donknap/dpanel/common/accessor"
	"github.com/donknap/dpanel/common/dao"
	"github.com/donknap/dpanel/common/entity"
	"github.com/donknap/dpanel/common/function"
	"github.com/donknap/dpanel/common/service/compose"
	"github.com/donknap/dpanel/common/service/docker"
	"github.com/donknap/dpanel/common/service/docker/stats"
	types2 "github.com/donknap/dpanel/common/service/docker/types"
	"github.com/donknap/dpanel/common/types/define"
	"gorm.io/datatypes"
	"gorm.io/gen"
)

// ComposeSnapshot compose 列表页快照，结构与 Compose.GetList 响应保持一致
type ComposeSnapshot struct {
	List          []*entity.Compose
	ContainerList []*compose.ContainerResult
}

func defaultSdk() (*docker.Client, error) {
	sdk := docker.Sdk
	if sdk == nil || sdk.Client == nil || sdk.DockerEnv == nil {
		return nil, errors.New("docker client is not initialized")
	}
	return sdk, nil
}

// Containers 容器列表快照，ok 为 false 表示尚未采集成功
func Containers() ([]container.Summary, bool) {
	if Default == nil {
		return nil, false
	}
	return snapshotOf[[]container.Summary](Default.findTask(KindContainers))
}

// Stats 容器统计快照
func Stats() ([]*stats.Usage, bool) {
	if Default == nil {
		return nil, false
	}
	return snapshotOf[[]*stats.Usage](Default.findTask(KindStats))
}

// Images 镜像列表快照
func Images() ([]image.Summary, bool) {
	if Default == nil {
		return nil, false
	}
	return snapshotOf[[]image.Summary](Default.findTask(KindImages))
}

// Compose compose 列表快照
func Compose() (*ComposeSnapshot, bool) {
	if Default == nil {
		return nil, false
	}
	return snapshotOf[*ComposeSnapshot](Default.findTask(KindCompose))
}

// Networks 网络列表快照，ok 为 false 表示尚未采集成功
func Networks() ([]network.Summary, bool) {
	if Default == nil {
		return nil, false
	}
	return snapshotOf[[]network.Summary](Default.findTask(KindNetwork))
}

type UseVolumeContainerItem struct {
	Name string `json:"name"`
	Md5  string `json:"md5"`
}

// VolumeSnapshot 存储卷列表页快照，结构与 Volume.GetList 响应保持一致
type VolumeSnapshot struct {
	List      []*volume.Volume
	Warnings  []string
	InUse     map[string][]UseVolumeContainerItem
	DiskUsage []*volume.Volume
}

// Volumes 存储卷列表快照，ok 为 false 表示尚未采集成功
func Volumes() (*VolumeSnapshot, bool) {
	if Default == nil {
		return nil, false
	}
	return snapshotOf[*VolumeSnapshot](Default.findTask(KindVolume))
}

// Info docker Info 快照
func Info() (*system.Info, bool) {
	if Default == nil {
		return nil, false
	}
	return snapshotOf[*system.Info](Default.findTask(KindInfo))
}

// collectStats 容器统计，逻辑与 Home.GetStatList 的 Docker 采样一致
func collectStats(ctx context.Context) (interface{}, error) {
	sdk, err := defaultSdk()
	if err != nil {
		return nil, err
	}
	return sdk.ContainerStatsOneShot(ctx)
}

// collectContainers 轻量版容器列表——仅做 ContainerList + 过滤 + 自容器标记
// 移除了并发 ContainerInspect 和 RuntimeStatus 计算，这些重操作改由请求路径按需拉取
func collectContainers(ctx context.Context) (interface{}, error) {
	sdk, err := defaultSdk()
	if err != nil {
		return nil, err
	}
	list, err := sdk.ContainerList(ctx, container.ListOptions{
		All:    true,
		Latest: true,
	})
	if err != nil {
		return nil, err
	}

	list = function.PluckArrayWalk(list, func(item container.Summary) (container.Summary, bool) {
		if v, ok := item.Labels[define.DPanelLabelContainerHidden]; ok && (v == "true" || v == "1") {
			return item, false
		}
		return item, true
	})

	// 仅标记自容器（供首页过滤），不再并发 inspect
	if sdk.DockerEnv.Default {
		dpanelInfo := logic2.Setting{}.GetDPanelInfo()
		if dpanelInfo.ContainerInfo.ContainerJSONBase != nil {
			selfName := dpanelInfo.ContainerInfo.Name
			for i := range list {
				if list[i].Names != nil && len(list[i].Names) > 0 && list[i].Names[0] == selfName {
					if list[i].Labels == nil {
						list[i].Labels = make(map[string]string)
					}
					list[i].Labels[define.DPanelLabelContainerDPanelSelf] = "true"
					break
				}
			}
		}
	}

	sort.Slice(list, func(i, j int) bool {
		if function.IsEmptyArray(list[i].Names) || function.IsEmptyArray(list[j].Names) {
			return false
		}
		return list[i].Names[0] < list[j].Names[0]
	})
	return list, nil
}

// collectImages 镜像列表，逻辑与 Image.GetList 中的 Docker 侧数据采集一致
func collectImages(ctx context.Context) (interface{}, error) {
	sdk, err := defaultSdk()
	if err != nil {
		return nil, err
	}
	imageList, err := sdk.Client.ImageList(ctx, image.ListOptions{
		All:       false,
		Manifests: true,
	})
	if err != nil {
		return nil, err
	}
	containerList, _ := sdk.Client.ContainerList(ctx, container.ListOptions{
		All: true,
	})

	for key, summary := range imageList {
		if imageList[key].Containers == -1 {
			imageList[key].Containers = 0
			for _, cItem := range containerList {
				if cItem.ImageID == summary.ID {
					imageList[key].Containers += 1
				}
			}
		}

		if len(summary.RepoTags) == 0 {
			if len(summary.RepoDigests) != 0 {
				noneTag := strings.Split(summary.RepoDigests[0], "@")
				imageList[key].RepoTags = append(summary.RepoTags, noneTag[0]+":none")
			} else {
				imageList[key].RepoTags = append(summary.RepoTags, "none")
			}
		}

		// 从 ImageList 返回的 Descriptor / Manifests 中提取架构，避免逐张 ImageInspect
		arch := ""
		if summary.Descriptor != nil && summary.Descriptor.Platform != nil {
			arch = summary.Descriptor.Platform.Architecture
		}
		if arch == "" {
			for _, m := range summary.Manifests {
				if m.Kind == image.ManifestKindImage && m.ImageData != nil {
					arch = m.ImageData.Platform.Architecture
					break
				}
			}
		}
		if arch != "" {
			if imageList[key].Labels == nil {
				imageList[key].Labels = make(map[string]string)
			}
			imageList[key].Labels["com.dpanel.image.arch"] = arch
		}
	}
	return imageList, nil
}

// collectCompose compose 列表，逻辑与 Compose.GetList 中的数据采集一致（不包含关键字过滤）
func collectCompose(ctx context.Context) (interface{}, error) {
	sdk, err := defaultSdk()
	if err != nil {
		return nil, err
	}
	dockerEnvName := sdk.DockerEnv.GetComposeEnvName()
	if err = (applogic.Compose{}).Sync(dockerEnvName); err != nil {
		return nil, err
	}

	composeList := make([]*entity.Compose, 0)
	query := dao.Compose.Order(dao.Compose.Name.Asc())
	query = query.Where(gen.Cond(
		datatypes.JSONQuery("setting").Equals(dockerEnvName, "dockerEnvName"),
	)...)
	composeList, _ = query.Find()

	for i, item := range composeList {
		if !function.InArray([]string{
			accessor.ComposeStatusDeploying,
			accessor.ComposeStatusError,
		}, item.Setting.Status) {
			composeList[i].Setting.Status = accessor.ComposeStatusWaiting
		}
	}

	runComposeList := applogic.Compose{}.Ls()
	for _, runItem := range runComposeList {
		if _, i, ok := function.PluckArrayItemWalk(composeList, func(dbItem *entity.Compose) bool {
			return dbItem.Name == runItem.Name
		}); ok {
			composeList[i].Setting.Status = runItem.Status
			composeList[i].Setting.UpdatedAt = runItem.UpdatedAt.Local().Format(time.DateTime)
			continue
		}
		outPathTask := &entity.Compose{
			Name:  runItem.Name,
			Title: "",
			Setting: &accessor.ComposeSettingOption{
				Status:        runItem.Status,
				Uri:           runItem.ConfigFileList,
				Type:          accessor.ComposeTypeOutPath,
				DockerEnvName: dockerEnvName,
				Environment:   make([]types2.EnvItem, 0),
				UpdatedAt:     runItem.UpdatedAt.Local().Format(time.DateTime),
			},
		}
		composeList = append(composeList, outPathTask)
	}
	for _, item := range composeList {
		_, _, err := (applogic.Compose{}).GetTasker(sdk, item)
		item.Setting.Dangling = errors.Is(err, applogic.ErrMissingComposeFile)
	}

	sort.Slice(composeList, func(i, j int) bool {
		return composeList[i].Name < composeList[j].Name
	})

	return &ComposeSnapshot{
		List:          composeList,
		ContainerList: applogic.Compose{}.Ps(),
	}, nil
}

// collectNetwork 网络列表，逻辑与 Network.GetList 中的 Docker 侧数据采集一致（不包含关键字过滤）
func collectNetwork(ctx context.Context) (interface{}, error) {
	sdk, err := defaultSdk()
	if err != nil {
		return nil, err
	}
	list, err := sdk.Client.NetworkList(ctx, network.ListOptions{})
	if err != nil {
		return nil, err
	}
	return list, nil
}

// collectVolume 存储卷列表，逻辑与 Volume.GetList 中的 Docker 侧数据采集一致（不包含关键字过滤）
func collectVolume(ctx context.Context) (interface{}, error) {
	sdk, err := defaultSdk()
	if err != nil {
		return nil, err
	}
	volumeList, err := sdk.Client.VolumeList(ctx, volume.ListOptions{})
	if err != nil {
		return nil, err
	}

	inUseVolume := make(map[string][]UseVolumeContainerItem)
	containerList, err := sdk.Client.ContainerList(ctx, container.ListOptions{
		All:    true,
		Latest: true,
	})
	if err != nil {
		return nil, err
	}
	for _, item := range containerList {
		for _, mount := range item.Mounts {
			if mount.Name != "" {
				inUseVolume[mount.Name] = append(inUseVolume[mount.Name], UseVolumeContainerItem{
					Name: item.Names[0],
					Md5:  item.ID,
				})
			}
		}
	}

	diskUsage := accessor.DiskUsage{}
	logic2.Setting{}.GetByKey(logic2.SettingGroupSetting, logic2.SettingGroupSettingDiskUsage, &diskUsage)
	volumeDiskUsage := make([]*volume.Volume, 0)
	if diskUsage.Docker.Volumes != nil {
		volumeDiskUsage = diskUsage.Docker.Volumes
	}

	sort.Slice(volumeList.Volumes, func(i, j int) bool {
		return volumeList.Volumes[i].CreatedAt > volumeList.Volumes[j].CreatedAt
	})

	return &VolumeSnapshot{
		List:      volumeList.Volumes,
		Warnings:  volumeList.Warnings,
		InUse:     inUseVolume,
		DiskUsage: volumeDiskUsage,
	}, nil
}

// collectInfo docker Info，逻辑与 Home.Info 中的 Docker 侧数据采集一致
func collectInfo(ctx context.Context) (interface{}, error) {
	sdk, err := defaultSdk()
	if err != nil {
		return nil, err
	}
	info, err := sdk.Client.Info(ctx)
	if err != nil {
		return nil, err
	}
	return &info, nil
}
