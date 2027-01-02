# 全仓资产与技术债全景总台账（DEBT CLEANUP REGISTER）

> **性质**：全仓资产与技术债单一事实源台账（Dry-Run 阶段产物，承接 2026-08-15 全仓死代码审计报告）。
> **审计方法**：`Select-String` + `[regex]::Matches` 全仓逐文件检索（`src/` 全部 `.ts/.tsx`，排除 `src/app/api/` 自身、`*.test.*`/`*.spec.*`），短名路由做 `/api/` 前缀精确复核，动态拼接路由以正则通配段（`[^/"' ]+`）消除 `${id}` 变量名差异误报，跨行模板字符串以全文 `-Raw` 检索补齐。
> **本阶段红线**：纯文档建档。**严禁删除/移动/修改任何源码、测试、配置**；物理出清须等创始人裁决后按 Batch 路线图（板块五）另发独立指令执行。
> **建档日期**：2026-08-15

## 统计口径声明（与指令预期数的差异说明）

- 【2026-12-31 第6批翻新】下行 99/100 口径为 2026-08-15 建档快照，已作废。当前磁盘实测（第6批删除 13 条死路由后）：`src/app/api` 下共 **181 个 `route.ts`**（node 递归计数）；`src/components` 共 **130 个 `.tsx`**（含测试文件）。板块一/二逐行明细为历史建档快照，已删项与失真标注已在各行按第6批口径更正；迁移待办以文末「2026-12-28 云端迁移待办补登」节为准（≥20261214 共 26 份逐行在册，与 check-migrations-registered 门禁同口径）。
- 历史口径存档（仅溯源，勿再引用）：建档时实际盘点 99 个 route.ts，65 活跃 + 26 孤儿 + 9 基础设施 = 100 条路由记录。
- 本台账按**真实盘点**逐行全量建档：**65 活跃 + 26 孤儿 + 9 基础设施 = 100 条路由记录（99 route.ts + 1 条合并展开）**。编号按 A/B/C 前缀分组，全部逐行，无概括缩写。

---

# 板块一：API 路由全景状态台账（历史建档快照，2026-12-31 第6批已按现状更正删除项与 B7）

## 1.1 生产活跃在用路由（65 条，`[🟢]`）

| # | 路由路径 | 状态 | 调用方证据（页面/组件/SDK/服务） |
|---|---------|------|-------------------------------|
| 1 | `/api/chat` | [🟢 生产活跃在用] | `base/ai/chat/llmEngine.ts`、`llmGuard.ts`、`base/ai/voice/voiceIntent.ts` |
| 2 | `/api/waves/chat` | [🟢 生产活跃在用] | `base/ai/chat/llmEngine.ts`（waves 场景链） |
| 3 | `/api/voice-intent` | [🗑 已出清·全站重整第6批] | `base/ai/voice/voiceIntent.ts`、`oto-ui/chat/ChatPage.tsx` 第6批盘点零生产消费者，物理删除 |
| 4 | `/api/cluster` | [🗑 已出清·全站重整第6批] | `base/ai/cluster.ts`、`store/useWaveStore.ts` 第6批盘点零生产消费者，物理删除 |
| 5 | `/api/decompose` | [🗑 已出清·全站重整第6批] | `base/ai/decompose.ts`、`waves/PublishSheet.tsx` 第6批盘点零生产消费者，物理删除 |
| 6 | `/api/diagnose` | [🗑 已出清·全站重整第6批] | `base/ai/diagnostic.ts`、`waves/DiagnosisCard.tsx` 第6批盘点零生产消费者，物理删除 |
| 7 | `/api/judge` | [🟢 生产活跃在用] | `waves/JudgePanel.tsx`（ADR-0008 智能小法官） |
| 8 | `/api/asr` | [🟢 生产活跃在用] | `base/ai/voice/asrClient.ts`、`components/VoiceInput.tsx` |
| 9 | `/api/tts` | [🟢 生产活跃在用] | `base/ai/voice/ttsClient.ts` |
| 10 | `/api/ai/match` | [🟢 生产活跃在用] | `app/developer/radar/page.tsx` |
| 11 | `/api/sse` | [🗑 已出清·全站重整第6批] | `lib/use-sse.ts` 第6批盘点零生产消费者，物理删除 |
| 12 | `/api/demands` | [🟢 生产活跃在用] | `landing/page.tsx`、`demands/[id]/page.tsx`（⚠️ demands 页面群与 SplitDemandView 已于 d9e64f0/8a7839a 出清，本行消费方证据待下轮台账重验刷新） |
| 13 | `/api/demands/[id]` | [🟢 生产活跃在用] | `demands/[id]/page.tsx` |
| 14 | `/api/demands/[id]/assign` | [🟢 生产活跃在用] | `GrabConsole.tsx`、`ProviderConsole.tsx`、`SwipeableCard.tsx` |
| 15 | `/api/demands/[id]/status` | [🟢 生产活跃在用] | `provider/orders/[id]/OrderFulfillmentClient.tsx` |
| 16 | `/api/orders` | [🗑 已出清·全站重整第6批] | `orders/page.tsx`、`orders/[id]/page.tsx`、`orders/[id]/order-operations.tsx`、`chat/[id]/page.tsx`、`payment/[id]/page.tsx`、`ProviderConsole.tsx`、`ProviderCheckinModal.tsx` 第6批盘点零生产消费者，物理删除 |
| 17 | `/api/orders/[id]` | [🗑 已出清·全站重整第6批] | `orders/[id]/page.tsx`、`orders/[id]/order-operations.tsx`、`orders/[id]/review/page.tsx`、`chat/[id]/page.tsx`、`payment/[id]/page.tsx`、`ProviderCheckinModal.tsx` 第6批盘点零生产消费者，物理删除 |
| 18 | `/api/payment/create` | [🟢 生产活跃在用] | `orders/[id]/page.tsx`（发起支付） |
| 19 | `/api/payment/escrow` | [🟢 生产活跃在用] | `payment/[id]/page.tsx`（资金托管） |
| 20 | `/api/payment/release` | [🟢 生产活跃在用] | `client/orders/[id]/ClientTrackingClient.tsx`（放款） |
| 21 | `/api/payment/status/[id]` | [🟢 生产活跃在用] | `orders/[id]/page.tsx` |
| 22 | `/api/payment/notify` | [🟢 生产活跃在用] | `lib/payment.ts`（支付回调服务端） |
| 23 | `/api/profile` | [🟢 生产活跃在用] | `profile/page.tsx`、`dashboard/page.tsx`、`sos/page.tsx`、`verification/page.tsx`、`provider/grab/[id]/GrabConsoleClientWrapper.tsx`、`provider/incoming/IncomingListClient.tsx`、`ProviderConsole.tsx`、`SessionProvider.tsx` |
| 24 | `/api/register` | [🟢 生产活跃在用] | `register/page.tsx` |
| 25 | `/api/auth/sms/send` | [🟢 生产活跃在用] | `login/page.tsx` |
| 26 | `/api/auth/sms/verify` | [🟢 生产活跃在用] | `login/page.tsx` |
| 27 | `/api/auth/wechat` | [🟢 生产活跃在用] | `login/page.tsx` |
| 28 | `/api/verification/submit` | [🟢 生产活跃在用] | `verification/page.tsx` |
| 29 | `/api/notifications` | [🟢 生产活跃在用] | `NotificationBell.tsx`、`providers/NotificationProvider.tsx` |
| 30 | `/api/notifications/list` | [🟢 生产活跃在用] | `providers/NotificationProvider.tsx` |
| 31 | `/api/notifications/mark-read` | [🟢 生产活跃在用] | `providers/NotificationProvider.tsx` |
| 32 | `/api/push/subscribe` | [🟢 生产活跃在用] | `oto-ui/PushEnableBar.tsx` |
| 33 | `/api/push/send` | [🟢 生产活跃在用] | `app/sw.ts`（Service Worker）、`oto-ui/PushEnableBar.tsx` |
| 34 | `/api/sos/trigger` | [🟢 生产活跃在用] | `sos/page.tsx`（SOS 四联动） |
| 35 | `/api/finance/overview` | [🟢 生产活跃在用] | `finance/page.tsx` |
| 36 | `/api/finance/transactions` | [🟢 生产活跃在用] | `finance/page.tsx` |
| 37 | `/api/finance/withdraw` | [🟢 生产活跃在用] | `WithdrawModal.tsx` |
| 38 | `/api/disputes/create` | [🗑 已出清] | `components/DisputeModal.tsx`（C4）随 680bce8 同批出清（`git rm DisputeModal.tsx + route.ts`） |
| 39 | `/api/disputes/list` | [🟢 生产活跃在用] | `disputes/page.tsx` |
| 40 | `/api/disputes/detail` | [🟢 生产活跃在用] | `disputes/[id]/page.tsx` |
| 41 | `/api/evidence/export-judicial-package` | [🟢 生产活跃在用] | `waves/ArbitrationSheet.tsx`（司法取证包导出） |
| 42 | `/api/reviews` | [🟢 生产活跃在用] | `orders/[id]/review/page.tsx` |
| 43 | `/api/reviews/submit` | [🗑 已出清] | `components/ReviewModal.tsx`（C5）随 680bce8 同批出清（`git rm ReviewModal.tsx + route.ts`） |
| 44 | `/api/llm-classify` | [🗑 已出清] | `components/SmartRequest.tsx`（C6）随 680bce8 同批出清（`git rm SmartRequest.tsx + route.ts`） |
| 45 | `/api/llm/structure-team` | [🟡 存活待裁决] | 原调用方 `team/create/page.tsx` 已随第12批删除；2026-12-31 复核路由实存、src 调用方 0，保留待后续裁决（不在第6批删除清单） |
| 46 | `/api/protocols/generate` | [🟢 生产活跃在用] | `landing/page.tsx`（AI 协议生成） |
| 47 | `/api/team/create` | [🗑 已出清·全站重整第6批] | `team/create/page.tsx` 第6批盘点零生产消费者，物理删除 |
| 48 | `/api/team/[id]` | [🗑 已出清·全站重整第6批] | `team/[id]/page.tsx`、`team/create/page.tsx` 第6批盘点零生产消费者，物理删除 |
| 49 | `/api/team/interest` | [🗑 已出清·全站重整第6批] | `team/[id]/page.tsx` 第6批盘点零生产消费者，物理删除 |
| 50 | `/api/user/[id]` | [🟢 生产活跃在用] | `user/[id]/page.tsx` |
| 51 | `/api/provider/demands` | [🗑 已出清·全站重整第6批] | `ProviderConsole.tsx` 第6批盘点零生产消费者，物理删除 |
| 52 | `/api/provider/settle` | [🟢 生产活跃在用] | `ProviderConsole.tsx【2026-12-31更正：该组件已随第12批删除，路由保留】` |
| 53 | `/api/provider/upload-proof` | [🟢 生产活跃在用] | `ProviderConsole.tsx【2026-12-31更正：该组件已随第12批删除，路由保留】` |
| 54 | `/api/admin/arbitrate` | [🟢 生产活跃在用] | `admin/disputes/page.tsx` |
| 55 | `/api/admin/complaints` | [🟢 生产活跃在用] | `admin/complaints/page.tsx`、`admin/page.tsx` |
| 56 | `/api/admin/config` | [🟢 生产活跃在用] | `admin/config/page.tsx` |
| 57 | `/api/admin/disputes/list` | [🟢 生产活跃在用] | `admin/disputes/page.tsx` |
| 58 | `/api/admin/protocols` | [🟢 生产活跃在用] | `admin/protocols/page.tsx` |
| 59 | `/api/admin/protocols/[id]` | [🟢 生产活跃在用] | `admin/protocols/page.tsx`（编辑协议） |
| 60 | `/api/admin/reputation/list` | [🟢 生产活跃在用] | `admin/reputation/page.tsx` |
| 61 | `/api/admin/reputation/amnesty` | [🟢 生产活跃在用] | `admin/reputation/page.tsx` |
| 62 | `/api/admin/review` | [🟢 生产活跃在用] | `admin/review/page.tsx`、`admin/page.tsx` |
| 63 | `/api/admin/stats` | [🟢 生产活跃在用] | `admin/page.tsx` |
| 64 | `/api/admin/withdraw/list` | [🟢 生产活跃在用] | `admin/withdrawals/page.tsx` |
| 65 | `/api/admin/withdraw/review` | [🟢 生产活跃在用] | `admin/withdrawals/page.tsx` |

