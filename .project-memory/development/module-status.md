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
| 云同步服务端 | done | 维护者 | `apps/cloud-server/` | 独立于局域网直连，见 [ADR-0008](../decisions/ADR-0008-cloud-sync-server.md) 与 [云同步服务端与接口约定](../architecture/cloud-sync.md)；Docker 容器构建尚未在装有 Docker 的环境实测 | 待与桌面端联调时补充容器实测 |
| 桌面端云同步 | done | 维护者 | `apps/desktop/src/backend/cloud-*.ts`、`apps/desktop/src/bridge/cloud-bridge.ts`、`apps/desktop/src/renderer/src/features/cloud/` | 独立存储云配置与凭据，不修改局域网协议和 `LibraryConfig`；后端与界面已实现并通过全仓编译、lint 与双机回环集成测试，Windows/Linux Tauri 图形界面尚未人工启动联调 | 待在装有 Docker 与桌面图形环境的机器上补充实际界面联调验收 |
| Switch 大气层客户端 | done | 维护者 | `apps/switch/`、`.github/workflows/switch-build.yml` | 原生 C++17 `.nro` 客户端对接 `apps/cloud-server` REST v1；核心逻辑、平台安全边界与状态控制器通过宿主机单测；`devkitpro/devkita64` 容器编译 `.nro` 与 Horizon OS 真机功能尚未实际运行 | 待运行 CI 首次生成 `.nro` 并在大气层真机验收 |

## 2. 状态说明

| 状态 | 含义 |
| --- | --- |
| not-started | 尚未开始 |
| active | 正在开发 |
| blocked | 被阻塞 |
| done | 已完成，仍有遗留事项 |
