package common

import (
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/we7coreteam/w7-rangine-go/v2/src/http/middleware"
)

const (
	// perfSlowThreshold 慢请求阈值
	perfSlowThreshold = 500 * time.Millisecond
	// perfSlowTotal 慢请求记录条数
	perfSlowTotal = 20
	// perfRouteLimit 路由统计 key 上限，达到后不再新增
	perfRouteLimit = 200
)

type RouteStat struct {
	Count  int64 `json:"count"`
	LastMs int64 `json:"last_ms"`
	AvgMs  int64 `json:"avg_ms"`
	MaxMs  int64 `json:"max_ms"`

	totalMs int64
}

type SlowRequest struct {
	Time string `json:"time"`
	Path string `json:"path"`
	Ms   int64  `json:"ms"`
}

var perfStore = struct {
	sync.Mutex
	routes map[string]*RouteStat
	slow   []SlowRequest
}{
	routes: make(map[string]*RouteStat),
	slow:   make([]SlowRequest, 0, perfSlowTotal),
}

type PerfMiddleware struct {
	middleware.Abstract
}

func (self PerfMiddleware) Process(http *gin.Context) {
	url := http.Request.URL.Path
	if strings.HasPrefix(url, "/dpanel/static") || strings.HasPrefix(url, "/favicon.ico") {
		http.Next()
		return
	}

	start := time.Now()
	http.Next()
	// FullPath 为 gin 路由模板，避免路径参数导致 key 数量爆炸
	route := http.FullPath()
	cost := time.Since(start).Milliseconds()

	perfStore.Lock()
	defer perfStore.Unlock()

	stat, exists := perfStore.routes[route]
	if !exists {
		if len(perfStore.routes) >= perfRouteLimit {
			stat = nil
		} else {
			stat = &RouteStat{}
			perfStore.routes[route] = stat
		}
	}
	if stat != nil {
		stat.Count++
		stat.LastMs = cost
		stat.totalMs += cost
		stat.AvgMs = stat.totalMs / stat.Count
		if cost > stat.MaxMs {
			stat.MaxMs = cost
		}
	}

	if cost > perfSlowThreshold.Milliseconds() {
		item := SlowRequest{
			Time: time.Now().Format(time.DateTime),
			Path: url,
			Ms:   cost,
		}
		if len(perfStore.slow) >= perfSlowTotal {
			copy(perfStore.slow, perfStore.slow[1:])
			perfStore.slow[len(perfStore.slow)-1] = item
		} else {
			perfStore.slow = append(perfStore.slow, item)
		}
	}
}

// PerfStats 返回各路由耗时统计与最近的慢请求记录
func PerfStats() (map[string]RouteStat, []SlowRequest) {
	perfStore.Lock()
	defer perfStore.Unlock()

	routes := make(map[string]RouteStat, len(perfStore.routes))
	for key, item := range perfStore.routes {
		routes[key] = *item
	}
	slow := make([]SlowRequest, len(perfStore.slow))
	copy(slow, perfStore.slow)
	return routes, slow
}