## 1.2 孤儿路由（原 26 条 → 2026-08-26 复验收官：已出清 24 · 复活活跃 1 · 已核销 1 · 待办 0）

> **复验口径（2026-08-26，P0 双清零战役）**：以 `Get-ChildItem src/app/api -Recurse -Filter route.ts`
> 全量枚举对表，该「75 条」计数为 2026-08-26 时点快照（2026-12-31 第6批实测 181 个 route.ts，口径不可比，见文首翻新声明）；A 组除 A19 外磁盘全部 0 命中。
> 出清动作分布于历史战役（Step 1 `d9e64f0`/`2abc70a` 批次及其前序清理），不逐行虚构 commit 号。

| # | 路由路径 | 状态 | 调用方证据（Grep 0 命中） | 性质判定 |
|---|---------|------|--------------------------|---------|
| A1 | `/api/llm-test` | [🗑 已出清] | 磁盘复验 route.ts 0 命中 | 历史调试垃圾 |
| A2 | `/api/ai/inspect-quality` | [🗑 已出清] | 磁盘复验 route.ts 0 命中（级联 lib/vision-inspector 一并消失） | 历史调试垃圾 |
| A3 | `/api/ai/negotiate` | [🗑 已出清] | 磁盘复验 route.ts 0 命中（级联 lib/ai-negotiator 一并消失） | 历史调试垃圾 |
| A4 | `/api/ai/push-recommendations` | [🗑 已出清] | 磁盘复验 route.ts 0 命中 | 历史调试垃圾 |
| A5 | `/api/category-configs` | [🗑 已出清] | 磁盘复验 route.ts 0 命中 | 历史重复 |
| A6 | `/api/demands/create` | [🗑 已出清] | 磁盘复验 route.ts 0 命中 | 历史重复路由 |
| A7 | `/api/demands/list` | [🗑 已出清] | 磁盘复验 route.ts 0 命中 | 历史重复路由 |
| A8 | `/api/demands/nearby` | [🗑 已出清] | 磁盘复验 route.ts 0 命中 | 功能已被模块取代 |
| A9 | `/api/demands/predict-intent` | [🗑 已出清] | 磁盘复验 route.ts 0 命中（级联 lib/intent-radar 一并消失） | 历史调试垃圾 |
| A10 | `/api/demands/[id]/match` | [🗑 已出清] | 磁盘复验 route.ts 0 命中 | 功能重复 |
| A11 | `/api/demands/[id]/tip` | [🗑 已出清] | 磁盘复验 route.ts 0 命中 | 未接线功能 |
| A12 | `/api/developer/preference` | [🗑 已出清] | 磁盘复验 route.ts 0 命中 | 未接线功能 |
| A13 | `/api/disputes/[id]/arbitrate-ai` | [✅ 已核销·批次 3b] | `arbitrate-ai` 0 命中；`lib/ai-arbitrator` 已于批次 3b 物理出清（`6b71efc`，审计证实 ai-arbitration-card.tsx 零 import 该 lib，登记册原记载过时） | 历史调试垃圾（可删） |
| A14 | `/api/disputes/[id]`（主路由） | [🗑 已出清] | 磁盘复验 route.ts 0 命中（仅存 detail/list 两活体变体） | 功能重复 |
| A15 | `/api/disputes/resolve` | [🗑 已出清] | Step 1 战役 git rm ×3 之一；磁盘 0 命中 | 功能重复 |
| A16 | `/api/orders/accept-delivery` | [🗑 已出清] | 磁盘复验 route.ts 0 命中 | 历史重复 |
| A17 | `/api/orders/submit-delivery` | [🗑 已出清] | 磁盘复验 route.ts 0 命中 | 历史重复 |
| A18 | `/api/pricing/estimate` | [🗑 已出清] | 磁盘复验 route.ts 0 命中 | 功能被模块取代 |
| A19 | `/api/profile/delete` | [🟢 复活活跃] | P2 隐私战役复活为《个保法》§47 注销闭环真链路（withAuth + 密态销毁 executeCryptoShredding + 匿名写回 + 销毁证书返回）；非孤儿 | 未接线→已接线（历史判定失效） |
| A20 | `/api/provider/withdraw` | [🗑 已出清] | 磁盘复验 route.ts 0 命中 | 功能重复 |
| A21 | `/api/telecom/privacy-number` | [🗑 已出清] | Step 1 战役 git rm ×3 之一；磁盘 0 命中（lib/privacy-guard 另行处置） | 未接线功能 |
| A22 | `/api/v1/agent/protocols/bid` | [🗑 已出清] | Step 1 战役 git rm ×3 之一（级联僵尸 agent-gateway.ts 一并出清）；磁盘 0 命中 | 对外契约候选（裁决：出清） |
| A23 | `/api/verify/identity` | [🗑 已出清] | 磁盘复验 route.ts 0 命中（verification/submit 为另一路由，勿混淆） | 功能重复 |
| A24 | `/api/protocols`（根） | [🗑 已出清] | 磁盘复验 route.ts 0 命中（仅存 protocols/generate） | 历史重复 |
| A25 | `/api/protocols/[id]` | [🗑 已出清] | 磁盘复验 route.ts 0 命中（admin/protocols/[id] 为另一路由） | 历史重复 |
| A26 | `/api/admin/disputes`（无 `/list` 版） | [🗑 已出清] | 磁盘复验 route.ts 0 命中（仅存 admin/disputes/list） | 历史重复 |

## 1.3 外部/云端基础设施路由（9 条，`[🔴 严禁删除]`；B7 gateway 已于第6批删除，余 8 条保留）

