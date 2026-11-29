<div align="center">

<img src="assets/app-logo.webp" alt="Galgame SaveData Sync" width="256">

# Galgame SaveData Sync

Windows、Linux、macOS 与 Android 的局域网及自托管云端存档同步工具，提供 Switch 大气层云同步客户端

[![Release](https://img.shields.io/github/v/release/cassian5582/galgame-savedata-cloud-sync?style=flat-square&label=release)](https://github.com/cassian5582/galgame-savedata-cloud-sync/releases)
[![Downloads](https://img.shields.io/github/downloads/cassian5582/galgame-savedata-cloud-sync/total?style=flat-square&logo=github)](https://github.com/cassian5582/galgame-savedata-cloud-sync/releases)
[![License](https://img.shields.io/github/license/cassian5582/galgame-savedata-cloud-sync?style=flat-square)](LICENSE)

中文 · [English](README.en.md) · [日本語](README.ja.md)

[特色功能](#特色功能) · [下载](#下载) · [快速上手](#快速上手) · [注意事项](#注意事项) · [常见问题](#常见问题) · [项目来源与鸣谢](#项目来源与鸣谢) · [开发指南](docs/development.md)

<img src="assets/screenshots/desktop-games.png" alt="macOS 桌面端游戏库与快捷启动入口" width="900">

</div>

本项目基于 Lambholl 开发的 Galgame SaveData Sync 二次开发，在局域网同步功能的基础上扩展了自托管云同步、SaveBridge 存档转换与 Switch 客户端。感谢原作者的开源工作。[上游项目](https://github.com/Lambholl/galgame-savedata-sync)

## 特色功能

### 游戏库与快捷启动

管理游戏与存档目录，搜索封面、从对端导入游戏，并在桌面端配置快捷启动。游戏操作菜单集中提供游戏设置、备份恢复、传输详情和云同步入口。Android 可自动添加 `.nomedia`，让存档预览图片避开系统相册。

<p align="center">
  <img src="assets/screenshots/desktop-game-actions.png" alt="桌面端游戏操作菜单，包含启动游戏、游戏设置、备份与恢复和云同步入口" width="900">
</p>

### 局域网同步与备份

自动发现局域网中开启“本机服务”的设备，支持扫码和手动连接，并在地址变化后重新连接。传输前可预览文件差异、选择方向和目标多余文件的保留方式，支持写入前备份、手动备份与恢复。

<p align="center">
  <img src="assets/screenshots/devices.webp" alt="桌面端和移动端的设备页" width="900">
  <br />
  <img src="assets/screenshots/transfer.webp" alt="移动端的传输存档、传输详情和备份与恢复页" width="900">
</p>

### 自托管云同步与存档转换

通过自托管云服务器上传、下载存档，预览差异并手动选择方向。云端历史备份支持恢复到本机或在云端回滚。

有对应转换工具的游戏可在 Windows 与 Switch 存档格式之间转换，支持选择和在线更新工具。[SaveBridge](https://github.com/cassian5582/SaveBridge)

<p align="center">
  <img src="assets/screenshots/desktop-cloud-sync.png" alt="桌面端云同步页面，展示服务器、云端游戏与存档转换工具" width="900">
</p>

## 下载

安装包从本仓库的 Releases 页面下载，具体可用版本和安装限制以发布说明为准。[GitHub Releases](https://github.com/cassian5582/galgame-savedata-cloud-sync/releases)

| 系统 | 要求 | 下载 |
| --- | --- | --- |
| Windows | Windows 10 及以上，x64 | [安装包 `.exe` / 免安装版 `.zip`](https://github.com/cassian5582/galgame-savedata-cloud-sync/releases) |
| Linux | Ubuntu 22.04、Debian 12 及以上，x64 | [AppImage / deb](https://github.com/cassian5582/galgame-savedata-cloud-sync/releases) |
| macOS | macOS 11 及以上，Apple Silicon / Intel | [arm64 / x64 `.dmg`](https://github.com/cassian5582/galgame-savedata-cloud-sync/releases) |
| Android | Android 11 及以上 | [通用 APK](https://github.com/cassian5582/galgame-savedata-cloud-sync/releases) |
| Nintendo Switch | Atmosphère（大气层），需自托管云服务器 | [Switch build 工作流的 `.nro` 产物](https://github.com/cassian5582/galgame-savedata-cloud-sync/actions/workflows/switch-build.yml) |

### Windows 运行说明

**安全提示**：程序未包含数字签名，SmartScreen 提示时点击“更多信息 → 仍要运行”即可。

**WebView2 运行时**：Windows 11 已自带；Windows 10 安装包会在缺少时自动安装，免安装版若无法打开，请先安装 Microsoft Edge WebView2 运行时。

### Linux 运行说明

AppImage 下载后需先添加可执行权限（`chmod +x SavedataSync-<版本>-linux-amd64.AppImage`）再运行。运行依赖 FUSE 2。

- Ubuntu 22.04、Debian 12 执行 `sudo apt install libfuse2`，较新的发行版包名为 `libfuse2t64`。
- 未安装 FUSE 2 时，也可设置环境变量 `APPIMAGE_EXTRACT_AND_RUN=1` 后运行。

**deb 安装包**：执行 `sudo apt install ./SavedataSync-<版本>-linux-amd64.deb` 安装，会自动安装所需系统组件。

### macOS 运行说明

根据处理器选择 `macos-arm64.dmg`（Apple Silicon）或 `macos-x64.dmg`（Intel），打开磁盘映像后将 `.app` 拖入应用程序目录。发布包未经过数字签名与公证，系统可能提示来源未验证。

### Nintendo Switch（大气层）运行说明

Switch 端通过自托管云服务器与其他客户端同步存档。程序以 `.nro` 形式提供，可从本仓库的 Switch build 工作流 Artifact 下载，或按开发指南自行编译。大气层真机验收尚未完成。

- **程序与证书**：将 `galgame-cloud-sync.nro` 与 Mozilla CA 根证书文件 `cacert.pem` 放入 `sdmc:/switch/galgame-cloud-sync/`。
- **服务器与别名配置**：复制[配置示例](apps/switch/config.example.json)到 SD 卡的 `config/galgame-cloud-sync/config.json`（程序中对应 `sdmc:/config/galgame-cloud-sync/config.json`），修改 `serverName`、`baseUrl` 与 `token`。`baseUrl` 填写服务器地址（含实际端口，不含 `/api/v1`），`token` 填写服务端访问令牌。将 `titleAliases` 的示例键替换为游戏的 16 位十六进制 Title ID，值替换为云端游戏名称；无需别名时设为 `{}`。
- **启动方式**：在 Atmosphère（大气层）系统下通过 Homebrew Menu（相册或按住 R 键标题覆盖进入）启动；如需在主界面展示独立图标，可使用本地 Forwarder 工具指向 `sdmc:/switch/galgame-cloud-sync/galgame-cloud-sync.nro` 自行封装 `.nsp`（仓库与流水线不包含任何主机密钥）。
- 列表页按 `A` 查看详情、`L` 切换账号、`Y` 刷新云端、`R` 查看日志，按 `+` 退出。
- 详情页按 `X` 上传、`Y` 下载并覆盖存档、`L` 切换删除多余文件、`-` 切换上传前备份、`ZL` 选择转换工具、`ZR` 创建 SD 卡手动备份，按 `R` 浏览备份。
- 下载或恢复前会在 `sdmc:/config/galgame-cloud-sync/backups/<titleId>/<timestamp>/` 自动生成保护备份。可在 `config.json` 设置 `localBackupKeepCount`，默认保留 10 份，范围为 1–4096。

### 便携模式

Windows 免安装版、Linux AppImage 与 macOS `.app` 默认将数据保存在系统用户目录。

在 `SavedataSync.exe`、`.AppImage` 或 `.app` 同级目录手动新建 `portable_data` 文件夹后启动，可将数据保存在该文件夹内。

**数据迁移**：开启便携模式后，已有数据不会自动迁入，需要重新添加。

### 版本兼容与升级

从 `1.0.0` 起，升级新版会保留游戏配置、设备关联与备份。不同版本号之间的兼容规则如下：

| 版本段 | 更新内容 | 两端互通 |
| --- | --- | --- |
| 补丁版（如 `1.0.x`） | 仅修复问题 | 同一次版本下的不同补丁版本可直接互连 |
| 次版本（如 `1.x.0`） | 新增功能，且有配置格式升级 | 若同步协议有调整，两端需同时更新才能连接 |
| 主版本（如 `x.0.0`） | 包含无法自动兼容旧数据的重大变更 | 按对应版本的发布说明处理 |

## 快速上手

### 局域网同步

1. 将两台设备连入同一 Wi-Fi，或由一台开启移动热点。在其中一台开启“本机服务”，另一台从发现列表、扫码或手动输入地址发起连接。同一时间每台设备只连接一台对方设备。
2. 在两端分别添加游戏并选择存档目录，然后在游戏设置中关联对方设备的对应游戏。
3. 退出正在运行的游戏，发起传输，在预览页确认方向、文件差异、目标多余文件与备份选项后开始。

### 自托管云同步

1. 部署云同步服务端，取得 HTTPS 服务地址和访问令牌，步骤见[云同步部署指南](docs/cloud-sync.md)。
2. 在桌面端或 Android 端的“云同步”页添加服务器，填写地址和令牌，测试连接后保存。Switch 端按上面的配置文件说明接入。
3. 将本机游戏关联到对应云端游戏，或在云端新建游戏。需要转换 Windows 与 Switch 存档时，为游戏选择对应的 SaveBridge 工具。
4. 退出游戏，选择上传或下载，在同步预览中确认文件差异、目标多余文件与备份选项后开始。

## 注意事项

目标目录多出的文件在局域网传输中默认保留。如需与来源保持完全一致，可在传输预览页切换为删除。

局域网传输的写入前备份默认关闭，需要时可在传输预览页开启，或在游戏的“备份与恢复”页手动备份。每个游戏默认保留 10 份备份，恢复备份前会自动备份当前目录。云同步按同步预览页的备份选项执行。

**Android 直接读写文件**：默认通过系统目录授权读写文件，受系统限制写入后无法保留修改时间，导致下次对比时仍会显示文件存在差异。在设置中开启“直接读写文件”并授予“所有文件访问权限”后，可加快大存档读写速度并正确保留修改时间。

**Android 受限系统目录**：受系统限制，无法选择 `Android/data` 和 `Android/obb` 内的目录。

**`.nomedia`**：可以在存档目录自由添加，传输和备份会自动跳过该文件。Android 端可在设置中开启自动添加 `.nomedia`。不过，考虑到游戏中其他文件夹也可能包含图片，建议在父目录就添加。

**局域网明文传输**：设备间通过明文 HTTP 直接通信，**未加密且无配对密码**。请仅在家庭网络等可信环境中使用，使用完毕后建议关闭本机服务。

### 数据位置与卸载

默认备份位置均可在设置中更改。

| 平台 / 模式 | 路径 | 卸载或删除程序 |
| --- | --- | --- |
| Windows<br>（安装版与免安装版默认） | 界面设置：`%APPDATA%\galgame-savedata-sync`<br>游戏与设备：`%LOCALAPPDATA%\galgame-savedata-sync\data`<br>默认备份：`%LOCALAPPDATA%\galgame-savedata-sync\backups` | 保留数据与备份 |
| Linux<br>（deb 与 AppImage 默认） | 界面设置：`~/.config/galgame-savedata-sync`<br>游戏与设备：`~/.local/share/galgame-savedata-sync/data`<br>默认备份：`~/.local/share/galgame-savedata-sync/backups` | 保留数据与备份 |
| macOS | 界面设置：`~/Library/Application Support/galgame-savedata-sync/config`<br>游戏与设备：`~/Library/Application Support/galgame-savedata-sync/data`<br>默认备份：`~/Library/Application Support/galgame-savedata-sync/backups` | 保留数据与备份 |
| 便携模式<br>（自建 `portable_data` 后） | 界面设置：`portable_data/config`<br>游戏与设备：`portable_data/data`<br>默认备份：`portable_data/backups` | 保留（随 `portable_data` 目录） |
| Android | 界面设置与数据：应用私有目录<br>默认备份：`Android/data/io.github.galgame.savedatasync/files/backups/` | **一并删除所有配置与备份** |

## 常见问题

**无法自动发现对方设备**  
确认对方已开启本机服务且两台设备处于同一网络，并排查路由器的访客网络、“AP 隔离”或系统防火墙是否拦截了设备间通信；若仍无法自动发现，可直接扫码或手动输入地址连接。

**提示版本不同**  
请将两台设备更新至同一 minor 版本（例如均为 `1.0.x`）。

**提示超出单次传输限制**  
单次传输上限为 1024 个文件、单文件不超过 256 MiB、总体积不超过 1 GiB；开启写入前备份时，目标目录也需满足同一上限。

**提示空间不足**  
写入所需空间包含待写入文件与写入前备份，请清理存储空间或旧备份后重试。

**提示存档目录已失效**  
若原目录被移动、重命名或访问授权被系统收回，请在游戏设置中重新选择存档目录。

## 从源码构建

环境要求、源码构建、签名和发布流程见[开发指南](docs/development.md)。

## 项目来源与鸣谢

感谢原作者 Lambholl 开源 Galgame SaveData Sync，提供局域网存档同步、游戏库和备份功能的基础。本仓库在其基础上继续开发，自托管云同步、macOS 支持和 Switch 客户端的说明以本仓库文档为准。[Lambholl](https://github.com/Lambholl) · [上游源码仓库](https://github.com/Lambholl/galgame-savedata-sync)

## 许可证

本项目采用 [GNU AGPL v3.0](LICENSE) 许可。
