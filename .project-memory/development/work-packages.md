---
doc_type: work-packages
status: active
id_prefix: WP
id_high_water: 106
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
| WP-106 | Switch 交叉链接依赖解析 | `.nro` 构建已定位为错误 pkg-config 包装器导致 SDL2、字体与 curl 链接参数为空；改用 Switch 专用包装器并显式安装 `switch-pkg-config`，依赖元数据缺失时在编译前停止；临时 Makefile 夹具验证包装器选择、链接参数传递与缺失依赖提前失败，格式与文本检查通过；完整交叉链接待 CI 验证 | `ADR-0009` | in-review |
| WP-105 | GitHub Actions 检查与发布故障修复 | 已修正 Switch `pnpm/action-setup` 至官方 `v6.1.0` SHA、macOS Rust 双目标逗号参数；Android 云同步清除未使用导入并为不变局部变量添加 `final`，同版 Checkstyle 14.3.0 复现的 10 条违规全部消除，TypeScript、ESLint、修改文件格式与文本检查通过；待 CI 复验，Android 正式发布缺少 `ANDROID_KEYSTORE_BASE64`、`ANDROID_STORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`，完整 Gradle 与 APK 验证依赖 Android SDK | 无 | in-review |
| WP-097 | Android 端云同步与游戏库更新 | 游戏名称判重与目录修改时间排序、`CloudSync` 原生插件（`CloudStore` 令牌隔离、`CloudHttpClient` REST v1 与 SHA-256 校验、`CloudSyncRuntime` 事务上传及受保护写回、`AppDataRecovery` 与 `TransferService` 接入）、移动端 TS 桥接、云同步页面、同步/备份弹层及单元测试 `CloudSyncTest` 已实现；受本地缺少 Android SDK 与真机限制，待 CI 完成 Checkstyle、Gradle 单元测试、Lint 与 APK 构建并在真机实测验收 | `ADR-0008` | in-review |
| WP-100 | 云端存档跨平台转换与 SaveBridge 集成 | 共享契约、云服务端工具发现/更新/双向共存转换、桌面端工具配置与更新界面、Switch 端平台标识与只读状态展示已实现并推送至 `main`；自托管服务器已重建部署并实测通过 HTTPS 健康检查、`/api/v1/converters`、`/api/v1/converters/update` 及原有游戏保留，待维护者端到端双端实机验收 | `ADR-0008`, `ADR-0009` | in-review |
| WP-103 | Switch 端云同步与备份功能补齐 | 已补齐 Switch 多账号切换、SaveBridge 转换器选择与在线更新、云端游戏重命名/删除、上传前备份开关、云端备份清单检视/直接下载覆写 `save:/`/删除及手动 SD 卡备份/按 `localBackupKeepCount` 自动轮换/删除，已通过宿主机 `-Wall -Wextra -Werror` 4 组 C++17 测试、`cloud_live_e2e` 编译及文本检查；待 CI 完成 `.nro` 交叉编译与大气层真机实测验收 | `ADR-0008`, `ADR-0009` | in-review |

## 2. 项目补充规则

- 没有真机证据的项保持未完成。
- 不授权并行 Agent。