| # | 路由路径 | 状态 | 调度/触发方式 |
|---|---------|------|--------------|
| B1 | `/api/cron/check-timeouts` | [🔴 外部/云端基础设施 · 严禁删除] | `vercel.json` crons：`0 0 * * *`，服务端密钥 Bearer 鉴权；超时自动完结 |
| B2 | `/api/cron/resolve-disputes` | [🔴 外部/云端基础设施 · 严禁删除] | `vercel.json` crons：`0 6 * * *`；争议自动裁决 |
| B3 | `/api/cron/credit-decay` | [🔴 外部/云端基础设施 · 严禁删除] | `vercel.json` crons：`0 2 * * *`；信用衰减（§5.6 30/90 天） |
| B4 | `/api/webhooks/stripe` | [🔴 外部/云端基础设施 · 严禁删除] | Stripe 支付回调（含 `route.test.ts` 测试）；服务端密钥验签 |
| B5 | `/api/webhooks/wechat` | [🔴 外部/云端基础设施 · 严禁删除] | 微信支付 XML 回调；`lib/wechat-pay-service` 活跃（5 处引用） |
| B6 | `/api/webhooks/alipay` | [🔴 外部/云端基础设施 · 严禁删除] | 支付宝回调；`lib/alipay-service.ts` 引用 |
| B7 | `/api/gateway` | [🗑 已出清·全站重整第6批] | 原「🔴 严禁删除」标注作废：2026-12-31 盘点零生产调用方（仅共置登录门禁考卷一册），第6批删除路由与考卷；`base/ai/gateway` 引擎本体保留不动 |
| B8 | `/api/health` | [🔴 外部/云端基础设施 · 严禁删除] | 运维探活端点（`restart-prod.mjs` / verify-prod 使用） |
| B9 | `/api/auth/wechat/callback` | [🔴 外部/云端基础设施 · 严禁删除] | 微信 OAuth 外部重定向回调（前端 0 调用属正常） |

---

# 板块二：UI 组件全景状态台账（2026-12-31 第6批实测 130 个 `.tsx` 含测试文件；下文 126+6 为建档时快照）

> 计数口径：2026-12-31 第6批实测 src/components 共 130 个 `.tsx`（含测试文件）；下文「126+6=132」为建档时快照，waves/oto-ui 整目录已于第12批删除（仅存空子目录）。

## 2.1 现代组件与原子组件（`[🟢 正常在用]`，共 110 项）

### waves/（33 项，【2026-12-31 更正】整目录已于第12批删除退休，仅存空子目录，下表全行状态改判已出清）

| 组件 | 状态 | 备注 |
|------|------|------|
| `waves/AcceptancePanel.tsx` | [🗑 已出清·第12批] | 验收面板（签章/鉴真/低分拦截） |
| `waves/ArbitrationSheet.tsx` | [🗑 已出清·第12批] | 争议调解抽屉（消费 `evidence/export-judicial-package`） |
| `waves/AttendancePanel.tsx` | [🗑 已出清·第12批] | 出勤档案 |
| `waves/BiddingSandboxCard.tsx` | [🗑 已出清·第12批] | 公开竞价沙盒（8% 佣金结算） |
| `waves/BlindReveal.tsx` | [🗑 已出清·第12批] | 盲盒揭晓 |
| `waves/CapabilityPanel.tsx` | [🗑 已出清·第12批] | 能力面板（消费 `ammo/dispatch-rule`） |
| `waves/ContactCard.tsx` | [🗑 已出清·第12批] | 隐私号+私信卡片 |
| `waves/DiagnosisCard.tsx` | [🗑 已出清·第12批] | S2 AI 主动诊断卡（消费 `/api/diagnose`） |
| `waves/DialCard.tsx` | [🗑 已出清·第12批] | 拨号卡片 |
| `waves/DynamicDraftCard.tsx` | [🗑 已出清·第12批] | 动态草稿卡（引信投影） |
| `waves/FavoritesSheet.tsx` | [🗑 已出清·第12批] | 关注收藏面板 |
| `waves/FriendKit.tsx` | [🗑 已出清·第12批] | 转友工具组 |
| `waves/FriendList.tsx` | [🗑 已出清·第12批] | 好友列表 |
| `waves/FulfillmentCenter.tsx` | [🗑 已出清·第12批] | 履约中心（仲裁/验收聚合） |
| `waves/FulfillmentCockpit.tsx` | [🗑 已出清·第12批] | 履约驾驶舱（外骨骼顶栏） |
| `waves/JudgePanel.tsx` | [🗑 已出清·第12批] | ADR-0008 智能小法官面板（消费 `/api/judge`） |
| `waves/MapView.tsx` | [🗑 已出清·第12批] | MapLibre 3D 地图（ADR-0004） |
| `waves/MyClaims.tsx` | [🗑 已出清·第12批] | 我的承接 |
| `waves/MyWaves.tsx` | [🗑 已出清·第12批] | 我的发布 |
| `waves/NegotiationBox.tsx` | [🗑 已出清·第12批] | 磋商箱 |
| `waves/NotificationCenter.tsx` | [🗑 已出清·第12批] | 通知中心（`oto/page.tsx` 消费；根目录同名旧版 C2 为待审） |
| `waves/OrganizerBoostCard.tsx` | [🗑 已出清·第12批] | 组局加速订阅 |
| `waves/PaySheet.tsx` | [🗑 已出清·第12批] | 支付面板 |
| `waves/PublishSheet.tsx` | [🗑 已出清·第12批] | 发布面板（消费 `/api/decompose`、`ammo`） |
| `waves/RadarInbox.tsx` | [🗑 已出清·第12批] | 雷达收件箱 |
| `waves/ReviewSection.tsx` | [🗑 已出清·第12批] | 评价区（低分强制解释） |
| `waves/RoamGuardPanel.tsx` | [🗑 已出清·第12批] | 多开风控面板 |
| `waves/SafetyKit.tsx` | [🗑 已出清·第12批] | 安全工具箱 |
| `waves/ShareKit.tsx` | [🗑 已出清·第12批] | 拼位裂变分享（真二维码） |
| `waves/SpatialHeatMap.tsx` | [🗑 已出清·第12批] | S1 匿名光点热力图（消费 MapView） |
| `waves/WalletView.tsx` | [🗑 已出清·第12批] | 钱包账本视图 |
| `waves/WaveCard.tsx` | [🗑 已出清·第12批] | 局卡片（审批态/被拒态） |
| `waves/WaveFeed.tsx` | [🗑 已出清·第12批] | 雷达 feed（`oto/page.tsx` 消费） |
| `waves/slots/CompanionSlot.tsx` | [🗑 已出清·第12批] | 陪伴弹药槽 |
| `waves/slots/HousekeepingSlot.tsx` | [🗑 已出清·第12批] | 家政弹药槽 |
| `waves/slots/MeetupSlot.tsx` | [🗑 已出清·第12批] | 组局弹药槽 |

### oto-ui/ 全系（34 项，【2026-12-31 更正】整目录已于第12批删除退休，仅存空子目录，下表全行状态改判已出清）

| 组件 | 状态 | 备注 |
|------|------|------|
| `oto-ui/CategoryPill.tsx` | [🗑 已出清·第12批] | 品类胶囊 |
| `oto-ui/DynamicFormView.tsx` | [🗑 已出清·第12批] | 动态表单渲染端（ADR-0015） |
| `oto-ui/EnvBadge.tsx` | [🗑 已出清·第12批] | 环境徽章 |
| `oto-ui/FloatingDock.tsx` | [🗑 已出清·第12批] | 悬浮 Dock |
| `oto-ui/GlassCard.tsx` | [🗑 已出清·第12批] | 玻璃卡片 |
| `oto-ui/GlassIconButton.tsx` | [🗑 已出清·第12批] | 玻璃图标按钮 |
| `oto-ui/IdentityAvatar.tsx` | [🗑 已出清·第12批] | 本地头像（96×96 JPEG） |
| `oto-ui/OfflineQueueIndicator.tsx` | [🗑 已出清·第12批] | 离线队列指示（ADR-0014） |
| `oto-ui/OnlineStatusBridge.tsx` | [🗑 已出清·第12批] | 在线状态桥 |
| `oto-ui/OtoBadge.tsx` | [🗑 已出清·第12批] | O2O 徽章 |
| `oto-ui/PushEnableBar.tsx` | [🗑 已出清·第12批] | 推送授权条（消费 `/api/push/*`） |
| `oto-ui/PwaServiceWorker.tsx` | [🗑 已出清·第12批] | PWA SW 注册 |
| `oto-ui/ScanMockSheet.tsx` | [🗑 已出清·第12批] | 真机扫码（getUserMedia+jsQR） |
| `oto-ui/SearchBar.tsx` | [🗑 已出清·第12批] | 搜索栏 |
| `oto-ui/SeniorModeView.tsx` | [🗑 已出清·第12批] | 长辈模式 |
| `oto-ui/StatusCapsule.tsx` | [🗑 已出清·第12批] | 五态进度胶囊（SOS 按钮） |
| `oto-ui/StealthCalculator.tsx` | [🗑 已出清·第12批] | 隐形防御计算器 |
| `oto-ui/ToastHost.tsx` | [🗑 已出清·第12批] | 全局 Toast |
| `oto-ui/VoiceBar.tsx` | [🗑 已出清·第12批] | 按住说话语音条 |
| `oto-ui/3d/FurnitureScene.tsx` | [🗑 已出清·第12批] | 家具场景 |
| `oto-ui/3d/HoloCard.tsx` | [🗑 已出清·第12批] | 全息卡片 |
| `oto-ui/3d/ProceduralSpatialCanvas.tsx` | [🗑 已出清·第12批] | 程序化空间画布 |
| `oto-ui/3d/SceneTemplate.tsx` | [🗑 已出清·第12批] | 场景模板×4（消费 `ammo/scene-template`） |
| `oto-ui/3d/Stage.tsx` | [🗑 已出清·第12批] | 3D 舞台 |
| `oto-ui/3d/StarDust.tsx` | [🗑 已出清·第12批] | 星尘粒子 |
| `oto-ui/profile/CockpitDemoCard.tsx` | [🗑 已出清·第12批] | 演示座舱卡 |
| `oto-ui/profile/DataPortCard.tsx` | [🗑 已出清·第12批] | 数据快照导出/导入 |
| `oto-ui/profile/ProfilePage.tsx` | [🗑 已出清·第12批] | 个人中心（安全中心/紧急联系人/分级） |
| `oto-ui/profile/WorkerWorkbench.tsx` | [🗑 已出清·第12批] | 响应方工作台 |
| `oto-ui/destinations/DestinationCard.tsx` | [🗑 已出清·第12批] | 目的地卡 |
| `oto-ui/destinations/DestinationHub.tsx` | [🗑 已出清·第12批] | 目的地中心 |
| `oto-ui/admin/AdminPanel.tsx` | [🗑 已出清·第12批] | 治理后台（数据湖存证） |
| `oto-ui/admin/SentinelDashboard.tsx` | [🗑 已出清·第12批] | ADR-0009 反欺诈仪表盘 |
| `oto-ui/chat/ChatPage.tsx` | [🗑 已出清·第12批] | AI 对话页（消费 `/api/voice-intent`；取代根目录 RealtimeChat C1） |

