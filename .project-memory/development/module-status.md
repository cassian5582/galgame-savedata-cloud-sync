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
| 桌面端云同步与 macOS 支持 | done | 维护者 | `apps/desktop/src/backend/`、`apps/desktop/src-tauri/`、`apps/desktop/scripts/`、`apps/desktop/src/renderer/src/features/cloud/` | 支持 Windows、Linux、macOS（`arm64` / `x64`）、自托管云同步与 SaveBridge 转换选择；Windows/Linux/macOS 图形界面交互及 `x64` CI 打包仍需实机/CI 验收 | 在目标桌面环境与 CI 补充界面交互和 `x64` 打包验收 |
| Android 端云同步与游戏库 | done | 维护者 | `apps/mobile/` | 支持游戏规范化判重与目录修改时间排序、`CloudSync` 原生云客户端、SaveBridge 转换器选择及移动端云同步/云备份界面；Android Checkstyle、Gradle 单元测试、APK 构建与真机实测仍待完成 | 在 CI 完成 Gradle Checkstyle/单元测试/APK 构建，并在真机验收 |
| Switch 大气层客户端 | done | 维护者 | `apps/switch/`、`.github/workflows/switch-build.yml` | 原生 C++17 `.nro` 客户端对接 REST v1；账号服务使用 `acc:u1`，扫描与备份按迭代深度构造相对路径；本地交叉构建、宿主平台与控制器测试通过，真机账号与游戏列表可读；主机时钟须满足 HTTPS 证书有效期 | 在 CI 复验构建，并在大气层真机单独验收真实写入、云端同步与恢复 |

## 2. 状态说明

| 状态 | 含义 |
| --- | --- |
| not-started | 尚未开始 |
| active | 正在开发 |
| blocked | 被阻塞 |
| done | 已完成，仍有遗留事项 |
