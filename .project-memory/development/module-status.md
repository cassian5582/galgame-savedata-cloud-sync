---
doc_type: module-status
status: active
updated: 2026-11-29
tags: [模块状态, 开发进度]
---

# 模块状态

## 目录

- [1. 当前模块](#1-当前模块)
- [2. 状态说明](#2-状态说明)

只记录还没做完、或做完但还有遗留事项的模块。模块在哪看[代码地图](code-map.md)，验收结论和支持范围见[验收标准](../testing/acceptance.md)，验证缺口见[测试覆盖缺口](../testing/coverage-gaps.md)。

## 1. 当前模块

| 模块 | 状态 | 负责人 | 相关文件 | 边界与风险 | 下一步 |
| --- | --- | --- | --- | --- | --- |
| 云同步服务端 | done | 维护者 | `apps/cloud-server/` | 支持自托管静态 `token` 认证、游戏存档、备份、封面和事务上传；Docker 容器构建与公网反向代理联调需在部署环境复验 | 部署后复验健康检查和 Token 访问 |
| 桌面端云同步 | done | 维护者 | `apps/desktop/src/backend/cloud-*.ts`、`apps/desktop/src/bridge/cloud-bridge.ts`、`apps/desktop/src/renderer/src/features/cloud/` | 支持自托管服务器管理、Token 保存、云端游戏与双向同步、备份和恢复；Windows/Linux 图形界面仍需实际启动验收 | 在目标桌面环境补充界面联调验收 |
| Android 端云同步与游戏库 | active | 维护者 | `apps/mobile/` | 游戏添加、导入、重命名和保存统一按规范化名称判重，游戏页按目录最新文件修改时间排序；云同步和真实 Android 验收尚未完成 | 实现 Java 云客户端插件、Token 云同步页面，并在真机验收 |
| Switch 大气层客户端 | done | 维护者 | `apps/switch/`、`.github/workflows/switch-build.yml` | 原生 C++17 `.nro` 客户端对接 REST v1；真机读取存档和 HTTPS 连接尚未运行验证 | 在大气层真机验收 |

## 2. 状态说明

| 状态 | 含义 |
| --- | --- |
| not-started | 尚未开始 |
| active | 正在开发 |
| blocked | 被阻塞 |
| done | 已完成，仍有遗留事项 |