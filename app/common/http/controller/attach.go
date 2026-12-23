package controller

import (
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"

	"github.com/donknap/dpanel/app/common/logic"
	"github.com/donknap/dpanel/common/function"
	"github.com/donknap/dpanel/common/service/storage"
	"github.com/donknap/dpanel/common/types/define"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/we7coreteam/w7-rangine-go/v2/src/http/controller"
)

type Attach struct {
	controller.Abstract
}

// 可作为静态资源直接访问的图片后缀（主题 Logo / 背景图需要作为 img src 使用）
var attachImageExt = map[string]struct{}{
	".jpg": {}, ".jpeg": {}, ".png": {}, ".webp": {}, ".gif": {}, ".svg": {}, ".ico": {},
}

func (self Attach) Upload(http *gin.Context) {
	fileUploader, fileHeader, _ := http.Request.FormFile("file")
	if fileHeader == nil {
		self.JsonResponseWithError(http, function.ErrorMessage(define.ErrorMessageCommonUploadFileEmpty), 500)
		return
	}
	defer func() {
		_ = fileUploader.Close()
	}()

	// 图片上传存到 image 目录（main.go 已把 /dpanel/static/image 映射到该目录），
	// 返回可直接作为 img src 的 URL；临时目录下的文件没有对应路由，前端无法显示
	if ext := strings.ToLower(filepath.Ext(fileHeader.Filename)); ext != "" {
		if _, ok := attachImageExt[ext]; ok {
			imageDir := filepath.Join(storage.Local{}.GetSaveRootPath(), "image")
			if err := os.MkdirAll(imageDir, 0777); err != nil {
				self.JsonResponseWithError(http, err, 500)
				return
			}
			newFileName := fmt.Sprintf("upload-%s%s", uuid.New().String()[24:], ext)
			if err := http.SaveUploadedFile(fileHeader, filepath.Join(imageDir, newFileName)); err != nil {
				self.JsonResponseWithError(http, err, 500)
				return
			}
			self.JsonResponseWithoutError(http, gin.H{
				"path": "/dpanel/static/image/" + newFileName,
			})
			return
		}
	}

	file, err := storage.Local{}.CreateTempFile("")
	if err != nil {
		self.JsonResponseWithError(http, err, 500)
		return
	}
	defer func() {
		_ = file.Close()
	}()
	slog.Debug("upload file", "path", file.Name())
	err = http.SaveUploadedFile(fileHeader, file.Name())
	if err != nil {
		self.JsonResponseWithError(http, err, 500)
		return
	}
	rel, err := filepath.Rel(storage.Local{}.GetSaveRootPath(), file.Name())
	if err != nil {
		self.JsonResponseWithError(http, err, 500)
		return
	}
	self.JsonResponseWithoutError(http, gin.H{
		"path": rel,
	})
	return
}

func (self Attach) Delete(http *gin.Context) {
	type ParamsValidate struct {
		Path string `json:"path" binding:"required"`
	}
	params := ParamsValidate{}
	if !self.Validate(http, &params) {
		return
	}
	if !filepath.IsLocal(params.Path) {
		self.JsonResponseWithError(http, function.ErrorMessage(define.ErrorMessageCommonDataNotFoundOrDeleted), 500)
		return
	}
	params.Path = function.PathClean(params.Path)
	path := storage.Local{}.GetSaveRealPath(params.Path)
	err := function.SafeDelete(storage.Local{}.GetLocalTempDir(), path)
	if err != nil {
		self.JsonResponseWithError(http, err, 500)
		return
	}
	self.JsonSuccessResponse(http)
	return
}

func (self Attach) Download(http *gin.Context) {
	type ParamsValidate struct {
		Id          string `json:"id"`
		ContentType string `json:"contentType"`
	}
	params := ParamsValidate{}
	if !self.Validate(http, &params) {
		return
	}
	params.Id = http.Query("id")

	cacheKey := fmt.Sprintf(storage.CacheKeyAttach, params.Id)
	val, ok := storage.Cache.Get(cacheKey)
	if !ok {
		self.JsonResponseWithError(http, function.ErrorMessage(define.ErrorMessageCommonDataNotFoundOrDeleted), 404)
		return
	}

	task, ok := val.(*logic.AttachDownloadTask)
	if !ok {
		self.JsonResponseWithError(http, function.ErrorMessage(define.ErrorMessageCommonDataNotFoundOrDeleted), 500)
		return
	}
	http.FileAttachment(task.FilePath, filepath.Base(task.FilePath))
	if task.DeleteAfterDownload {
		storage.Cache.Delete(cacheKey)
		if err := function.SafeDelete(storage.Local{}.GetSaveRootPath(), task.FilePath); err != nil {
			slog.Warn("delete attach download file after download failed", "path", task.FilePath, "error", err)
		}
	}
	return
}
