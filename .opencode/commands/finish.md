---
description: 收官全门禁 + 状态刷新 + 台账核对
---

执行收官检查并逐项汇报（不要自动 commit，不要修改无关文件）：

1. `npm run check`（tsc + lint:changed + 全量单测）
2. `npm run build`
3. `npm run check:convergence -- --full`
4. `npm run check:first-principle`
5. `node scripts/sync-status-header.mjs` 刷新 `docs/PROJECT_STATUS.md` 自动头后，汇报自动头 HEAD 与当前 HEAD 是否一致
6. 核对台账：运行 `node scripts/check-migrations-registered.mjs`，并读 `docs/DEBT_CLEANUP_REGISTER.md` 云端待办节与 `docs/CONVERGENCE-LOG.md` 末尾 30 行，确认迁移登记与收敛登记无缺口

任一步 FAIL 立即停下，只报原始错误与定位（文件:行号）；先修根因、用最小切片复测，通过后再继续后续步骤。全绿后给出是否可提交的结论与建议提交信息草案，等我确认再提交。
