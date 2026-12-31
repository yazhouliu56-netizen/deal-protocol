---
name: db-migration-safe
description: 当新增或修改 Supabase 表结构、RLS 策略或数据库 SQL 迁移文件时加载
---

# 数据库迁移安全守则

- 施工前先核对 `docs/DEBT_CLEANUP_REGISTER.md`，确认待办清单与登记状态无缺口。
- 确保新表开启 RLS（通过 wild-tables 门禁）；迁移只增不改既有语义。
- >=20261214 的新迁移必须登记台账，不得删行，迁移上云后将状态列改为已上云并保留登记行。
- 严禁运行 `supabase db push` 或 `db:migrate`；云端迁移只走 `.github/workflows/db-migration.yml` 或 SQL Editor 按文件名顺序手工执行。
