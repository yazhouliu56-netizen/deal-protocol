<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:project-status-sync -->
# Project Status Sync

The single source of truth for project status is `docs/PROJECT_STATUS.md`.

- Before starting work: read it first (it replaces a full re-audit).
- 日常 commit 零触碰本文件（独立 docs-sync 提交已被 commit-msg 门禁拦截）。仅发版 / Tag / 阶段收官时刷新 `LAST_SYNC`（date + HEAD + summary），与收官 commit 同提交。
- Deleting it or letting it drift is a defect, not a minor issue.
<!-- END:project-status-sync -->

<!-- BEGIN:design-constitution -->
# Design Constitution (最高指导思想)

The single source of truth is `docs/DESIGN_CONSTITUTION.md`.

- Before designing or reviewing any feature: read it first.
- Every new ADR / feature design MUST contain the two mandatory fields from §4: 「六圈定位声明」 and 「宪法条文对照」.
- Conflicts with a constitution article: NEVER decide silently — file a 「⚠️ 宪法冲突上报」 (§3) and let the USER rule. Feature cannot merge without the ruling.
- Structural refactors must converge one legacy violation per change and annotate 「宪法收敛：条文 #n」.
- **宪法收敛门禁（必执行）**：任何结构性改动（文件 rename/抽层/契约修订）提交前，先在该 commit 的说明里写「宪法收敛：条文 #n」并到 docs/CONVERGENCE-LOG.md 登记该 commit，再运行 npm run check:convergence（或 node scripts/convergence-check.mjs），exit 0 才能 commit。门禁检测 git rename，未登记即拦截。
<!-- END:design-constitution -->

## 命令速查（先看这张表）

> 包管理器：npm（`package-lock.json`）；Node >= 22（CI 用 Node 22）。所有命令在项目根目录执行。
> Windows 下不要用 `npx tsc` / `npx eslint`（项目脚本已注明 Win32 npx shim 损坏），用下表的 npm script 或 `node node_modules/...` 直调。

| 场景 | 命令 | 说明 |
| --- | --- | --- |
| 首次安装 / CI | `npm ci` | 严格按 lockfile 安装 |
| 依赖变更 | `npm install` | 同步 `package-lock.json`；`check` 会拦截未同步 |
| 日常自检（默认） | `npm run check` | tsc + lint:changed + wild-tables + frozen-ledgers + `npm test`；约 70s |
| 提交前快速 | `npm run check:quick` | tsc + lint:changed + wild-tables + frozen-ledgers；约 25s |
| 推送前预演 | `npm run check:full` | 按 Tier 追加 `build` / `verify:scoped` |
| 全量类型检查 | `node node_modules/typescript/bin/tsc --noEmit` | 与 CI `npx tsc --noEmit` 等价；Windows 安全写法 |
| 全量 lint | `npm run lint` | 与 CI lint 一致；日常 `check` 只 lint 变更文件 |
| 全量单测 | `npm test` | vitest + node:test 双跑道 |
| 单个 vitest | `npm run test:units -- path/to/file.test.ts` | 定向调试用 |
| 只跑 node:test 跑道 | `npm run test:oto:units` | `src/base` / `src/adapters` / `src/ammo` |
| 生产构建 | `npm run build` | `next build --webpack`；T1 必跑 |
| scoped E2E | `npm run verify:scoped -- --files=<f1,f2>` | 无映射时自动 smoke；也可 `--only=e2e-match.mjs` / `--smoke` / `--list` |
| 全量 E2E / 发版 | `npm run test:verify` | 即 `verify-prod`：build → restart prod → 全量 e2e；较重 |
| 收敛门禁 | `npm run check:convergence` | 结构性改动（rename / 契约修订）必跑 |
| 第一性原理门禁 | `npm run check:first-principle` | CI 必跑；硬编码提示词归零 + Base 纯核 0 Store 引用 |
| 环境诊断 | `npm run doctor:env` | 本地环境异常时先跑 |

