---
doc_type: work-packages
status: active
id_prefix: WP
id_high_water: 88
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
| WP-085 | 共享包云同步协议模型与校验 | 在 `@savedata-sync/shared` 中定义云协议版本、REST DTO、错误码、云地址与配置守卫、云配置迁移链，并补充对应单元测试 | 无 | not-started |
| WP-086 | 自托管云同步服务端与 Docker 部署 | 实现 `apps/cloud-server` 的 Bearer Token 认证、预留多用户目录的存储与写锁、快照、事务式按文件上传下载、乐观锁、云端备份轮换与回滚、自动化测试及 Docker 部署配置 | WP-085 | not-started |
| WP-087 | 桌面端云同步后端与安全桥 | 实现 `cloud-servers.json` / `cloud-secrets.json` 恢复与存储、HTTPS 云客户端、云同步引擎（复用 `TargetOperation` 与 `DesktopSyncWriter`）、IPC 通道与自动化测试 | WP-085、WP-086 | not-started |
| WP-088 | 桌面端云同步界面与联调验收 | 实现桌面端云服务器管理、游戏云关联与导入、云同步预览/传输详情、云端备份管理界面，完成全仓 `pnpm check` 与 Docker 双桌面端联调验收 | WP-087 | not-started |

## 2. 项目补充规则

- 没有真机证据的项保持未完成。
- 不授权并行 Agent。
