package controller

import (
	"strings"

	"github.com/donknap/dpanel/app/common/logic"
	"github.com/donknap/dpanel/common/accessor"
	"github.com/donknap/dpanel/common/dao"
	"github.com/donknap/dpanel/common/entity"
	"github.com/donknap/dpanel/common/function"
	"github.com/donknap/dpanel/common/service/crontab"
	"github.com/donknap/dpanel/common/service/docker"
	"github.com/donknap/dpanel/common/service/storage"
	"github.com/donknap/dpanel/common/types/define"
	"github.com/gin-gonic/gin"
	"github.com/we7coreteam/w7-rangine-go/v2/pkg/support/facade"
	"github.com/we7coreteam/w7-rangine-go/v2/src/http/controller"
	"gorm.io/datatypes"
	"gorm.io/gen"
)

type Cron struct {
	controller.Abstract
}

// mpTargetEnvName 定时任务快捷入口写入的目标容器标识环境变量。
// 该变量仅用于列表与编辑页展示目标容器，脚本仍在面板容器内执行。
const mpTargetEnvName = "MP_TARGET"

func mpTargetFromOption(option *accessor.CronSettingOption) string {
	if option == nil {
		return ""
	}
	for _, item := range option.Environment {
		if strings.EqualFold(item.Name, mpTargetEnvName) {
			return item.Value
		}
	}
	return ""
}

// mpTargetFromScript 从脚本中推断目标容器，仅用于列表展示，兼容历史任务。
func mpTargetFromScript(script string) string {
	if script == "" {
		return ""
	}
	if idx := strings.LastIndex(script, "--name="); idx >= 0 {
		v := script[idx+len("--name="):]
		if end := strings.IndexAny(v, " \r\n\t"); end >= 0 {
			v = v[:end]
		}
		v = strings.TrimSpace(v)
		if v != "" && !strings.ContainsAny(v, "${") {
			return v
		}
	}
	for _, line := range strings.Split(script, "\n") {
		line = strings.TrimSpace(line)
		for _, prefix := range []string{"docker start ", "docker stop ", "docker restart "} {
			if strings.HasPrefix(line, prefix) {
				v := strings.TrimSpace(strings.TrimPrefix(line, prefix))
				if v != "" && !strings.ContainsAny(v, " \t${") {
					return v
				}
			}
		}
	}
	return ""
}

// mpFillDisplayTarget 补齐展示用的目标容器，不改变实际执行方式。
func mpFillDisplayTarget(option *accessor.CronSettingOption) {
	if option == nil || option.ContainerName != "" {
		return
	}
	if target := mpTargetFromOption(option); target != "" {
		option.ContainerName = target
		return
	}
	if target := mpTargetFromScript(option.Script); target != "" {
		option.ContainerName = target
	}
}

func (self Cron) Create(http *gin.Context) {
	type ParamsValidate struct {
		Id    int32  `json:"id"`
		Title string `json:"title" binding:"required"`
		accessor.CronSettingOption
	}
	params := ParamsValidate{}
	if !self.Validate(http, &params) {
		return
	}

	// 快捷入口创建的任务：目标容器仅用于展示，强制在面板容器内执行
	if mpTargetFromOption(&params.CronSettingOption) != "" {
		params.ContainerName = ""
	} else if params.ContainerName != "" && mpTargetFromScript(params.Script) == params.ContainerName {
		// 脚本本身就在管理该容器，不应再进入容器内执行
		params.ContainerName = ""
	}

	if params.TriggerType != accessor.CronTriggerTypeCron {
		params.Expression = []accessor.CronSettingExpression{
			{
				Unit: "code",
				Code: "@manual",
			},
		}
	}
	err := crontab.Client.CheckExpression(function.PluckArrayWalk(params.Expression, func(item accessor.CronSettingExpression) (string, bool) {
		return item.ToString(), true
	})...)
	if err != nil {
		self.JsonResponseWithError(http, function.ErrorMessage(define.ErrorMessageContainerCronExpressionInCorrect, "message", err.Error()), 500)
		return
	}

	cronLogic := logic.Cron{}
	taskRow := &entity.Cron{}
	if params.Id > 0 {
		taskRow, _ = dao.Cron.Where(dao.Cron.ID.Eq(params.Id)).First()
		if taskRow == nil {
			self.JsonResponseWithError(http, function.ErrorMessage(define.ErrorMessageCommonDataNotFoundOrDeleted), 500)
			return
		}
		crontab.Client.RemoveJob(cronLogic.GetJobName(taskRow))
		if taskRow.Setting != nil {
			params.JobIds = taskRow.Setting.JobIds
		}
	} else {
		if _, err := dao.Cron.Where(dao.Cron.Title.Like(params.Title)).First(); err == nil {
			self.JsonResponseWithError(http, function.ErrorMessage(define.ErrorMessageCommonIdAlreadyExists, "name", params.Title), 500)
			return
		}
	}

	taskRow.Title = params.Title
	taskRow.Setting = &params.CronSettingOption
	taskRow.Setting.DockerEnvName = docker.Sdk.Name
	if params.Id > 0 {
		err = dao.Cron.Save(taskRow)
	} else {
		err = dao.Cron.Create(taskRow)
	}
	if err != nil {
		self.JsonResponseWithError(http, err, 500)
		return
	}
	// 仅当任务非手动触发的时候，才有暂停和恢复功能
	if taskRow.Setting.TriggerType == accessor.CronTriggerTypeManual || !params.Disable {
		if err = cronLogic.AddCronJob(taskRow); err != nil {
			self.JsonResponseWithError(http, err, 500)
			return
		}
	}

	self.JsonSuccessResponse(http)
	return
}

