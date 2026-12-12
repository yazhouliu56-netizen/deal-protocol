# 模块说明（src/modules）

仓库现存模块目录（以磁盘为准）：

- `m03-category-config/`：类目配置加载（服务端读 category_configs，经 category-loader）。
- `m05-geo-index/`：地理索引。
- `m06-matching-routing/`：匹配路由（matcher，被服务端引用）。
- `m07-credit/`：信用引擎（被 lib 侧引用）。
- `m08-bandit/`：Bandit 排序统计（bandit_stats 表，服务端读写）。
- `m10-sos/`：SOS 相关纯逻辑。
- `m11-evidence-log/`：证据链日志。
- `m14-team-formation/`：组队后端模块。

说明：

- 本目录与 `src/base/`（纯核）+ `src/ammo/`（弹药）+ `src/adapters/` 并行存在；新功能默认进 base/ammo/lib 现役路径，此处仅承载仍有服务端引用的存量模块，逐模块收编状态见 `docs/DEBT_CLEANUP_REGISTER.md`。
- GenUI 渲染器 `src/lib/genui-renderer.tsx` 已于 12 批删除（零生产引用）；声明式微件现役实现为 `src/components/workspace/GuidedWidget.tsx`（白名单渲染）。
- 本文件不再维护编号范围叙事（旧版 m01–m15 目录大多已不存在）。