### ui/ 原子组件（15 项）

| 组件 | 状态 |
|------|------|
| `ui/badge.tsx` | [🟢 正常在用] |
| `ui/button.tsx` | [🟢 正常在用] |
| `ui/card.tsx` | [🟢 正常在用] |
| `ui/cyber-empty-state.tsx` | [🟢 正常在用] |
| `ui/cyber-oracle-dialog.tsx` | [🟢 正常在用] |
| `ui/cyber-skeleton.tsx` | [🟢 正常在用] |
| `ui/dialog.tsx` | [🟢 正常在用] |
| `ui/dropdown-menu.tsx` | [🟢 正常在用] |
| `ui/input.tsx` | [🟢 正常在用] |
| `ui/popover.tsx` | [🟢 正常在用] |
| `ui/select.tsx` | [🟢 正常在用] |
| `ui/sheet.tsx` | [🟢 正常在用] |
| `ui/Skeleton.tsx` | [🟢 正常在用] |
| `ui/table.tsx` | [🟢 正常在用] |
| `ui/textarea.tsx` | [🟢 正常在用] |

### 根目录与其余目录活跃组件（23 项）

| 组件 | 状态 | 调用方证据 |
|------|------|-----------|
| `Header.tsx` | [🗑 已出清·第12批] | `app/layout.tsx`（含 NotificationBell） 【2026-12-31 更正：文件已删除】 |
| `SessionProvider.tsx` | [🟢 正常在用] | 19 处引用（layout + 16 页面 + NotificationProvider + Header） |
| `NotificationBell.tsx` | [🟢 正常在用] | `Header.tsx`（消费 `/api/notifications`） |
| `ClientConsole.tsx` | [🗑 已出清·第12批] | `console/page.tsx` 【2026-12-31 更正：文件已删除】 |
| `ProviderConsole.tsx` | [🗑 已出清·第12批] | `provider/page.tsx`（消费 `/api/provider/*`、`/api/demands/[id]/assign` 等 7 个 API） 【2026-12-31 更正：文件已删除】 |
| `GrabConsole.tsx` | [🗑 已出清·第12批] | `provider/grab/[id]/GrabConsoleClientWrapper.tsx` 【2026-12-31 更正：文件已删除】 |
| `SwipeableCard.tsx` | [🗑 已出清·第12批] | `provider/incoming/IncomingListClient.tsx` 【2026-12-31 更正：文件已删除】 |
| `SplitDemandView.tsx` | [🗑 已出清] | ~~demands/new/page.tsx 动态 import~~ → 宿主页面群已删成孤儿，次生出清（2026-08-24 `8a7839a` git rm，-665 行） |
| `SmartProtocolCard.tsx` | [🗑 已出清] | ~~chat/[id]/page.tsx、lib/chat-component-registry.tsx、genui-renderer~~ → 消费方全部随旧宇宙消亡，次生出清（2026-08-24 `8a7839a` git rm，-515 行） |
| `CreditDashboard.tsx` | [🗑 已出清] | ~~chat/[id]/page.tsx~~ → 宿主页面已删，次生出清（2026-08-24 `8a7839a` git rm，-123 行） |
| `MediaPicker.tsx` | [🗑 已出清] | ~~demo/page.tsx、SmartProtocolCard~~ → 次生出清（2026-08-24 `8a7839a` git rm，-93 行） |
| `PriceSlider.tsx` | [🗑 已出清] | ~~demo/page.tsx、SmartProtocolCard~~ → 次生出清（2026-08-24 `8a7839a` git rm，-107 行） |
| `WithdrawModal.tsx` | [🟢 正常在用] | `finance/page.tsx`（消费 `/api/finance/withdraw`） |
| `VoiceMicButton.tsx` | [🗑 已出清] | ~~SplitDemandView~~ → 唯一消费者已删，级联次生出清（2026-08-24 `8a7839a` git rm，-162 行） |
| `MapComponent.tsx` | [🗑 已出清] | ~~Leaflet 双轨~~ → 履约页已迁移 MapLibre `MapView`（Batch 4 C15 收敛，`git rm` 删除 + leaflet 依赖出清） |
| `providers/UXProvider.tsx` | [🟢 正常在用] | `app/layout.tsx` |
| `providers/NotificationProvider.tsx` | [🟢 正常在用] | `components/NotificationCenter.tsx`（旧版 C2）+ 跨帧通知 |
| `theme/theme-provider.tsx` + `theme-switcher.tsx` | [🟢 正常在用] | layout / 主题切换 |
| `profile/escrow-stats.tsx` + `inventory-grid.tsx` | [🗑 已出清·Module1] | profile 页面 【2026-12-31 更正：inventory-grid 与 escrow-stats 均已删除】 |
| `escrow/checkpoint-timer.tsx` | [🗑 已出清] | ~~`demands/[id]/page.tsx`（里程碑倒计时）~~ → 宿主路由全仓已不存在（glob 零命中），全仓 grep 零引用，物理删除 |
| `onboarding/guild-registration-modal.tsx` | [🗑 已出清] | ~~`demands/page.tsx`~~ → 宿主路由全仓已不存在，全仓 grep 零引用，物理删除 |
| `encounter/queue-adventure-modal.tsx` | [🗑 已出清] | ~~`demands/page.tsx`~~ → 宿主路由全仓已不存在，全仓 grep 零引用，物理删除 |
| `demands/demand-card.tsx`、`ai/ai-arbitration-card.tsx`、`gacha/gacha-modal.tsx` | [🗑 已出清] | ~~demands 列表 / `demands/[id]/page.tsx` / 抽卡弹窗~~ → 宿主路由全仓已不存在，全仓 grep 零引用，物理删除 |

> 【2026-12-31 更正】waves/oto-ui 目录已整删，其测试文件随目录消亡，本注作废。

## 2.2 老旧/待审组件（16 项，`[🟡 待出清/待裁决]`）

