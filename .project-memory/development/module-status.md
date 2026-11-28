---
doc_type: module-status
status: active
updated: 2026-11-28
tags: [模块状态, 开发进度]
---

# 模块状态

## 目录

- [1. 当前模块](#1-当前模块)
- [2. 状态说明](#2-状态说明)

只记录还没做完、或做完但还有遗留事项的模块。做完且没有遗留的模块删除对应行，模块在哪看[代码地图](code-map.md)，历史由 Git 保存。验收结论和支持范围见[验收标准](../testing/acceptance.md)，验证缺口见[测试覆盖缺口](../testing/coverage-gaps.md)，后续顺序见[路线图](../project/roadmap.md)。

## 1. 当前模块

| 模块 | 状态 | 负责人 | 相关文件 | 边界与风险 | 下一步 |
| --- | --- | --- | --- | --- | --- |
| 云同步服务端 | active | 维护者 | `apps/cloud-server/` | 独立于局域网直连，扩展 [ADR-0010](../decisions/ADR-0010-official-server-accounts-and-usage.md) 多用户账号、SMTPS 发信与下载出网流量统计；Docker 容器构建尚未实测 | 实现 `account` 模式账号与流量账本及证书生成脚本 |
| 桌面端云同步 | active | 维护者 | `apps/desktop/src/backend/cloud-*.ts`、`apps/desktop/src/bridge/cloud-bridge.ts`、`apps/desktop/src/renderer/src/features/cloud/` | 支持自托管与官方服务器入口；Windows / Linux 共用源码，尚待接入官方服务器、内置公钥与流量显示 | 对接 `account` 模式登录注册与下载流量展示 |
| Android 端云同步与游戏库 | active | 维护者 | `apps/mobile/` | 目前仅含局域网同步；按 [ADR-0008](../decisions/ADR-0008-cloud-sync-server.md) 与 [ADR-0010](../decisions/ADR-0010-official-server-accounts-and-usage.md) 补齐云同步、官方服务器与游戏唯一性排序 | 实现 Java 云客户端插件与移动端页面 |
| Switch 大气层客户端 | done | 维护者 | `apps/switch/`、`.github/workflows/switch-build.yml` | 原生 C++17 `.nro` 客户端对接 `apps/cloud-server` REST v1；待同步支持官方服务器入口与流量展示后并在真机验收 | 跟进官方账号登录与流量展示并在容器/真机验收 |

## 2. 状态说明

| 状态 | 含义 |
| --- | --- |
| not-started | 尚未开始 |
| active | 正在开发 |
| blocked | 被阻塞 |
| done | 已完成，仍有遗留事项 |
