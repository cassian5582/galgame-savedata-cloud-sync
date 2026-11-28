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
| WP-090 | Switch 客户端骨架与纯 C++ 核心引擎 | 新建 `apps/switch/` 工程及核心层（配置与别名解析、名称判重、SHA-256、差异规划、REST 客户端与事务状态机），在宿主机完成 C++17 单测 | `ADR-0009` | planned |
| WP-091 | `libnx` 平台适配层 | 实现 Switch 账号与已安装游戏枚举、`fsdevMountSaveData` 扫描/写前 SD 卡备份/提交，以及 `libcurl + mbedTLS` HTTPS 客户端；提供适配边界测试 | `WP-090` | planned |
| WP-092 | Switch 原生手柄界面与交互主循环 | 实现 SDL2 原生手柄界面（连接配置检查、游戏与云端匹配列表、同步差异预览与双向同步、SD 卡与云端备份恢复）并完成全量构建 | `WP-091` | planned |
| WP-093 | Switch CI 自动编译与部署文档 | 新增 `.github/workflows/switch-build.yml`（`devkitpro/devkita64` 构建 `.nro`），补充 SD 卡部署与 Forwarder `.nsp` 使用说明，同步项目记忆 | `WP-092` | planned |

## 2. 项目补充规则

- 没有真机证据的项保持未完成。
- 不授权并行 Agent。