func (self Cron) GetList(http *gin.Context) {
	type ParamsValidate struct {
		Title string `json:"title"`
	}
	params := ParamsValidate{}
	if !self.Validate(http, &params) {
		return
	}
	query := dao.Cron.Order(dao.Cron.Title.Desc()).Where(gen.Cond(
		datatypes.JSONQuery("setting").Equals(docker.Sdk.Name, "dockerEnvName"),
	)...)
	if params.Title != "" {
		query = query.Where(dao.Cron.Title.Like("%" + params.Title + "%"))
	}
	list, _ := query.Find()
	self.JsonResponseWithoutError(http, gin.H{
		"list": function.PluckArrayWalk(list, func(item *entity.Cron) (*entity.Cron, bool) {
			if item.Setting != nil {
				if item.Setting.TriggerType == accessor.CronTriggerTypeCron {
					item.Setting.NextRunTime = crontab.Client.GetNextRunTime((logic.Cron{}).GetJobName(item))
				}
				if item.Setting.ContainerName == "" {
					mpFillDisplayTarget(item.Setting)
				}
			}
			return item, true
		}),
	})
	return
}

func (self Cron) Delete(http *gin.Context) {
	type ParamsValidate struct {
		Id []int32 `json:"id" binding:"required"`
	}
	params := ParamsValidate{}
	if !self.Validate(http, &params) {
		return
	}
	if list, err := dao.Cron.Where(dao.Cron.ID.In(params.Id...)).Find(); err == nil {
		for _, item := range list {
			crontab.Client.RemoveJob((logic.Cron{}).GetJobName(item))
			_, _ = dao.Cron.Delete(item)
			_, _ = dao.CronLog.Where(dao.CronLog.CronID.Eq(item.ID)).Delete()
		}
	}
	self.JsonSuccessResponse(http)
	return
}

func (self Cron) RunOnce(http *gin.Context) {
	type ParamsValidate struct {
		Id int32 `json:"id" binding:"required"`
	}
	params := ParamsValidate{}
	if !self.Validate(http, &params) {
		return
	}
	cronRow, _ := dao.Cron.Where(dao.Cron.ID.In(params.Id)).First()
	if cronRow == nil {
		self.JsonResponseWithError(http, function.ErrorMessage(define.ErrorMessageCommonDataNotFoundOrDeleted), 500)
		return
	}
	job, ok := crontab.Client.GetJob((logic.Cron{}).GetJobName(cronRow))
	if !ok {
		self.JsonResponseWithError(http, function.ErrorMessage(define.ErrorMessageContainerCronTaskEmpty), 500)
		return
	}

	// 计划任务可能会注册多个周期，执行时也只需要调用一次即可
	job.Run()

	self.JsonSuccessResponse(http)
	return
}

func (self Cron) GetDetail(http *gin.Context) {
	type ParamsValidate struct {
		Id int32 `json:"id" binding:"required"`
	}
	params := ParamsValidate{}
	if !self.Validate(http, &params) {
		return
	}
	cronRow, _ := dao.Cron.Where(dao.Cron.ID.In(params.Id)).First()
	if cronRow == nil {
		self.JsonResponseWithError(http, function.ErrorMessage(define.ErrorMessageCommonDataNotFoundOrDeleted), 500)
		return
	}
	if cronRow.Setting != nil && cronRow.Setting.ContainerName == "" {
		mpFillDisplayTarget(cronRow.Setting)
	}
	self.JsonResponseWithoutError(http, gin.H{
		"detail": cronRow,
	})
	return
}

func (self Cron) GetLogList(http *gin.Context) {
	type ParamsValidate struct {
		Id       int32 `json:"id" binding:"required"`
		Page     int   `json:"page" binding:"omitempty,gt=0"`
		PageSize int   `json:"pageSize" binding:"omitempty"`
	}
	params := ParamsValidate{}
	if !self.Validate(http, &params) {
		return
	}
	if params.Page < 1 {
		params.Page = 1
	}
	if params.PageSize < 1 {
		params.PageSize = 10
	}
	query := dao.CronLog.Order(dao.CronLog.ID.Desc()).Where(dao.CronLog.CronID.Eq(params.Id))
	list, total, _ := query.FindByPage((params.Page-1)*params.PageSize, params.PageSize)
	self.JsonResponseWithoutError(http, gin.H{
		"total": total,
		"page":  params.Page,
		"list":  list,
	})
}

func (self Cron) PruneLog(http *gin.Context) {
	type ParamsValidate struct {
		Id int32 `json:"id" binding:"required"`
	}
	params := ParamsValidate{}
	if !self.Validate(http, &params) {
		return
	}

	if oldRow, err := dao.CronLog.Where(dao.CronLog.CronID.Eq(params.Id)).Last(); err == nil {
		_, _ = dao.CronLog.Where(dao.CronLog.ID.Lte(oldRow.ID)).Delete()
	}

	db, err := facade.GetDbFactory().Channel("default")
	if err != nil {
		self.JsonResponseWithError(http, err, 500)
		return
	}
	db.Exec("vacuum")
	self.JsonSuccessResponse(http)
	return
}

func (self Cron) Template(http *gin.Context) {
	dpanelScriptPath := "/app/script"
	if facade.GetConfig().GetString("app.env") == "debug" {
		dpanelScriptPath = "./docker/script"
	}
	dpanelTemplate, err := logic.CronTemplate{}.Template(dpanelScriptPath)
	if err != nil {
		self.JsonResponseWithError(http, err, 500)
		return
	}
	template, err := logic.CronTemplate{}.Template(storage.Local{}.GetScriptTemplatePath())
	if err != nil {
		self.JsonResponseWithError(http, err, 500)
		return
	}
	self.JsonResponseWithoutError(http, gin.H{
		"list": append(dpanelTemplate, template...),
	})
	return
}
