---
name: ui-constitution
description: 当修改前端页面布局、组件、交互流程或 UI 文案时加载
---

# UI 宪法施工守则

- 施工前先读 `docs/DESIGN_CONSTITUTION.md`，严守设计宪法与项目状态真源 `docs/PROJECT_STATUS.md`。
- 克制信息密度：界面只呈现当前情境所需信息，避免堆叠无关卡片与重复入口。
- 严禁 UI 文案出现象形 Emoji 或禁用敏感词；图标统一走项目既有矢量图标体系，状态文案用纯净中文。
- 保持新文件 <= 800 行；结构性改动须按宪法收敛门禁登记后才可提交。
- 严守 `src/base/**` 三层隔离红线：纯核禁 import React/Next/UI 与 DB，IO 一律经 `src/adapters/` 注入。
