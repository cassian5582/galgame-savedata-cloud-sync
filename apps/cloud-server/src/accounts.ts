import {
  createHash,
  randomBytes,
  randomInt,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { dirname, join } from 'node:path'
import {
  CLOUD_LIMITS,
  isCloudEmail,
  isCloudPassword,
  isCloudVerificationCode,
} from '@savedata-sync/shared'
import type {
  CloudAccountProfile,
  CloudAccountSummary,
  CloudAuthSessionResult,
  CloudTrafficUsage,
  CloudVerificationPurpose,
} from '@savedata-sync/shared'
import { FailureRateLimiter, extractBearerToken, resolveClientIp } from './auth.ts'
import type { AuthContext } from './auth.ts'
import type { CloudServerConfig } from './config.ts'
import { CloudServerError } from './errors.ts'
import { KeyedAsyncLock } from './locks.ts'
import type { EmailSender } from './mailer.ts'

const CODE_TTL_MS = 10 * 60 * 1000
const CODE_RESEND_COOLDOWN_MS = 60 * 1000
const MAX_CODE_ATTEMPTS = 5
const DEFAULT_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000
const SCRYPT_N = 16_384
const SCRYPT_R = 8
const SCRYPT_P = 1
const SCRYPT_KEY_LENGTH = 64

interface StoredUserRecord {
  readonly userId: string
  readonly email: string
  readonly passwordHash: string
  readonly createdAt: number
}

interface StoredUsersFile {
  readonly schemaVersion: 1
  readonly users: readonly StoredUserRecord[]
}

interface StoredSessionRecord {
  readonly tokenDigest: string
  readonly userId: string
  readonly createdAt: number
  readonly expiresAt: number
}

interface StoredSessionsFile {
  readonly schemaVersion: 1
  readonly sessions: readonly StoredSessionRecord[]
}

interface StoredUsageFile {
  readonly monthKey: string
  readonly monthlyDownloadedBytes: number
  readonly totalDownloadedBytes: number
}

interface PendingVerificationCode {
  readonly codeDigest: string
  readonly purpose: CloudVerificationPurpose
  readonly sentAt: number
  readonly expiresAt: number
  attempts: number
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

function currentMonthKey(now: number): string {
  return new Date(now).toISOString().slice(0, 7)
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function deriveScrypt(password: string, saltHex: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      saltHex,
      SCRYPT_KEY_LENGTH,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
      (error, derivedKey) => {
        if (error) {
          reject(error)
        } else {
          resolve(derivedKey)
        }
      },
    )
  })
}

async function hashPassword(password: string): Promise<string> {
  const saltHex = randomBytes(16).toString('hex')
  const derived = await deriveScrypt(password, saltHex)
  return `scrypt$${saltHex}$${derived.toString('hex')}`
}

async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const parts = encoded.split('$')
  if (parts.length !== 3 || parts[0] !== 'scrypt' || !parts[1] || !parts[2]) {
    return false
  }
  const actual = await deriveScrypt(password, parts[1])
  const expected = Buffer.from(parts[2], 'hex')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

async function readJsonOrDefault<TValue>(filePath: string, fallback: TValue): Promise<TValue> {
  try {
    const raw = await readFile(filePath, 'utf8')
    return JSON.parse(raw) as TValue
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      return fallback
    }
    throw new CloudServerError('io-failure', 'Failed to read server account state.', error)
  }
}

