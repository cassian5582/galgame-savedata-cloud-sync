---
doc_type: development
status: active
updated: 2026-11-29
tags: [功能清单, 开发进度, 云同步]
---

# 已实现功能

本文记录当前代码中已经实现的主要功能、验证范围和仍待完成的部分。正式服务器和真机验收状态单独列出。

## 目录

- [1. 局域网同步基础](#1-局域网同步基础)
- [2. 云同步服务端](#2-云同步服务端)
- [3. 桌面端云同步](#3-桌面端云同步)
- [4. Android 端](#4-android-端)
- [5. Switch 端](#5-switch-端)
- [6. 验证结果](#6-验证结果)
- [7. 仍待完成](#7-仍待完成)
- [8. 自托管服务器状态](#8-自托管服务器状态)

## 1. 局域网同步基础

- Windows、Linux 和 Android 设备通过局域网 HTTP、WebSocket 控制通道和目录表连接。
- 支持设备自动发现、二维码连接、手动输入地址、连接断线重连和设备管理。
- 电脑和移动端都可以担任监听方或拨号方。
- 支持当前层目录浏览、双向差异比较、传输计划、文件新增、覆盖、删除和结果查询。
- 归档采用受限 USTAR/gzip 格式，传输过程中校验大小、修改时间、长度和 SHA-256。
- 支持写入前备份、手动备份、备份恢复、备份轮换、残留清理和恢复前保护备份。
- `.nomedia`、临时候选文件、符号链接和特殊文件按同步规则处理。
- 游戏库支持游戏目录、设备关联、游戏封面、封面搜索和从对端导入游戏。
- 支持 Android SAF 目录授权、直接文件访问、前台传输服务、后台任务查询和系统主题适配。

## 2. 云同步服务端

服务端位于 `apps/cloud-server/`，提供 REST v1 接口、当前存档、云端备份、封面和事务式上传。

- 自托管服务器使用静态 Bearer Token 认证，所有数据固定存放在 `users/default/`。
- 支持云端游戏增删改、事务上传、乐观锁版本校验、云端备份轮换和云端回滚。
- 支持接入 SaveBridge 转换仓库：自动发现工具子目录（`app.py` / 可选 `converter.json`），提供 `/api/v1/converters` 与 `/api/v1/converters/update` 在线拉取更新接口；启用转换的游戏按 `X-Cloud-Platform` 隔离存储 Windows 与 Switch 存档，上传/回滚时自动转换共存（保留源平台存档与原有 Windows 系统/全局文件）。
- 服务端拒绝路径穿越、符号链接和特殊文件，并保留文件原始修改时间。
- Docker Compose、回环监听和 Nginx HTTPS 反向代理部署配置已提供（镜像含 `python3` 与 `git`）。

## 3. 桌面端云同步

桌面端支持 Windows、Linux 和 macOS（`arm64` / `x64`），共用 `apps/desktop/` 的后端、桥接和界面代码；macOS 端具备本机 IP 识别、平级存储目录、`.app` 便携模式与完整 `.dmg` 打包支持。

- 云服务器配置和访问令牌分开保存，渲染层只能读取不含令牌原文的服务器视图。
- 云同步支持本机上传到云端、云端下载到本机、差异预览、进度查询、取消和结果保留。
- 云端下载会先进入私有缓存并校验，再通过本机写入和备份管线落盘。
- 云端备份支持列表、清单、删除、下载恢复和直接回滚。
- 界面支持自托管服务器管理、游戏绑定、云端游戏导入、封面、备份操作、为单个游戏选择/关闭存档转换工具以及在线触发更新服务端转换工具库。
- 桌面端游戏库（Windows、Linux、macOS）支持为每个游戏配置或清除本机可执行文件（macOS 支持 `.app` 包），并在游戏卡片封面居中快捷按钮、游戏操作弹窗顶部和游戏设置页直接启动游戏。

## 4. Android 端

Android 端已实现游戏库更新与自托管云同步功能：

- 添加、导入、重命名和保存游戏时统一检查规范化后的重复名称，比较时忽略首尾空白与英文大小写。
- 游戏页按存档目录内最新文件修改时间排序；有目录且能读到修改时间的游戏优先，没有目录的游戏排在最后，再按名称排序（跳过 `.nomedia`，并受条目数、目录深度和扫描期限限制；目录失效时回退到名称规则）。
- 原生层通过 `CloudStore` 在应用内部目录分开保存 `cloud-servers.json` 与 `cloud-secrets.json`，`AppDataRecovery` 启动时一并校验配置；Capacitor 插件与 TS 桥接仅返回 `hasToken` 标志，不暴露令牌原文。
- `CloudHttpClient` 对接云端 REST v1 接口（固定请求头 `X-Cloud-Platform: windows`），流式上传与下载文件并校验 `x-cloud-sha256`；下载与云备份恢复经暂存后通过 `SyncWriter`、`DirectorySyncBackend` 与 `TargetOperation` 进程级写互斥写回本机目录，运行期间由 `TransferService` 前台通知保活。
- 移动端网页界面提供云同步主页面、服务器配置与明文 HTTP 风险提示、云同步差异预览/进度/取消抽屉、云端游戏导入与未绑定本地目录标记（`rootId === null`），以及 SaveBridge 转换器配置与云端备份恢复/回滚操作。

Android 端 Checkstyle、Gradle 单元测试、APK 构建与真实设备验收仍待完成。

## 5. Switch 端

Switch 大气层客户端已经具备：

- C++17 云同步核心、协议解析、名称匹配、别名解析和安全路径校验。
- `libcurl` HTTPS 传输、SHA-256 校验、云端游戏列表/重命名/删除、SaveBridge 转换器查看/在线更新/绑定开关、上传前备份开关、下载和全套备份操作（列表、文件清单、删除、云端回滚以及带写前保护的云端备份直接下载覆写本机）。
- Switch 多账号枚举与界面切换、`save:/` 存档挂载、手动 SD 卡备份、按 `localBackupKeepCount` 自动轮换、删除与写前 SD 卡保护备份、原子状态保存和写入提交。
- SDL2/SDL2_ttf 手柄界面（游戏列表、详情、转换器管理、备份列表与文件清单详情）、日志和同步状态显示。
- devkitA64 构建配置、宿主机单元测试、共享跨语言夹具和云服务端回环联调。

Switch 支持自托管 Token 配置；真实大气层设备验收仍待完成。

## 6. 验证结果

截至 2026-11-29，5 份 TypeScript 配置类型检查、ESLint、Prettier、依赖说明与文本检查、`cargo fmt --check`、`cargo clippy`、云服务端 / 桌面端 / 移动端 Vite 构建、macOS `arm64` `.app`/`.dmg` 打包及便携模式启动、Android 纯 JDK 云存储与云端 HTTP 客户端编译自检，以及共享包 41 项测试、云服务端转换器与存储集成测试、桌面端 73 项非回环合并测试（含 `game-launcher.test.mjs`）、Switch 宿主机 4 组 C++17 测试、`deploy.sh --dry-run` 均已通过；受本地检查环境限制，依赖本地监听端口的云服务端和桌面端 HTTP 联调测试未在本地执行，云服务端已在自托管服务器线上环境实测验证。

完整 `pnpm lint` 与 Android 构建在当前环境受缺少 Android SDK 限制未执行 Android Checkstyle、`CloudSyncPlugin` / `CloudSyncRuntime` 编译、Gradle 单元测试及 APK 构建，macOS `x64` 交叉打包也未在本地运行。

版本同步结果：

| 范围 | 结果 |
| --- | --- |
| 应用版本 | 桌面端界面、移动端界面和 Android 构建都读取 `scripts/app-version.mjs`；当前仓库没有 release tag，计算结果为 `0.0.0+unknown` |
| 局域网协议 | 共享包 `PROTOCOL_VERSION=6`，Android `TransferSchema.PROTOCOL_VERSION=6` |
| 云同步协议 | 共享包和服务端 `CLOUD_PROTOCOL_VERSION=1`，Switch `kCloudProtocolVersion=1`，Android `CloudHttpClient.PROTOCOL_VERSION=1` |
| 云端资源上限 | 共享包、服务端、Android 与 Switch 互通夹具中的文件数、单文件体积、事务总体积和 Token 长度一致 |

## 7. 仍待完成

- Android Checkstyle、Gradle 单元测试、APK 构建与真实设备云同步验收。
- Windows / Linux / macOS 图形界面实际启动与双端同步交互验收，以及 macOS `x64` CI 构建验证。
- Switch 大气层真机读取存档和 HTTPS 连接验收。

## 8. 自托管服务器状态

- 服务端代码已更新并部署提交 `88b7a65`，容器运行于 token-only 模式并内置 `python3` 与 `git`，已挂载持久化转换器目录。
- 公网 HTTPS 反向代理与本机回环健康检查均返回 HTTP 200 及云同步协议版本 `1`。
- Token 访问 `POST /api/v1/converters/update` 与 `GET /api/v1/converters` 均返回 HTTP 200，已从配置仓库拉取并发现 `WITCH ON THE HOLY NIGHT`（版本 `0.3.0`，提交 `7a0ddd5`）。
- 分别携带 `windows` 与 `switch` 平台标识请求 `/api/v1/games`，现有 2 个 `default` 用户云端游戏、`converterId: null` 字段与存档数据均完整保留。
