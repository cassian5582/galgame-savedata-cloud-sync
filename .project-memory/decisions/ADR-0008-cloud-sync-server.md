---
doc_type: adr
status: accepted
updated: 2026-11-28
tags: [决策, 云同步, 服务端, 协议, 安全]
---

# ADR-0008 自托管云服务器存档同步架构与分阶段交付

## 目录

- [状态](#状态)
- [替代关系](#替代关系)
- [背景](#背景)
- [决策](#决策)
  - [形态与工程位置](#形态与工程位置)
  - [与局域网直连隔离](#与局域网直连隔离)
  - [认证与多用户预留](#认证与多用户预留)
  - [公网协议与同步语义](#公网协议与同步语义)
  - [云端历史备份](#云端历史备份)
  - [分阶段交付](#分阶段交付)
- [原因](#原因)
- [影响](#影响)
  - [正面影响](#正面影响)
  - [负面影响](#负面影响)
- [替代方案](#替代方案)
- [相关文件](#相关文件)

## 状态

accepted。一期实现自托管云服务端（含 Docker 部署）与桌面端，Android 端在二期接入。

## 替代关系

| 被替代 ADR | 原路径 | 原因 |
| --- | --- | --- |
| 无 | 无 | 新决策；在现有局域网直连之外增加自托管云服务器存档同步能力 |

## 背景

- 现有产品采用同一局域网内明文 HTTP 与 WebSocket `/v1/control` 直连，要求两端同时在线且处于同一局域网，无法满足设备在不同网络或不同时段之间异步同步存档的需求。
- 现有局域网地址校验（`normalizeHttpAddress`）只接受 IPv4/IPv6 与端口，设备间没有身份认证机制，且监听方同一时刻只允许一台设备在线。
- 在公网与移动网络环境下，若直接复用 WebSocket 长连接和整包 `tar.gz` 传输，容易受反向代理超时和弱网断连影响，也不利于仅传输少量变更文件。

## 决策

### 形态与工程位置

1. 在工作区新增独立包 `apps/cloud-server`（Node.js 22+、TypeScript），提供自托管云服务端与 `Dockerfile`、`docker-compose.yml` 部署配置，直接复用 `@savedata-sync/shared` 的同步模型与校验规则。

### 与局域网直连隔离

2. 云同步与现有局域网直连并存，互不取代；不修改现有局域网 `PROTOCOL_VERSION`（5）与 `LibraryConfig`（`schemaVersion = 3`）。
3. 桌面端将云服务器列表与游戏云关联保存在独立文件 `cloud-servers.json`，将 Bearer Token 保存在独立文件 `cloud-secrets.json`（权限 `0600`），各自携带独立 `schemaVersion` 并接入启动数据恢复与迁移检查。
4. 云同步配置与 Token 绝不通过局域网 `/v1/catalog` 交换；读取配置给渲染进程时只暴露 `hasToken` 布尔状态，不回传明文 Token。

### 认证与多用户预留

5. 一期采用单用户 Bearer API Token 认证（通过环境变量或配置文件提供，服务端做常量时间比对，日志中不输出 Token）。除健康检查外，全部接口均要求校验该 Token。
6. 服务端存储目录与内部请求上下文按 `users/<userId>/games/<cloudGameId>/` 预留多用户隔离结构；一期固定使用默认用户目录 `default`。

### 公网协议与同步语义

7. 服务端提供纯 HTTP/HTTPS REST 接口（`/api/v1/*`），不引入 WebSocket 长连接；公网部署通过反向代理提供 TLS（HTTPS）。客户端支持 `https://`、本机回环和内网 `http://` 地址，访问非本机或非内网的 `http://` 地址时在界面给出明文传输警示。
8. 云同步沿用手动触发、手选方向（本机 → 云端或云端 → 本机）与基于当前状态的比较规则，不引入后台自动同步或目录监听。
9. 客户端获取云端快照与当前 `revision` 后，复用 `createSyncPlan` 生成差异计划（继续跳过 `.nomedia` 与使用 2 秒修改时间容差），仅对差异文件按单个文件流式上传或下载，并在双端保留原始 `modifiedAt`。
10. 上传采用事务模式：
    - 发起事务时提交 `expectedRevision`、计划写入文件列表（含大小、`modifiedAt`、SHA-256）、待建空目录与待删条目，若云端 `revision` 已变化则返回 `409`（`revision-conflict`）；
    - 客户端向暂存区逐个流式上传差异文件，服务端校验字节数与 SHA-256，支持同事务下单个文件重试；
    - 提交事务时服务端获取该游戏写锁、再次核对 `revision`、按需先生成云端历史备份、原子更新 `current/` 并还原文件 `modifiedAt`、递增 `revision` 并清理暂存区。
11. 桌面端云下载复用 `DesktopSyncWriter`、`DesktopBackupStore` 与 `TargetOperation` 全局写入互斥名额，避免同一目录同时被局域网同步、云端同步或本机恢复写入。

### 云端历史备份

12. 服务端按游戏独立保留历史备份轮次并按上限自动轮换，目录结构与客户端备份库对齐（`backups/<backupId>/` 含 `backup.json` 与 `files/`）。
13. 客户端可列出云端历史备份、查看单轮清单、将云端备份下载恢复到本机目录，或在指定 `expectedRevision` 下执行云端回滚（回滚前先为云端当前目录创建保护备份）。

### 分阶段交付

14. 一期交付 `@savedata-sync/shared` 云协议模型与校验、`apps/cloud-server`（含 Docker 部署）与桌面端（Windows、Linux）；Android 端在二期接入。
15. 一期 REST 接口保持标准 JSON、常规状态码、标准 HTTP 头与原始二进制文件流，以便二期由 Android Java 原生层直接对接。

## 原因

- 与局域网直连共处同一工作区但保持配置与协议正交，既能直接复用 `apps/shared/src/sync/` 的比较与计划引擎，又能遵守 [ADR-0006](ADR-0006-stable-release-compatibility.md) 不破坏 1.0 局域网兼容面。
- 纯 REST 短连接在公网移动网络和各类 HTTPS 反向代理下更稳定；按差异单文件流式传输配合文件级重试，比整包 `tar.gz` 更适合公网同步。
- 游戏级 `revision` 乐观锁配合云端历史备份，能防止多台设备异步使用云端时在不知情下互相覆盖最新存档。
- 先在目录结构与内部上下文预留 `users/<userId>/`，可避免未来扩展多用户账号体系时迁移底层存档与备份路径。

## 影响

### 正面影响

- 用户可在非同一局域网、设备不同时在线的情况下同步游戏存档。
- 复用现有快照比较、路径安全校验、桌面端写入保护和备份结构，降低研发与维护成本。
- 云端历史备份与乐观锁降低公网异步误覆盖风险。

### 负面影响

- 需要用户自行准备具备公网访问与 HTTPS 反向代理的服务器、NAS 或容器环境。
- 新增 `apps/cloud-server` 包与 Docker 部署产物，全仓检查与测试需覆盖服务端逻辑。
- Android 端二期接入时需在 Java 原生层实现对应的云同步客户端与界面入口。

## 替代方案

| 方案 | 优点 | 缺点 | 结果 |
| --- | --- | --- | --- |
| 复用现有局域网协议的无头监听服务端 | 可几乎原样复用现有局域网监听与拨号代码 | 依赖 `/v1/control` WebSocket 长连接与整包 `tar.gz` 流，公网反代超时、弱网断点与多设备并发锁问题突出 | rejected |
| 纯客户端直接对接 WebDAV 或 S3 兼容存储 | 无需自建与运维服务端 | 各网盘对 `mtime` 保留、并发锁和限流行为差异大，S3 需自维护清单一致性且双端适配成本高 | rejected |
| 一期立即同时开发完整多用户注册与 Web 管理后台 | 多人共享开箱即用 | 大幅增加账号体系、鉴权和后台 UI 复杂度，拉长首期周期 | rejected |

## 相关文件

| 文件 | 说明 |
| --- | --- |
| [云同步服务端与桌面端架构](file:///Users/mima0000/Project/galgame-savedata-cloud-sync/.project-memory/architecture/cloud-sync.md) | 服务端目录布局、REST 接口约定、限额与桌面端边界 |
| [产品需求](file:///Users/mima0000/Project/galgame-savedata-cloud-sync/.project-memory/requirements/product.md) | 云同步需求条目 `REQ-028` 至 `REQ-030` |
| [桌面端平台层](file:///Users/mima0000/Project/galgame-savedata-cloud-sync/.project-memory/architecture/desktop.md) | 桌面端存储目录、写入名额与数据恢复 |
