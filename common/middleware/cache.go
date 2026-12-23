package common

import (
	"path/filepath"
	"regexp"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/we7coreteam/w7-rangine-go/v2/src/http/middleware"
)

type CacheMiddleware struct {
	middleware.Abstract
}

// umi 构建产物文件名带 8 位内容 hash，如 umi.f0555866.js、p__app__list.06347b92.async.js
var hashedStaticAsset = regexp.MustCompile(`\.[a-z0-9]{8}\.`)

func (self CacheMiddleware) Process(http *gin.Context) {
	http.Header("X-Content-Type-Options", "nosniff")

	url := http.Request.URL.Path
	if strings.HasPrefix(url, "/dpanel/static") || strings.HasPrefix(url, "/favicon.ico") {
		if hashedStaticAsset.MatchString(filepath.Base(url)) {
			// 带 hash 的文件内容变化时文件名随之变化，可永久缓存
			http.Header("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			// 非 hash 文件（注入脚本、i18n 语言包等）走协商缓存，保证更新及时生效
			http.Header("Cache-Control", "no-cache, must-revalidate")
		}
	}
	http.Next()
	return
}
