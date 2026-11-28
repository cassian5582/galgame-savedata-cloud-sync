---
doc_type: adr
status: accepted
updated: 2026-11-28
tags: [决策, 云同步, 官方服务器, 账号, 流量, TLS]
---

# ADR-0010 官方服务器账号体系、自签公钥固定与下载流量统计

## 目录

- [状态](#状态)
- [替代关系](#替代关系)
- [背景](#背景)
- [决策](#决策)
  - [官方服务器入口与 TLS 证书信任](#官方服务器入口与-tls-证书信任)
  - [双认证模式与邮箱账号体系](#双认证模式与邮箱账号体系)
  - [已使用下载流量统计](#已使用下载流量统计)
  - [分阶段交付与安全边界](#分阶段交付与安全边界)
- [原因](#原因)
- [影响](#影响)
- [相关文件](#相关文件)

## 状态

accepted。在保留自托管单用户模式不变的前提下，新增官方服务器快捷入口、多用户邮箱账号认证与下载出网流量统计，并补齐 Android 端与 Switch 端支持。

## 替代关系

| 被替代 ADR | 原路径 | 原因 |
| --- | --- | --- |
| 无 | 无 | 扩展 [ADR-0008](ADR-0008-cloud-sync-server.md) 的多用户目录预留，落地账号认证与流量计量，不破坏已有自托管 `token` 模式 |

## 背景

- 已有云服务端使用全局静态 `CLOUD_API_TOKEN`，适合个人自建单用户部署；面向多用户共用的官方服务器需要独立账号隔离、注册/登录与防刷配额。
- 官方服务端位于无需 ICP 备案的纯公网 IP + `:8443` HTTPS 端口，无法使用标准 80/443 域名自动签发公共 CA 证书；直接关闭 TLS 校验会暴露公网登录密码与会话令牌。
- 云服务器需要统计每个账号的实际下载出网字节（服务器下发存档文件、备份文件与封面的响应字节），以便向使用者展示已使用下载流量并按月设置配额上限。

## 决策

### 官方服务器入口与 TLS 证书信任

1. 在 `apps/shared/src/cloud/official-server.ts` 集中定义官方服务器快捷入口元数据（ID、展示名 `官方服务器`、HTTPS 地址及公开 CA 公钥 PEM 常量）。
2. 提供生成长期自签 CA 与带 IP SAN 服务器证书的运维脚本（私钥严格留在部署机本地，不进入 Git）；客户端仅针对匹配官方服务器地址的连接固定信任该公开 CA 公钥，其余自托管地址继续走系统默认 CA 校验。
3. 官方服务器地址、名称与公开 CA 证书均属于客户端运行可观测的公开通信入口，不试图通过源码混淆隐藏；真正鉴权与资源边界由服务端个人会话令牌、限流与配额守卫保证。

### 双认证模式与邮箱账号体系

4. `GET /api/v1/health` 增加可选字段 `authMode`（`'token' | 'account'`）与 `isEmailVerificationRequired`：
   - **自托管服务器（`token` 模式）**：维持现有静态 Bearer API Token 流程不变。
   - **官方服务器（`account` 模式）**：支持通过 `/api/v1/auth/send-code`、`/api/v1/auth/register`、`/api/v1/auth/login`、`/api/v1/auth/reset-password`、`/api/v1/auth/logout` 进行邮箱验证码注册、密码登录与重置密码。
5. 账号密码使用 `node:crypto` 的 `scrypt` 配合每用户独立随机盐值做慢哈希存储；验证码 6 位数字、有效期 10 分钟、单邮箱 60 秒冷却并按 IP 限流；登录成功签发个人会话令牌（服务端仅存 SHA-256 摘要），复用现有 `Authorization: Bearer <token>` 请求头接入全部同步与备份接口，实现 `users/<userId>/games/` 目录级物理隔离。
6. 验证码邮件通过标准 SMTPS（465 端口，由服务端环境变量配置发信主机、端口与凭据，兼容个人域名 DNS 与阿里云邮件推送或第三方发信服务）发送；未配置 SMTP 时允许在开发与测试环境下直接完成注册以便联调。

### 已使用下载流量统计

7. 服务端为每个用户维护下载出网流量账本（按 UTC 自然月 `YYYY-MM` 记录 `monthlyDownloadedBytes`，并累计 `totalDownloadedBytes` 与可选月度配额 `monthlyQuotaBytes`）。
8. 在文件下载、备份文件下载与封面下载响应成功发送后累加实际字节数；当月用量达到或超出配额上限时拒绝继续下载并返回受控错误，通过 `GET /api/v1/account/me` 返回最新账号与用量摘要供客户端界面展示。

### 分阶段交付与安全边界

9. 按“共享契约与架构决策 → 云服务端 → 桌面端（Windows / Linux）→ Android 端（补齐云同步、官方服务器与游戏库排序判重）→ Switch 端”依次推进。
10. 未配置正式官方自签 CA 公钥证书与真实邮件服务前，真机与公网连通测试保持明确缺口记录。

## 原因

- 固定自签 CA 公钥相比关闭证书校验安全性更强，也不受公网 80 端口 HTTP-01 续期限制。
- 双 `authMode` 设计让已有自托管用户零迁移成本，同时让官方服务器平滑升级为多用户隔离。
- 复用 Bearer Session Token 对桌面端（Sidecar）、Android（Java 原生层）与 Switch（C++ `libcurl`）接入成本最低。

## 影响

- 自托管桌面配置 `cloud-servers.json` v1 仅通过可选字段向后兼容扩展，不触发破坏性格式升级。
- 运维更换官方服务器自签证书时，须同步更新公开 CA 常量并发布新版客户端。

## 相关文件

- `apps/shared/src/cloud/official-server.ts`、`apps/shared/src/cloud/cloud-contracts.ts`、`apps/shared/src/cloud/cloud-validation.ts`
- `apps/cloud-server/src/`
- `apps/desktop/`、`apps/mobile/`、`apps/switch/`
