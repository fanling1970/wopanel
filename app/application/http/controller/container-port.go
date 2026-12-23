package controller

import (
	"sync"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/filters"
	agentTypes "github.com/donknap/dpanel/app/agent/types"
	"github.com/donknap/dpanel/app/application/logic"
	"github.com/donknap/dpanel/common/service/collector"
	serviceAgent "github.com/donknap/dpanel/common/service/agent"
	"github.com/donknap/dpanel/common/service/docker"
	"github.com/gin-gonic/gin"
)

func (self Container) CheckPort(http *gin.Context) {
	type ParamsValidate struct {
		ContainerIDs []string `json:"containerId"`
		EnableForce  bool     `json:"enableForce"`
	}
	params := ParamsValidate{}
	if !self.Validate(http, &params) {
		return
	}
	sdk, err := docker.NewClientWithUser(http)
	if err != nil {
		self.JsonResponseWithError(http, err, 500)
		return
	}

	// 优先用采集器快照取容器列表，避免额外一次 ContainerList 调用
	var containers []container.Summary
	if len(params.ContainerIDs) == 0 {
		if snapshot, ok := collector.Containers(); ok {
			containers = snapshot
		}
	}
	if containers == nil {
		containerFilters := filters.NewArgs()
		for _, containerID := range params.ContainerIDs {
			containerFilters.Add("id", containerID)
		}
		options := container.ListOptions{All: true}
		if len(params.ContainerIDs) > 0 {
			options.Filters = containerFilters
		}
		containers, err = sdk.ContainerList(http.Request.Context(), options)
		if err != nil {
			self.JsonResponseWithError(http, err, 500)
			return
		}
	}

	// 并发执行 ContainerInspect，降低串行 inspect 的累计耗时
	const portInspectConcurrency = 6
	var wg sync.WaitGroup
	sem := make(chan struct{}, portInspectConcurrency)
	inspectResults := make([]*container.InspectResponse, len(containers))
	inspectErrs := make([]error, len(containers))
	for i, item := range containers {
		wg.Add(1)
		sem <- struct{}{}
		go func(idx int, id string) {
			defer wg.Done()
			defer func() { <-sem }()
			info, err := sdk.Client.ContainerInspect(http.Request.Context(), id)
			if err != nil {
				inspectErrs[idx] = err
				return
			}
			inspectResults[idx] = &info
		}(i, item.ID)
	}
	wg.Wait()

	// 任一 inspect 失败则整体报错
	for _, e := range inspectErrs {
		if e != nil {
			self.JsonResponseWithError(http, e, 500)
			return
		}
	}

	containerPort := logic.ContainerPort{}
	targets := make([]serviceAgent.PortCheckTarget, 0, len(containers))
	for i := range containers {
		if inspectResults[i] == nil {
			continue
		}
		ports, checkable := containerPort.CheckablePorts(*inspectResults[i])
		if !checkable {
			continue
		}
		targets = append(targets, serviceAgent.PortCheckTarget{
			ContainerID: inspectResults[i].ID,
			Ports:       ports,
		})
	}

	var result []agentTypes.PortCheckResult
	if params.EnableForce {
		result, err = containerPort.Check(http.Request.Context(), sdk, targets)
		if err != nil {
			self.JsonResponseWithError(http, err, 500)
			return
		}
	} else {
		result = containerPort.LoadCache(sdk.Name, targets)
	}
	total, success, failed, timeout := 0, 0, 0, 0
	for _, containerResult := range result {
		total += len(containerResult.Errors)
		failed += len(containerResult.Errors)
		for _, port := range containerResult.Ports {
			if port.Port == "0" {
				continue
			}
			total++
			switch port.Status {
			case "success":
				success++
			case "failed":
				failed++
			case "timeout":
				timeout++
			}
		}
	}
	self.JsonResponseWithoutError(http, gin.H{
		"failed":  failed,
		"list":    result,
		"success": success,
		"timeout": timeout,
		"total":   total,
	})
}
