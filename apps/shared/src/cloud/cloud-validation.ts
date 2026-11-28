import { isPosterHash } from '../poster/poster-contracts.ts'
import { isOpaqueId, isPortableFileName, isSha256 } from '../protocol/protocol.ts'
import {
  isSyncBackupReason,
  isSyncIncompleteBackup,
  isSyncSnapshot,
} from '../sync/sync-validation.ts'
import { isSyncPath, isUnsyncedFileName, syncNameKey } from '../sync/sync-paths.ts'
import { SYNC_LIMITS } from '../sync/sync-contracts.ts'
import { isBackupKeepCount } from '../sync/backup-retention.ts'
import {
  hasShape,
  isArrayOf,
  isByteCount,
  isNullable,
  isRecord,
  isText,
  isTimestamp,
} from '../validation/data-validation.ts'
import {
  CLOUD_LIMITS,
  CLOUD_PROTOCOL_VERSION,
  CLOUD_SECRETS_SCHEMA_VERSION,
  CLOUD_SERVERS_SCHEMA_VERSION,
} from './cloud-contracts.ts'
import type {
  CloudAccountProfile,
  CloudAccountSummary,
  CloudAuthMode,
  CloudAuthSessionResult,
  CloudBackupList,
  CloudBackupRestoreRequest,
  CloudBackupRestoreResult,
  CloudBackupSummary,
  CloudCreateTransactionRequest,
  CloudGameBinding,
  CloudGameSnapshot,
  CloudGameSummary,
  CloudHealthInfo,
  CloudLoginRequest,
  CloudRegisterRequest,
  CloudResetPasswordRequest,
  CloudSecretsConfig,
  CloudSendCodeRequest,
  CloudServerLimits,
  CloudServersConfig,
  CloudTrafficUsage,
  CloudTransactionCommitResult,
  CloudTransactionCreated,
  CloudUploadFileSpec,
  CloudVerificationPurpose,
  SavedCloudServer,
} from './cloud-contracts.ts'
import { normalizeCloudBaseUrl } from './cloud-url.ts'

function isCloudName(value: unknown): value is string {
  return isText(value) && value.length <= CLOUD_LIMITS.maxNameLength
}

function isPositiveLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isNormalizedCloudUrl(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false
  }
  try {
    return normalizeCloudBaseUrl(value) === value
  } catch {
    return false
  }
}

/** 返回没有云服务器和关联的空配置。 */
export function emptyCloudServersConfig(): CloudServersConfig {
  return {
    schemaVersion: CLOUD_SERVERS_SCHEMA_VERSION,
    servers: [],
    bindings: [],
  }
}

/** 返回没有保存令牌的空凭据配置。 */
export function emptyCloudSecretsConfig(): CloudSecretsConfig {
  return {
    schemaVersion: CLOUD_SECRETS_SCHEMA_VERSION,
    tokens: {},
  }
}

/** 校验云端游戏版本号：非负安全整数。 */
export function isCloudRevision(value: unknown): value is number {
  return isByteCount(value)
}

/** 校验云端传输允许的相对路径段数组：满足同步路径上限、可移植文件名，且末段不是跳过同步的文件名。 */
export function isCloudRelativePath(value: unknown): value is readonly string[] {
  if (!isSyncPath(value) || !value.every(isPortableFileName)) {
    return false
  }
  const last = value[value.length - 1]
  return last !== undefined && !isUnsyncedFileName(last)
}

/** 把相对路径段数组编码成 `/` 分隔的查询路径字符串。 */
export function encodeCloudRelativePath(path: readonly string[]): string {
  return path.join('/')
}

/**
 * 把 `/` 分隔的相对路径字符串解码并校验为路径段数组。
 *
 * @returns 路径包含空段、越界或非法文件名时返回 null。
 */
export function decodeCloudRelativePath(value: string): readonly string[] | null {
  if (value.length === 0 || value.includes('\\')) {
    return null
  }
  const segments = value.split('/')
  return isCloudRelativePath(segments) ? segments : null
}

