---
doc_type: index
status: active
updated: 2026-11-29
tags: [索引]
---

# 项目记忆索引

## 目录

- [当前工作](#当前工作)
- [按任务查找](#按任务查找)
- [文档目录](#文档目录)

## 当前工作

| 工作 | 状态 | 相关记忆文档 | 相关代码或配置 | 已完成 | 下一步 |
| --- | --- | --- | --- | --- | --- |
| GitHub Actions 检查与发布故障修复 | in-review | `development/work-packages.md`、`standards/testing.md` | `.github/workflows/`、`apps/mobile/android/app/src/` | 已修复 Switch 无效 Action SHA、macOS Rust 目标参数及 Android 10 条 Checkstyle 违规；同版 Checkstyle 14.3.0、TypeScript、ESLint、修改文件格式与文本检查通过；Linux 发布任务通过 | 待 CI 复验；Android 正式发布仍需四项签名 Secrets，完整 Gradle 与 APK 验证依赖 Android SDK |
| 云端存档跨平台转换与 SaveBridge 集成 | in-review | `architecture/cloud-sync.md`、`architecture/switch.md`、`development/work-packages.md` | `apps/shared/src/cloud/`、`apps/cloud-server/`、`apps/desktop/`、`apps/switch/` | 已完成各端实现并部署到自托管服务器，实测通过 HTTPS 健康检查、SaveBridge 在线拉取更新与原有游戏保留验证 | 待维护者实测双平台上传下载并确认验收 |
| Android 端云同步与游戏库更新 | in-review | `architecture/android.md`、`architecture/cloud-sync.md`、`development/work-packages.md` | `apps/mobile/android/`、`apps/mobile/src/` | 已实现游戏名称规范化判重与目录修改时间排序、Java 原生 `CloudSync` 插件（`CloudStore` / `CloudHttpClient` / `CloudSyncRuntime`）、移动端云同步桥接与主页面/抽屉界面，通过 TypeScript 检查、ESLint、Prettier、移动端 Vite 构建及纯 JDK 编译自检 | 待 CI 完成 Android Checkstyle、Gradle 单元测试与 APK 构建，并在 Android 真机实测验收 |

## 按任务查找

| 任务 | 先读 |
| --- | --- |
| 目标、术语、路线图 | `project/` |
| 需求、范围、约束、开放问题 | `requirements/` |
| 架构、接口、数据流、决定 | `architecture/`、`decisions/` |
| 改某一端的平台代码 | `architecture/desktop.md`、`architecture/android.md`、`architecture/shared-package.md` |
| 实现、代码位置、已知问题、风险 | `development/` |
| 写或改代码 | `standards/coding.md`，以及 `development/code-map.md` 里相关路径的约定 |
| 改界面 | `development/ui-conventions.md` |
| 测试、验收 | `standards/testing.md`、`testing/` |
| 写文档 | `standards/writing.md`、`project/glossary.md` |
| 提交、发布、版本号和兼容性 | `standards/commit.md`、`decisions/ADR-0006-stable-release-compatibility.md` |
| 云同步架构与接口 | `architecture/cloud-sync.md`、`decisions/ADR-0008-cloud-sync-server.md` |

## 文档目录

| 文档 | 标题 | 状态 | 标签 |
| --- | --- | --- | --- |
| `architecture/android.md` | Android 平台层 | active | Android, 移动端, SAF, 原生插件 |
| `architecture/api-contracts.md` | 接口约定 | active | API, 接口约定 |
| `architecture/cloud-sync.md` | 云同步服务端与接口约定 | active | 云同步, 服务端, REST, 备份 |
| `architecture/dependencies.md` | 架构依赖 | draft | 依赖 |
| `architecture/desktop.md` | 桌面端平台层 | active | Windows, macOS, Linux, 桌面端, Tauri, sidecar, 存储目录 |
| `architecture/overview.md` | 架构总览 | active | 架构总览 |
| `architecture/poster.md` | 游戏封面 | active | 封面, 外网接口 |
| `architecture/shared-package.md` | 共享包 | active | 共享包, 数据模型, 守卫 |
| `architecture/switch.md` | Switch 大气层客户端架构 | active | Switch, 大气层, libnx, 云同步 |
| `architecture/sync-copy.md` | 复制、备份与恢复约定 | active | 复制, 备份, 恢复 |
| `architecture/transfer-protocol.md` | 设备接口与归档格式 | active | 设备接口, tar.gz, HTTP |
| `decisions/ADR-0002-ui-library-and-shared-rendering.md` | ADR-0002 两端使用 antd 系列组件库，与交互差异无关的渲染双端共用 | accepted | 决策, 界面, 组件库, 共用组件 |
| `decisions/ADR-0003-android-direct-file-access.md` | ADR-0003 Android 所有文件访问权限与统一的文件访问接口 | accepted | 决策, Android, 文件访问, SAF, 所有文件访问权限 |
| `decisions/ADR-0004-symmetric-listener-dialer-roles.md` | ADR-0004 按监听方和拨号方划分连接与传输职责 | accepted | 决策, 连接, 传输, 监听方, 拨号方, Android, Windows |
| `decisions/ADR-0005-tauri-sidecar-and-storage-layout.md` | ADR-0005 桌面端采用 Tauri 宿主和 Node sidecar，存储目录按配置、数据、备份库、缓存分开 | accepted | 决策, 桌面端, Tauri, sidecar, 存储目录, 便携模式, 备份库 |
| `decisions/ADR-0006-stable-release-compatibility.md` | ADR-0006 1.0 起保持落盘格式和备份兼容，协议要求两端同版 | accepted | 决策, 正式版, 兼容性, 版本号, 迁移 |
| `decisions/ADR-0007-linux-desktop.md` | ADR-0007 桌面端支持 Linux：分发形式、平台标识、迁移链和符号链接 | accepted | 决策, Linux, 桌面端, 分发, 平台标识, 迁移, 符号链接 |
| `decisions/ADR-0008-cloud-sync-server.md` | ADR-0008 自托管云服务器存档同步架构与分阶段交付 | accepted | 决策, 云同步, 服务端, 协议, 安全 |
| `decisions/ADR-0009-switch-atmosphere-client.md` | ADR-0009 Switch 大气层原生云同步客户端架构与构建方式 | accepted | 决策, Switch, 大气层, 云同步, C++ |
| `decisions/ADR-0010-macos-desktop.md` | ADR-0010 桌面端支持 macOS：分发形式、存储目录、平台标识与生命周期 | accepted | 决策, macOS, 桌面端, 分发, 平台标识, 存储目录 |
| `development/code-map.md` | 代码地图 | active | 代码地图 |
| `development/implementation-notes.md` | 实现细节 | active | 实现细节 |
| `development/implemented-features.md` | 已实现功能 | active | 功能清单, 开发进度, 云同步 |
| `development/known-issues.md` | 已知问题 | active | 已知问题 |
| `development/module-status.md` | 模块状态 | active | 模块状态, 开发进度 |
| `development/risks.md` | 风险登记表 | active | 风险 |
| `development/ui-conventions.md` | 界面约定 | active | 界面, 设计变量, 组件 |
| `development/work-packages.md` | 工作包登记 | active | 工作包 |
| `project/charter.md` | 项目章程 | active | 项目目标, 成功标准 |
| `project/glossary.md` | 项目术语表 | draft | 术语 |
| `project/roadmap.md` | 项目路线图 | active | 路线图, 里程碑 |
| `requirements/change-requests.md` | 变更请求 | active | 变更请求 |
| `requirements/constraints.md` | 项目约束 | active | 约束 |
| `requirements/open-questions.md` | 开放问题 | active | 开放问题 |
| `requirements/product.md` | 产品需求 | active | 产品需求 |
| `requirements/scope.md` | 项目范围 | active | 范围 |
| `standards/coding.md` | 编码约定 | active | 编码规范 |
| `standards/commit.md` | 提交约定 | active | 提交规范 |
| `standards/testing.md` | 测试约定 | active | 测试规范 |
| `standards/writing.md` | 写作约定 | active | 写作规范 |
| `testing/acceptance.md` | 验收标准 | active | 验收标准 |
| `testing/coverage-gaps.md` | 测试覆盖缺口 | active | 测试缺口 |
| `testing/regression-notes.md` | 当前回归状态 | active | 回归测试, 当前状态 |
| `testing/test-cases.md` | 测试用例 | active | 测试用例 |
