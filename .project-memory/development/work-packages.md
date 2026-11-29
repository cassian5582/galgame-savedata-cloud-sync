---
doc_type: work-packages
status: active
id_prefix: WP
id_high_water: 101
updated: 2026-11-29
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
| WP-097 | Android 端云同步与游戏库更新 | 游戏名称判重与目录修改时间排序已实现；Java 云客户端、Token 云同步页面和真机验证仍待完成 | `ADR-0008` | active |
| WP-100 | 云端存档跨平台转换与 SaveBridge 集成 | 共享契约、云服务端工具发现/更新/双向共存转换、桌面端工具配置与更新界面、Switch 端平台标识与只读状态展示已实现并推送至 `main`；自托管服务器已重建部署并实测通过 HTTPS 健康检查、`/api/v1/converters`、`/api/v1/converters/update` 及原有游戏保留，待维护者端到端双端实机验收 | `ADR-0008`, `ADR-0009` | in-review |
| WP-101 | macOS 桌面端完整支持与打包 | 已完成 `'macos'` 平台标识（`PROTOCOL_VERSION=6`、`LIBRARY_SCHEMA_VERSION=4`）、Android 版本同步、macOS 推荐地址与 POSIX 样本复用、Tauri 平级目录与 `.app` 便携判断、`ExitRequested`/`Reopen` 生命周期、`.icns` 图标、双架构打包脚本及 CI/Release 配置；通过类型检查、ESLint、Prettier、`cargo fmt`/`clippy` 与共享包/桌面端 71 项非回环测试，并完成本机 `arm64` `.app`/`.dmg` 真实构建、`.dmg` 挂载校验与 `portable_data` 便携模式启动验证；待完成 `x64` CI 构建及图形界面跨端交互验收 | `ADR-0005`, `ADR-0006`, `ADR-0007`, `ADR-0010` | in-review |

## 2. 项目补充规则

- 没有真机证据的项保持未完成。
- 不授权并行 Agent。