/** 校验云服务端对外声明的上限对象。 */
export function isCloudServerLimits(value: unknown): value is CloudServerLimits {
  return (
    hasShape(value, [
      'maxFiles',
      'maxFileBytes',
      'maxTotalFileBytes',
      'maxJsonBytes',
      'maxPosterBytes',
      'transactionLifetimeMs',
      'defaultBackupKeepCount',
    ]) &&
    isPositiveLimit(value.maxFiles) &&
    isPositiveLimit(value.maxFileBytes) &&
    isPositiveLimit(value.maxTotalFileBytes) &&
    isPositiveLimit(value.maxJsonBytes) &&
    isPositiveLimit(value.maxPosterBytes) &&
    isPositiveLimit(value.transactionLifetimeMs) &&
    isBackupKeepCount(value.defaultBackupKeepCount)
  )
}

function hasShapeWithOptional(
  value: unknown,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[],
): value is Record<string, unknown> {
  if (!isRecord(value)) {
    return false
  }
  const keys = Object.keys(value)
  if (
    keys.length < requiredKeys.length ||
    keys.length > requiredKeys.length + optionalKeys.length
  ) {
    return false
  }
  const allowed = new Set([...requiredKeys, ...optionalKeys])
  return (
    requiredKeys.every((key) => Object.hasOwn(value, key)) && keys.every((key) => allowed.has(key))
  )
}

/** 校验云服务端认证模式。 */
export function isCloudAuthMode(value: unknown): value is CloudAuthMode {
  return value === 'token' || value === 'account'
}

/** 校验邮箱验证码用途。 */
export function isCloudVerificationPurpose(value: unknown): value is CloudVerificationPurpose {
  return value === 'register' || value === 'reset-password'
}

/** 校验用户邮箱格式与长度。 */
export function isCloudEmail(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value === value.trim() &&
    value.length > 0 &&
    value.length <= CLOUD_LIMITS.maxEmailLength &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
  )
}

/** 校验账号密码长度与有效 Unicode 范围。 */
export function isCloudPassword(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= CLOUD_LIMITS.minPasswordLength &&
    value.length <= CLOUD_LIMITS.maxPasswordLength &&
    !/[\uD800-\uDFFF]/u.test(value)
  )
}

/** 校验数字邮箱验证码格式（长度为 `CLOUD_LIMITS.verificationCodeLength`）。 */
export function isCloudVerificationCode(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length === CLOUD_LIMITS.verificationCodeLength &&
    /^\d+$/.test(value)
  )
}

function isCloudMonthKey(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}$/.test(value)
}

/** 校验云服务端健康检查响应。 */
export function isCloudHealthInfo(value: unknown): value is CloudHealthInfo {
  return (
    hasShapeWithOptional(
      value,
      ['cloudProtocolVersion', 'serverId', 'serverName', 'limits', 'backupKeepCount'],
      ['authMode', 'isEmailVerificationRequired'],
    ) &&
    value.cloudProtocolVersion === CLOUD_PROTOCOL_VERSION &&
    isOpaqueId(value.serverId) &&
    isCloudName(value.serverName) &&
    isCloudServerLimits(value.limits) &&
    isBackupKeepCount(value.backupKeepCount) &&
    (value.authMode === undefined || isCloudAuthMode(value.authMode)) &&
    (value.isEmailVerificationRequired === undefined ||
      typeof value.isEmailVerificationRequired === 'boolean')
  )
}

/** 校验云端账号基本信息。 */
export function isCloudAccountSummary(value: unknown): value is CloudAccountSummary {
  return (
    hasShape(value, ['userId', 'email', 'createdAt']) &&
    isOpaqueId(value.userId) &&
    isCloudEmail(value.email) &&
    isTimestamp(value.createdAt)
  )
}

/** 校验账号下载出网流量统计结构。 */
export function isCloudTrafficUsage(value: unknown): value is CloudTrafficUsage {
  return (
    hasShape(value, [
      'monthKey',
      'monthlyDownloadedBytes',
      'totalDownloadedBytes',
      'monthlyQuotaBytes',
    ]) &&
    isCloudMonthKey(value.monthKey) &&
    isByteCount(value.monthlyDownloadedBytes) &&
    isByteCount(value.totalDownloadedBytes) &&
    isNullable(value.monthlyQuotaBytes, isByteCount)
  )
}