**CI 等价（想完全对齐 CI 时按顺序跑）：**

```bash
# typecheck-and-build（CI 在 Ubuntu 用 npx；本地 Windows 用 node 直调）
node node_modules/typescript/bin/tsc --noEmit
npm run build

# unit-tests-and-lint
npm test
npm run lint
npm run check:first-principle

# e2e-verify（push / 周检，较重）
npm run test:verify
```

**注意：**
- `npm run check` 只 lint 变更文件，不等于 `npm run lint`；要全量 lint 用后者。
- `npm run check` 不跑 build；T1 及以上要单独跑 `npm run build`，或直接用 `npm run check:full`。
- `verify:scoped` 必须带 `--files` / `--only` / `--smoke` / `--list` 之一，裸跑会报错。
- `npm run test:verify` 会 build 并重启 :3000 生产服务；已有服务时用 `npm run test:verify -- --dev-server`。
- npm 传参统一用 `--`，例如 `npm run verify:scoped -- --files=src/foo.ts`。

## Verification Gate（物理实证锚定 · 2026-08-25 裁决版）

> 质量唯一权威信号 = 确定性管线 + 物理实证。LLM 互审与被审者共享训练先验，盲区共轭，不充当正确性守门员。

**完成定义（DoD · 分级门禁）——按 `detect-tier` 定级执行，统一入口 `npm run check`：**
- T-Doc（纯文档/md）：门禁跳过，直接合入（仍需如实说明未验证范围）。
- T0（纯逻辑 base/ammo/adapters/test）：`npm run check` 全绿（tsc + lint:changed + wild-tables + frozen-ledgers + npm test），呈报通过数。
- T1（UI/视图/根配置）：`npm run check` 全绿 + `npm run build` exit 0。
- T2（关键链路行为）：T1 + `npm run verify:scoped -- --files=<changed>` 对应链路 PASS（映射无命中→smoke 退化）；新缺陷模式必须转化为新考卷/断言（缺陷→考卷复利条款）。
- T3（重命名/契约修订）：T2 + `npm run check:convergence` exit 0 + CONVERGENCE-LOG 登记（commit 说明写「宪法收敛：条文 #n」）。
- Release（发版/Tag）：`node node_modules/typescript/bin/tsc --noEmit` + 全量 `npm run test:verify`（= verify-prod，套件数以 e2e-map 为准）+ `npm run lint` + `npm run check:first-principle`。
- 档位：`npm run check:quick`（tsc + lint:changed + wild-tables + frozen-ledgers，供 pre-commit）；`npm run check:full`（按 Tier 跑满，本地预演 pre-push）。
- test-only 改动恒 T0；重命名改动恒 ≥T1（真 rename 恒 T3），不豁免。

**LLM 审查降级为可选工具：**
- 仅当 ≥3 文件的结构性重构时，可手动触发一次外部 review（单次、非采样竞赛），只问「有无更简单且不破坏契约的结构」
- critique 仅供参考；采纳与否必须在汇报中注明理由并核仓对照——bestCode/critique 含幻觉契约时以磁盘代码为准
- verify_and_optimize 不再是强制步骤，todowrite 无需包含它

- 豁免：仅 T-Doc（纯文档/注释/格式化）跳过门禁；其余一律按 Tier 执行。
<!-- open-mem-context -->
## Project Activity (auto-generated by open-mem)

### src\app\api\demands/
| ID | Type | Title | Date |
|----|------|-------|------|
| 21be0a72-16c5-44ae-aed4-d81a37483f9e | ✅ change | Phase B: Empty States, 骨架屏, Fallback 降级 & revalidatePath 缓存刷新 | 2026-07-30 |

**Key concepts:** empty-state, skeleton, error-boundary, fallback, revalidatePath, glassmorphism, resilience

