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
  isOneOf,
  isRecord,
  isText,
  isTimestamp,
} from '../validation/data-validation.ts'
import {
  CLOUD_CONVERSION_STATUSES,
  CLOUD_LIMITS,
  CLOUD_PROTOCOL_VERSION,
  CLOUD_SAVE_PLATFORMS,
  CLOUD_SECRETS_SCHEMA_VERSION,
  CLOUD_SERVERS_SCHEMA_VERSION,
} from './cloud-contracts.ts'
import type {
  CloudBackupList,
  CloudBackupRestoreRequest,
  CloudBackupRestoreResult,
  CloudBackupSummary,
  CloudConversionOutcome,
  CloudConverterCatalog,
  CloudConverterInfo,
  CloudCreateTransactionRequest,
  CloudGameBinding,
  CloudGameSnapshot,
  CloudGameSummary,
  CloudHealthInfo,
  CloudSavePlatform,
  CloudSecretsConfig,
  CloudServerLimits,
  CloudServersConfig,
  CloudTransactionCommitResult,
  CloudTransactionCreated,
  CloudUploadFileSpec,
  SavedCloudServer,
} from './cloud-contracts.ts'
import { normalizeCloudBaseUrl } from './cloud-url.ts'

function hasShapeWithOptional(
  value: unknown,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[],
): value is Record<string, unknown> {
  if (!isRecord(value)) {
    return false
  }
  const keys = Object.keys(value)
  return (
    requiredKeys.every((key) => Object.hasOwn(value, key)) &&
    keys.every((key) => requiredKeys.includes(key) || optionalKeys.includes(key))
  )
}

function isCloudName(value: unknown): value is string {
  return isText(value) && value.length <= CLOUD_LIMITS.maxNameLength
}

/** 校验云同步平台标识（windows 或 switch）。 */
export function isCloudSavePlatform(value: unknown): value is CloudSavePlatform {
  return isOneOf(value, CLOUD_SAVE_PLATFORMS)
}

/** 校验云端存档转换工具标识：禁止路径分隔符、控制字符与隐藏目录前缀。 */
export function isCloudConverterId(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.trim() !== value ||
    value.length === 0 ||
    value.length > CLOUD_LIMITS.maxNameLength ||
    value.startsWith('.') ||
    /[\\/\uD800-\uDFFF]/u.test(value)
  ) {
    return false
  }
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) {
      return false
    }
  }
  return true
}

/** 校验单个存档转换工具摘要。 */
export function isCloudConverterInfo(value: unknown): value is CloudConverterInfo {
  return (
    hasShape(value, ['id', 'name', 'version', 'description']) &&
    isCloudConverterId(value.id) &&
    isCloudName(value.name) &&
    isNullable(value.version, isText) &&
    isNullable(value.description, isText)
  )
}

/** 校验云端可用转换工具目录响应。 */
export function isCloudConverterCatalog(value: unknown): value is CloudConverterCatalog {
  return (
    hasShape(value, ['converters', 'repoUrl', 'gitCommit', 'updatedAt', 'canUpdate']) &&
    isArrayOf(value.converters, isCloudConverterInfo) &&
    isNullable(value.repoUrl, isText) &&
    isNullable(value.gitCommit, isText) &&
    isNullable(value.updatedAt, isTimestamp) &&
    typeof value.canUpdate === 'boolean'
  )
}

/** 校验跨平台存档转换结果对象。 */
export function isCloudConversionOutcome(value: unknown): value is CloudConversionOutcome {
  return (
    hasShape(value, [
      'converterId',
      'sourcePlatform',
      'targetPlatform',
      'status',
      'convertedRecords',
      'failedRecords',
      'message',
    ]) &&
    isCloudConverterId(value.converterId) &&
    isCloudSavePlatform(value.sourcePlatform) &&
    isCloudSavePlatform(value.targetPlatform) &&
    isOneOf(value.status, CLOUD_CONVERSION_STATUSES) &&
    isByteCount(value.convertedRecords) &&
    isByteCount(value.failedRecords) &&
    isNullable(value.message, isText)
  )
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

/** 校验云服务端健康检查响应。 */
export function isCloudHealthInfo(value: unknown): value is CloudHealthInfo {
  return (
    hasShape(value, [
      'cloudProtocolVersion',
      'serverId',
      'serverName',
      'limits',
      'backupKeepCount',
    ]) &&
    value.cloudProtocolVersion === CLOUD_PROTOCOL_VERSION &&
    isOpaqueId(value.serverId) &&
    isCloudName(value.serverName) &&
    isCloudServerLimits(value.limits) &&
    isBackupKeepCount(value.backupKeepCount)
  )
}

/** 校验云端游戏摘要。 */
export function isCloudGameSummary(value: unknown): value is CloudGameSummary {
  return (
    hasShapeWithOptional(
      value,
      ['gameId', 'name', 'revision', 'updatedAt', 'fileCount', 'totalBytes', 'posterHash'],
      ['converterId'],
    ) &&
    isOpaqueId(value.gameId) &&
    isCloudName(value.name) &&
    isCloudRevision(value.revision) &&
    isTimestamp(value.updatedAt) &&
    isByteCount(value.fileCount) &&
    value.fileCount <= CLOUD_LIMITS.maxFiles &&
    isByteCount(value.totalBytes) &&
    isNullable(value.posterHash, isPosterHash) &&
    (value.converterId === undefined || isNullable(value.converterId, isCloudConverterId))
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
    hasShapeWithOptional(
      value,
      ['revision', 'backupId', 'backupFileCount', 'updatedAt'],
      ['conversion'],
    ) &&
    isCloudRevision(value.revision) &&
    isNullable(value.backupId, isOpaqueId) &&
    isNullable(value.backupFileCount, isByteCount) &&
    (value.backupId === null) === (value.backupFileCount === null) &&
    isTimestamp(value.updatedAt) &&
    (value.conversion === undefined || isNullable(value.conversion, isCloudConversionOutcome))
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
    hasShapeWithOptional(value, ['revision', 'protectionBackupId', 'updatedAt'], ['conversion']) &&
    isCloudRevision(value.revision) &&
    isNullable(value.protectionBackupId, isOpaqueId) &&
    isTimestamp(value.updatedAt) &&
    (value.conversion === undefined || isNullable(value.conversion, isCloudConversionOutcome))
  )
}

/** 校验单台已保存云服务器配置。 */
export function isSavedCloudServer(value: unknown): value is SavedCloudServer {
  return (
    hasShape(value, ['id', 'name', 'baseUrl', 'serverId', 'createdAt']) &&
    isOpaqueId(value.id) &&
    isCloudName(value.name) &&
    isNormalizedCloudUrl(value.baseUrl) &&
    isNullable(value.serverId, isOpaqueId) &&
    isTimestamp(value.createdAt)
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
