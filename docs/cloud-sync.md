# 自托管云同步部署与接入

服务端通过访问令牌管理云端游戏、差异文件传输与历史备份。桌面端、Android 端和 Switch 客户端可接入同一服务端。游戏的跨平台存档转换由服务端的 SaveBridge 工具完成，可在客户端选择对应游戏的转换工具。

本文介绍 Docker Compose、Node.js 部署及客户端接入。公网 IP 证书与 Nginx 的 Debian 13 配置流程见[公网 HTTPS 部署指南](cloud-server-deploy.md)。应用使用说明见[README](../README.md)，构建与签名说明见[开发指南](development.md)。

## 目录

- [Docker Compose 一键部署](#docker-compose-一键部署)
  - [1. 预览与部署](#1-预览与部署)
  - [2. 部署脚本参数](#2-部署脚本参数)
  - [3. 环境变量说明](#3-环境变量说明)
  - [4. 常用运维命令](#4-常用运维命令)
- [手动 Docker Compose 或 Node.js 部署](#手动-docker-compose-或-nodejs-部署)
  - [手动 Docker Compose](#手动-docker-compose)
  - [Node.js](#nodejs)
- [公网 HTTPS 反向代理](#公网-https-反向代理)
- [客户端接入](#客户端接入)

## Docker Compose 一键部署

在装有 Docker 与 Docker Compose v2 的 Linux 或 macOS 服务器上拉取本仓库后，在仓库根目录或 `apps/cloud-server/` 目录下执行 [`deploy.sh`](../apps/cloud-server/deploy.sh)。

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

[`apps/cloud-server/.env`](../apps/cloud-server/.env.example) 支持以下变量（非 `root` 用户运行时，若容器报 `/data` 权限不足，需执行 `sudo chown -R 1000:1000 <数据目录>` 匹配镜像内 `node` 用户的 UID/GID）：

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `CLOUD_API_TOKEN` | 无（必填） | 访问令牌；脚本会在缺失或为占位符时自动生成 |
| `CLOUD_SERVER_NAME` | `Galgame Cloud Sync` | 健康检查接口与桌面端展示的服务端名称 |
| `CLOUD_BACKUP_KEEP_COUNT` | `10` | 每款游戏在云端保留的历史备份份数 |
| `CLOUD_BIND_HOST` | `127.0.0.1` | 宿主机监听地址，建议保持回环并前置反向代理 |
| `CLOUD_HOST_PORT` | `8787` | 宿主机映射端口 |
| `CLOUD_HOST_DATA_DIR` | `./cloud-data` | 挂载到容器 `/data` 的宿主机目录 |
| `CLOUD_HOST_CONVERTERS_DIR` | `./savebridge` | 挂载到容器 `/savebridge` 的转换工具目录 |
| `CLOUD_CONVERTERS_REPO_URL` | `https://github.com/cassian5582/SaveBridge.git` | 在线更新转换工具时使用的仓库 |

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

### 手动 Docker Compose

```bash
cd apps/cloud-server
cp .env.example .env
# 将 openssl rand -hex 32 的输出填入 .env 的 CLOUD_API_TOKEN
mkdir -p cloud-data
chown -R 1000:1000 cloud-data
docker compose up -d --build
```

### Node.js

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

## 客户端接入

1. 打开桌面端或 Android 端的“云同步”页面，点击添加云服务器。
2. 填入服务地址（例如 `https://saves.example.com`）与 `.env` 中的 `CLOUD_API_TOKEN`，点击 **“测试连接”** 后保存。若地址为非本机或非内网的明文 `http://`，界面会给出风险提示。
3. 在“云同步”页面或各游戏的 **“游戏设置”** 页，为本机游戏绑定或新建对应的云端游戏，或直接从云服务器导入本机尚未创建的游戏。
4. 退出正在运行的游戏后发起云同步，在预览抽屉确认方向（上传到云端 / 下载到本机）与差异文件后开始传输。传输按预览页的备份选项执行，上传时校验服务端 `revision`，避免覆盖其他设备已经提交的修改。
5. 点击云端游戏的 **“云端备份”** 可浏览历史轮次、下载恢复到本机，或直接在云端执行版本回滚与删除。
