# Deal Protocol（OTO 智能交易平台）

本地生活服务的 AI 单平台：发单方用对话/语音把需求说成结构化协议草案，平台担保托管、按阶段验收放款，服务方大厅接单履约。正式门面为浅色 Duo 工作台（`/` 与 `/workspace` 同源）。

## 当前架构（四层复合 AI）

| 层 | 内容 |
|---|---|
| ① 会话理解层 | `POST /api/publish/interpret`：口语 → 草稿 + 行业画像 + 引导问题（五步重要度节奏）+ 分期建议；LLM 优先、行业规则兜底，永不 503 |
| ② 实时语音层 | Gemini Live 短期令牌（`/api/live/token`）+ AudioWorklet 采集/播放；Web Speech 实时优先，录音 ASR 兜底 |
| ③ 规则纯核层 | `src/base/`：阶段规划、条件参考定价（`pricing/suggest-price`）、三级内容合规（`safe/content-compliance`）、退款投影、复杂度门禁——纯函数、零 IO 依赖 |
| ④ 交易托管层 | `contracts` 主链：接单建约 + 分期行、托管放款、协商微调（限 1 次）、互评信用、争议仲裁 |

模板与行业分化由弹药模板（`ammo_templates`，纯 JSON 配置）驱动；技能预审、实名门禁、地区化合规档案均已接入主链。

## 本地开发

```bash
npm ci                 # 严格按 lockfile 安装
npm run db:seed:local  # 本地库种子（需先起本地 Supabase）
npm run dev            # 开发服务（http://localhost:3000）
npm run check          # 日常门禁：tsc + lint:changed + wild-tables + frozen-ledgers + 单测
npm run build          # 生产构建
npm run test:e2e:user  # 真浏览器双套 E2E（对话舱 + 双角色全链）
```

要求 Node ≥ 22。Windows 下不要用 `npx tsc/eslint`（shim 损坏），用 npm script 或 `node node_modules/...` 直调。完整命令速查与分级门禁（Tier）见 `AGENTS.md`。

## 目录速览

- `src/app/` — 路由（工作台、合同、技能、实名、个人中心、管理员后台、登录）
- `src/components/workspace/` — 对话舱、草案卡、合同工作区、服务方大厅等现役 UI；`src/components/shared/` — 跨页共享零件（地图、槽位、通用 UI）
- `src/base/` — 纯核（零 Supabase/零浏览器全局，ESLint 物理门禁）
- `src/ammo/`、`src/adapters/` — 弹药模板与外联适配（AI 网关、支付、推送）
- `scripts/` — 门禁与工具（`scripts/archive/` 为已归档一次性脚本）
- `supabase/migrations/` — 数据库迁移（增量；合并基线待发版窗口，见债务台账）

## 权威文档

- 状态快照：`docs/PROJECT_STATUS.md`
- 设计宪法：`docs/DESIGN_CONSTITUTION.md`（含收敛登记门禁）
- 债务台账：`docs/DEBT_CLEANUP_REGISTER.md`
- ADR：`docs/adr/`