/** 校验账号资料与流量响应。 */
export function isCloudAccountProfile(value: unknown): value is CloudAccountProfile {
  return (
    hasShape(value, ['account', 'usage']) &&
    isCloudAccountSummary(value.account) &&
    isCloudTrafficUsage(value.usage)
  )
}

/** 校验登录或注册会话结果。 */
export function isCloudAuthSessionResult(value: unknown): value is CloudAuthSessionResult {
  return (
    hasShape(value, ['token', 'expiresAt', 'account', 'usage']) &&
    typeof value.token === 'string' &&
    value.token.trim().length > 0 &&
    value.token === value.token.trim() &&
    value.token.length <= CLOUD_LIMITS.maxTokenLength &&
    isTimestamp(value.expiresAt) &&
    isCloudAccountSummary(value.account) &&
    isCloudTrafficUsage(value.usage)
  )
}

/** 校验发送邮箱验证码请求体。 */
export function isCloudSendCodeRequest(value: unknown): value is CloudSendCodeRequest {
  return (
    hasShape(value, ['email', 'purpose']) &&
    isCloudEmail(value.email) &&
    isCloudVerificationPurpose(value.purpose)
  )
}

/** 校验邮箱注册请求体。 */
export function isCloudRegisterRequest(value: unknown): value is CloudRegisterRequest {
  return (
    hasShape(value, ['email', 'password', 'verificationCode']) &&
    isCloudEmail(value.email) &&
    isCloudPassword(value.password) &&
    (value.verificationCode === '' || isCloudVerificationCode(value.verificationCode))
  )
}

/** 校验邮箱登录请求体。 */
export function isCloudLoginRequest(value: unknown): value is CloudLoginRequest {
  return (
    hasShape(value, ['email', 'password']) &&
    isCloudEmail(value.email) &&
    isCloudPassword(value.password)
  )
}

/** 校验重置密码请求体。 */
export function isCloudResetPasswordRequest(value: unknown): value is CloudResetPasswordRequest {
  return (
    hasShape(value, ['email', 'verificationCode', 'newPassword']) &&
    isCloudEmail(value.email) &&
    isCloudVerificationCode(value.verificationCode) &&
    isCloudPassword(value.newPassword)
  )
}

/** 校验云端游戏摘要。 */
export function isCloudGameSummary(value: unknown): value is CloudGameSummary {
  return (
    hasShape(value, [
      'gameId',
      'name',
      'revision',
      'updatedAt',
      'fileCount',
      'totalBytes',
      'posterHash',
    ]) &&
    isOpaqueId(value.gameId) &&
    isCloudName(value.name) &&
    isCloudRevision(value.revision) &&
    isTimestamp(value.updatedAt) &&
    isByteCount(value.fileCount) &&
    value.fileCount <= CLOUD_LIMITS.maxFiles &&
    isByteCount(value.totalBytes) &&
    isNullable(value.posterHash, isPosterHash)
  )
}

/** 校验云端游戏快照响应。 */
export function isCloudGameSnapshot(value: unknown): value is CloudGameSnapshot {
  return (
    hasShape(value, ['gameId', 'revision', 'observedAt', 'snapshot']) &&
    isOpaqueId(value.gameId) &&
    isCloudRevision(value.revision) &&
    isTimestamp(value.observedAt) &&
    isSyncSnapshot(value.snapshot)
  )
}

/** 校验上传事务中的单个文件描述。 */
export function isCloudUploadFileSpec(value: unknown): value is CloudUploadFileSpec {
  return (
    hasShape(value, ['path', 'sizeBytes', 'modifiedAt', 'sha256']) &&
    isCloudRelativePath(value.path) &&
    isByteCount(value.sizeBytes) &&
    value.sizeBytes <= CLOUD_LIMITS.maxFileBytes &&
    isNullable(value.modifiedAt, isTimestamp) &&
    isSha256(value.sha256)
  )
}