| # | 组件路径 | 现有功能 | 调用方证据（Grep） | 爆炸半径与风险 | 推荐处置 |
|---|---------|---------|-------------------|----------------|---------|
| C1 | `components/RealtimeChat.tsx` | 旧实时聊天 | `RealtimeChat` 0 引用（被 `oto-ui/chat/ChatPage` 取代） | 零 | [🗑 已出清] 680bce8 已物理删除 |
| C2 | `components/NotificationCenter.tsx`（根目录） | 旧通知中心 | 0 引用（`waves/NotificationCenter` 被 `oto/page.tsx` 引用）；⚠️ 内部 import `providers/NotificationProvider`（活跃，勿连带删） | 零 | [🗑 已出清] 680bce8 已物理删除（`waves/NotificationCenter` 与 `providers/NotificationProvider` 保留） |
| C3 | `components/AIArbitrationCard.tsx`（根目录） | 旧仲裁卡片 | 0 引用（`ai/ai-arbitration-card` 为活跃替代） | 零 | [🗑 已出清] 680bce8 已物理删除（`ai/ai-arbitration-card.tsx` 保留） |
| C4 | `components/DisputeModal.tsx` | 争议弹窗 | 0 引用；**唯一依赖 `/api/disputes/create`（级联孤儿，见板块三）** | 零（API 同步处置） | [🗑 已出清] 680bce8 成对删除（组件 + `api/disputes/create`） |
| C5 | `components/ReviewModal.tsx` | 评价弹窗 | 0 引用；**唯一依赖 `/api/reviews/submit`（级联孤儿）** | 零（API 同步处置） | [🗑 已出清] 680bce8 成对删除（组件 + `api/reviews/submit`） |
| C6 | `components/SmartRequest.tsx` | 智能请求 | 0 引用；**唯一依赖 `/api/llm-classify`（级联孤儿）** | 零（API 同步处置） | [🗑 已出清] 680bce8 成对删除（组件 + `api/llm-classify`） |
| C7 | `components/OnboardingWizard.tsx` | 引导向导 | 0 引用 | 零 | [🗑 已出清] 680bce8 已物理删除 |
| C8 | `components/VoiceInput.tsx` | 语音输入 | 0 引用（`VoiceMicButton` 为活跃替代） | 零 | [🗑 已出清] 680bce8 已物理删除 |
| C9 | `components/DynamicPricingCard.tsx` | 动态定价卡 | 0 引用 | 零 | [🗑 已出清] 680bce8 已物理删除 |
| C10 | `components/PeerJuryPanel.tsx` | 陪审团面板 | 0 引用（`lib/peer-jury.ts` 仍被 m11 链消费，不受影响） | 零 | [🗑 已出清] 680bce8 已物理删除 |
| C11 | `components/WebRTCCallRoom.tsx` | 通话房间 | 0 引用（`lib/webrtc-call.ts` 证据链活跃，UI 未接线） | 零 | [🗑 已出清] 680bce8 已物理删除 |
| C12 | `components/ConfirmDialog.tsx` | 确认弹窗 | 0 引用（`ui/dialog` 已覆盖） | 零 | [🗑 已出清] 680bce8 已物理删除 |
| C13 | `components/escrow/encounter-contract-modal.tsx` | 会面合同弹窗 | 0 引用 | 零 | [🗑 已出清] 680bce8 已物理删除（`escrow/checkpoint-timer.tsx` 活跃保留，目录保留） |
| C14 | `components/ProviderCheckinModal.tsx` | 服务者签到弹窗 | 0 引用 | 零 | [🗑 已出清] 680bce8 已物理删除 |
| ~~C15~~ | ~~`components/MapComponent.tsx`（Leaflet）~~ | ~~履约地图~~ | ✅ **已收敛归一（2026-08-17）**：履约页迁移 MapLibre `MapView`（focus 锚定 + 单点光晕），`git rm` 物理删除，leaflet/react-leaflet/@types/leaflet 依赖出清 | 无 | 已删除 |
| ~~C16~~ | ~~老控制台 4 件套（`ClientConsole`/`ProviderConsole`/`SwipeableCard`/`GrabConsole`）~~ | ✅ **已收敛归一（2026-08-21）**：4 组件保留于 `src/components/`（`ClientConsole.tsx:1` 调试资金托管/`ProviderConsole.tsx:1` 雷达+接单/`SwipeableCard.tsx:1` 滑动接单/`GrabConsole.tsx:1` 竞抢动效，红线 3 单向依赖）+ 4 路由平移至 `/dp` 协议专区（`src/app/dp/console/page.tsx:1`、`src/app/dp/provider/page.tsx:1`、`src/app/dp/provider/incoming/page.tsx:1`、`src/app/dp/provider/grab/[id]/page.tsx:1` 复用原组件，管理台资产 100% 保留）+ 根路由 `src/app/console/page.tsx:1` 与 `src/app/provider/*:1` 四文件重定向至 `/dp`（307 优雅过渡，命名空间清理）+ `src/components/Header.tsx:26,96` 导航更新至 `/dp/provider/incoming` | 0 | 已收编（`oto` 5 屏 `WorkerWorkbench`/`FulfillmentCockpit` 已接管前台，协议后台归位 `/dp`） |

### 2.3 Step 1-D 批次 1b 页面壳物理出清记录（2026-08-23，commit `d9e64f0`）

> 前置反向引用全量扫描（P0-2 硬闸：sitemap/robots/middleware/next.config/tests/scripts/e2e/全 src 命中面）裁决后执行，**API 血液零触碰**。

| 处置 | 对象 | 说明 |
|------|------|------|
| ✅ 物理删除 | `src/app/{demands,orders,chat,dashboard,finance,evidence,payment,sos,team,user,demo,developer,client,disputes}` 共 **29 文件 / -5404 行** | 整组 Route Segment 出清（page+error+loading+opengraph+私有组件），已被 OTO 五屏取代 |
| ⛔ 白名单豁免（仅存三模块） | `modules/m03-category-config`、`m05-geo-index`、`m08-bandit` | 原含 `lib/semantic-matcher.ts`：已于全站重整第5批切断生产链、第6批物理删除（两测试文件考卷段落同步摘除），旧记载作废 |
| ⛔ 扫描命中改判保留 | `app/console/`（C16 归编 redirect 垫片）、`app/verification/`（GrabConsole/ProviderConsole 工作流链接） | 不删 |
| 🔧 同批改道 ×7 | `sitemap.ts`（死链×4+demands 动态块）、`robots.ts`（11 行陈旧路径）、`dp/page.tsx`（nav+CTA 5 链→`/dp/console`）、`components/Header.tsx`（桌面/移动 nav+dropdown 死项移除，发布悬赏→`/`）、`app/rights/page.tsx`（dashboard 链→`/`）、`api/auth/wechat/callback`（redirect→`/?auth=open`）、`e2e/production-smoke.spec.ts`（CI 门禁改指存活路由） | 消除指向已删页面的死链与断言 |
| ✅ 已出清（2026-08-24 `8a7839a`） | ~~`components/SplitDemandView.tsx`~~ + 级联次生孤儿共 7 组件 | SplitDemandView/SmartProtocolCard/CreditDashboard/MediaPicker/PriceSlider/VoiceMicButton/chat-component-registry 全部 `git rm`（合计 -2077 行），src+scripts 全仓 grep 零 import 残留（仅 genui-renderer deprecation 注释存档） |

---

# 板块三：级联工具库与级联路由关联台账（7 项）

> 成对处置铁律：**孤儿路由与其唯一依赖 lib 必须同批处理，拆开处理会导致另一半遗留为二级死代码**。

| # | 级联项 | 类型 | 双向依赖事实（Grep 证据） | 处置要求 |
|---|--------|------|--------------------------|---------|
| L1 | `lib/vision-inspector.ts` | 被孤儿 API 引用的 lib | 全仓唯一 import：`api/ai/inspect-quality/route.ts`（A2）；其自身消费 `m11-evidence-log/evidence-chain`（活跃，保留） | 与 A2 同批删除；删除后 `vision-inspector.ts` 0 引用，一并清 |
| L2 | `lib/ai-negotiator.ts` | 被孤儿 API 引用的 lib | 全仓唯一 import：`api/ai/negotiate/route.ts`（A3） | 与 A3 同批删除 |
| L3 | `lib/intent-radar.ts` | 被孤儿 API 引用的 lib | 全仓唯一 import：`api/demands/predict-intent/route.ts`（A9） | 与 A9 同批删除 |
| L4 | `lib/agent-gateway.ts` | 被孤儿 API 引用的 lib | 全仓唯一 import：`api/v1/agent/protocols/bid/route.ts`（A22） | A22 建议保留（对外契约候选）→ lib 随之保留；若裁决删除则成对删 【2026-12-31 更正】`lib/agent-gateway.ts` 磁盘已不存在（保留记载与实物不符，删除时点待 git log 定性） |
| L5 | `api/disputes/create` | 被死弹窗引用的孤儿 API | 唯一调用方：`components/DisputeModal.tsx`（C4，0 引用组件） | [🗑 已出清] 680bce8 成对删除（L5+C4） |
| L6 | `api/reviews/submit` | 被死弹窗引用的孤儿 API | 唯一调用方：`components/ReviewModal.tsx`（C5，0 引用组件） | [🗑 已出清] 680bce8 成对删除（L6+C5） |
| L7 | `api/llm-classify` | 被死弹窗引用的孤儿 API | 唯一调用方：`components/SmartRequest.tsx`（C6，0 引用组件） | [🗑 已出清] 680bce8 成对删除（L7+C6） |

> 补充保留件（不列入删除批次）：`lib/privacy-guard.ts`（A21 依赖但另有 3 处活跃 route 消费）、`lib/wechat-pay-service.ts`（活跃 5 处）、`lib/webrtc-call.ts`、`lib/alipay-service.ts` —— 均不可随孤儿路由误删。
>
> **批次 3b 出清核销（2026-08-24，commit `6b71efc`）**：原列于本行的 `lib/ai-arbitrator.ts` 与 `lib/peer-jury.ts` 经全仓引用审计后物理出清——前者唯一生产消费方仅剩 export-judicial-package 路由（已改道 Base 司法包装配器），后者为运行时孤儿；「ai-arbitration-card.tsx 活跃消费」记载经实读证伪。

---

# 板块四：协议、模块与页面全景台账

## 4.1 模块全景（`src/modules/`，14 个目录）