async function writeAtomicJson(filePath: string, value: unknown, mode: number): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.${randomUUID()}.tmp`
  await writeFile(tempPath, JSON.stringify(value, null, 2), { encoding: 'utf8', mode })
  await rename(tempPath, filePath)
}

/**
 * 管理官方多用户邮箱账号、独立随机盐 `scrypt` 凭据、个人会话令牌与下载出网流量账本。
 */
export class AccountStore {
  private readonly config: CloudServerConfig
  private readonly emailSender: EmailSender | null
  private readonly locks = new KeyedAsyncLock()
  private readonly rateLimiter = new FailureRateLimiter()
  private readonly usersPath: string
  private readonly sessionsPath: string
  private readonly usersByEmail = new Map<string, StoredUserRecord>()
  private readonly usersById = new Map<string, StoredUserRecord>()
  private readonly sessionsByDigest = new Map<string, StoredSessionRecord>()
  private readonly pendingCodes = new Map<string, PendingVerificationCode>()
  private isInitialized = false

  constructor(config: CloudServerConfig, emailSender: EmailSender | null = null) {
    this.config = config
    this.emailSender = emailSender
    this.usersPath = join(config.dataDir, 'accounts', 'users.json')
    this.sessionsPath = join(config.dataDir, 'accounts', 'sessions.json')
  }

  /** 是否配置了邮件发送器并强制校验邮箱验证码。 */
  isEmailVerificationRequired(): boolean {
    return this.emailSender !== null
  }

  /** 从磁盘加载账号、会话并清理已过期的会话条目；重复调用幂等。 */
  async initialize(now = Date.now()): Promise<void> {
    if (this.isInitialized) {
      return
    }
    await this.locks.runExclusive('accounts', async () => {
      if (this.isInitialized) {
        return
      }
      await mkdir(join(this.config.dataDir, 'accounts'), { recursive: true })
      const usersFile = await readJsonOrDefault<StoredUsersFile>(this.usersPath, {
        schemaVersion: 1,
        users: [],
      })
      for (const user of usersFile.users) {
        const norm = normalizeEmail(user.email)
        this.usersByEmail.set(norm, { ...user, email: norm })
        this.usersById.set(user.userId, { ...user, email: norm })
      }
      const sessionsFile = await readJsonOrDefault<StoredSessionsFile>(this.sessionsPath, {
        schemaVersion: 1,
        sessions: [],
      })
      for (const session of sessionsFile.sessions) {
        if (session.expiresAt > now) {
          this.sessionsByDigest.set(session.tokenDigest, session)
        }
      }
      this.isInitialized = true
    })
  }

  /** 生成并发送 6 位邮箱验证码，受发送冷却（60 秒）与客户端 IP 失败限流保护。 */
  async sendVerificationCode(
    rawEmail: string,
    purpose: CloudVerificationPurpose,
    clientIp: string,
    now = Date.now(),
  ): Promise<void> {
    await this.initialize(now)
    if (!this.emailSender) {
      throw new CloudServerError(
        'invalid-request',
        'Email verification is disabled on this server.',
      )
    }
    this.rateLimiter.assertAllowed(clientIp, now)
    const email = normalizeEmail(rawEmail)
    if (!isCloudEmail(email)) {
      throw new CloudServerError('invalid-request', 'Invalid email address.')
    }

    const hasAccount = this.usersByEmail.has(email)
    if (purpose === 'register' && hasAccount) {
      throw new CloudServerError('name-conflict', 'An account with this email already exists.')
    }
    if (purpose === 'reset-password' && !hasAccount) {
      throw new CloudServerError('not-found', 'Account not found.')
    }

    const existing = this.pendingCodes.get(email)
    if (existing && now - existing.sentAt < CODE_RESEND_COOLDOWN_MS) {
      throw new CloudServerError('busy', 'Please wait before requesting another verification code.')
    }

    const code = String(randomInt(0, 1_000_000)).padStart(CLOUD_LIMITS.verificationCodeLength, '0')
    await this.emailSender.sendVerificationCode(email, code, purpose)
    this.pendingCodes.set(email, {
      codeDigest: sha256Hex(code),
      purpose,
      sentAt: now,
      expiresAt: now + CODE_TTL_MS,
      attempts: 0,
    })
  }

  /** 注册新用户并返回首个个人会话令牌及用量快照。 */
  async register(
    rawEmail: string,
    password: string,
    verificationCode: string,
    clientIp: string,
    now = Date.now(),
  ): Promise<CloudAuthSessionResult> {
    await this.initialize(now)
    this.rateLimiter.assertAllowed(clientIp, now)
    const email = normalizeEmail(rawEmail)
    if (!isCloudEmail(email) || !isCloudPassword(password)) {
      throw new CloudServerError('invalid-request', 'Invalid email or password format.')
    }

    return await this.locks.runExclusive('accounts', async () => {
      if (this.usersByEmail.has(email)) {
        throw new CloudServerError('name-conflict', 'An account with this email already exists.')
      }
      if (this.isEmailVerificationRequired()) {
        this.verifyAndConsumeCode(email, 'register', verificationCode, clientIp, now)
      }
      const userId = randomUUID()
      const user: StoredUserRecord = {
        userId,
        email,
        passwordHash: await hashPassword(password),
        createdAt: now,
      }
      this.usersByEmail.set(email, user)
      this.usersById.set(userId, user)
      await this.persistUsersLocked()
      await this.ensureUserDirectories(userId, now)

      const session = await this.issueSessionLocked(userId, now)
      const usage = await this.getUsage(userId, now)
      this.rateLimiter.clear(clientIp)
      return {
        token: session.rawToken,
        expiresAt: session.record.expiresAt,
        account: { userId: user.userId, email: user.email, createdAt: user.createdAt },
        usage,
      }
    })
  }

  /** 验证邮箱与密码并签发新的个人会话令牌。 */
  async login(
    rawEmail: string,
    password: string,
    clientIp: string,
    now = Date.now(),
  ): Promise<CloudAuthSessionResult> {
    await this.initialize(now)
    this.rateLimiter.assertAllowed(clientIp, now)
    const email = normalizeEmail(rawEmail)
    if (!isCloudEmail(email) || !isCloudPassword(password)) {
      this.rateLimiter.recordFailure(clientIp, now)
      throw new CloudServerError('unauthorized', 'Invalid email or password.')
    }

    const user = this.usersByEmail.get(email)
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      this.rateLimiter.recordFailure(clientIp, now)
      throw new CloudServerError('unauthorized', 'Invalid email or password.')
    }

    const result = await this.locks.runExclusive('accounts', async () => {
      const session = await this.issueSessionLocked(user.userId, now)
      const usage = await this.getUsage(user.userId, now)
      return {
        token: session.rawToken,
        expiresAt: session.record.expiresAt,
        account: { userId: user.userId, email: user.email, createdAt: user.createdAt },
        usage,
      }
    })
    this.rateLimiter.clear(clientIp)
    return result
  }

  /** 通过邮箱验证码重置密码，同时吊销该账号既有全部会话令牌。 */
  async resetPassword(
    rawEmail: string,
    verificationCode: string,
    newPassword: string,
    clientIp: string,
    now = Date.now(),
  ): Promise<void> {
    await this.initialize(now)
    this.rateLimiter.assertAllowed(clientIp, now)
    if (!this.isEmailVerificationRequired()) {
      throw new CloudServerError('invalid-request', 'Password reset requires email verification.')
    }
    const email = normalizeEmail(rawEmail)
    if (!isCloudEmail(email) || !isCloudPassword(newPassword)) {
      throw new CloudServerError('invalid-request', 'Invalid email or password format.')
    }

    await this.locks.runExclusive('accounts', async () => {
      const existing = this.usersByEmail.get(email)
      if (!existing) {
        throw new CloudServerError('not-found', 'Account not found.')
      }
      this.verifyAndConsumeCode(email, 'reset-password', verificationCode, clientIp, now)
      const updated: StoredUserRecord = {
        ...existing,
        passwordHash: await hashPassword(newPassword),
      }
      this.usersByEmail.set(email, updated)
      this.usersById.set(existing.userId, updated)
      await this.persistUsersLocked()

      for (const [digest, session] of this.sessionsByDigest.entries()) {
        if (session.userId === existing.userId) {
          this.sessionsByDigest.delete(digest)
        }
      }
      await this.persistSessionsLocked(now)
    })
    this.rateLimiter.clear(clientIp)
  }

  /** 吊销当前 Bearer 会话令牌。 */
  async logout(rawToken: string, now = Date.now()): Promise<void> {
    await this.initialize(now)
    const digest = sha256Hex(rawToken)
    await this.locks.runExclusive('accounts', async () => {
      if (this.sessionsByDigest.delete(digest)) {
        await this.persistSessionsLocked(now)
      }
    })
  }

  /** 在 `account` 模式下校验 HTTP Bearer 会话令牌，过期或失效时拒绝。 */
  async authenticateSession(request: IncomingMessage, now = Date.now()): Promise<AuthContext> {
    await this.initialize(now)
    const clientIp = resolveClientIp(request, this.config.isTrustProxy)
    this.rateLimiter.assertAllowed(clientIp, now)

    const token = extractBearerToken(request)
    if (!token) {
      this.rateLimiter.recordFailure(clientIp, now)
      throw new CloudServerError('unauthorized', 'Invalid authorization token.')
    }

    const digest = sha256Hex(token)
    const session = this.sessionsByDigest.get(digest)
    if (!session || session.expiresAt <= now || !this.usersById.has(session.userId)) {
      if (session && session.expiresAt <= now) {
        this.sessionsByDigest.delete(digest)
      }
      this.rateLimiter.recordFailure(clientIp, now)
      throw new CloudServerError('unauthorized', 'Invalid or expired authorization token.')
    }

    this.rateLimiter.clear(clientIp)
    return { userId: session.userId }
  }

  /** 返回当前账号基本信息与按月/累计下载出网流量。 */
  async getAccountProfile(userId: string, now = Date.now()): Promise<CloudAccountProfile> {
    await this.initialize(now)
    const user = this.usersById.get(userId)
    const account: CloudAccountSummary = user
      ? { userId: user.userId, email: user.email, createdAt: user.createdAt }
      : { userId, email: 'default@token.local', createdAt: 0 }
    const usage = await this.getUsage(userId, now)
    return { account, usage }
  }

  /** 读取用户当前 UTC 月份与累计下载流量统计；跨月自动清零月计数值。 */
  async getUsage(userId: string, now = Date.now()): Promise<CloudTrafficUsage> {
    return await this.locks.runExclusive(`usage:${userId}`, async () => {
      const monthKey = currentMonthKey(now)
      const usagePath = join(this.config.dataDir, 'users', userId, 'usage.json')
      const stored = await readJsonOrDefault<StoredUsageFile>(usagePath, {
        monthKey,
        monthlyDownloadedBytes: 0,
        totalDownloadedBytes: 0,
      })
      const monthly = stored.monthKey === monthKey ? stored.monthlyDownloadedBytes : 0
      return {
        monthKey,
        monthlyDownloadedBytes: monthly,
        totalDownloadedBytes: stored.totalDownloadedBytes,
        monthlyQuotaBytes: this.config.monthlyDownloadQuotaBytes ?? null,
      }
    })
  }

  /** 检查本次下载发送后是否超过当月出网流量配额上限。 */
  async assertDownloadAllowed(
    userId: string,
    incomingBytes: number,
    now = Date.now(),
  ): Promise<void> {
    const quota = this.config.monthlyDownloadQuotaBytes ?? null
    if (quota === null) {
      return
    }
    const usage = await this.getUsage(userId, now)
    if (usage.monthlyDownloadedBytes + incomingBytes > quota) {
      throw new CloudServerError('resource-limit', 'Monthly download traffic quota exceeded.')
    }
  }

  /** 累加账号实际发送给客户端的下载字节数到持久账本。 */
  async recordDownloadedBytes(userId: string, bytes: number, now = Date.now()): Promise<void> {
    if (bytes <= 0) {
      return
    }
    await this.locks.runExclusive(`usage:${userId}`, async () => {
      const monthKey = currentMonthKey(now)
      const usagePath = join(this.config.dataDir, 'users', userId, 'usage.json')
      const stored = await readJsonOrDefault<StoredUsageFile>(usagePath, {
        monthKey,
        monthlyDownloadedBytes: 0,
        totalDownloadedBytes: 0,
      })
      const next: StoredUsageFile = {
        monthKey,
        monthlyDownloadedBytes:
          (stored.monthKey === monthKey ? stored.monthlyDownloadedBytes : 0) + bytes,
        totalDownloadedBytes: stored.totalDownloadedBytes + bytes,
      }
      await writeAtomicJson(usagePath, next, 0o600)
    })
  }

  private verifyAndConsumeCode(
    email: string,
    purpose: CloudVerificationPurpose,
    code: string,
    clientIp: string,
    now: number,
  ): void {
    const entry = this.pendingCodes.get(email)
    if (!entry || entry.purpose !== purpose || entry.expiresAt <= now) {
      this.pendingCodes.delete(email)
      this.rateLimiter.recordFailure(clientIp, now)
      throw new CloudServerError('unauthorized', 'Verification code is missing or expired.')
    }
    if (!isCloudVerificationCode(code)) {
      entry.attempts += 1
      this.rateLimiter.recordFailure(clientIp, now)
      if (entry.attempts >= MAX_CODE_ATTEMPTS) {
        this.pendingCodes.delete(email)
      }
      throw new CloudServerError('unauthorized', 'Invalid verification code.')
    }
    const actual = Buffer.from(sha256Hex(code), 'hex')
    const expected = Buffer.from(entry.codeDigest, 'hex')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      entry.attempts += 1
      this.rateLimiter.recordFailure(clientIp, now)
      if (entry.attempts >= MAX_CODE_ATTEMPTS) {
        this.pendingCodes.delete(email)
      }
      throw new CloudServerError('unauthorized', 'Invalid verification code.')
    }
    this.pendingCodes.delete(email)
  }

  private async ensureUserDirectories(userId: string, now: number): Promise<void> {
    await mkdir(join(this.config.dataDir, 'users', userId, 'games'), { recursive: true })
    const usagePath = join(this.config.dataDir, 'users', userId, 'usage.json')
    await writeAtomicJson(
      usagePath,
      {
        monthKey: currentMonthKey(now),
        monthlyDownloadedBytes: 0,
        totalDownloadedBytes: 0,
      },
      0o600,
    )
  }

  private async issueSessionLocked(
    userId: string,
    now: number,
  ): Promise<{ readonly rawToken: string; readonly record: StoredSessionRecord }> {
    const rawToken = randomBytes(32).toString('hex')
    const record: StoredSessionRecord = {
      tokenDigest: sha256Hex(rawToken),
      userId,
      createdAt: now,
      expiresAt: now + (this.config.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS),
    }
    this.sessionsByDigest.set(record.tokenDigest, record)
    await this.persistSessionsLocked(now)
    return { rawToken, record }
  }

  private async persistUsersLocked(): Promise<void> {
    const file: StoredUsersFile = {
      schemaVersion: 1,
      users: [...this.usersById.values()],
    }
    await writeAtomicJson(this.usersPath, file, 0o600)
  }

  private async persistSessionsLocked(now: number): Promise<void> {
    for (const [digest, session] of this.sessionsByDigest.entries()) {
      if (session.expiresAt <= now) {
        this.sessionsByDigest.delete(digest)
      }
    }
    const file: StoredSessionsFile = {
      schemaVersion: 1,
      sessions: [...this.sessionsByDigest.values()],
    }
    await writeAtomicJson(this.sessionsPath, file, 0o600)
  }
}
