import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { CLOUD_DEFAULT_USER_ID, CLOUD_LIMITS } from '@savedata-sync/shared'
import { CloudServerError } from './errors.ts'

const RATE_LIMIT_WINDOW_MS = 60_000
const RATE_LIMIT_MAX_FAILURES = 20
const MAX_TRACKED_IPS = 4096

/** 认证通过后的请求上下文。 */
export interface AuthContext {
  readonly userId: string
}

/** 根据反向代理配置解析客户端源 IP。 */
export function resolveClientIp(request: IncomingMessage, isTrustProxy: boolean): string {
  if (isTrustProxy) {
    const forwarded = request.headers['x-forwarded-for']
    if (typeof forwarded === 'string') {
      const first = forwarded.split(',')[0]?.trim()
      if (first) {
        return first
      }
    }
  }
  return request.socket.remoteAddress ?? 'unknown'
}

/** 从请求头提取 Bearer Token 原文；格式不合法时返回 null。 */
export function extractBearerToken(request: IncomingMessage): string | null {
  const rawHeader = request.headers.authorization
  if (typeof rawHeader !== 'string') {
    return null
  }
  const match = /^Bearer\s+(\S+)$/i.exec(rawHeader.trim())
  const token = match?.[1]
  if (!token || token.length > CLOUD_LIMITS.maxTokenLength) {
    return null
  }
  return token
}

/** 按客户端 IP 追踪滑动窗口失败次数并拦截高频暴力尝试。 */
export class FailureRateLimiter {
  private readonly failures = new Map<string, number[]>()

  /** 若 clientIp 在窗口期内已达到上限则抛出 `busy`。 */
  assertAllowed(clientIp: string, now = Date.now()): void {
    this.pruneExpired(clientIp, now)
    const history = this.failures.get(clientIp)
    if (history && history.length >= RATE_LIMIT_MAX_FAILURES) {
      throw new CloudServerError(
        'busy',
        'Too many failed authentication attempts. Try again later.',
      )
    }
  }

  /** 记录一次失败尝试。 */
  recordFailure(clientIp: string, now = Date.now()): void {
    this.pruneExpired(clientIp, now)
    if (!this.failures.has(clientIp) && this.failures.size >= MAX_TRACKED_IPS) {
      this.failures.clear()
    }
    const existing = this.failures.get(clientIp) ?? []
    existing.push(now)
    this.failures.set(clientIp, existing)
  }

  /** 清除指定 IP 的失败计数。 */
  clear(clientIp: string): void {
    this.failures.delete(clientIp)
  }

  private pruneExpired(clientIp: string, now: number): void {
    const timestamps = this.failures.get(clientIp)
    if (!timestamps) {
      return
    }
    const cutoff = now - RATE_LIMIT_WINDOW_MS
    const retained = timestamps.filter((time) => time > cutoff)
    if (retained.length === 0) {
      this.failures.delete(clientIp)
    } else {
      this.failures.set(clientIp, retained)
    }
  }
}

/** 校验静态 Bearer Token 并对连续鉴权失败的客户端 IP 限流。 */
export class TokenAuthenticator {
  private readonly expectedDigest: Buffer
  private readonly isTrustProxy: boolean
  private readonly limiter = new FailureRateLimiter()

  constructor(apiToken: string, isTrustProxy: boolean) {
    this.expectedDigest = createHash('sha256').update(apiToken, 'utf8').digest()
    this.isTrustProxy = isTrustProxy
  }

  /**
   * 校验 HTTP 请求的 Bearer Token；失败超过上限返回 busy，认证失败返回 unauthorized。
   *
   * @throws CloudServerError 限流或鉴权失败时抛出。
   */
  authenticate(request: IncomingMessage, now = Date.now()): AuthContext {
    const clientIp = resolveClientIp(request, this.isTrustProxy)
    this.limiter.assertAllowed(clientIp, now)

    const token = extractBearerToken(request)
    if (!token) {
      this.limiter.recordFailure(clientIp, now)
      throw new CloudServerError('unauthorized', 'Invalid authorization token.')
    }

    const candidateDigest = createHash('sha256').update(token, 'utf8').digest()
    if (!timingSafeEqual(candidateDigest, this.expectedDigest)) {
      this.limiter.recordFailure(clientIp, now)
      throw new CloudServerError('unauthorized', 'Invalid authorization token.')
    }

    this.limiter.clear(clientIp)
    return { userId: CLOUD_DEFAULT_USER_ID }
  }
}
