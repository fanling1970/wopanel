//go:build !pe && !ee && !xk && !nw

package family

import (
	"log/slog"
	"path"

	"github.com/donknap/dpanel/common/function"
	"github.com/donknap/dpanel/common/types"
	"github.com/gin-gonic/gin"
	"github.com/we7coreteam/w7-rangine-go/v2/src/http/server"
)

type Provider struct {
}

func (self Provider) Register(httpServer *server.Server) {
	slog.Info("provider load community edition")
	httpServer.RegisterRouters(func(engine *gin.Engine) {
		engine.POST(path.Join(function.RouterRootApi(), "/pro/*path"), notSupportedApi)
	})
}

func (self Provider) Feature() []string {
	return []string{
		// 故意不加 FeatureFamilyCe（canSeeEnableCe），让前端不识别为社区版
		// 前端 themeUserConfig 的保存 onFinish 会检查 !canSeeEnableCe，
		// 社区版 (canSeeEnableCe=true) 直接 return false 不保存
		types.FeatureFamilyPe,  // 伪装成 Pro 版，解锁 themeUserConfig 等 Pro 专属 UI 逻辑
		types.FeatureInDPanel,
		types.FeatureThemeUser, // 自定义主题风格显式解锁
	}
}

func (self Provider) Middleware() []gin.HandlerFunc {
	return nil
}
