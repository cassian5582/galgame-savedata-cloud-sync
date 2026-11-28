# 自托管云同步更新与部署说明

本文档说明本轮新增的**自托管云服务器存档同步**功能、仓库忽略规则更新，以及服务端 Docker Compose 部署与桌面端接入方法。应用基础功能见 [README](README.md)，开发环境配置见 [开发指南](docs/development.md)。

## 目录

- [本轮更新内容](#本轮更新内容)
- [Docker Compose 一键部署](#docker-compose-一键部署)
- [手动 Docker Compose 或 Node.js 部署](#手动-docker-compose-或-nodejs-部署)
- [公网 HTTPS 反向代理](#公网-https-反向-代理)
- [桌面端接入步骤](#桌面端接入步骤)
- [已验证范围与未测项](#已验证范围与未测项)

## 本轮更新内容

本轮工作围绕“自托管云端存档同步（一期：协议、服务端与桌面端）”完成以下变更，已全部提交至本地 `main` 分支并包含如下模块：

| 模块 | 主要路径 | 说明 |
| --- | --- | --- |
| 共享协议与校验 | `apps/shared/src/cloud/`、`apps/shared/src/ui/plan/SyncPlanSummary.tsx`、`apps/shared/src/i18n/messages/` | 定义云同步 REST 协议常量、DTO、URL 与公网明文 HTTP 判定、`unauthorized` 与 `revision-conflict` 错误码、配置迁移链、同步计划云端图标及 4 套语言文本 |
| 自托管云同步服务端 | `apps/cloud-server/` | 基于 Node.js 与 TypeScript 的独立 REST 服务：Bearer Token 常量时间校验与 IP 限流、游戏与封面 CRUD、事务式增量上传（保留 `modifiedAt`）、乐观锁 `revision` 冲突检查、云端历史备份轮换与回滚 |
| 容器与一键部署 | `apps/cloud-server/Dockerfile`、`docker-compose.yml`、`.env.example`、`deploy.sh` | 多阶段构建 Node 22 Alpine 镜像，提供默认回环端口映射、持久化卷挂载与一键部署脚本 |
| 桌面端云同步后端 | `apps/desktop/src/backend/cloud-*.ts`、`apps/desktop/src/bridge/cloud-bridge.ts` | 服务器配置（`cloud-servers.json`）与凭据（`cloud-secrets.json`，权限 `0600`）分离存储，不向界面返回令牌原文；支持双向同步、校验和核对与写入前保护备份 |
| 桌面端云同步界面 | `apps/desktop/src/renderer/src/features/cloud/`、`GameSettingsPage.tsx` | 新增“云同步”页面，提供服务器管理、测试连接、云端游戏创建/绑定/导入、同步预览抽屉，以及云端备份下载恢复、云端回滚和删除界面 |
| 仓库忽略与文本检查 | `.gitignore`、`.dockerignore`、`.prettierignore`、`scripts/check-text.mjs` | 忽略服务端本地数据目录（`cloud-data/`、`data/`）、`.env`、`docker-compose.override.yml` 与系统临时文件，精简 Docker 构建上下文，并将 `.sh` 与 `.dockerignore` 纳入 UTF-8 与 LF 检查 |
| 项目记忆文档 | `.project-memory/` | 补充 `ADR-0008` 架构决策与云同步接口约定，更新代码地图与模块状态 |

## Docker Compose 一键部署

在装有 Docker 与 Docker Compose v2 的 Linux 或 macOS 服务器上拉取本仓库后，在仓库根目录或 `apps/cloud-server/` 目录下执行 [`deploy.sh`](apps/cloud-server/deploy.sh)。

### 1. 预览与部署

```bash
# 先预览计划写入的 .env 配置、数据目录和 Docker Compose 命令（不改动文件）
./apps/cloud-server/deploy.sh --dry-run

# 使用默认配置一键构建并启动（仅监听 127.0.0.1:8787，首次自动生成 64 位十六进制随机令牌）
./apps/cloud-server/deploy.sh
```

自定义名称、端口、备份份数或数据目录示例：

```bash
./apps/cloud-server/deploy.sh \
  --port 9000 \
  --name "我的云端存档库" \
  --keep-count 20 \
  --data-dir /var/lib/galgame-cloud-data
```

查看运行后生成的访问令牌：

```bash
grep '^CLOUD_API_TOKEN=' apps/cloud-server/.env
```

### 2. 部署脚本参数

| 参数 | 说明 |
| --- | --- |
| `-h`, `--help` | 显示命令行帮助并退出 |
| `--dry-run` | 仅打印配置与执行计划，不创建文件或启动容器 |
| `--name <名称>` | 设置服务端名称（不超过 128 个字符，默认 `Galgame Cloud Sync`） |
| `--keep-count <份数>` | 设置每款游戏保留的云端历史备份份数（`1` 到 `4096`，默认 `10`） |
| `--bind-host <地址>` | 设置宿主机监听地址（默认 `127.0.0.1`） |
| `--port <端口>` | 设置宿主机映射端口（`1` 到 `65535`，默认 `8787`） |
| `--data-dir <目录>` | 设置宿主机持久化数据目录（默认 `./cloud-data`） |
| `--token <令牌>` | 显式指定访问令牌；省略时复用已有 `.env` 或自动生成随机令牌 |
| `--rotate-token` | 即使 `.env` 已有令牌，也重新生成新的随机令牌 |
| `--no-build` | 跳过 `--build`，复用本地已有镜像直接启动 |
| `--skip-health-check` | 启动容器后跳过 `/api/v1/health` 轮询检查 |

### 3. 环境变量说明

[`apps/cloud-server/.env`](apps/cloud-server/.env.example) 支持以下变量（非 `root` 用户运行时，若容器报 `/data` 权限不足，需执行 `sudo chown -R 1000:1000 <数据目录>` 匹配镜像内 `node` 用户的 UID/GID）：

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `CLOUD_API_TOKEN` | 无（必填） | 访问令牌；脚本会在缺失或为占位符时自动生成 |
| `CLOUD_SERVER_NAME` | `Galgame Cloud Sync` | 健康检查接口与桌面端展示的服务端名称 |
| `CLOUD_BACKUP_KEEP_COUNT` | `10` | 每款游戏在云端保留的历史备份份数 |
| `CLOUD_BIND_HOST` | `127.0.0.1` | 宿主机监听地址，建议保持回环并前置反向代理 |
| `CLOUD_HOST_PORT` | `8787` | 宿主机映射端口 |
| `CLOUD_HOST_DATA_DIR` | `./cloud-data` | 挂载到容器 `/data` 的宿主机目录 |

### 4. 常用运维命令

在 `apps/cloud-server/` 目录下执行：

```bash
# 查看容器日志
docker compose --env-file .env logs -f

# 重启服务
docker compose --env-file .env restart

# 停止并移除容器（保留 cloud-data 数据目录）
docker compose --env-file .env down

# 验证健康检查接口
curl http://127.0.0.1:8787/api/v1/health
```

## 手动 Docker Compose 或 Node.js 部署

不使用脚本时，也可按以下任一方式部署。

**手动 Docker Compose：**

```bash
cd apps/cloud-server
cp .env.example .env
# 将 openssl rand -hex 32 的输出填入 .env 的 CLOUD_API_TOKEN
mkdir -p cloud-data
chown -R 1000:1000 cloud-data
docker compose up -d --build
```

**直接使用 Node.js 22+（不用 Docker）：**

```bash
pnpm install --frozen-lockfile
pnpm --filter @savedata-sync/cloud-server build

CLOUD_API_TOKEN="$(openssl rand -hex 32)" \
CLOUD_DATA_DIR="/var/lib/galgame-cloud-data" \
CLOUD_PORT=8787 \
CLOUD_SERVER_NAME="Galgame Cloud Sync" \
node apps/cloud-server/dist/index.mjs
```

首次启动会自动初始化数据目录、`users/` 子目录以及带唯一 `serverId` 的 `server.json`，无需额外建库命令。

## 公网 HTTPS 反向代理

`docker-compose.yml` 默认绑定 `127.0.0.1:8787` 并启用 `CLOUD_TRUST_PROXY=true`。从公网连接时，建议使用 Caddy、Nginx 或 Traefik 终结 TLS 并转发到 `127.0.0.1:8787`。

以 Caddy 为例：

```caddyfile
saves.example.com {
  reverse_proxy 127.0.0.1:8787
}
```

以 Nginx 为例，需确保关闭对大文件上传体大小的限制或放宽至同步上限（单文件最高 256 MiB）：

```nginx
server {
  listen 443 ssl http2;
  server_name saves.example.com;

  client_max_body_size 260m;

  location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

## 桌面端接入步骤

1. 打开桌面端左侧导航的 **“云同步”** 页面，点击添加云服务器。
2. 填入服务地址（例如 `https://saves.example.com`）与 `.env` 中的 `CLOUD_API_TOKEN`，点击 **“测试连接”** 后保存。若地址为非本机或非内网的明文 `http://`，界面会给出风险提示。
3. 在“云同步”页面或各游戏的 **“游戏设置”** 页，为本机游戏绑定或新建对应的云端游戏，或直接从云服务器导入本机尚未创建的游戏。
4. 退出正在运行的游戏后发起云同步，在预览抽屉确认方向（上传到云端 / 下载到本机）与差异文件后开始传输。写入本机前会先生成本地保护备份，上传会先校验服务端 `revision` 并在云端自动生成历史备份轮次。
5. 点击云端游戏的 **“云端备份”** 可浏览历史轮次、下载恢复到本机，或直接在云端执行版本回滚与删除。

## 已验证范围与未测项

- **已验证**：
  - 共享包、云服务端与桌面端类型检查、ESLint、Prettier 与构建全部通过。
  - 云服务端与桌面端回环 HTTP 集成测试（9/9 通过）与共享包/桌面端非网络测试（50/50 通过）。
  - `deploy.sh` 语法检查、`--help`、`--dry-run`、参数校验、`.gitignore` 规则校验及临时目录模拟流程通过；`check-text.mjs` 文本编码检查通过。
- **未测项与范围说明**：
  - 当前开发机器未安装 `docker` CLI，尚未执行真实的 Docker 镜像构建与容器启停实测。
  - 桌面端“云同步”图形界面尚未在 Windows / Linux 实机窗口中人工操作走查。
  - 移动端（Android）云同步适配属于后续阶段，本期未包含；服务端当前为单用户模式（存储路径已按 `users/<userId>/` 预留多用户隔离）。
