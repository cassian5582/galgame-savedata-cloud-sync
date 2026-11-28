---
doc_type: adr
status: accepted
updated: 2026-11-28
tags: [决策, Switch, 大气层, 云同步, C++]
---

# ADR-0009 Switch 大气层原生云同步客户端架构与构建方式

## 目录

- [状态](#状态)
- [替代关系](#替代关系)
- [背景](#背景)
- [决策](#决策)
  - [客户端形态与分发格式](#客户端形态与分发格式)
  - [与既有云同步协议对齐](#与既有云同步协议对齐)
  - [存档挂载、备份与提交边界](#存档挂载备份与提交边界)
  - [跨平台同名匹配与差异判定](#跨平台同名匹配与差异判定)
  - [分层设计与验证方式](#分层设计与验证方式)
- [原因](#原因)
- [影响](#影响)
  - [正面影响](#正面影响)
  - [负面影响](#负面影响)
- [替代方案](#替代方案)
- [相关文件](#相关文件)

## 状态

accepted。在 `apps/switch/` 新增 Nintendo Switch（Atmosphère 大气层系统）原生 `.nro` 云同步客户端，对接既有 `apps/cloud-server` REST v1 接口。

## 替代关系

| 被替代 ADR | 原路径 | 原因 |
| --- | --- | --- |
| 无 | 无 | 新决策；在桌面端与服务端之外增加 Switch 大气层原生云同步客户端 |

## 背景

- 现有桌面端依赖 Tauri 与 Node.js 22，移动端依赖 Capacitor WebView 与 Android Java 原生插件；Nintendo Switch（Horizon OS）不具备 Node.js 运行时或通用桌面容器环境，无法直接运行现有程序。
- Switch 游戏存档保存在加密的 NAND 或 emuMMC 存档分区，而非 SD 卡普通目录，需要经 `libnx` 挂载并提交事务才能读写。
- 项目已在 `apps/cloud-server` 提供纯 HTTPS REST 接口（`/api/v1/*`），非常适合嵌入式客户端通过 `libcurl` + `mbedTLS` 对接。

## 决策

### 客户端形态与分发格式

1. 在工作区新增独立子项目 `apps/switch/`，采用 **C++17 + devkitA64 + libnx** 开发原生 Homebrew `.nro` 应用，安装于 `sdmc:/switch/galgame-cloud-sync/galgame-cloud-sync.nro`。
2. 仓库与 GitHub Actions 只构建和分发开源 `.nro` 产物；若使用者需要系统主界面桌面图标，由使用者在本地使用自备主机密钥将 `.nro` 封装为快捷方式（Forwarder）`.nsp`，公开仓库与 CI 不包含任何专有主机密钥。

### 与既有云同步协议对齐

3. Switch 客户端直接对接既有 `apps/cloud-server` REST v1（`/api/v1/*`），不改变既有的局域网 `PROTOCOL_VERSION`（5）、桌面端配置格式及服务端存储结构。
4. Switch 端聚焦自托管云服务器异步同步，不实现 mDNS / WebSocket / `tar.gz` 局域网 P2P 直连，也不包含在线封面刮削。

### 存档挂载、备份与提交边界

5. Switch 端通过 `libnx` 的 `account` 与 `ns` 接口枚举账号和已安装游戏，通过 `fsdevMountSaveData` 挂载指定游戏的 `save:/` 设备。
6. 写入 `save:/` 前强制先将当前 `save:/` 全量文件导出到 SD 卡保护备份目录（`sdmc:/config/galgame-cloud-sync/backups/<titleId>/<timestamp>/`）；文件写入完成后必须调用 `fsdevCommitDevice("save")` 提交并卸载，避免未提交变更丢失或损坏存档分区。

### 跨平台同名匹配与差异判定

7. 云端游戏匹配沿用 `trim().toLowerCase()` 规范化名称规则；因为 Switch 移植版标题常与 PC 原版存在前缀、副标题或语言差异，`config.json` 支持配置 `titleAliases`（`titleId -> cloudGameName`）将指定 Switch 游戏显式映射到云端游戏名。
8. 服务端仅按文件忠实存储与传输，不负责异构引擎存档的二进制格式转码；将 Switch 移植版与 PC 原版合并到同一云端游戏名下的兼容性由使用者自行确认，双端写前保护备份保证可回滚恢复。
9. Switch `save:/` 文件系统不支持可靠写入来源 `mtime`，因此 Switch 端以 **文件大小与 SHA-256**（结合本地 SD 卡同步记录）判断差异，而不单凭 `mtime` 判定一致。

### 分层设计与验证方式

10. `apps/switch/src/core/` 保持与 Horizon OS 无关的纯 C++17 代码（配置解析、名称规范化与别名映射、文件树与 SHA-256 差异规划、REST 事务状态机），可在开发机用宿主 `clang++` / `g++` 编译运行单元测试。
11. `.nro` 交叉编译由 GitHub Actions 基于官方 `devkitpro/devkita64` 容器镜像自动完成并上传为构建产物（Artifact）。

## 原因

- 直接复用 `apps/cloud-server` REST 接口无需另建适配网关，Switch 与 Windows、Linux 共享同一个自托管云端存档库。
- 以 `.nro` 为仓库唯一交付产物并配合可选的本地 Forwarder `.nsp`，兼顾开源构建合规性与主界面快捷启动需求。
- 将纯 C++17 核心层与 `libnx` 平台层隔离，使关键的路径安全、名称判重、别名映射和同步逻辑无需真机也能持续回归测试。

## 影响

### 正面影响

- 用户可在大气层 Switch 与 Windows / Linux 电脑之间通过自托管云服务器双向同步 Galgame 存档。
- Switch 端每次覆盖本地存档前均在 SD 卡留存独立备份，降低实验性同步或跨平台混用时的丢档风险。

### 负面影响

- 新增独立 C++17 工程，无法复用 `apps/shared` 的 TypeScript 代码，协议常量与限制需要与服务端保持一致。
- `libnx` `save:/` 挂载、提交与手柄 UI 交互需依赖具备 Atmosphère 实机的维护者进行真机验收。

## 替代方案

| 方案 | 优点 | 缺点 | 结果 |
| --- | --- | --- | --- |
| 仅做 SD 卡导出工具辅助同步 `.nro`（搭配 JKSV 使用） | 不直接挂载 `save:/`，无分区提交风险 | 每次同步都要人工往返 JKSV 导出/导入，体验割裂 | rejected |
| 在 Switch 上安装 Switchroot Android 复用安卓端 | 可共用同一套前端 | 无法读取 Horizon OS 原生游戏存档分区 | rejected |

## 相关文件

| 文件 | 说明 |
| --- | --- |
| [Switch 大气层客户端架构](../architecture/switch.md) | 目录结构、SD 卡配置布局、挂载保护流程与 REST 差异策略 |
| [云同步服务端与接口约定](../architecture/cloud-sync.md) | `apps/cloud-server` REST v1 接口定义与限额 |