| # | 模块目录 | 状态 | 引用凭据 |
|---|---------|------|---------|
| M1 | `modules/m02-auth` | [🟢 在用] | 身份核验（`verify-identity`）；实名链活跃 |
| M2 | `modules/m03-category-config` | [🟢 在用] | 品类配置（`pricing-engine` 被 `api/pricing/estimate` 引用——该路由为孤儿 A18，模块本体保留） |
| M3 | `modules/m04-protocol-generation` | [🟢 在用] | 协议生成引擎 |
| M4 | `modules/m05-geo-index` | [🟢 在用] | geo-service（取代 `api/demands/nearby` A8） |
| M5 | `modules/m06-matching-routing` | [🟢 在用] | matcher（`src/modules/m06-matching-routing/matcher.ts`） |
| M6 | `modules/m07-credit` | [🟢 在用] | credit-engine（被 `api/cron/credit-decay` B3 与 m10-sos 引用） |
| M7 | `modules/m08-bandit` | [🟢 在用] | 多臂老虎机策略 |
| M8 | `modules/m09-content-audit` | [🗑 已出清·Batch3] | `content-audit.ts` 全仓 0 生产引用（仅 `mM02-mM13/index.ts` 镜像登记）；m10-sos 不引用它（m10 仅 import m07/m11）→ 已删除销项（板块五 Batch3） |
| M9 | `modules/m10-sos` | [🟢 在用] | `sos-service.ts` 被 `api/sos/trigger`（活跃）引用 → 保留 |
| M10 | `modules/m11-evidence-log` | [🟢 在用] | `evidence-chain` 17 处引用（活跃证据链） |
| M11 | `modules/m12-push` | [🟢 在用] | 推送 |
| M12 | `modules/m13-payment` | [🗑 已出清·Batch3] | `payment-service.ts` 0 生产引用（唯一命中为 `base/money/escrow.ts` 的注释 + 镜像登记）；功能已由 `base/money/escrow.ts` 内联取代 → 已删除销项（板块五 Batch3） |
| M13 | `modules/m14-team-formation` | [🟢 在用] | 组队 |
| M14 | `modules/mM02-mM13` | [🟢 保留] | 镜像注册表（纯元数据，微前端拆分占位，0 外部引用但为架构契约资产） |

## 4.2 垂直协议双轨台账（`src/lib/protocol/protocols/` 3 文件 + `src/ammo/` 新轨）

| # | 协议文件 | 状态 | 调用方证据 | 双轨关系 |
|---|---------|------|-----------|---------|
| P1 | `lib/protocol/protocols/base.ts` | [🗑 已出清（2026-08-17）] | ~~唯一 import：`lib/protocol/registry.ts`~~ → registry 内联 `BASE_PROTOCOL_DEF` 作为 ammo 投影继承父级 | 单轨：ammo 唯一事实源，registry 投影视图 |
| P2 | `lib/protocol/protocols/housekeeping.ts`（250 行） | [🗑 已出清（2026-08-17）] | ~~`registry.ts` import~~ → `git rm` 物理删除；registry 从 `OFFICIAL_AMMO.housekeeping` 投影为 `protocol_housekeeping`（旧 id 语义等价） | 单轨：ammo 唯一事实源 |
| P3 | `lib/protocol/protocols/dating.ts`（202 行） | [🗑 已出清（2026-08-17）] | ~~`registry.ts` import~~ → `git rm` 物理删除；registry 从 `OFFICIAL_AMMO.dating`（companion-v1）投影为 `protocol_dating`（旧 id 语义等价，工厂测试锁定 dating→companion-v1） | 单轨：ammo 唯一事实源 |

**关联业务方（registry/engine 链路，收敛重定向的爆炸半径）**：
`api/admin/protocols`（管理）、`api/admin/protocols/[id]`、`api/cron/check-timeouts`、`api/orders/[id]`、`api/reviews`、`lib/contract/satisfaction.ts`、`lib/dispute/resolver.ts`（engine 消费方，7 处）。

**结论**：✅ **已收敛出清（2026-08-17）**——3 个旧协议文件物理删除（合计 535 行），`registry.ts` 重构为 ammo 投影适配器（动态数值全取 ammo 八维配置：D7 分账→佣金、D6 违约阶梯→refundRules、超时代验收→autoTimeoutSeconds、D4 传感→evidence、派单硬门槛→classificationKeywords；静态行业语义合表：角色/资金状态机/评价/争议通道），`protocolRegistry`/`PROTOCOLS`/`getProtocol` 接口签名零变化，7 个业务方 + engine + admin API 零改动；新增 `protocol_meetup`（对齐 meetup-social-v1）。门禁：tsc 0 错 + 1251/1251 全绿（含新增 registry.test.ts 4 例）+ build exit 0 + 收敛门禁 exit 0。

## 4.3 `.gitkeep` 占位文件（3 项）与边缘页面（2 项）

| # | 路径 | 现状 | 处置 |
|---|------|------|------|
| G1 | `src/components/encounter/.gitkeep` | 【2026-12-31 更正】encounter 目录与 .gitkeep、`queue-adventure-modal.tsx` 均已不存在，本行作废 | 已随宿主目录消亡，无需清理 |
| G2 | `src/components/escrow/.gitkeep` | 【2026-12-31 更正】.gitkeep 与 checkpoint-timer、encounter-contract-modal 均不存在（与本台账行 267/268、291 销项一致），本行作废 | 已随宿主目录消亡，无需清理 |
| G3 | `src/components/onboarding/.gitkeep` | 【2026-12-31 更正】onboarding 目录 .gitkeep 与 guild-registration-modal 均不存在，本行作废 | 已随宿主目录消亡，无需清理 |
| ~~E1~~ | ~~`src/app/rights/page.tsx`~~ | ~~权利公示页（内容完整，非白板）；`href="/rights"` 0 导航入口~~ | ✅ **已收敛闭环（2026-08-21）**：`ProfilePage.tsx:443` 隐私抽屉新增 `⚖️ 消费者权益与平台保障公示` 入口（`Link href="/rights" data-testid="rights-entry" min-h-12` 48px 触控 + 法条文案）+ `rights/page.tsx:112` 顶部 `[‹ 返回主页]` 按钮（`router.push("/") data-testid="rights-back" min-h-12` 高对比度，深浅自适应） |
| ~~E2~~ | ~~`src/app/demo/page.tsx`（165 行）~~ | ~~组件演示页；引用的 MediaPicker/PriceSlider 同时被 SmartProtocolCard（活跃）消费；`href="/demo"` 0 导航入口~~ | ✅ **已收敛闭环（2026-08-21）**：`demo/page.tsx:1` 增加生产环境守卫 `if (process.env.NODE_ENV === "production") notFound()`（`next/navigation` 404 阻断，开发/测试环境保持可用），防止内部调试页泄漏生产 |

---

# 板块五：分批出清路线图与销项清单

> 执行原则：每批独立指令触发；批次内先跑门禁（`tsc --noEmit` + `npm test` + `npm run check:convergence`）再提交；涉及 rename/抽层的批次须按宪法收敛门禁登记 `docs/CONVERGENCE-LOG.md`。**每项出清后在此销项打勾。**

## Batch 0：台账建档（本批，已完成 ✅）
- [x] `docs/DEBT_CLEANUP_REGISTER.md` 全量建档（99 路由 / 126 组件 / 14 模块 / 3 协议 / 级联 7 项）
- [x] `docs/PROJECT_STATUS.md` 同步 LAST_SYNC 与文档索引
- [x] 门禁核验：tsc 0 报错 / 单测全绿 / convergence exit 0 / 0 业务文件改动

## Batch 1：零风险纯垃圾出清（触发：创始人裁决后单发指令）
- [x] A1 `api/llm-test`（自带 "Debug endpoint" 注释，优先级最高）
- [x] A4 `api/ai/push-recommendations`
- [x] A5 `api/category-configs`
- [x] A6 `api/demands/create`
- [x] A7 `api/demands/list`
- [x] A8 `api/demands/nearby`
- [x] A10 `api/demands/[id]/match`
- [x] A11 `api/demands/[id]/tip`
- [x] A12 `api/developer/preference`
- [x] A13 `api/disputes/[id]/arbitrate-ai`
- [x] A14 `api/disputes/[id]`
- [x] A16 `api/orders/accept-delivery`
- [x] A17 `api/orders/submit-delivery`
- [x] A18 `api/pricing/estimate`
- [x] A19 `api/profile/delete`
- [x] A20 `api/provider/withdraw`
- [x] A21 `api/telecom/privacy-number`（保留：创始人裁决清单未列入，lib 活跃，销项为「保留观察」）
- [x] A23 `api/verify/identity`
- [x] A24 `api/protocols`（根）
- [x] A25 `api/protocols/[id]`
- [x] A26 `api/admin/disputes`（无 `/list` 版）

---

## 2026-12-13 Batch 12 刷新（元审视整改后剩余债）

已收官：旧宇宙（/demo、waves、/dp、oto-ui 残部、orderSlice/useWaveStore 系）删除退休；现役零件抽离 src/components/shared/；16 套旧 E2E 删除、cabin/journey 扶正 CI 主线；合规三级体系 + compliance 双表（RLS 已启用）；wild-tables 补 RLS 检查、存量 6 表补锁（RLS_DEBT=0）；verifier 插件/.cursorrules 清除；僵尸脚本归档 scripts/archive/；过期文档归档 docs/archive/。