/** 校验发起上传事务的请求体，同时检查数量、总体积上限和路径唯一性。 */
export function isCloudCreateTransactionRequest(
  value: unknown,
): value is CloudCreateTransactionRequest {
  if (
    !hasShape(value, [
      'expectedRevision',
      'shouldBackup',
      'createDirectories',
      'uploadFiles',
      'deleteFiles',
      'deleteDirectories',
    ]) ||
    !isCloudRevision(value.expectedRevision) ||
    typeof value.shouldBackup !== 'boolean' ||
    !Array.isArray(value.createDirectories) ||
    !Array.isArray(value.uploadFiles) ||
    !Array.isArray(value.deleteFiles) ||
    !Array.isArray(value.deleteDirectories) ||
    value.createDirectories.length > SYNC_LIMITS.maxEntries ||
    value.uploadFiles.length > CLOUD_LIMITS.maxFiles ||
    value.deleteFiles.length > SYNC_LIMITS.maxEntries ||
    value.deleteDirectories.length > SYNC_LIMITS.maxEntries ||
    !isArrayOf(value.createDirectories, isCloudRelativePath) ||
    !isArrayOf(value.uploadFiles, isCloudUploadFileSpec) ||
    !isArrayOf(value.deleteFiles, isCloudRelativePath) ||
    !isArrayOf(value.deleteDirectories, isCloudRelativePath)
  ) {
    return false
  }

  let totalBytes = 0
  const seenPaths = new Set<string>()
  const addPath = (path: readonly string[]): boolean => {
    const key = syncNameKey(path)
    if (seenPaths.has(key)) {
      return false
    }
    seenPaths.add(key)
    return true
  }

  for (const directory of value.createDirectories) {
    if (!addPath(directory)) {
      return false
    }
  }
  for (const file of value.uploadFiles) {
    totalBytes += file.sizeBytes
    if (totalBytes > CLOUD_LIMITS.maxTotalFileBytes || !addPath(file.path)) {
      return false
    }
  }
  for (const file of value.deleteFiles) {
    if (!addPath(file)) {
      return false
    }
  }
  for (const directory of value.deleteDirectories) {
    if (!addPath(directory)) {
      return false
    }
  }
  return true
}

/** 校验创建上传事务的服务端响应。 */
export function isCloudTransactionCreated(value: unknown): value is CloudTransactionCreated {
  if (
    !hasShape(value, ['transactionId', 'expectedRevision', 'expiresAt', 'requiredFileIndexes']) ||
    !isOpaqueId(value.transactionId) ||
    !isCloudRevision(value.expectedRevision) ||
    !isTimestamp(value.expiresAt) ||
    !Array.isArray(value.requiredFileIndexes) ||
    value.requiredFileIndexes.length > CLOUD_LIMITS.maxFiles
  ) {
    return false
  }
  const seen = new Set<number>()
  for (const index of value.requiredFileIndexes) {
    if (
      typeof index !== 'number' ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= CLOUD_LIMITS.maxFiles ||
      seen.has(index)
    ) {
      return false
    }
    seen.add(index)
  }
  return true
}

/** 校验提交上传事务的服务端响应。 */
export function isCloudTransactionCommitResult(
  value: unknown,
): value is CloudTransactionCommitResult {
  return (
    hasShape(value, ['revision', 'backupId', 'backupFileCount', 'updatedAt']) &&
    isCloudRevision(value.revision) &&
    isNullable(value.backupId, isOpaqueId) &&
    isNullable(value.backupFileCount, isByteCount) &&
    (value.backupId === null) === (value.backupFileCount === null) &&
    isTimestamp(value.updatedAt)
  )
}

/** 校验云端单轮完整备份摘要。 */
export function isCloudBackupSummary(value: unknown): value is CloudBackupSummary {
  return (
    hasShape(value, ['backupId', 'createdAt', 'reason', 'fileCount', 'totalBytes']) &&
    isOpaqueId(value.backupId) &&
    isTimestamp(value.createdAt) &&
    isSyncBackupReason(value.reason) &&
    isByteCount(value.fileCount) &&
    value.fileCount > 0 &&
    value.fileCount <= CLOUD_LIMITS.maxFiles &&
    isByteCount(value.totalBytes)
  )
}

/** 校验云端备份轮次列表。 */
export function isCloudBackupList(value: unknown): value is CloudBackupList {
  return (
    hasShape(value, ['complete', 'incomplete']) &&
    isArrayOf(value.complete, isCloudBackupSummary) &&
    isArrayOf(value.incomplete, isSyncIncompleteBackup)
  )
}

