package collector

import (
	"context"
	"log/slog"
	"os"
	"os/signal"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

const (
	KindContainers = "containers"
	KindStats      = "stats"
	KindCompose    = "compose"
	KindImages     = "images"
	KindNetwork    = "network"
	KindVolume     = "volume"
	KindInfo       = "info"
)

const (
	// scheduleInterval 调度周期，每隔该间隔检查一次是否有任务到期
	scheduleInterval = 500 * time.Millisecond
	// workerTotal 采集任务的并发 worker 数
	workerTotal = 4
)

// CollectFunc 采集函数，返回需要写入快照的数据
type CollectFunc func(ctx context.Context) (interface{}, error)

type Status struct {
	LastMs int64 `json:"last_ms"`
	AgeS   int64 `json:"age_s"`
	Errors int64 `json:"errors"`
}

type task struct {
	kind      string
	interval  time.Duration
	collect   CollectFunc
	snapshot  atomic.Value
	updatedAt atomic.Int64
	lastMs    atomic.Int64
	errors    atomic.Int64
	lastRun   atomic.Int64
	dirty     atomic.Bool
	running   atomic.Bool
}

type Collector struct {
	ctx              context.Context
	cancel           context.CancelFunc
	wg               sync.WaitGroup
	jobs             chan *task
	tasks            []*task
	scheduleInterval time.Duration
}

func New(ctx context.Context) *Collector {
	ctx, cancel := context.WithCancel(ctx)
	return &Collector{
		ctx:              ctx,
		cancel:           cancel,
		jobs:             make(chan *task, workerTotal),
		scheduleInterval: scheduleInterval,
	}
}

func (self *Collector) Register(kind string, interval time.Duration, collect CollectFunc) {
	self.tasks = append(self.tasks, &task{
		kind:     kind,
		interval: interval,
		collect:  collect,
	})
}

func (self *Collector) Start(workers int) {
	for i := 0; i < workers; i++ {
		self.wg.Add(1)
		go self.work()
	}
	self.wg.Add(1)
	go self.schedule()
}

// Stop 取消上下文并等待调度与 worker 协程退出
func (self *Collector) Stop() {
	self.cancel()
	self.wg.Wait()
}

// Invalidate 标记指定快照失效，下一个调度周期立即异步重采
func (self *Collector) Invalidate(kinds ...string) {
	for _, item := range self.tasks {
		for _, kind := range kinds {
			if item.kind == kind {
				item.dirty.Store(true)
			}
		}
	}
}

// Refresh 同步重采列表类快照并等待完成，用于变更操作成功后，
// 保证响应返回时快照已是最新数据；stats 类周期短（15s），仅标记失效异步重采
func (self *Collector) Refresh(kinds ...string) {
	var async []string
	for _, kind := range kinds {
		if kind == KindStats {
			async = append(async, kind)
			continue
		}
		item := self.findTask(kind)
		if item == nil {
			continue
		}
		// 等待正在执行的周期采集结束，避免与 worker 并发写快照
		for !item.running.CompareAndSwap(false, true) {
			select {
			case <-self.ctx.Done():
				return
			case <-time.After(50 * time.Millisecond):
			}
		}
		self.run(item)
	}
	self.Invalidate(async...)
}

func (self *Collector) Status() map[string]Status {
	result := make(map[string]Status, len(self.tasks))
	now := time.Now().Unix()
	for _, item := range self.tasks {
		age := int64(-1)
		if updatedAt := item.updatedAt.Load(); updatedAt > 0 {
			age = now - updatedAt
		}
		result[item.kind] = Status{
			LastMs: item.lastMs.Load(),
			AgeS:   age,
			Errors: item.errors.Load(),
		}
	}
	return result
}

func (self *Collector) findTask(kind string) *task {
	for _, item := range self.tasks {
		if item.kind == kind {
			return item
		}
	}
	return nil
}

func (self *Collector) schedule() {
	defer self.wg.Done()
	ticker := time.NewTicker(self.scheduleInterval)
	defer ticker.Stop()
	for {
		select {
		case <-self.ctx.Done():
			return
		case now := <-ticker.C:
			for _, item := range self.tasks {
				if !item.dirty.Load() && item.lastRun.Load() > 0 && now.Sub(time.Unix(0, item.lastRun.Load())) < item.interval {
					continue
				}
				// 上一轮还未结束则跳过本轮，避免任务堆积
				if !item.running.CompareAndSwap(false, true) {
					continue
				}
				item.dirty.Store(false)
				item.lastRun.Store(now.UnixNano())
				select {
				case self.jobs <- item:
				default:
					// worker 全部繁忙时放弃本轮，等待下次调度
					item.running.Store(false)
				}
			}
		}
	}
}

func (self *Collector) work() {
	defer self.wg.Done()
	for {
		select {
		case <-self.ctx.Done():
			return
		case item := <-self.jobs:
			self.run(item)
		}
	}
}

func (self *Collector) run(item *task) {
	defer item.running.Store(false)
	defer func() {
		if r := recover(); r != nil {
			item.errors.Add(1)
			slog.Warn("collector task panic", "kind", item.kind, "error", r)
		}
	}()
	start := time.Now()
	result, err := item.collect(self.ctx)
	if err != nil {
		// 采集失败只累计错误计数，旧快照继续可用
		if self.ctx.Err() == nil {
			item.errors.Add(1)
			slog.Warn("collector task error", "kind", item.kind, "error", err)
		}
		return
	}
	item.snapshot.Store(result)
	item.updatedAt.Store(time.Now().Unix())
	item.lastMs.Store(time.Since(start).Milliseconds())
}

func snapshotOf[T any](item *task) (T, bool) {
	var empty T
	if item == nil {
		return empty, false
	}
	value := item.snapshot.Load()
	if value == nil {
		return empty, false
	}
	result, ok := value.(T)
	return result, ok
}

// Default 默认采集器，服务启动时通过 Start 初始化
var Default *Collector

// Start 启动默认采集器（幂等），收到进程退出信号时自动取消采集
// 注意：ARM 路由器（ipq60xx 等）上 Docker stats 轮询和并发 inspect 会带来显著 CPU 开销，
// 因此这里采用"低频轻量"策略——移除 stats 自动采集、移除 collector 中额外的 inspect/预热、
// 列表类间隔拉长到 30s。实时数据改由请求路径按需拉取
func Start() {
	if Default != nil {
		return
	}
	ctx, _ := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	Default = New(ctx)
	// stats 是容器列表占用率、首页排行的数据源，必须采集；
	// 但它是所有任务里最耗 CPU 的（对每个容器做 inspect + stats），
	// 因此在路由器上把周期从 2s 放宽到 15s，兼顾展示与开销
	Default.Register(KindStats, 15*time.Second, collectStats)
	Default.Register(KindContainers, 30*time.Second, collectContainers)
	Default.Register(KindCompose, 30*time.Second, collectCompose)
	Default.Register(KindImages, 30*time.Second, collectImages)
	Default.Register(KindNetwork, 30*time.Second, collectNetwork)
	Default.Register(KindVolume, 30*time.Second, collectVolume)
	Default.Register(KindInfo, 30*time.Second, collectInfo)
	Default.Start(workerTotal)
	slog.Debug("collector started (light mode: 15s stats, 30s lists)")
}

func Stop() {
	if Default != nil {
		Default.Stop()
	}
}

// Invalidate 标记默认采集器的指定快照失效，立即异步重采
func Invalidate(kinds ...string) {
	if Default != nil {
		Default.Invalidate(kinds...)
	}
}

// Refresh 同步重采默认采集器的列表类快照并等待完成，详见 Collector.Refresh
func Refresh(kinds ...string) {
	if Default != nil {
		Default.Refresh(kinds...)
	}
}

func PerfStatus() map[string]Status {
	if Default == nil {
		return map[string]Status{}
	}
	return Default.Status()
}
