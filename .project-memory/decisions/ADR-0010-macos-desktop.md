---
doc_type: adr
status: accepted
updated: 2026-11-29
tags: [决策, macOS, 桌面端, 分发, 平台标识, 存储目录]
---

# ADR-0010 桌面端支持 macOS：分发形式、存储目录、平台标识与生命周期

## 目录

- [状态](#状态)
- [替代关系](#替代关系)
- [背景](#背景)
- [决策](#决策)
  - [支持范围与分发](#支持范围与分发)
  - [存储目录与便携模式](#存储目录与便携模式)
  - [平台标识与协议版本](#平台标识与协议版本)
  - [宿主生命周期与推荐地址](#宿主生命周期与推荐地址)
- [原因](#原因)
- [影响](#影响)
  - [正面影响](#正面影响)
  - [负面影响](#负面影响)
- [替代方案](#替代方案)
- [相关文件](#相关文件)

## 状态

accepted。Apple Silicon（`arm64`）与 Intel（`x64`）打包流程、宿主存储与生命周期、后端推荐地址及共享协议更新已实现；本机 `arm64` `.app`/`.dmg` 已完成构建与便携模式试跑，图形界面交互与 `x64` CI 构建待验收。

## 替代关系

| 被替代 ADR | 原路径 | 原因 |
| --- | --- | --- |
| 无 | 无 | 新决策；补充 [ADR-0005](ADR-0005-tauri-sidecar-and-storage-layout.md) 第 6、7、11 条在 macOS 上的取值，并延续 [ADR-0007](ADR-0007-linux-desktop.md) 的平台标识与迁移链规则 |

## 背景

- 桌面端此前已在 Windows x64 与 Linux x64 运行，渲染层与业务后端已具备跨平台基础。
- macOS 缺少独立接入：
  1. `tauri` 在 macOS 上的 `config_dir()` 与 `local_data_dir()` 都返回 `~/Library/Application Support`，若沿用原有布局会使 `config` 目录成为 `data` 与 `backups` 的父目录，触发 `DirectoryAdapter.replacePrivateDirectory` 的私有目录互相包含校验错误。
  2. macOS `.app` 主程序位于 `<AppName>.app/Contents/MacOS/` 下，按可执行文件父目录判断 `portable_data` 时无法识别 `.app` 同级目录。
  3. macOS 上 `Cmd+Q` 直接触发系统退出事件（`RunEvent::ExitRequested`），绕过窗口关闭拦截至 sidecar 停服流程。
  4. `recommended-address.ts` 只支持 Windows 与 Linux，`build-sidecar-exe.mjs` 只支持 x64，且 Apple Silicon 上由 `@yao-pkg/pkg` 产出的 Mach-O sidecar 须有合法代码签名才能运行。
  5. `DevicePlatform` 原先只含 `windows`、`linux`、`android`，未区分 macOS 设备。

## 决策

### 支持范围与分发

1. 支持 Apple Silicon（`arm64`、`aarch64-apple-darwin`）与 Intel（`x64`、`x86_64-apple-darwin`），最低系统版本为 macOS 11.0。
2. 通过 `package-macos.mjs` 构建未签名 `.app` 与 `.dmg`（输出 `SavedataSync-<版本>-macos-arm64.dmg` 与 `SavedataSync-<版本>-macos-x64.dmg`），不做 Apple Developer 签名、公证或 Mac App Store 分发。
3. sidecar 仍使用 `@yao-pkg/pkg` 内嵌 Node 22，复制到 `src-tauri/binaries/` 后执行 ad-hoc `codesign --force --sign -`。
4. 从应用主图标生成多尺寸 `apps/desktop/resources/app-icon.icns` 并加入 `tauri.conf.json` 的 `bundle.icon`。

### 存储目录与便携模式

5. 非便携模式下，macOS 沿用目录名 `galgame-savedata-sync`，将 `config` 与 `data`、`backups` 并列置于 `~/Library/Application Support/galgame-savedata-sync/` 下：

| 内容 | macOS 位置 |
| --- | --- |
| 界面偏好（主题、语言） | `~/Library/Application Support/galgame-savedata-sync/config/` |
| 设备身份、目录登记、游戏库、端口、备份设置、中断写入标记 | `~/Library/Application Support/galgame-savedata-sync/data/` |
| 默认备份库 | `~/Library/Application Support/galgame-savedata-sync/backups/` |
| 传输缓存、WebView 数据 | `~/Library/Caches/galgame-savedata-sync/` |

6. 从 `.app` 运行时，`storage.rs` 识别 `<dir>/<Name>.app/Contents/MacOS/<bin>`，按 `.app` 所在的 `<dir>` 是否存在 `portable_data` 决定是否启用便携模式。

### 平台标识与协议版本

7. 局域网 `DevicePlatform` 增加 `'macos'`，界面按电脑显示，封面请求 User-Agent 标为 `macOS`。
8. 局域网 `PROTOCOL_VERSION` 升至 `6`；游戏库 `LIBRARY_SCHEMA_VERSION` 升至 `4`，`LIBRARY_MIGRATIONS` 与 Android `ListenerLibrary.LIBRARY_MIGRATIONS` 增加步骤 `3 -> 4`，仅递增版本号以防降级误判损坏，并新增 `shared/library/v4.json` 兼容样本。Linux 与 macOS 的目录登记与备份位置测试共用 `linux` 子目录中的 POSIX 样本。
9. 自托管云同步仅区分 `switch` 与 PC，macOS 端继续随请求发送 `X-Cloud-Platform: windows`，自动获取或转换 PC 端存档。

### 宿主生命周期与推荐地址

10. `main.rs` 改用 `Builder::build` + `app.run`，在 `RunEvent::ExitRequested`（`code.is_none()`）时拦下退出并请求 sidecar 停服；macOS 点击 Dock 图标触发 `RunEvent::Reopen`（无可见窗口时）重新显示并聚焦主窗口。
11. `recommended-address.ts` 在 macOS 上读取 `/usr/sbin/netstat -rn -f inet` 与 `/usr/sbin/networksetup -listallhardwareports`：非网桥硬件端口作为物理网卡，主默认路由优先于带 `I`（IFSCOPE）标志的接口限定默认路由；`networksetup` 失败时按无物理网卡降级。

## 原因

- `config` 与 `data`/`backups` 并列能彻底消除父子路径包含冲突，同时保持数据仍在系统标准的 `Application Support` 与 `Caches` 目录。
- 按 `.app` 所在目录判断 `portable_data` 让用户把便携目录放到磁盘镜像或任意文件夹内的 `.app` 旁即可生效。
- 随协议与库版本显式增加 `'macos'`，保持设备列表、发现 TXT 与封面 User-Agent 的真实平台语义，并与 Linux 的升级策略一致。

## 影响

### 正面影响

- macOS `arm64` 与 `x64` 设备可直接参与局域网双向同步与自托管云同步，功能与 Windows、Linux 端一致。
- 通过 `Cmd+Q` 退出时不会遗留孤儿 HTTP 服务或未清理的私有缓存。

### 负面影响

- 局域网 `PROTOCOL_VERSION=6` 与 `LIBRARY_SCHEMA_VERSION=4` 要求 Windows、Linux、macOS 与 Android 同步升级后才能局域网互连（自托管云同步不受影响）。
- 未签名 `.dmg` 在首次打开时需由用户在系统设置或右键“打开”放行 Gatekeeper。

## 替代方案

| 方案 | 优点 | 缺点 | 结果 |
| --- | --- | --- | --- |
| 局域网继续上报 `windows` | 不升级协议版本和 Android 端 | 发现列表与封面 User-Agent 平台失真 | rejected |
| 仅支持 Apple Silicon `arm64` | 少维护一条目标架构构建 | Intel Mac 无法使用 | rejected |
| macOS 仅改动 `.app` 内的相对资源路径判定便携模式 | 代码行数更少 | `.app/Contents/MacOS` 内部不应让用户放入数据目录 | rejected |

## 相关文件

| 文件 | 说明 |
| --- | --- |
| `apps/shared/src/protocol/contracts.ts`、`protocol.ts`、`library/library.ts` | `PROTOCOL_VERSION`、`DevicePlatform` 与游戏库迁移链 |
| `apps/desktop/src/backend/local-platform.ts`、`dialer-session.ts`、`recommended-address.ts` | macOS 平台标识与推荐地址解析 |
| `apps/desktop/src-tauri/src/storage.rs`、`main.rs`、`tauri.conf.json` | 平级存储布局、`.app` 便携判断、退出与 Dock 生命周期 |
| `apps/desktop/scripts/build-sidecar-exe.mjs`、`package-macos.mjs`、`package.mjs` | sidecar ad-hoc 签名与双架构 `.dmg` 打包 |
| `apps/mobile/android/.../TransferSchema.java`、`ListenerLibrary.java` | Android 端协议版本与游戏库版本同步 |
| `.github/workflows/ci.yml`、`release.yml` | CI 检查与发布工作流 |
