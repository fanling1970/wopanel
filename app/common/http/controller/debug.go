package controller

import (
	commonMiddleware "github.com/donknap/dpanel/common/middleware"
	"github.com/donknap/dpanel/common/service/collector"
	"github.com/gin-gonic/gin"
	"github.com/we7coreteam/w7-rangine-go/v2/src/http/controller"
)

type Debug struct {
	controller.Abstract
}

func (self Debug) Perf(http *gin.Context) {
	routes, slow := commonMiddleware.PerfStats()
	self.JsonResponseWithoutError(http, gin.H{
		"collector": collector.PerfStatus(),
		"requests": gin.H{
			"routes": routes,
			"slow":   slow,
		},
	})
}