剩余债务（按优先级）：

1. **84 份历史迁移合并基线**：当前增量文件保留在 supabase/migrations/（含 12 批新增 20261213 两份）。合并唯一干净起点须绑定发版/云端同步窗口（pg_dump 基线 + 云端一次性大脚本对齐 + 本地重建经老板批准），本批不执行。
2. **zod → v4**：全仓仅 3 文件在用（lib/validations/api-schemas、lib/ai/tools、base/ai/schema/directive-schema），升级面小，卫生批顺手升。
3. **vitest → v4**：配置简单（globals + 按文件 jsdom 注解），全量跑绿为准，卫生批执行。
4. **第 13 批前端入口**：服务方钱包提现页（后端 finance/withdraw + 管理员审核已齐）、合同内文字 IM（/api/chat 已齐）、用户侧争议详情/反证页（disputes API 已齐）——均为「后端齐、缺正式前端」。
5. **云端 DDL 同步**：20261210–20261213 系列迁移仅本地执行，云端须在 Supabase SQL Editor 按文件名顺序手工补齐（含 compliance 双表与 6 表 RLS）。

## Batch 2：级联成对出清（触发：Batch 1 后）
- [x] L1 成对：A2 `api/ai/inspect-quality` + `lib/vision-inspector.ts`
- [x] L2 成对：A3 `api/ai/negotiate` + `lib/ai-negotiator.ts`
- [x] L3 成对：A9 `api/demands/predict-intent` + `lib/intent-radar.ts`
- [x] L5 成对：C4 `DisputeModal.tsx` + `api/disputes/create`
- [x] L6 成对：C5 `ReviewModal.tsx` + `api/reviews/submit`
- [x] L7 成对：C6 `SmartRequest.tsx` + `api/llm-classify`
- [x] C1 `RealtimeChat.tsx`
- [x] C2 `NotificationCenter.tsx`（根目录，注意保留 `providers/NotificationProvider`）
- [x] C3 `AIArbitrationCard.tsx`（根目录）
- [x] C7 `OnboardingWizard.tsx`
- [x] C8 `VoiceInput.tsx`
- [x] C9 `DynamicPricingCard.tsx`
- [x] C10 `PeerJuryPanel.tsx`
- [x] C11 `WebRTCCallRoom.tsx`
- [x] C12 `ConfirmDialog.tsx`
- [x] C13 `escrow/encounter-contract-modal.tsx`
- [x] C14 `ProviderCheckinModal.tsx`
- [x] G1-G3 三个 `.gitkeep` 文件清理

## Batch 3：冗余模块出清（触发：Batch 1-2 全部销项后）
- [x] M8 `modules/m09-content-audit/content-audit.ts`（全仓 0 引用确认后删）
- [x] M12 `modules/m13-payment/payment-service.ts`（确认 `base/money/escrow.ts` 无真实 import 后删）
- [x] A15 `api/disputes/resolve`（保留：裁决清单未列入，功能并入 `admin/arbitrate` 评审待续）

> **Batch 1-3 物理出清执行记录（Commit: 本次提交 `40b253e..`）**：创始人裁决后执行，git rm 删除 47 个文件（Batch 1: 20 项 / Batch 2: 21 项 / Batch 3: 2 项 + 4 项测试同步）。`A14 disputes/[id]` 经核实从未存在于文件系统（审计正则误记，无文件可删，销项状态：无需操作）；`A21 telecom/privacy-number` 与 `L4 agent-gateway` 按免死金牌保留。**测试同步清理（17 项断言/文件）**：`tests/m09-audit.test.ts`、`tests/m09-flydan.test.ts` 整文件删除（m09 已删）；`frontier-2026.test.ts` 删 AINegotiator 块（ai-negotiator 已删）；`global-mechanisms.test.ts` 删 tryFastWithdrawal 2 用例（m13 已删）；`p0-deviations.test.ts` 删 demands/create 断言（保留 demands/route 断言）；`world-class-fusion.test.ts` 删 tip/profile-delete 路由断言（保留纯逻辑断言）；`e2e-integration.test.ts` 移除 m13 资金段（hold/complete/settle→credit 链收敛至 escrow 引擎，标题同步更新）。全量门禁：`tsc 0 错` / `vitest 469 + node:test 573 = 1042/1042 全绿`（1061 - 19 失效测试） / `check:convergence exit 0` / 工作区无未追踪垃圾。

## 2026-12-13 第 10 站（最终收官）刷新 —— 仅剩发版期工作

推土机第 1–10 站 + 原创三模块全部落地（`feat/core-realignment` 未推送、未合并 master）。收官扫雷结论：客户端零 `console.log`、TODO 仅剩 vendor 两处、死链接零存量。以下为明确移交发版窗口的债务，不在本批内执行：

1. **遗留 `orders` 双轨彻底退役（单独立项）**：`src/lib/sla-enforcer.ts`、`src/app/api/orders/publish/route.ts`、`src/app/api/orders/[id]/transition/route.ts` 仍直查遗留 `orders` 表并与现行 `demands/contracts` 主干并行（合同页仍有跃迁调用）；退役须先完成跃迁/SLA 两条链切换至现行账本并跑全量回归，不得顺手删。 【2026-12-31 更正】`orders/publish` 与 `[id]/transition` 路由已不存在、ContractWorkspace 对 `/api/orders` 零 fetch，本条前提失效；`/api/orders/[id]` handlers 已于第6批整组删除。
2. **84 份历史迁移合并基线（发版窗口）**：增量文件（含 20261213 module8/9/10 三份）保留在 `supabase/migrations/`，合并唯一基线须绑定发版/云端同步窗口执行（pg_dump 基线 + 云端对齐 + 本地重建经批准）。
3. **云端 DDL 同步（发版窗口）**：20261210–20261213 全系列仅本地增量执行，云端须按文件名顺序在 SQL Editor 补齐（含 `live_usage_quotas`、`ammo_templates` 结构化列、`compliance_whitelist`），补齐后重跑 `npm run db:seed:local` 同步种子模板配置。
4. **第三方真渠道 vendor 对接（商务窗口）**：实名三要素/人脸核身（`src/base/platform/realname-verify.ts` 两处 TODO）、短信网关、保险持牌机构、支付宝/微信退款适配器实现——均为商务对接项，代码钩子位已备齐。
5. **依赖大版本卫生（顺手批）**：`zod` → v4、`vitest` → v4（登记已久，全量跑绿为准）。

## Batch 4：结构级收敛（触发：单独立项，非垃圾清运）
- [x] P1-P3 垂直协议 `lib/protocol/protocols/*` 收敛重定向至 `src/ammo/`（爆炸半径：registry + engine + 7 个业务方；须走宪法收敛门禁）✅ **2026-08-17（P1 攻坚战役步骤二）**：registry.ts 重构为 ammo 投影适配器（三枚官方弹药 → protocol_housekeeping / protocol_meetup / protocol_dating，旧 id 语义等价），3 个旧协议文件 `git rm` 物理删除（535 行出清）+ 空目录清理，PROTOCOLS/getProtocol 契约增补导出，7 业务方零改动
- [x] C15 履约页地图从 Leaflet `MapComponent` 迁移至 MapLibre `MapView` 后废弃 Leaflet 轨（✅ 2026-08-17：迁移 + `git rm` + 三依赖出清，P1 攻坚战役步骤一）
- [x] C16 老控制台 4 件套：`/oto` 5 屏完全接管 `console/provider/incoming/grab` 页面后评估废弃 ✅ **2026-08-21（C16 收编战役）**：4 组件保留于 `src/components/` + 4 路由平移至 `src/app/dp/` 协议专区（`dp/console`/`dp/provider`/`dp/provider/incoming`/`dp/provider/grab/[id]`）+ 根路由四文件 307 重定向至 `/dp`（命名空间清理）+ `Header.tsx` 导航更新至 `/dp/provider/incoming`，管理台资产 100% 保留，红线 3 单向依赖
- [x] E1/E2 补 `/rights`、`/demo` 导航入口或转 dev-only 路由 ✅ **2026-08-21（边缘收口战役）**：E1 `/rights` 隐私抽屉挂载入口 + 返回导航补齐（合规公示 6 项完整）+ E2 `/demo` 生产守卫 `notFound()` 404 隔离，2 项 100% 闭环，门禁 1567/1567 全绿、tsc 0、build exit 0

## 保留观察区（不进任何批次）
- B1-B6、B8-B9 基础设施路由（cron ×3 / webhook ×3 / health / wechat-callback；B7 gateway 已于第6批删除）
- A22 `api/v1/agent/protocols/bid` + L4 `lib/agent-gateway.ts`（对外 Agent 契约候选，等创始人专项裁决）【2026-12-31 更正】`lib/agent-gateway.ts` 磁盘已不存在，保留观察前提失效（待 git log 定性）
- M14 `modules/mM02-mM13`（微前端拆分镜像注册）
- M9 `modules/m10-sos`、M10 `modules/m11-evidence-log`、M6 `modules/m07-credit`（活跃资金/证据链）

---

## 附录：本轮审计方法记录（可复现）

