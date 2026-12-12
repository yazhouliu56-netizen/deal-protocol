# 真人级 Playwright 验收网（8B）跑法

> 目的：杜绝「单测全绿、真人在浏览器一上手就踩坑」。两条确定性全链路考卷 + 全站 DOM 常识守卫，进日常门禁。

## 前置

```powershell
npm run dev          # :3000 服务在跑（脚本也会复用现有服务）
npx supabase start   # 本地库在跑（未跑时按平时方式启动）
```

脚本用系统 Chrome 稳定版（`scripts/lib/e2e-channel.mjs` 的默认启动选项），真实点击、真实双账号、真实落库；AI 对话舱一条线用 `page.route` mock 确定性响应（防大模型波动），其余全链路走真实接口。

## 跑法

```powershell
npm run test:e2e:user                                   # 舱内考卷 + 双角色全链（约 5-8 分钟）
npm run verify:scoped -- --only=e2e-user-cabin.mjs     # 单跑对话舱线
npm run verify:scoped -- --only=e2e-user-journey.mjs   # 单跑双角色闭环
npm run verify:scoped -- --files=src/components/workspace/AiDemandCabin.tsx   # 按改动文件自动映射
```

## 覆盖什么

- `scripts/e2e-user-cabin.mjs`（对话舱确定性线）：示例胶囊 → chips/toggle/text 真控件渲染 → 连点「其他」「5kg以内」乐观确认不丢失 → 追问绝不连播重复 → text 题真聚焦打字回车 → 草案卡手改时间/地点/预算不被 AI 覆盖 → 切视角+刷新暂存保留 → 发布门禁缺项清单 → 真实发单落库。
- `scripts/e2e-user-journey.mjs`（双角色闭环线）：A 发单（多期+整单）→ B 大厅见地点/单一预算/筛选搜索/无脏单 → 接单落地页无付款动词 → 修改约定（保持原约还原并锁定）→ 担保付款 → 单轨履约（凭证不足就地红字 → 传图交验）→ AI 初检 → 逐期放款 → 整单合成行放款（C2）→ 双评信用变化 → 个人中心手机号只读不覆写 / 技能自述不回填标签串。
- `scripts/lib/dom-guard.mjs`（常识守卫，逐页执行）：假输入框封杀（提示文案卡内必须有真控件）、禁用按钮必有邻近原因、黑话封杀（`CERT_REQUIRED`/`housekeeping-v1`/阶段5/演示入口/规则兜底等不上屏）、0 console.error / 0 pageerror / 0 Hydration、375px 无横向溢出。

## 清理与可选真实冒烟

- 两脚本都在 `finally` 清理本次创建的需求/合同/通知并还原测试账号档案，跑完本地库零残留（日志尾行 `CLEANUP left=0`）。
- 真实大模型冒烟为非阻断可选项：`$env:E2E_REAL_LLM=1` 后单独追加一段，仅记录不断言，不混入确定性门禁。
