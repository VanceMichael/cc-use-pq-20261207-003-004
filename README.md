# 航空燃料权益台账

面向合成合作站的离线服务。站点登记计划和磅单，审核员复核证明后释放有据可查的环境权益；客户凭协议提出需求，经办人按站点、月份、来源与余量预留，审核员发放后由财务关账、送达和记录到账。源批次、实际签收和已发权益各有独立量值。本服务管理自建业务台账，实际机场作业和法规结论以主管机构为准。

## 运行

Node.js 22.16 或更新的 22.x 版本，使用仓库锁定的 TypeScript。已准备依赖后执行 `npm run build` 与 `npm start`。服务默认在 127.0.0.1:8080 监听，本地 SQLite 默认 `var/office.sqlite`。可设置 `HOST`、`PORT`、`JOURNAL_PATH` 和 `OPERATOR_FILE`。内置示例账号只用于本机合成数据。自有离线部署使用独立的操作员文件。按 `fixtures/operators.json` 的结构绑定角色、客户或站点。

`npm test` 验证业务边界、失败时的事务完整性和数据库恢复。构建后执行 `npm run acceptance` 可在临时数据库中通过 HTTP 走完签收、审核、申领、结算、到账和重启回读。运行依赖本地数据，不连接航空公司、银行或外部注册系统。

## 接口

业务接口用 `Authorization: Bearer <口令>`。`GET /health` 可回读状态和当前台账序号。上述角色仅能在自己的范围内办理或查看。

写接口统一使用 `POST /v1/commands`，请求为 UTF-8 JSON，包含 `name`、`body` 和可选 `expectedVersion`。每次办理带 `Idempotency-Key`。同一身份按相同编号和同一内容请求，返回相同业务回执。新编号按最新事务受理，指定比较版本时，过时则报告冲突。接口按保证约定分开以下业务动作。

| 动作 | 用途 |
|---|---|
| add-station、add-agreement | 登记站点、币种、期限、客户和额度限制 |
| instruct-batch、record-intake | 按站点登记供给及独立磅单 |
| file-certificate、check-certificate、release-batch | 保存来源证明、由审核员签认、发布认定数量 |
| place-demand、reserve-allocation、release-allocation、issue-claim | 登记需求、占用与释放额度、发放凭证 |
| apply-replacement、customer-confirm-replacement、confirm-replacement、cancel-replacement、reject-replacement、fail-replacement | 同一预约未发段换源：申请、客户明确确认、审核办成、取消/拒绝/失败关闭 |
| issue-statement、dispatch-statement、receive-statement | 使用预览中的摘要结清一站一月、记录送达和客户回执 |
| record-payment、reverse-payment | 登记到账分配或引用原到账部分冲回 |

换源以原占用的一个具体批次/证书段为对象，申请体为 `{id,allocation,segment:{batch,certificate,kg},target:{batch,kg},agreement?,note?}`（也接受 `batch/targetBatch` 扁平写法与 `request-replacement`、`approve-replacement` 等别名）。申请期间原预约全额保留，同时在新来源批次上登记等量“暂留量”并计入其可用量扣减；详情接口分别返回 `originalCommitment`（原承诺段、数量、证书与原合同价格/用途/强度）与 `provisionalHold`（新方案暂留量及双方失效条件）。新源与原合同等价（计价与认可用途不变且在原路线/强度范围内）时，计划员申请、审核员按原授权确认即办成；若改变每千克费用或认可用途，申请先处于 `awaiting-customer`，必须由客户账号 `customer-confirm-replacement` 留下确认凭据后才能审核确认。确认办成在同一事务内把原段拆为“余下未替换量（维持原承诺）+ 新源分段”，并自动把同一段其他在途请求置为 `superseded`、释放其暂留；取消、拒绝、失败均为终态并释放本笔暂留，原预约始终可继续发放。已发放凭证（占用已指向 claim）的段拒绝换源，须走凭证与账单的既有调整路径。发放凭证与账单行按最终分段证据携带各自合同、用途与单价，`priceSegments` 与账单行的 `originalKg/originalCents`、`reconfirmedKg/reconfirmedCents` 可在同一行区分原价段与重新确认段。

查询的 JSON 包含 `version` 与 `data`。常用路径如下，所有月使用 `YYYY-MM`。

- `/v1/batches/{id}`、`/v1/demands/{id}`、`/v1/demands/{id}/candidates`、`/v1/claims/{id}` 分别查批次、需求、候选额度和发放证据。
- `/v1/replacements/{id}` 查换源申请的原承诺段、新方案暂留量、失效条件、实时可行性与同段竞争请求；`/v1/replacements?allocation=...&demand=...&station=...&month=...&status=...` 列换源；`/v1/allocations/{id}/replacements`、`/v1/demands/{id}/replacements` 查某预约/需求的全部换源（`source-changes` 为同义路径）。
- `/v1/stations/{id}?month=...`、`/v1/obligations/{id}?month=...`、`/v1/intake-desk/{id}?month=...` 查实际作业。`/v1/supply-gap/{id}?month=...` 考虑需求间的共用供给，给出可覆盖上限，不据此占用。
- `/v1/receiving-trace/{id}?from=...&through=...` 查实际签收日及同站磅单，可选 `ticket`。
- `/v1/settlement-preview/{station}?month=...` 查可关账明细、待办和摘要。`/v1/statements/{id}`、`/v1/statements/{id}/claim/{claim}`、`/v1/statements/{id}/payment/{customer}` 查回执、费用和到账。
- `/v1/statements/{id}/evidence` 导出财务证据，`/v1/timeline/{batch|demand|claim|statement|replacement}/{id}` 分页回读事务证据，可用 `after` 跳到下一页。
- `/v1/cash-book/{station}?month=...`、`/v1/dispatch-board/{station}?from=...&through=...` 和 `/v1/audit/{station}?month=...` 用于跟踪应收及核对账务。

所有数量为整数千克，费用为相应币种的整数分值，强度为合成指标，保留核算方法。办理时点用 UTC，历史业务日为输入的合成日期。签收和暂挂共用采购上限。证书覆盖量只能来自实际签收；通过复核前不可使用。分配时检查签约站点与月份、协议有效日、来源路线、强度上限和剩余量。关账要求不存在尚未发放的占用或未完成审核的签收，客户签收之后才登记到账。部分退回调整应收，已经出具的账单和凭据继续按原编号查阅。SQLite 事务保存命令回执和事件，重开时按连贯序号与摘要重放。
