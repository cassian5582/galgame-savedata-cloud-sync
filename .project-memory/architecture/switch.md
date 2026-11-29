---
doc_type: architecture
status: active
updated: 2026-11-29
tags: [Switch, 大气层, libnx, 云同步]
---

# Switch 大气层客户端架构

## 目录

- [1. 定位与边界](#1-定位与边界)
- [2. 工程目录与分层](#2-工程目录与分层)
- [3. SD 卡配置与数据布局](#3-sd-卡配置与数据布局)
- [4. 存档挂载与写前保护流程](#4-存档挂载与写前保护流程)
- [5. REST 接口对接与差异策略](#5-rest-接口对接与差异策略)
- [6. 构建与验证边界](#6-构建与验证边界)

## 1. 定位与边界

`apps/switch/` 是运行在 Nintendo Switch 大气层系统（Atmosphère / Horizon OS）下的原生 Homebrew 客户端（编译产物为 `.nro`），通过 HTTPS 对接项目既有的自托管云同步服务端 `apps/cloud-server`。

边界约定如下：

- **包含**：从 `sdmc:/config/galgame-cloud-sync/` 读取服务器地址、Bearer Token、`localBackupKeepCount` 与标题别名配置；枚举本机多账号（支持手柄切换）与已安装游戏；挂载 `save:/` 计算差异；切换上传前云端备份开关并向云端创建/上传/重命名/删除游戏或从云端下载存档；写入前生成 SD 卡保护备份并支持手动备份、删除与按份数自动轮换；手柄界面浏览双端备份清单、触发本地恢复/云端回滚/云端备份直接下载覆写，以及选择和在线更新服务端 SaveBridge 转换工具。
- **不包含**：不实现局域网 P2P 直连（mDNS / WebSocket / `tar.gz`）、不提供在线封面刮削、不做异构引擎存档格式转码、仓库与 CI 不生成需要主机加密密钥的 `.nsp`（桌面图标可通过用户本地 Forwarder 工具指向固定 `.nro` 路径封装）。

## 2. 工程目录与分层

源码遵循 C++17 与本项目代码约定，严格区分无平台依赖的核心层与 `libnx` 平台层：

账号服务使用 `AccountServiceType_System`（`acc:u1`），避免 `acc:u0` 初始化对当前应用身份的登记要求。初始化失败会经平台回调传给控制器，账号初始化和用户枚举失败均保留 Horizon Result 错误码。账号读取失败会中止启动，界面此时的“云端未连接”表示云端检查尚未执行。

```text
apps/switch/
├── Makefile                        # devkitA64 + libnx 构建 .nro 的入口（CI 与本地容器使用）
├── Makefile.host                   # 宿主机 clang++ / g++ 编译与运行 core 单元测试入口
├── src/
│   ├── core/                       # 纯 C++17，不依赖 libnx/Horizon 头（可在宿主机编译测试）
│   │   ├── cloud_models.hpp        # 配置、游戏摘要、快照、同步计划与协议常量
│   │   ├── json_codec.hpp/.cpp     # 最小可测试 JSON 解析/序列化辅助（或对接 nlohmann/json）
│   │   ├── name_rules.hpp/.cpp     # trim().toLowerCase() 规范化判重与 titleAliases 映射
│   │   ├── sha256.hpp/.cpp         # 纯 C++ SHA-256（宿主机与 Switch 共用）
│   │   ├── sync_planner.hpp/.cpp   # 基于大小与 SHA-256/同步状态的文件树差异计算
│   │   ├── http_transport.hpp      # 抽象 HTTP/HTTPS 传输接口，便于单测注入内存桩或真实端点
│   │   └── cloud_client.hpp/.cpp   # /api/v1/* REST 调用与事务上传/下载/备份协调器
│   ├── platform/                   # Switch libnx + libcurl 实现
│   │   ├── switch_library.hpp/.cpp # 账号与已安装游戏枚举（account / ns）
│   │   ├── switch_save_fs.hpp/.cpp # fsdevMountSaveData、保护备份、写入与 fsdevCommitDevice
│   │   └── curl_transport.hpp/.cpp # libcurl + mbedTLS HTTPS 客户端与 CA 根证书加载
│   ├── ui/                         # SDL2 + 软件/手柄菜单界面（Borealis / Dear ImGui / SDL2）
│   └── main.cpp                    # 应用初始化、主循环与资源退出清理
└── test/                           # 宿主机可执行的 C++17 核心逻辑单元测试
```

## 3. SD 卡配置与数据布局

Switch 端在 SD 卡的固定路径如下（建议由用户在电脑提前放置或扫码/拷贝修改）：

```text
sdmc:/
├── switch/galgame-cloud-sync/
│   ├── galgame-cloud-sync.nro      # 主程序
│   └── cacert.pem                  # Mozilla CA 根证书包（含 Let's Encrypt ISRG Root）
└── config/galgame-cloud-sync/
    ├── config.json                 # 服务器地址、Bearer Token 与可选 titleAliases 映射
    ├── state.json                  # 本地记录的各游戏上次同步云端 revision 与文件 SHA-256 清单
    └── backups/
        └── <titleId>/
            └── <timestamp>/        # 每次覆盖或恢复 save:/ 前生成的 SD 卡本地保护备份
```

配置模板位于 [`apps/switch/config.example.json`](../../apps/switch/config.example.json)，复制到 SD 卡的 `config/galgame-cloud-sync/config.json` 后替换服务器地址与令牌。`baseUrl` 不含 `/api/v1`；`titleAliases` 将 16 位十六进制 Title ID 映射到云端游戏名称，无需别名时使用 `{}`。密钥使用占位符，不打印进屏幕日志；`caCertPath`、`localBackupKeepCount` 与 `titleAliases` 为可选项，未填写 `caCertPath` 时默认回落到 `sdmc:/switch/galgame-cloud-sync/cacert.pem`，`localBackupKeepCount` 默认 `10`，范围 `1–4096`。

## 4. 存档挂载与写前保护流程

每次针对选定游戏执行同步时按如下安全顺序执行：

1. **枚举与解析名称**：优先查询 `titleAliases[titleId]`，未配置时取游戏标题，经规范化规则与云端 `/api/v1/games` 匹配或准备新建。
2. **只读挂载并扫描**：调用 `fsdevMountSaveData("save", titleId, uid)` 只读扫描 `save:/` 全部普通文件（跳过 `.nomedia` 与不可移植路径），读取文件大小并流式计算 SHA-256，生成当前扫描快照；对比完成前先卸载或保持只读操作。扫描与备份复制使用目录迭代深度与条目名称维护相对路径段，避免设备前缀和真实路径解析差异；保留符号链接过滤和路径段校验。
3. **本机 → 云端（上传）**：
   - 将当前文件清单（大小、SHA-256、`modifiedAt`）与本地/云端对照，发起 `POST /api/v1/games/{gameId}/transactions`；
   - 分文件 `PUT` 上传差异文件，`POST .../commit` 提交（服务端自动先备份当前云端版本并递增 `revision`）；
   - 上传成功后更新 `state.json` 中该游戏对应文件清单的 SHA-256 与最新 `revision`。
4. **云端 → 本机（下载/恢复）**：
   - 先通过 `GET /api/v1/games/{gameId}/files` 将全部待写入文件下载到 SD 卡临时暂存目录并核对响应头 `x-cloud-sha256`；任意下载或校验失败即中止，**不触碰 `save:/`**；
   - 全部文件就绪后，将 `save:/` 当前所有文件完整复制到 `backups/<titleId>/<timestamp>/`；
   - 备份成功后，将已校验文件写入 `save:/`（若开启删除多余文件选项则在写完后删除目标多余文件），核对写入字节数，最后调用 `fsdevCommitDevice("save")` 原子提交存档日志并卸载。

## 5. REST 接口对接与差异策略

- **接口复用**：完全复用 [云同步服务端与接口约定](cloud-sync.md#4-rest-接口约定) 中的 `/api/v1/health`、`/api/v1/converters*`、`/api/v1/games*`、`/transactions*`、`/files` 与 `/backups*` 接口；请求头携带 `Authorization: Bearer <token>` 与 `X-Cloud-Platform: switch`，并校验响应头协议版本 `CLOUD_PROTOCOL_VERSION`。详情页与转换器页面支持在线触发更新服务端转换器库、为游戏开启/切换/关闭转换工具，并在上传或回滚后记录转换结果；备份页支持查看云端与 SD 卡备份文件清单、将指定云端备份校验下载并保留写前保护后覆盖 `save:/`、以及删除双端历史备份。
- **路径校验**：相对路径统一按共享规则校验（拒绝 `.`、`..`、控制字符、Windows 保留名与尾部空格/点），保障 Switch 导出的文件在 Windows / Linux 上可直接写入。
- **不依赖 `save:/` `mtime`**：下载写入 `save:/` 后将云端文件元信息（`revision`、`sha256`、`modifiedAt`）记录在 `state.json`；后续比对时优先比较本地实测 `sha256` 与云端各文件 SHA-256（或通过服务端 `/files` / 下载前校验与事务清单比对），避免因系统时钟或文件系统不支持 `utimes` 引发误判。

## 6. 构建与验证边界

- **自动化验证**：
  - 宿主机 C++17 测试（`apps/switch/test/`）：验证配置/别名解析、名称规范化判重、SHA-256 一致性、差异规划、REST JSON 解析与事务状态机，不依赖真机硬件。
  - GitHub Actions（`.github/workflows/switch-build.yml`）：使用官方 `devkitpro/devkita64` 容器编译生成 `galgame-cloud-sync.nro` 并上传 Artifact，验证 `libnx` 链接与构建无误。
  - 本地交叉编译已通过：使用 devkitA64 GCC 16.1.0、libnx 4.12.0 与对应 portlibs，在 Windows 上生成 AArch64 ELF，并封装包含 NACP 应用信息和默认图标的 `galgame-cloud-sync.nro`；NRO 文件头与资源边界校验通过。独立 SDK 和本地构建脚本位于被 Git 忽略的 `.reports/`。
  - Windows 宿主机核心、平台、界面控制器与跨语言互通测试均通过；MinGW 编译时需设置 `-D_POSIX_THREAD_SAFE_FUNCTIONS=200809L`，启用 `gmtime_r` 声明。
- **发布打包**：当前 Switch 应用信息 NACP 的版本为 `1.0.0`；本地发布构建使用 `-O2 -DNDEBUG` 并移除 ELF 调试符号，产物不包含临时构建时间日志。重新打包同版修复不会创建或移动 Git tag。
- **真机验证**：`acc:u1` 账号读取、`ns` 游戏列表读取与列表手柄导航可用，存档相对路径故障通过迭代深度路径实现处理。HTTPS 服务入口健康检查和证书验证通过；主机时间必须处于证书有效期内，时间偏差会导致 TLS 校验失败。宿主平台回归覆盖根级、多层及同级文件的扫描、保护备份与源文件保留；真实存档写入提交、云端同步和恢复操作仍需单独验收。
