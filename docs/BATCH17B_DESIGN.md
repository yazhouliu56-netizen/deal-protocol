# Batch 17B 设计记档：售后质保期快照、¥0 隔离返修单与双向公平复核

> 承接 17A 收官与老板拍板的四护栏 + 两项公平补充（每合同质保期最多 2 次返修；
> 服务方认为超原合同范围拒修时可传图申辩，经 AI 初审 + 管理员复核，免遭盲扣分）。

## 六圈定位声明

- 所属圈：第 2 圈（通用业务核心：合同售后子状态机）为主；第 4 圈（安全合规与风控防御：信用约束与申辩复核）协同。
- 所属模块：L2 合同履约后段（结案质保窗）+ L4 信用惩戒/复核闭环；公开面仅经信任名片 DTO 白名单出境。
- 复用底座：`createContractForDemand` 三路共用建约助手（快照唯一注入点）；`buildContractMarkdownFromTerms` 确定性全文；`credit_events` 既有记账口径（reason 中性脱敏）；通知 `link_url/metadata` 深链与 `writeSystemEvent` 系统气泡；cron `?scope=hourly` 既有节拍。
- 弹药表：`ammo_templates.pricing_config.warrantyDays`（模板可配，`/admin/factory` 可改）；建约即快照进 `terms.warrantyDays`，结算落 `contracts.warranty_expires_at`，此后一切读取只认快照、禁读当前模板。

## 宪法条文对照

- 命中条文：
  - #2 接口保守（返修走新表新路由，不改 demands 状态机与发单额度语义；¥0 单物理隔离于 `demands`）；
  - #4 弹药可插拔（质保天数走模板表配置，代码零写死品类天数；种子默认：装修 30 / 家电维修 15 / 保洁 7，其余 0）；
  - #5 引信跟弹药走（质保义务随模板配置与合同快照生效，非底座硬编码）；
  - #6 信任数据是瞄准镜（质保履约/违约沉淀为信用事件与名片履约率，跨单累积）；
  - #8 隐私是血液规则（返修照片仅当事双方与管理员可见；名片只出聚合履约率与计数）；
  - #10 降级是设计（AI 初审失败回人工复核、通知失败不回滚状态、质保列缺席时按 terms 快照现算兜底）。
- 偏离条文：无。防刷三锁：质保窗内、同一合同在途 ≤1、累计发起 ≤2；48h 未响应转超时违约（-3，拒修无据 -5，均记 `credit_events` 中性理由）。

## 状态机

`pending_response`（48h）→ 服务方：接受→`accepted`→交验→`proof_submitted`→买家确认→`completed`；
无据拒绝→`rejected_unjustified`（扣分结案）；超范围申辩→`disputed_scope`（免盲扣，AI 初审建议 + 管理员裁定：
确属超范围→`closed_out_of_scope` 免扣关闭；属质保范围→按拒保违约扣分结案）；超时→`expired_no_response`（扣分结案，cron 小时段 + 页面惰性双路）。
