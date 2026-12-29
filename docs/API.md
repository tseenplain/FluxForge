# API 设计草案

### V0.3.0 已实现 · 2026-12-27 · Codex

- `POST /api/v1/import` 读取远程订阅。
- `POST /api/v1/publications` 管理独立发布。请求来自允许的站点，使用 JSON 和 `X-FluxForge: local`。每个请求包含浏览器生成的私有管理标识 `owner` 和操作 `action`。列表用 `list`，发布用 `publish` 并传入 workspace、output、snapshot、minutes，更新原订阅时携带 token。刷新用 `refresh`，调整周期用 `schedule`，撤销用 `revoke`，均需 token。minutes 为 0 时关闭定时任务。响应包含 items 与 error，管理列表不返回来源原文。
- `GET /api/v1/sub/{token}` 返回最近一次成功生成的 YAML 或 JSON 文件，撤销后为 404。

V0.4.0 远程模板与在线规则条目读取复用 POST /api/v1/import，不新增账号或模板管理服务接口；个人模板及版本历史由当前浏览器保存，已发布子工作流依赖仍内嵌在发布快照中。其余章节是后续设计草案。实现见 [Go 服务](../server/publications.go) 与 [转换入口](../server/render.mjs)。

## 约定

- 管理接口根据游客会话或登录身份确定所有者。客户端传入的资源标识仅用于定位。已登录与游客资源均须校验权限。
- JSON 字段采用小驼峰，时间使用含时区的 ISO 8601 字符串。列表建议返回 `items` 与 `nextCursor`。示例中的标识均为虚构值。
- 保存草稿使用修订号进行并发检查。创建任务、发布和迁移接受 `Idempotency-Key`，同一身份与动作的同一请求重复提交返回原结果。
- 异步请求返回 202 和运行标识。运行状态为 `queued`、`running`、`succeeded`、`failed` 或 `cancelled`。完成预览不代表发布成功。

## 核心路径

下列路径省略管理前缀。资源的列表和详情均按归属过滤。

| 方法与路径 | 目的 | 关键响应 |
| --- | --- | --- |
| POST /guest-sessions | 建立游客会话 | 会话有效期、可用能力 |
| GET /me | 查询当前身份 | 角色、有效权限、配额与偏好 |
| POST /transfers/preview | 预检迁移清单 | 依赖、冲突、可保留链接、期限变化 |
| POST /transfers | 确认所选资产迁移 | 已迁入资产及未迁入项 |
| GET /sources | 查询数据源 | 脱敏摘要与最近成功时间 |
| POST /sources | 新增来源 | 来源标识与校验提示 |
| POST /sources/{id}/refresh | 手动更新来源 | 运行标识 |
| GET /sources/{id}/references | 删除前检查引用 | 受影响的工作流 |
| POST /workflows | 新建工作流 | 工作流标识和初始修订 |
| GET /workflows/{id}/draft | 打开草稿 | 图结构、视图、修订 |
| PUT /workflows/{id}/draft | 保存草稿 | 新修订，冲突时不覆盖 |
| POST /workflows/{id}/runs | 预览、增量或单步运行 | 运行标识和执行修订 |
| GET /runs/{id} | 恢复运行状态 | 进度、各步骤计数和诊断 |
| GET /runs/{id}/steps/{nodeId} | 查询明细 | 分页脱敏结果与差异 |
| POST /outputs/{id}/checks | 校验目标输出 | 校验标识、数量变化、兼容报告、阻断原因 |
| POST /outputs/{id}/releases | 发布已校验的修订 | 生效版本与链接摘要 |
| POST /outputs/{id}/refresh | 刷新已发布定义 | 运行标识，不读取草稿 |
| POST /subscriptions/{id}/revoke | 撤销订阅链接 | 撤销状态 |

模板、规则集和变量分别归入 `/templates`、`/rule-sets`、`/variables`。身份方式归入 `/auth`。后台操作归入 `/admin`，按 D46–D49 拆分。具体子路径在相应阶段补全。

## 一次预览和发布

向 `POST /api/v1/workflows/wf_demo/runs` 提交预览。示例限定一个输出，复用上游缓存。

```json
{
  "draftRevision": 12,
  "mode": "preview",
  "targetNodeIds": ["out_demo"],
  "forceRefresh": false
}
```

```json
{
  "runId": "run_demo",
  "draftRevision": 12,
  "status": "queued"
}
```

前端通过 WebSocket 接收含 `runId`、`nodeId`、`sequence` 和状态的事件。断线后查询运行详情。预览成功后，向目标输出提交运行标识进行校验。用户确认报告后向 `POST /api/v1/outputs/out_demo/releases` 提交以下数据。

```json
{
  "draftRevision": 12,
  "runId": "run_demo",
  "checkId": "check_demo"
}
```

服务端核对身份、目标输出、修订、依赖和校验结果。若用户已将草稿改为第 13 版，拒绝旧请求并提示重新预览。

## 错误与恢复

| 状态 | 场景 | 前端处理 |
| --- | --- | --- |
| 400 / 422 | 请求缺字段、图不合法、兼容性阻断 | 定位节点和字段，保留草稿 |
| 401 / 403 | 需要登录或权限不足 | 提示恢复身份或检查权限 |
| 404 / 410 | 资源不可用或链接已过期 | 不展示其他用户的资源详情 |
| 409 | 修订冲突、校验过期或迁移冲突 | 重新加载并展示差异 |
| 429 | 请求过频 | 显示建议等待时间 |
| 503 | 运行服务暂不可用 | 保留编辑状态，可重试 |

错误示例不包含原始输入。

```json
{
  "code": "DRAFT_CHANGED",
  "message": "草稿已更新，请重新预览。",
  "requestId": "req_demo",
  "currentRevision": 13
}
```

## 订阅读取

建议 `GET /s/{token}` 用于统一链接，`GET /s/{token}/{format}` 用于按授权范围指定格式。路径中的凭据需要在各层访问日志中隐藏。读取前校验状态、有效期和格式范围，只返回该订阅允许的当前有效产物。识别失败使用设定的默认格式。不得通过读取入口编辑、迁移或枚举其他资产。
