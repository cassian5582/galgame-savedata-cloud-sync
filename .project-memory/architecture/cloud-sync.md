---
doc_type: architecture
status: active
updated: 2026-11-29
tags: [云同步, 服务端, REST, 备份]
---

# 云同步服务端与接口约定

## 目录

- [1. 适用范围与定位](#1-适用范围与定位)
- [2. 认证、传输安全与限额](#2-认证传输安全与限额)
  - [认证与用户上下文](#认证与用户上下文)
  - [传输安全](#传输安全)
  - [资源上限与路径安全](#资源上限与路径安全)
- [3. 服务端存储布局](#3-服务端存储布局)
- [4. REST 接口约定](#4-rest-接口约定)
- [5. 客户端配置、凭据与并发边界](#5-客户端配置凭据与并发边界)

## 1. 适用范围与定位

本文规定自托管云同步服务端 `apps/cloud-server` 的存储结构、REST 接口约定、安全边界，以及桌面端与 Android 端接入时的配置与并发约束。整体架构决策见 [ADR-0008](../decisions/ADR-0008-cloud-sync-server.md)。

云同步与现有局域网直连并存：

- 同步语义沿用手动触发、手选方向（本机 → 云端或云端 → 本机）与当前状态比较，不保存历史同步基线，不提供后台自动同步。
- 文件比较继续复用 `@savedata-sync/shared` 的 `createSyncPlan`，跳过任意层级的 `.nomedia` 文件，按文件大小和 2 秒内的修改时间容差判定相同或变更。
- 仅传输差异文件（新增或覆盖），写入端保留来源的原始 `modifiedAt`。
- 客户端通过请求头 `X-Cloud-Platform`（`windows` 或 `switch`，缺省按 `windows`）声明平台；游戏启用了 SaveBridge 存档转换工具时，服务端按平台路由读取并自动维持 Windows 与 Switch 双平台存档共存。
- 桌面端（Windows、Linux、macOS）、Android 端与 Switch 端均接入同一 REST v1 接口；其中桌面端与 Android 端上报平台 `windows`，Switch 端上报 `switch`。

## 2. 认证、传输安全与限额

### 认证与用户上下文

- 除 `GET /api/v1/health` 外，全部 `/api/v1/*` 请求都必须在请求头携带 `Authorization: Bearer <token>`。
- 服务端使用 `crypto.timingSafeEqual` 对 Token 做常量时间比对；缺失或无效时统一返回 HTTP `401`（错误码 `unauthorized`），且不回显提交的 Token。
- 认证失败与高风险写接口需记录基础限流保护（按来源 IP 对连续鉴权失败限流，触发时返回 `429` / `busy`）。
- 请求日志与错误响应自动脱敏，不输出 `Authorization` 请求头、Token 原文或服务端宿主机绝对路径。
- 服务端内部请求上下文携带 `userId`，自托管服务固定映射为 `default`，为数据目录隔离保留稳定边界。

### 传输安全

- 公网部署要求通过反向代理（如 Nginx、Caddy、Traefik）提供 HTTPS。
- 客户端允许 `https://` 地址、本机回环（`localhost`、`127.0.0.1`、`[::1]`)的 `http://` 地址与私有局域网网段（RFC 1918 等）的 `http://` 地址；用户填写非本机与非内网的 `http://` 地址时，界面明确警示明文传输风险。
- 客户端不使用局域网地址规范化函数 `normalizeHttpAddress` 处理云地址，而是单独校验 URL：仅允许 `http:` 或 `https:`、不允许内嵌用户名/密码、不允许查询参数与哈希片段、规范化末尾斜杠。

### 资源上限与路径安全

| 项目 | 默认上限 | 说明 |
| --- | --- | --- |
| 云端协议版本 | `1`（`CLOUD_PROTOCOL_VERSION`） | 响应头与 `/api/v1/health` 中返回，用于版本校验 |
| 单游戏文件数 | `1024`（`BATCH_LIMITS.maxFiles`） | 快照与事务提交均受此限制 |
| 单文件体积 | `256 MiB`（`BATCH_LIMITS.maxFileBytes`） | 单个差异文件上传/下载硬上限 |
| 单次事务写入总体积 | `1 GiB`（`BATCH_LIMITS.maxTotalFileBytes`） | 事务内待上传文件合计上限 |
| JSON 请求/响应体 | `8 MiB`（`BATCH_LIMITS.maxJsonBytes`） | 严格 UTF-8 解码与重复键检查 |
| 封面体积 | `4 MiB` | 仅接受 PNG、JPEG、WebP、GIF 合法图片载荷 |
| 上传事务暂存有效期 | `30 分钟` | 超时未提交的暂存事务由定时或惰性任务清理 |
| 单游戏云端备份保留份数 | `10`（允许配置 `1–4096`） | 超出后淘汰最早的完整备份轮次 |

服务端路径安全规则与桌面端保持一致：

- 相对路径统一以字符串数组或 `/` 分隔的相对路径表示，逐段复用 `@savedata-sync/shared` 名称与路径校验（拒绝 `.`、`..`、控制字符、未配对代理项、Windows 保留名、尾部点/空格及越界长度）。
- 服务端扫描与写入前解析真实路径并校验仍位于目标游戏目录之内，拒绝任何符号链接与特殊文件。

## 3. 服务端存储布局

```text
<CLOUD_DATA_DIR>/
├── server.json                                  # 服务端标识与格式版本（schemaVersion: 1）
└── users/
    └── default/
        └── games/
            └── <cloudGameId>/
                ├── meta.json                    # 云端游戏元数据（schemaVersion: 1，含可选 converterId）
                ├── current/                     # 默认/Windows 当前有效存档根目录（保留真实结构与 modifiedAt）
                ├── backups/
                │   └── <backupId>/              # 默认/Windows 云端历史备份轮次（含 backup.json 或 in-progress.json，及 files/）
                ├── platforms/                   # 仅启用转换工具时使用的平台独立存储目录
                │   └── switch/
                │       ├── current/             # Switch 端当前有效存档根目录
                │       └── backups/             # Switch 端历史备份轮次
                ├── staging/
                │   └── <txId>/                  # 上传事务暂存目录（tx.json 与暂存文件）
                └── poster.<ext>                 # 可选游戏封面图片
```

- `server.json`：`{ schemaVersion: 1, serverId, name, createdAt }`。首次启动自动生成稳定 `serverId`。
- `meta.json`：`{ schemaVersion: 1, gameId, name, revision, createdAt, updatedAt, posterHash, posterExt, converterId }`。`revision` 为单调递增非负整数，初始为 `0`；每次上传事务提交或云端备份回滚成功后递增 `1`；`converterId` 为可选转换工具目录名（未启用时为 `null`）。
- 存档转换工具目录（`CLOUD_CONVERTERS_DIR`，Docker 默认 `/savebridge`）：自动扫描一级普通子目录（含 `app.py` 或可选 `converter.json`），支持通过 `CLOUD_CONVERTERS_REPO_URL` 在线拉取扩展新游戏目录；转换输出会剥离 `conversion_report.json`，反向转换到 Windows 时保留原有非转换系统/全局文件。
- `backups/<backupId>/`：沿用与客户端备份库一致的 `<backupId>/` 轮次格式（写入中写 `in-progress.json`，全部文件校验落盘后原子改名为 `backup.json`，文件存放在 `files/` 下）。
- 服务端进程为每个 `(userId, cloudGameId)` 维护内存异步写锁，保证同一游戏的上传提交、备份轮换、跨平台转换、云端回滚与游戏删除串行执行；不同游戏之间互不阻塞。

## 4. REST 接口约定

所有 JSON 响应均使用 `OperationResult<T>` 互斥包络（`{ status: 'success', value }` 或 `{ status: 'error', error }`）并附带 `Cache-Control: no-store` 响应头。

| 方法与路径 | 是否鉴权 | 职责与核心输入输出 |
| --- | --- | --- |
| `GET /api/v1/health` | 否 | 返回服务端状态：`{ cloudProtocolVersion, serverId, serverName, limits, backupKeepCount }` |
| `GET /api/v1/converters` | 是 | 列出服务端自动发现的存档转换工具目录与仓库状态（`converters`、`repoUrl`、`gitCommit`、`canUpdate`） |
| `POST /api/v1/converters/update` | 是 | 从配置的 Git 仓库克隆或 `git pull --ff-only` 更新存档转换工具并返回最新目录 |
| `GET /api/v1/games` | 是 | 按 `X-Cloud-Platform` 列出云端全部游戏摘要（含可选 `converterId`） |
| `POST /api/v1/games` | 是 | 创建云端游戏，请求 `{ name }`，返回新游戏元数据（`revision: 0`） |
| `PATCH /api/v1/games/{gameId}` | 是 | 重命名云端游戏或设置/关闭存档转换工具，请求 `{ name?, converterId? }` |
| `DELETE /api/v1/games/{gameId}` | 是 | 删除云端游戏（含当前存档、备份、暂存和封面） |
| `GET /api/v1/games/{gameId}/poster` | 是 | 获取游戏封面二进制流；无封面返回 `404`（`not-found`） |
| `PUT /api/v1/games/{gameId}/poster` | 是 | 上传或替换游戏封面（原始图片字节 + `Content-Type`），服务端计算并保存 `posterHash` |
| `DELETE /api/v1/games/{gameId}/poster` | 是 | 移除游戏封面 |
| `GET /api/v1/games/{gameId}/snapshot` | 是 | 扫描 `current/` 返回 `{ gameId, revision, observedAt, snapshot }`（`snapshot` 为标准 `SyncSnapshot`，已跳过 `.nomedia`） |
| `POST /api/v1/games/{gameId}/transactions` | 是 | 发起上传事务，提交 `{ expectedRevision, shouldBackup, createDirectories, uploadFiles, deleteFiles, deleteDirectories }`；`revision` 不一致返回 `409`（`revision-conflict`）；返回 `{ transactionId, expectedRevision, expiresAt, requiredFileIndexes }` |
| `PUT /api/v1/games/{gameId}/transactions/{txId}/files/{fileIndex}` | 是 | 以 `application/octet-stream` 流式上传差异文件；服务端校验实际字节数与 SHA-256，不匹配返回 `422`（`checksum-mismatch`） |
| `POST /api/v1/games/{gameId}/transactions/{txId}/commit` | 是 | 取得游戏写锁后复核 `expectedRevision` 与待传文件；开启 `shouldBackup` 且源平台目录非空时先创建并轮换云端备份；写入源平台并清理暂存、递增 `revision`；若游戏启用转换工具则自动转换并更新另一平台共存存档（返回可选 `conversion` 结果，转换失败不回滚已提交的源平台存档） |
| `DELETE /api/v1/games/{gameId}/transactions/{txId}` | 是 | 取消并清理上传暂存事务 |
| `GET /api/v1/games/{gameId}/files` | 是 | 按查询参数 `path` 与可选 `revision` 流式下载单个当前存档文件；响应头携带 `content-length`、`x-cloud-sha256`、`x-cloud-modified-at` 与 `x-cloud-revision` |
| `GET /api/v1/games/{gameId}/backups` | 是 | 列出云端可用备份轮次与不完整轮次摘要 |
| `GET /api/v1/games/{gameId}/backups/{backupId}` | 是 | 读取单轮云端备份清单 |
| `GET /api/v1/games/{gameId}/backups/{backupId}/files` | 是 | 按查询参数 `path` 流式下载某轮备份中的单个文件 |
| `POST /api/v1/games/{gameId}/backups/{backupId}/restore` | 是 | 在云端将 `current/` 回滚到指定备份轮次；回滚前创建保护备份 |
| `DELETE /api/v1/games/{gameId}/backups/{backupId}` | 是 | 删除指定云端备份轮次 |

新增错误码（仅用于云同步接口，不改变现有局域网接口枚举语义）：

- `unauthorized`（HTTP `401`）：Bearer Token 缺失或校验失败。
- `revision-conflict`（HTTP `409`）：云端游戏当前 `revision` 与客户端预期 `expectedRevision` 不一致。

## 5. 客户端配置、凭据与并发边界

- 桌面端在数据目录（便携模式为 `portable_data/data/`）下保存 `cloud-servers.json` 与 `cloud-secrets.json`；前者保存服务器和游戏关联，后者以 `0600` 权限按服务器保存 Bearer Token，不向渲染进程返回令牌原文。
- Android 端由 `CloudStore` 在应用内部存储根目录单独保存 `cloud-servers.json` 与 `cloud-secrets.json`，并纳入 `AppDataRecovery` 启动迁移与校验；`CloudSyncPlugin` 不向网页层返回令牌原文，文件下载与恢复先落内部暂存并校验 `x-cloud-sha256`，再经 `SyncWriter` 与 `TransferService` 完成受保护写入和持续通知保活。
- 本机扫描、云端上传、云端下载和备份恢复复用现有扫描、计划、写入和备份管线；桌面端与 Android 端的云下载及云备份恢复写回本机阶段均与局域网同步、本机恢复、手动备份共用 `TargetOperation` 进程级写入互斥名额，同一游戏同一时刻只允许执行一个云同步任务。
