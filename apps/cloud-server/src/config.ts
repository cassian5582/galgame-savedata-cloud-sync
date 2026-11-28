import { resolve } from 'node:path'
import { CLOUD_LIMITS, isBackupKeepCount } from '@savedata-sync/shared'
import type { CloudAuthMode, CloudServerLimits } from '@savedata-sync/shared'
import type { CloudSmtpConfig } from './mailer.ts'

const DEFAULT_SMTP_PORT = 465
const DEFAULT_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000

/** 云服务端运行时配置。 */
export interface CloudServerConfig {
  readonly host: string
  readonly port: number
  readonly dataDir: string
  readonly apiToken: string
  readonly serverName: string
  readonly backupKeepCount: number
  readonly isTrustProxy: boolean
  readonly limits: CloudServerLimits
  readonly authMode?: CloudAuthMode
  readonly smtp?: CloudSmtpConfig | null
  readonly monthlyDownloadQuotaBytes?: number | null
  readonly sessionTtlMs?: number
}

function parsePositiveInt(
  rawValue: string | undefined,
  fallback: number,
  name: string,
  max?: number,
): number {
  if (rawValue === undefined || rawValue.trim() === '') {
    return fallback
  }
  const trimmed = rawValue.trim()
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${name} must be a positive integer.`)
  }
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed) || parsed < 1 || (max !== undefined && parsed > max)) {
    throw new Error(`${name} is out of range.`)
  }
  return parsed
}

function parseAuthMode(rawValue: string | undefined): CloudAuthMode {
  const trimmed = rawValue?.trim().toLowerCase()
  if (!trimmed || trimmed === 'token') {
    return 'token'
  }
  if (trimmed === 'account') {
    return 'account'
  }
  throw new Error('CLOUD_AUTH_MODE must be "token" or "account".')
}

function loadSmtpConfig(env: NodeJS.ProcessEnv): CloudSmtpConfig | null {
  const host = env.CLOUD_SMTP_HOST?.trim() ?? ''
  if (!host) {
    return null
  }
  const port = parsePositiveInt(env.CLOUD_SMTP_PORT, DEFAULT_SMTP_PORT, 'CLOUD_SMTP_PORT', 65535)
  const user = env.CLOUD_SMTP_USER?.trim() ?? ''
  const pass = env.CLOUD_SMTP_PASS?.trim() ?? ''
  const from = env.CLOUD_SMTP_FROM?.trim() ?? ''
  if (!user || !pass || !from) {
    throw new Error(
      'CLOUD_SMTP_USER, CLOUD_SMTP_PASS, and CLOUD_SMTP_FROM are required when CLOUD_SMTP_HOST is set.',
    )
  }
  return { host, port, user, pass, from }
}

/**
 * 从环境变量加载并校验云服务端配置。
 *
 * @throws Error 认证模式为 `token` 时缺少 `CLOUD_API_TOKEN`，或配置值超出允许范围时抛出。
 */
export function loadCloudServerConfig(env: NodeJS.ProcessEnv): CloudServerConfig {
  const authMode = parseAuthMode(env.CLOUD_AUTH_MODE)
  const apiToken = env.CLOUD_API_TOKEN?.trim() ?? ''
  if (
    authMode === 'token' &&
    (apiToken.length === 0 || apiToken.length > CLOUD_LIMITS.maxTokenLength)
  ) {
    throw new Error(
      `CLOUD_API_TOKEN is required and must be 1–${CLOUD_LIMITS.maxTokenLength} characters.`,
    )
  }
  if (apiToken.length > CLOUD_LIMITS.maxTokenLength) {
    throw new Error(`CLOUD_API_TOKEN must be at most ${CLOUD_LIMITS.maxTokenLength} characters.`)
  }
  const host = env.CLOUD_HOST?.trim() || '0.0.0.0'
  const port = parsePositiveInt(env.CLOUD_PORT, 8787, 'CLOUD_PORT', 65535)
  const dataDir = resolve(env.CLOUD_DATA_DIR?.trim() || './data')
  const serverName = env.CLOUD_SERVER_NAME?.trim() || 'Galgame Cloud Sync'
  if (serverName.length > CLOUD_LIMITS.maxNameLength) {
    throw new Error(`CLOUD_SERVER_NAME must be at most ${CLOUD_LIMITS.maxNameLength} characters.`)
  }
  const backupKeepCount = parsePositiveInt(
    env.CLOUD_BACKUP_KEEP_COUNT,
    CLOUD_LIMITS.defaultBackupKeepCount,
    'CLOUD_BACKUP_KEEP_COUNT',
  )
  if (!isBackupKeepCount(backupKeepCount)) {
    throw new Error('CLOUD_BACKUP_KEEP_COUNT is outside the allowed retention range.')
  }
  const trustProxyRaw = env.CLOUD_TRUST_PROXY?.trim().toLowerCase()
  const isTrustProxy = trustProxyRaw === '1' || trustProxyRaw === 'true'
  const smtp = loadSmtpConfig(env)
  const monthlyDownloadQuotaBytes =
    env.CLOUD_MONTHLY_DOWNLOAD_QUOTA_BYTES?.trim() !== undefined &&
    env.CLOUD_MONTHLY_DOWNLOAD_QUOTA_BYTES.trim() !== ''
      ? parsePositiveInt(
          env.CLOUD_MONTHLY_DOWNLOAD_QUOTA_BYTES,
          0,
          'CLOUD_MONTHLY_DOWNLOAD_QUOTA_BYTES',
        )
      : null

  const limits: CloudServerLimits = {
    maxFiles: parsePositiveInt(env.CLOUD_MAX_FILES, CLOUD_LIMITS.maxFiles, 'CLOUD_MAX_FILES'),
    maxFileBytes: parsePositiveInt(
      env.CLOUD_MAX_FILE_BYTES,
      CLOUD_LIMITS.maxFileBytes,
      'CLOUD_MAX_FILE_BYTES',
    ),
    maxTotalFileBytes: parsePositiveInt(
      env.CLOUD_MAX_TOTAL_FILE_BYTES,
      CLOUD_LIMITS.maxTotalFileBytes,
      'CLOUD_MAX_TOTAL_FILE_BYTES',
    ),
    maxJsonBytes: parsePositiveInt(
      env.CLOUD_MAX_JSON_BYTES,
      CLOUD_LIMITS.maxJsonBytes,
      'CLOUD_MAX_JSON_BYTES',
    ),
    maxPosterBytes: parsePositiveInt(
      env.CLOUD_MAX_POSTER_BYTES,
      CLOUD_LIMITS.maxPosterBytes,
      'CLOUD_MAX_POSTER_BYTES',
    ),
    transactionLifetimeMs: parsePositiveInt(
      env.CLOUD_TRANSACTION_LIFETIME_MS,
      CLOUD_LIMITS.transactionLifetimeMs,
      'CLOUD_TRANSACTION_LIFETIME_MS',
    ),
    defaultBackupKeepCount: backupKeepCount,
  }

  return {
    host,
    port,
    dataDir,
    apiToken,
    serverName,
    backupKeepCount,
    isTrustProxy,
    limits,
    authMode,
    smtp,
    monthlyDownloadQuotaBytes,
    sessionTtlMs: DEFAULT_SESSION_TTL_MS,
  }
}
