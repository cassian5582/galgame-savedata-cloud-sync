---
doc_type: work-packages
status: active
id_prefix: WP
id_high_water: 93
updated: 2026-11-28
tags: [工作包]
---

# 工作包登记

## 目录

- [1. 当前工作包](#1-当前工作包)
- [2. 项目补充规则](#2-项目补充规则)

## 1. 当前工作包

通用拆分与闭环规则见 `project-memory` 技能“工作包”。已完成的工作包结论吸收到架构、实现细节和测试文档后删除，历史由 Git 保存，编号不复用。

| ID | 工作包 | 内容与完成标准 | 依赖 | 状态 |
| --- | --- | --- | --- | --- |
| WP-093 | Switch CI 自动编译与部署文档 | 新增 `.github/workflows/switch-build.yml`（`devkitpro/devkita64` 构建 `.nro`），补充 SD 卡部署与 Forwarder `.nsp` 使用说明，同步项目记忆 | `ADR-0009` | planned |

## 2. 项目补充规则

- 没有真机证据的项保持未完成。
- 不授权并行 Agent。
