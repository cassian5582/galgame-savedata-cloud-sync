# Debian 13 自托管云同步服务端部署指南

本文档按实际安装顺序记录在 Debian 13（及 Debian / Ubuntu 系 Linux）云服务器上部署自托管云同步服务端的完整流程：通过 Docker Compose 运行服务端容器，使用 Nginx 在 `8443` 端口提供 HTTPS 反向代理，并通过 `acme.sh` 与 Let's Encrypt `shortlived` 配置自动签发及续期公网 IP 证书（无需域名与备案）。

应用使用说明见 [README](../README.md)，部署脚本参数、环境变量与客户端接入方法见[自托管云同步部署与接入](cloud-sync.md)。

## 目录

- [1. 安全组与环境准备](#1-安全组与环境准备)
- [2. 配置 Docker 镜像源并拉取代码](#2-配置-docker-镜像源并拉取代码)
- [3. 一键部署云同步服务端容器](#3-一键部署云同步服务端容器)
- [4. 安装 Nginx 并配置 80 端口验证路径](#4-安装-nginx-并配置-80-端口验证路径)
- [5. 安装 acme.sh 并签发 Let's Encrypt 公网 IP 证书](#5-安装-acmesh-并签发-lets-encrypt-公网-ip-证书)
- [6. 配置 Nginx 8443 端口 HTTPS 反向代理](#6-配置-nginx-8443-端口-https-反向代理)
- [7. 验证服务并接入桌面端](#7-验证服务并接入桌面端)
- [8. 常用运维与常见故障排查](#8-常用运维与常见故障排查)

## 1. 安全组与环境准备

在云厂商控制台的实例 **安全组 → 入方向** 添加两条放行规则（不需要放行 `443` 或 `8787`）：

| 协议 | 端口 | 授权对象（源 IP） | 用途 |
| --- | --- | --- | --- |
| TCP | `80` | `0.0.0.0/0` | Let's Encrypt HTTP-01 验证与定时自动续期（不能只限单机 IP） |
| TCP | `8443` | `0.0.0.0/0` | 桌面端 HTTPS 访问入口 |

确认服务器已安装 `docker`、`docker compose`（v2）和 `git`。

## 2. 配置 Docker 镜像源并拉取代码

如果服务器无法直连 Docker Hub 拉取基础镜像 `node:22-alpine`，先配置 `/etc/docker/daemon.json` 并重启 Docker：

```bash
sudo mkdir -p /etc/docker
sudo tee /etc/docker/daemon.json >/dev/null <<'EOF'
{
  "registry-mirrors": [
    "https://docker.m.daocloud.io",
    "https://docker.1ms.run",
    "https://docker.xuanyuan.me"
  ]
}
EOF

sudo systemctl daemon-reload
sudo systemctl restart docker
docker pull node:22-alpine
```

拉取本仓库代码并进入仓库根目录（将 `<REPO_URL>` 替换为实际仓库地址）：

```bash
git clone <REPO_URL> ~/galgame-savedata-cloud-sync
cd ~/galgame-savedata-cloud-sync
```

## 3. 一键部署云同步服务端容器

运行一键部署脚本：

```bash
./apps/cloud-server/deploy.sh
```

脚本默认将容器端口绑定在本机回环 `127.0.0.1:8787`，自动生成 64 位十六进制随机访问令牌并以 `0600` 权限写入 `apps/cloud-server/.env`。待构建与健康检查完成后，再次确认回环接口已响应：

```bash
curl -s http://127.0.0.1:8787/api/v1/health
```

返回包含 `"cloudProtocolVersion":1` 的 JSON 即表示服务端容器就绪。

## 4. 安装 Nginx 并配置 80 端口验证路径

安装 Nginx、Curl 与 Socat；如果服务器启用了 `ufw`，放行 `80` 与 `8443` 端口：

```bash
sudo apt update
sudo apt install -y nginx curl socat

if sudo ufw status 2>/dev/null | grep -q "Status: active"; then
  sudo ufw allow 80/tcp
  sudo ufw allow 8443/tcp
fi
```

设定本次配置共用的临时变量（将占位符替换为实际公网 IP 与接收通知的邮箱）：

```bash
export SERVER_IP="<SERVER_IP>"
export ACME_EMAIL="<YOUR_EMAIL>"
```

创建证书与 ACME 验证目录，写入初始 `80` 端口站点配置（仅开放 `/.well-known/acme-challenge/` 供证书验证，其余请求返回 `404`）：

```bash
sudo mkdir -p /var/www/acme /etc/nginx/ssl/galgame-cloud

sudo tee /etc/nginx/sites-available/galgame-cloud >/dev/null <<'EOF'
server {
    listen 80;
    server_name _;

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/acme;
        default_type "text/plain";
    }

    location / {
        return 404;
    }
}
EOF

sudo rm -f /etc/nginx/sites-enabled/default
sudo ln -sf /etc/nginx/sites-available/galgame-cloud /etc/nginx/sites-enabled/galgame-cloud
sudo nginx -t && sudo systemctl reload nginx
```

在进入下一步签发证书前，确认 `80` 端口监听正常且公网可连：

```bash
# 服务器本机确认 Nginx 正在监听 0.0.0.0:80
ss -tlnp | grep ':80'
```

在本地电脑的 PowerShell 测试公网 `80` 端口连通性（应返回 `TcpTestSucceeded : True`）：

```powershell
Test-NetConnection -ComputerName <SERVER_IP> -Port 80
```

## 5. 安装 acme.sh 并签发 Let's Encrypt 公网 IP 证书

如果服务器直连 GitHub 被重置，改从 `acme.sh` 的 Gitee 官方镜像克隆安装（安装时会自动写入定时续期任务）：

```bash
sudo apt install -y git
git clone --depth 1 https://gitee.com/neilpang/acme.sh.git /tmp/acme.sh
cd /tmp/acme.sh
./acme.sh --install -m "$ACME_EMAIL"
cd ~ && rm -rf /tmp/acme.sh
```

使用 Let's Encrypt 的 `shortlived` 配置为公网 IP 签发 EC-256 短期证书（有效期约 6 天，设定每 3 天自动续期）：

```bash
~/.acme.sh/acme.sh --issue \
  --server letsencrypt \
  --certificate-profile shortlived \
  --days 3 \
  -d "$SERVER_IP" \
  --webroot /var/www/acme \
  --keylength ec-256 \
  --force
```

将签发好的证书安装到 Nginx 目录，并配置续期后自动重载 Nginx：

```bash
~/.acme.sh/acme.sh --install-cert -d "$SERVER_IP" \
  --ecc \
  --key-file       /etc/nginx/ssl/galgame-cloud/server.key \
  --fullchain-file /etc/nginx/ssl/galgame-cloud/fullchain.pem \
  --reloadcmd      "systemctl reload nginx"
```

## 6. 配置 Nginx 8443 端口 HTTPS 反向代理

写入完整 Nginx 配置：`80` 端口只保留证书续期路径，`8443` 端口开启 TLS 并把请求流式转发给 `127.0.0.1:8787`（匹配云同步单文件 256 MiB 上限）：

```bash
sudo tee /etc/nginx/sites-available/galgame-cloud >/dev/null <<'EOF'
server {
    listen 80;
    server_name _;

    # 仅保留 80 端口的 ACME 路径供 Let's Encrypt 自动续期
    location ^~ /.well-known/acme-challenge/ {
        root /var/www/acme;
        default_type "text/plain";
    }

    location / {
        return 404;
    }
}

server {
    listen 8443 ssl;
    http2 on;
    server_name _;

    ssl_certificate     /etc/nginx/ssl/galgame-cloud/fullchain.pem;
    ssl_certificate_key /etc/nginx/ssl/galgame-cloud/server.key;
    ssl_protocols       TLSv1.2 TLSv1.3;

    client_max_body_size 260m;
    proxy_request_buffering off;
    proxy_read_timeout 300s;
    proxy_send_timeout 300s;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
EOF

sudo nginx -t && sudo systemctl reload nginx
```

## 7. 验证服务并接入桌面端

1. 验证 `8443` 端口的 HTTPS 健康检查接口：
   ```bash
   curl "https://${SERVER_IP}:8443/api/v1/health"
   ```
   返回包含 `"cloudProtocolVersion":1` 的 JSON 且无证书报错即说明反代配置成功。

2. 查看生成的访问令牌：
   ```bash
   grep '^CLOUD_API_TOKEN=' ~/galgame-savedata-cloud-sync/apps/cloud-server/.env
   ```

3. 打开桌面端 **“云同步”** 页面 → 添加服务器：
   - **服务器地址**：`https://<SERVER_IP>:8443`
   - **访问令牌**：填入上面输出的 `CLOUD_API_TOKEN`
   - 点击 **“测试连接”** 后保存，即可关联本机游戏并开始云端同步。

## 8. 常用运维与常见故障排查

### 常用运维命令

在 `~/galgame-savedata-cloud-sync/apps/cloud-server` 目录下执行：

```bash
# 查看云同步服务端容器日志
docker compose --env-file .env logs -f

# 重启云同步服务端容器
docker compose --env-file .env restart

# 停止容器（保留 cloud-data 数据目录）
docker compose --env-file .env down

# 查看已签发的证书与下次续期时间
~/.acme.sh/acme.sh --list
```

### 常见故障排查

| 现象 | 原因 | 处理方式 |
| --- | --- | --- |
| 构建容器时报错 `node:22-alpine ... i/o timeout` | 服务器无法直连 `registry-1.docker.io` | 按 [第 2 节](#2-配置-docker-镜像源并拉取代码) 配置 `/etc/docker/daemon.json` 镜像源，重启 Docker 并先 `docker pull node:22-alpine` |
| `curl https://get.acme.sh` 报错 `Connection reset by peer` | 安装脚本从 GitHub 下载归档被重置连接 | 按 [第 5 节](#5-安装-acmesh-并签发-lets-encrypt-公网-ip-证书) 从 Gitee 镜像克隆安装 `acme.sh` |
| ZeroSSL 签发报错 `IPv4 and IPv6 identifier types are not yet supported` | ZeroSSL ACME 接口已不支持 IPv4 / IPv6 标识 | 改用 Let's Encrypt 并传入 `--server letsencrypt --certificate-profile shortlived --days 3` |
| Let's Encrypt 报错 `Timeout during connect (likely firewall problem)` | 外部无法连通服务器的 `80` 端口 | 核对云安全组入方向已放行 TCP `80`（源 `0.0.0.0/0`），确认服务器 `ss -tlnp | grep ':80'` 正常监听且系统防火墙未拦截 |