/** 校验云端备份回滚请求体。 */
export function isCloudBackupRestoreRequest(value: unknown): value is CloudBackupRestoreRequest {
  return hasShape(value, ['expectedRevision']) && isCloudRevision(value.expectedRevision)
}

/** 校验云端备份回滚响应。 */
export function isCloudBackupRestoreResult(value: unknown): value is CloudBackupRestoreResult {
  return (
    hasShape(value, ['revision', 'protectionBackupId', 'updatedAt']) &&
    isCloudRevision(value.revision) &&
    isNullable(value.protectionBackupId, isOpaqueId) &&
    isTimestamp(value.updatedAt)
  )
}

/** 校验单台已保存云服务器配置。 */
export function isSavedCloudServer(value: unknown): value is SavedCloudServer {
  return (
    hasShapeWithOptional(
      value,
      ['id', 'name', 'baseUrl', 'serverId', 'createdAt'],
      ['isOfficial', 'authMode', 'accountEmail'],
    ) &&
    isOpaqueId(value.id) &&
    isCloudName(value.name) &&
    isNormalizedCloudUrl(value.baseUrl) &&
    isNullable(value.serverId, isOpaqueId) &&
    isTimestamp(value.createdAt) &&
    (value.isOfficial === undefined || typeof value.isOfficial === 'boolean') &&
    (value.authMode === undefined || isCloudAuthMode(value.authMode)) &&
    (value.accountEmail === undefined || isNullable(value.accountEmail, isCloudEmail))
  )
}

/** 校验本机游戏与云端游戏的关联记录。 */
export function isCloudGameBinding(value: unknown): value is CloudGameBinding {
  return (
    hasShape(value, [
      'localGameId',
      'serverConfigId',
      'cloudGameId',
      'lastSyncedRevision',
      'lastSyncedAt',
    ]) &&
    isOpaqueId(value.localGameId) &&
    isOpaqueId(value.serverConfigId) &&
    isOpaqueId(value.cloudGameId) &&
    isNullable(value.lastSyncedRevision, isCloudRevision) &&
    isNullable(value.lastSyncedAt, isTimestamp)
  )
}

/** 校验整份云服务器与游戏云关联配置。 */
export function isCloudServersConfig(value: unknown): value is CloudServersConfig {
  if (
    !hasShape(value, ['schemaVersion', 'servers', 'bindings']) ||
    value.schemaVersion !== CLOUD_SERVERS_SCHEMA_VERSION ||
    !Array.isArray(value.servers) ||
    value.servers.length > CLOUD_LIMITS.maxServers ||
    !isArrayOf(value.servers, isSavedCloudServer) ||
    !Array.isArray(value.bindings) ||
    !isArrayOf(value.bindings, isCloudGameBinding)
  ) {
    return false
  }
  const serverIds = new Set<string>()
  for (const server of value.servers) {
    if (serverIds.has(server.id)) {
      return false
    }
    serverIds.add(server.id)
  }
  const bindingKeys = new Set<string>()
  for (const binding of value.bindings) {
    if (!serverIds.has(binding.serverConfigId)) {
      return false
    }
    const key = `${binding.localGameId}:${binding.serverConfigId}`
    if (bindingKeys.has(key)) {
      return false
    }
    bindingKeys.add(key)
  }
  return true
}

/** 校验独立存储的云服务器访问令牌配置。 */
export function isCloudSecretsConfig(value: unknown): value is CloudSecretsConfig {
  if (
    !hasShape(value, ['schemaVersion', 'tokens']) ||
    value.schemaVersion !== CLOUD_SECRETS_SCHEMA_VERSION ||
    !isRecord(value.tokens)
  ) {
    return false
  }
  const entries = Object.entries(value.tokens)
  if (entries.length > CLOUD_LIMITS.maxServers) {
    return false
  }
  return entries.every(
    ([serverConfigId, token]) =>
      isOpaqueId(serverConfigId) &&
      typeof token === 'string' &&
      token.trim().length > 0 &&
      token === token.trim() &&
      token.length <= CLOUD_LIMITS.maxTokenLength,
  )
}