### src\app\api\orders\[id]/
| ID | Type | Title | Date |
|----|------|-------|------|
| 21be0a72-16c5-44ae-aed4-d81a37483f9e | ✅ change | Phase B: Empty States, 骨架屏, Fallback 降级 & revalidatePath 缓存刷新 | 2026-07-30 |

**Key concepts:** empty-state, skeleton, error-boundary, fallback, revalidatePath, glassmorphism, resilience

### src\app\api\payment\escrow/
| ID | Type | Title | Date |
|----|------|-------|------|
| 21be0a72-16c5-44ae-aed4-d81a37483f9e | ✅ change | Phase B: Empty States, 骨架屏, Fallback 降级 & revalidatePath 缓存刷新 | 2026-07-30 |

**Key concepts:** empty-state, skeleton, error-boundary, fallback, revalidatePath, glassmorphism, resilience

### src\app\api\payment\release/
| ID | Type | Title | Date |
|----|------|-------|------|
| 21be0a72-16c5-44ae-aed4-d81a37483f9e | ✅ change | Phase B: Empty States, 骨架屏, Fallback 降级 & revalidatePath 缓存刷新 | 2026-07-30 |

**Key concepts:** empty-state, skeleton, error-boundary, fallback, revalidatePath, glassmorphism, resilience

### src\app\demands/
| ID | Type | Title | Date |
|----|------|-------|------|
| 21be0a72-16c5-44ae-aed4-d81a37483f9e | ✅ change | Phase B: Empty States, 骨架屏, Fallback 降级 & revalidatePath 缓存刷新 | 2026-07-30 |

**Key concepts:** empty-state, skeleton, error-boundary, fallback, revalidatePath, glassmorphism, resilience

### src\components\profile/
| ID | Type | Title | Date |
|----|------|-------|------|
| 21be0a72-16c5-44ae-aed4-d81a37483f9e | ✅ change | Phase B: Empty States, 骨架屏, Fallback 降级 & revalidatePath 缓存刷新 | 2026-07-30 |

**Key concepts:** empty-state, skeleton, error-boundary, fallback, revalidatePath, glassmorphism, resilience

### src\components\ui/
| ID | Type | Title | Date |
|----|------|-------|------|
| 21be0a72-16c5-44ae-aed4-d81a37483f9e | ✅ change | Phase B: Empty States, 骨架屏, Fallback 降级 & revalidatePath 缓存刷新 | 2026-07-30 |

**Key concepts:** empty-state, skeleton, error-boundary, fallback, revalidatePath, glassmorphism, resilience

### src\lib/
| ID | Type | Title | Date |
|----|------|-------|------|
| 18fcda0e-28cb-40c1-8f58-2cc102007533 | ✅ change | Phase A: 资金托管RLS隔离与并发原子锁治理 | 2026-07-30 |

**Key concepts:** rls, race-condition-lock, atomic-update, idempotency, milestone-escrow, sla-enforcer, wallet-logs, evidence-chain

### src\types/
| ID | Type | Title | Date |
|----|------|-------|------|
| 18fcda0e-28cb-40c1-8f58-2cc102007533 | ✅ change | Phase A: 资金托管RLS隔离与并发原子锁治理 | 2026-07-30 |

**Key concepts:** rls, race-condition-lock, atomic-update, idempotency, milestone-escrow, sla-enforcer, wallet-logs, evidence-chain

### supabase\migrations/
| ID | Type | Title | Date |
|----|------|-------|------|
| 18fcda0e-28cb-40c1-8f58-2cc102007533 | ✅ change | Phase A: 资金托管RLS隔离与并发原子锁治理 | 2026-07-30 |

**Key concepts:** rls, race-condition-lock, atomic-update, idempotency, milestone-escrow, sla-enforcer, wallet-logs, evidence-chain

💡 *Use `mem-find` to search full details. Use `mem-create` to save important decisions.*
<!-- /open-mem-context -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
