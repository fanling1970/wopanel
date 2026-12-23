package collector

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"
)

func newTestCollector() *Collector {
	c := New(context.Background())
	c.scheduleInterval = 10 * time.Millisecond
	return c
}

// Refresh 应同步完成采集，返回时快照已更新
func TestCollectorRefreshSync(t *testing.T) {
	c := newTestCollector()
	var count atomic.Int32
	c.Register("list", time.Hour, func(ctx context.Context) (interface{}, error) {
		return int(count.Add(1)), nil
	})
	// 不启动调度，直接同步刷新
	c.Refresh("list")
	value, ok := snapshotOf[int](c.findTask("list"))
	if !ok || value != 1 {
		t.Fatalf("refresh 后快照应立即可用, value=%d ok=%v", value, ok)
	}
	c.Refresh("list")
	value, _ = snapshotOf[int](c.findTask("list"))
	if value != 2 {
		t.Fatalf("refresh 应重新采集, value=%d", value)
	}
}

func waitFor(t *testing.T, timeout time.Duration, ok func() bool, message string) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if ok() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal(message)
}

// 上一轮未跑完时本轮应跳过，不堆积任务
func TestCollectorSkipUnfinishedRound(t *testing.T) {
	c := newTestCollector()
	var calls atomic.Int32
	started := make(chan struct{})
	release := make(chan struct{})
	c.Register("test", time.Millisecond, func(ctx context.Context) (interface{}, error) {
		if calls.Add(1) == 1 {
			close(started)
		}
		select {
		case <-release:
		case <-ctx.Done():
		}
		return calls.Load(), nil
	})
	c.Start(2)
	defer c.Stop()

	<-started
	// 第一次采集阻塞期间经历了多个调度周期，不应重复派发
	time.Sleep(100 * time.Millisecond)
	if n := calls.Load(); n != 1 {
		t.Fatalf("expected 1 call while first round is running, got %d", n)
	}
	close(release)
	waitFor(t, time.Second, func() bool {
		_, ok := snapshotOf[int32](c.findTask("test"))
		return ok
	}, "snapshot should be stored after first round finished")
}

// 采集失败只累计错误计数，旧快照继续可用
func TestCollectorErrorKeepsSnapshot(t *testing.T) {
	c := newTestCollector()
	var fail atomic.Bool
	c.Register("test", time.Millisecond, func(ctx context.Context) (interface{}, error) {
		if fail.Load() {
			return nil, errors.New("collect error")
		}
		return "ok", nil
	})
	c.Start(1)
	defer c.Stop()

	waitFor(t, time.Second, func() bool {
		_, ok := snapshotOf[string](c.findTask("test"))
		return ok
	}, "snapshot should be stored")

	fail.Store(true)
	waitFor(t, time.Second, func() bool {
		return c.findTask("test").errors.Load() > 0
	}, "error count should increase")

	value, ok := snapshotOf[string](c.findTask("test"))
	if !ok || value != "ok" {
		t.Fatalf("old snapshot should remain available, got %v %v", value, ok)
	}
}

// 失效标记应在下一个调度周期立即触发重采
func TestCollectorInvalidate(t *testing.T) {
	c := newTestCollector()
	var calls atomic.Int32
	c.Register("test", time.Hour, func(ctx context.Context) (interface{}, error) {
		return calls.Add(1), nil
	})
	c.Start(1)
	defer c.Stop()

	waitFor(t, time.Second, func() bool {
		return calls.Load() == 1
	}, "first collect should run immediately")

	c.Invalidate("test")
	waitFor(t, time.Second, func() bool {
		return calls.Load() == 2
	}, "invalidate should trigger recollect")

	// 未失效时，长间隔任务不应再次采集
	time.Sleep(50 * time.Millisecond)
	if n := calls.Load(); n != 2 {
		t.Fatalf("unexpected extra collect, got %d", n)
	}
}

// Stop 应取消上下文并等待协程退出
func TestCollectorStop(t *testing.T) {
	c := newTestCollector()
	var calls atomic.Int32
	c.Register("test", time.Millisecond, func(ctx context.Context) (interface{}, error) {
		calls.Add(1)
		return calls.Load(), nil
	})
	c.Start(1)

	waitFor(t, time.Second, func() bool {
		return calls.Load() > 0
	}, "collect should run")

	done := make(chan struct{})
	go func() {
		c.Stop()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("stop should return promptly")
	}

	before := calls.Load()
	time.Sleep(50 * time.Millisecond)
	if n := calls.Load(); n != before {
		t.Fatalf("collect should not run after stop, before %d after %d", before, n)
	}
}