1. **路由盘点**：`Get-ChildItem src/app/api -Recurse -Filter route.ts` → 99 条（建档时点；2026-12-31 第6批实测 181 条）。
2. **引用检索**：全仓 `src/**/*.ts/.tsx`（排除 `app/api` 自身与测试）逐文件 `-Raw` 全文匹配：
   - 静态路由：`[regex]::Escape("/api/<path>")` 精确串；
   - 动态路由：`[id]` 段替换为 `[^/"' ]+` 正则通配（消除 `${id}`/`${demandId}`/`${order.id}` 变量名差异）；
   - 跨行模板字符串：全文 `-Raw` 检索（`fetch(` 换行 + 模板串形态）。
3. **误报剔除**：短名路由（`sse`/`health`/`decompose`/`judge` 等）命中变量名/注释/类型字符串时人工复核（如 `gateway` 仅命中 `base/ai/gateway/*` 引擎文件、`negotiate` 仅命中 `dispute.ts` 纠纷类型）。
4. **基础设施判定**：`vercel.json` crons 配置、支付服务 lib 引用、OAuth 回调语义、运维探活脚本（`restart-prod.mjs`/`verify-prod.mjs`）。

| 2026-08-23 | Step0 | ��������� | $(repo)/src/components/oto-ui/destinations/DestinationHub.tsx + DestinationCard.tsx | [x] ������ɾ��������Ⱦ���+���ⲿ����+�����ײ���ʵ֤�� |
| 2026-08-23 | Step0 | �������ݳ��� | src/types/ammo-schema.ts.bak-* �� 3 ������ .bak | [x] ��������git δ���٣������������� |
| 2026-08-23 | Step1 | ��·�ɳ��� | api/telecom/privacy-number(A21) + api/disputes/resolve(A15) + api/v1/agent/protocols/bid(A22) | [x] ������ɾ���������������ߣ�A19 �Ѹ����޳���A1-A17/A20/A23 ��ʷս�����壩 |
| 2026-08-23 | Step1 | �¶�ģ����� | modules/mM02-mM13 + m02-auth + m04-protocol-generation + m12-push | [x] ����������ɾ����m03/m05/m08 Ϊ m06/m07 ѪҺ������ |
| 2026-08-23 | Step1 | �����¶� lib | lib/agent-gateway.ts + lib/mockData.ts | [x] ��ɾ����destFilter ˫�ļ��ȸĵ� types/ammo�� |
| 2026-08-23 | Step1 | �������������� | tests/{m02-auth,m04-protocol-gen,m12-concurrent-grab,m12-push,p2-integration,e2e-integration}.test.ts + p0 MemoryLockProvider �� | [x] ������������ 1623��1589 ��Ԥ������ |

---

## 2026-12-28 云端迁移待办补登（工程治理 P0 · 裁决 A）

> **云端事实裁决（2026-12-28）**：云端 Supabase 自会话初期暂停至今从未解冻，`supabase/migrations/` 下 `20261210`–`20270104` 全部 50 份新增迁移（含全站重整第1~5批的 20261231 与 20270101–20270104）均为【未上云待执行】。既有登记（本台账云端 DDL 同步两处范围表述）覆盖 `20261210`–`20261213` 共 32 份；本节补登 `20261214`–`20261229` 共 12 份逐文件状态。执行通道：云端解冻后在 SQL Editor 按文件名顺序手工执行，或合并 master 后经 `.github/workflows/db-migration.yml`（Management API 应用）；**严禁裸 `supabase db push`**（`package.json` 的 `db:migrate` 脚本已于工程治理批准移除）。`20261214` 起新增迁移文件必须先登记入本节清单再提交，由 `scripts/check-migrations-registered.mjs` 物理拦截（check:quick + pre-commit 同步执行）。

### 云端迁移待办清单（补登，共 26 份 ≥20261214 逐行在册）

| 迁移文件 | 云端状态 |
|---|---|
| `20261214_batch11_pii_preferences_commission.sql` | 未上云待执行 |
| `20261214_batch12_retention.sql` | 未上云待执行 |
| `20261214_batch13_surgery.sql` | 未上云待执行 |
| `20261215_batch15_safety.sql` | 未上云待执行 |
| `20261215_batch17b_warranty.sql` | 未上云待执行 |
| `20261215_batch18_retention.sql` | 未上云待执行 |
| `20261216_batch19a_growth_safety.sql` | 未上云待执行 |
| `20261216_batch19b_addendums_enroute.sql` | 未上云待执行 |
| `20261216_batch19c_topology_membership.sql` | 未上云待执行 |
| `20261227_batch20_household_partner.sql` | 未上云待执行 |
| `20261228_batch20_org_type_other.sql` | 未上云待执行 |
| `20261229_batch21_feedback_remote.sql` | 未上云待执行 |
| `20261230_notifications_wallet_boost_hardening.sql` | 未上云待执行 |
| `20261231_privacy_rls_hardening.sql` | 未上云待执行（全站重整第 1 批：demands/protocols SELECT 收紧 authenticated+当事方/家庭/管理员、坐标列级回收、demands 摘 realtime 发布） |
| `20270101_financial_atomicity_and_ledgers.sql` | 未上云待执行（全站重整第 2A 批：台账去重+幂等唯一、wallet_logs.idempotency_key、payments.addendum_id 与 accepted_unpaid 预留、钱包/里程碑/取消/月封顶原子 RPC） |
| `20270102_addendum_confirm_paid_once.sql` | 未上云待执行（全站重整第 2B 批：payments.addendum_id 自保+同增项至多一笔 SUCCEEDED 局部唯一、confirm_addendum_paid_once 原子确认增项付款与合同增额） |
| `20270103_paused_hard_freeze_goodwill_atomic.sql` | 未上云待执行（全站重整第 3 批：contract_pause_events 恢复确认三列、pause/resume 双确认原子 RPC 顺延三时钟、goodwill_transfer_once 单事务双边转账） |
| `20270104_dispatch_waves_and_online_sync.sql` | 未上云待执行（全站重整第 5 批：demand_dispatch_waves 波次持久化表+严格 RLS 仅 service_role、双在线对齐回填） |
| `20270105_verified_gender_and_qual_rls.sql` | 未上云待执行（第2-4A刀：profiles.verified_gender 性别列 + provider_qualifications RLS 收紧仅本人/管理员可读；须在 20270104 之后执行） |
| `20270106_commission_policy_update.sql` | 未上云待执行（第3梯队3-1刀：platform_config.fees.commissionPolicy 抽佣新标准幂等合并更新；须在 20261227 之后执行） |
| `20270107_commission_hybrid_repeat_update.sql` | 未上云待执行（第3梯队3-2刀：commissionPolicy 的 hybridRate 0.13 与复约三档 10%/8%/10% 保底对齐幂等合并；须在 20270106 之后执行） |
| `20270108_concierge_threads_and_events.sql` | 未上云待执行（小肥肥管家第 2 切片：concierge_workspaces/threads/messages 三表 + RLS 仅 service_role + 事件幂等部分唯一索引；须在 20270107 之后执行） |
| `20270109_concierge_goals.sql` | 未上云待执行（小肥肥管家第 3 切片：concierge_goals 长期周期委托表 + RLS 仅 service_role + 到期/用户索引；须在 20270108 之后执行） |
| `20270110_concierge_shared_spaces.sql` | 未上云待执行（小肥肥管家第 4 切片：concierge_shared_spaces 协办空间表 + RLS 仅 service_role + token 部分索引；须在 20270109 之后执行） |
| `20270111_concierge_memory_bank.sql` | 未上云待执行（小肥肥管家第 5 切片：concierge_workspaces 增列 distilled_memory/compacted_summary/compacted_until_at，继承既有 RLS；须在 20270110 之后执行） |
| `20270112_provider_soft_profiles.sql` | 未上云待执行（双边智能匹配第 1 切片：provider_soft_profiles 服务者软语义画像表 + RLS 仅 service_role + refreshed 索引；须在 20270111 之后执行） |

> 🔴 **上云顺序红旗（第 3 刀 · 2026-12-28 补记）**：`20261213_provider_payout_accounts.sql`（唯一 CREATE TABLE）**必须先于** `20261213_module7_wallet_reviews.sql`（其 `:10` DELETE / `:18` 唯一索引引用 provider_payout_accounts）执行，**不可按字典序**（m < p，module7 会先撞不存在的表）。`.github/workflows/db-migration.yml` 的 ALL 手工模式按 `ls | sort` 字典序、`scripts/apply-migration-api.mjs` 按传入顺序逐个执行，均无依赖排序——解冻窗口须显式分批：先单独应用 provider_payout_accounts，再应用 module7，其余按序；`20261230` 通知白名单重建兜底全部 20261213 同日文件（contract_expired/pay/sos_alert 不再被后序 DROP 抹除），须最后执行。

> 注：本节行内文件名即迁移台账门禁的登记凭证（按文件名存在性校验）。迁移上云后将状态列改为「已上云（日期）」并保留登记行，不得删行。`20261210`–`20261213` 共 32 份同样为未上云待执行，待云端解冻窗口按序执行，本节不重复逐行登记（既有范围登记见上文云端 DDL 同步两处）。
