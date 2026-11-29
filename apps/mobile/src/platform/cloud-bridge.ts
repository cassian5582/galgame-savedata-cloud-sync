import {
  CLOUD_LIMITS,
  SYNC_LIMITS,
  SYNC_SCHEMA_VERSION,
  compareSyncPaths,
  createSyncPlan,
  isCloudBackupList,
  isCloudBackupRestoreResult,
  isCloudConversionOutcome,
  isCloudConverterCatalog,
  isCloudConverterId,
  isCloudGameBinding,
  isCloudGameSummary,
  isCloudHealthInfo,
  isCloudRevision,
  isOpaqueId,
  isOperationError,
  isOperationResult,
  isPosterHash,
  isSyncBackupManifest,
  isSyncPath,
  isSyncSnapshot,
  normalizeCloudBaseUrl,
  syncPathKey,
} from '@savedata-sync/shared'
import type {
  CloudBackupList,
  CloudBackupRestoreResult,
  CloudConversionOutcome,
  CloudConverterCatalog,
  CloudGameBinding,
  CloudGameSummary,
  CloudHealthInfo,
  CloudServerView,
  CloudSyncDirection,
  OperationError,
  OperationResult,
  SyncBackupManifest,
  SyncEntry,
  SyncPlan,
  SyncSnapshot,
} from '@savedata-sync/shared'

/** 移动端云服务器与绑定关系快照，不含访问令牌原文。 */
export interface CloudStoreSnapshot {
  readonly servers: readonly CloudServerView[]
  readonly bindings: readonly CloudGameBinding[]
}

/** 新增云服务器配置的输入参数。 */
export interface AddCloudServerInput {
  readonly name: string
  readonly baseUrl: string
  readonly token: string
  readonly serverId?: string | null
}

/** 更新云服务器配置的输入参数；token 传 null 清除、不传保留原令牌。 */
export interface UpdateCloudServerInput {
  readonly id: string
  readonly name?: string
  readonly baseUrl?: string
  readonly token?: string | null
  readonly serverId?: string | null
}

/** 测试云服务器连通性的输入参数。 */
export interface TestCloudServerInput {
  readonly serverConfigId?: string
  readonly baseUrl?: string
  readonly token?: string
}

/** 连通性测试结果，包含服务端健康状态和当前可见游戏数量。 */
export interface CloudServerTestResult {
  readonly health: CloudHealthInfo
  readonly gameCount: number
}

/** 发起云同步差异预览的请求参数。 */
export interface PrepareCloudSyncInput {
  readonly localGameId: string
  readonly serverConfigId: string
  readonly cloudGameId: string
  readonly direction: CloudSyncDirection
  readonly shouldBackup?: boolean
  readonly shouldDeleteExtras?: boolean
}

/** 调整云同步预览方向或选项的请求参数。 */
export interface UpdateCloudPreviewInput {
  readonly previewId: string
  readonly direction: CloudSyncDirection
  readonly shouldBackup: boolean
  readonly shouldDeleteExtras: boolean
}

/** 发起云端备份恢复预览的请求参数。 */
export interface PrepareCloudBackupRestoreInput {
  readonly localGameId: string
  readonly serverConfigId: string
  readonly cloudGameId: string
  readonly backupId: string
}

/** 云同步或云端备份恢复预览结果。 */
export interface CloudSyncPreview {
  readonly previewId: string
  readonly preparationId: string
  readonly kind: 'sync' | 'restore-backup'
  readonly localGameId: string
  readonly serverConfigId: string
  readonly cloudGameId: string
  readonly cloudRevision: number
  readonly backupId: string | null
  readonly direction: CloudSyncDirection
  readonly shouldBackup: boolean
  readonly shouldDeleteExtras: boolean
  readonly plan: SyncPlan
  readonly createdAt: number
}

/** 云同步或恢复任务的终态与运行状态。 */
export type CloudSyncStatus = 'running' | 'succeeded' | 'failed' | 'cancelled'

/** 云同步或恢复任务所处的当前阶段。 */
export type CloudSyncStage =
  'hashing' | 'uploading' | 'committing' | 'downloading' | 'backing-up' | 'writing' | 'done'

/** 云同步或云端备份恢复任务的完整状态。 */
export interface CloudSyncJobState {
  readonly jobId: string
  readonly kind: 'sync' | 'restore-backup'
  readonly localGameId: string
  readonly serverConfigId: string
  readonly cloudGameId: string
  readonly backupId: string | null
  readonly direction: CloudSyncDirection
  readonly status: CloudSyncStatus
  readonly stage: CloudSyncStage
  readonly totalFiles: number
  readonly completedFiles: number
  readonly totalBytes: number
  readonly transferredBytes: number
  readonly currentPath: readonly string[] | null
  readonly expectedRevision: number
  readonly resultRevision: number | null
  readonly cloudBackupId: string | null
  readonly localBackupId: string | null
  readonly conversion: CloudConversionOutcome | null
  readonly error: OperationError | null
  readonly cleanupError: OperationError | null
  readonly updatedAt: number
}

/** 云同步原生插件接口。 */
export interface CloudSyncNativePlugin {
  read(): Promise<unknown>
  addServer(options: AddCloudServerInput): Promise<unknown>
  updateServer(options: UpdateCloudServerInput): Promise<unknown>
  removeServer(options: { serverConfigId: string }): Promise<unknown>
  testServer(options: TestCloudServerInput): Promise<unknown>
  listConverters(options: { serverConfigId: string }): Promise<unknown>
  updateConverters(options: { serverConfigId: string }): Promise<unknown>
  listGames(options: { serverConfigId: string }): Promise<unknown>
  createGame(options: { serverConfigId: string; name: string }): Promise<unknown>
  renameGame(options: {
    serverConfigId: string
    cloudGameId: string
    name: string
  }): Promise<unknown>
  setGameConverter(options: {
    serverConfigId: string
    cloudGameId: string
    converterId: string | null
  }): Promise<unknown>
  deleteGame(options: { serverConfigId: string; cloudGameId: string }): Promise<unknown>
  bindGame(options: {
    localGameId: string
    serverConfigId: string
    cloudGameId: string
  }): Promise<unknown>
  unbindGame(options: { localGameId: string; serverConfigId: string }): Promise<unknown>
  pruneGames(options: { validGameIds: readonly string[] }): Promise<unknown>
  uploadPoster(options: {
    localGameId: string
    serverConfigId: string
    cloudGameId: string
  }): Promise<unknown>
  downloadPoster(options: {
    localGameId: string
    serverConfigId: string
    cloudGameId: string
  }): Promise<unknown>
  prepareSync(options: {
    localGameId: string
    serverConfigId: string
    cloudGameId: string
  }): Promise<unknown>
  executeSync(options: {
    preparationId: string
    direction: CloudSyncDirection
    plan: SyncPlan
  }): Promise<unknown>
  jobs(): Promise<unknown>
  job(options: { jobId: string }): Promise<unknown>
  cancelJob(options: { jobId: string }): Promise<unknown>
  listBackups(options: { serverConfigId: string; cloudGameId: string }): Promise<unknown>
  backupManifest(options: {
    serverConfigId: string
    cloudGameId: string
    backupId: string
  }): Promise<unknown>
  deleteBackup(options: {
    serverConfigId: string
    cloudGameId: string
    backupId: string
  }): Promise<unknown>
  restoreBackupOnCloud(options: {
    serverConfigId: string
    cloudGameId: string
    backupId: string
    expectedRevision: number
    localGameId?: string
  }): Promise<unknown>
  prepareRestoreBackup(options: {
    localGameId: string
    serverConfigId: string
    cloudGameId: string
    backupId: string
  }): Promise<unknown>
  executeRestoreBackup(options: { preparationId: string; plan: SyncPlan }): Promise<unknown>
}

/** 移动端云同步接口；全部返回经过校验的 OperationResult，不暴露令牌原文。 */
export interface AndroidCloudApi {
  /** 读取已保存的云服务器视图与游戏关联，不返回访问令牌原文。 */
  read(): Promise<OperationResult<CloudStoreSnapshot>>
  /** 新增云服务器配置并单独保存访问令牌。 */
  addServer(input: AddCloudServerInput): Promise<OperationResult<CloudServerView>>
  /** 修改云服务器配置或更新访问令牌。 */
  updateServer(input: UpdateCloudServerInput): Promise<OperationResult<CloudServerView>>
  /** 删除云服务器及其游戏关联和访问令牌。 */
  removeServer(serverConfigId: string): Promise<OperationResult<CloudStoreSnapshot>>
  /** 测试云服务器健康检查与鉴权是否可用。 */
  testServer(input: TestCloudServerInput): Promise<OperationResult<CloudServerTestResult>>
  /** 列出指定云服务器上的可用存档转换工具目录。 */
  listConverters(serverConfigId: string): Promise<OperationResult<CloudConverterCatalog>>
  /** 触发云服务器从配置仓库更新存档转换工具。 */
  updateConverters(serverConfigId: string): Promise<OperationResult<CloudConverterCatalog>>
  /** 列出指定云服务器上的游戏列表。 */
  listGames(serverConfigId: string): Promise<OperationResult<readonly CloudGameSummary[]>>
  /** 在云端新建游戏。 */
  createGame(serverConfigId: string, name: string): Promise<OperationResult<CloudGameSummary>>
  /** 重命名云端游戏。 */
  renameGame(
    serverConfigId: string,
    cloudGameId: string,
    name: string,
  ): Promise<OperationResult<CloudGameSummary>>
  /** 为云端游戏设置或取消存档转换工具。 */
  setGameConverter(
    serverConfigId: string,
    cloudGameId: string,
    converterId: string | null,
  ): Promise<OperationResult<CloudGameSummary>>
  /** 删除云端游戏及其历史备份和封面。 */
  deleteGame(serverConfigId: string, cloudGameId: string): Promise<OperationResult<null>>
  /** 绑定本机游戏与云端游戏。 */
  bindGame(
    localGameId: string,
    serverConfigId: string,
    cloudGameId: string,
  ): Promise<OperationResult<CloudStoreSnapshot>>
  /** 解除本机游戏与云端游戏的关联。 */
  unbindGame(
    localGameId: string,
    serverConfigId: string,
  ): Promise<OperationResult<CloudStoreSnapshot>>
  /** 清理已不在本机游戏库中的孤儿云绑定。 */
  pruneGames(validGameIds: readonly string[]): Promise<OperationResult<CloudStoreSnapshot>>
  /** 把本机游戏封面上传到对应的云端游戏。 */
  uploadPoster(
    localGameId: string,
    serverConfigId: string,
    cloudGameId: string,
  ): Promise<OperationResult<{ readonly posterHash: string }>>
  /** 从云端下载游戏封面并保存到本机封面库。 */
  downloadPoster(
    localGameId: string,
    serverConfigId: string,
    cloudGameId: string,
  ): Promise<OperationResult<{ readonly posterHash: string }>>
  /** 扫描本机目录并拉取云端快照，生成云同步差异预览。 */
  prepareSync(input: PrepareCloudSyncInput): Promise<OperationResult<CloudSyncPreview>>
  /** 按新的方向或同步选项在内存重算已有预览计划。 */
  updatePreview(input: UpdateCloudPreviewInput): OperationResult<CloudSyncPreview>
  /** 开始执行已预览的云同步任务。 */
  executeSync(previewId: string): Promise<OperationResult<CloudSyncJobState>>
  /** 列出最近记录的云同步任务。 */
  jobs(): Promise<OperationResult<readonly CloudSyncJobState[]>>
  /** 按任务 ID 读取云同步任务状态。 */
  job(jobId: string): Promise<OperationResult<CloudSyncJobState>>
  /** 取消运行中的云同步任务。 */
  cancelJob(jobId: string): Promise<OperationResult<CloudSyncJobState>>
  /** 列出云端游戏的备份列表。 */
  listBackups(
    serverConfigId: string,
    cloudGameId: string,
  ): Promise<OperationResult<CloudBackupList>>
  /** 读取云端单轮备份的详细清单。 */
  backupManifest(
    serverConfigId: string,
    cloudGameId: string,
    backupId: string,
  ): Promise<OperationResult<SyncBackupManifest>>
  /** 删除云端指定历史备份。 */
  deleteBackup(
    serverConfigId: string,
    cloudGameId: string,
    backupId: string,
  ): Promise<OperationResult<null>>
  /** 在云端直接把当前存档回滚到指定历史备份。 */
  restoreBackupOnCloud(
    serverConfigId: string,
    cloudGameId: string,
    backupId: string,
    expectedRevision: number,
    localGameId?: string,
  ): Promise<OperationResult<CloudBackupRestoreResult>>
  /** 拉取云端备份清单并生成恢复到本机目录的预览计划。 */
  prepareRestoreBackup(
    input: PrepareCloudBackupRestoreInput,
  ): Promise<OperationResult<CloudSyncPreview>>
  /** 执行云端备份恢复到本机的计划。 */
  executeRestoreBackup(previewId: string): Promise<OperationResult<CloudSyncJobState>>
}

interface RawSyncPreparation {
  readonly preparationId: string
  readonly kind: 'sync'
  readonly localGameId: string
  readonly serverConfigId: string
  readonly cloudGameId: string
  readonly cloudRevision: number
  readonly backupId: null
  readonly localSnapshot: SyncSnapshot
  readonly remoteSnapshot: SyncSnapshot
  readonly createdAt: number
}

interface RawRestorePreparation {
  readonly preparationId: string
  readonly kind: 'restore-backup'
  readonly localGameId: string
  readonly serverConfigId: string
  readonly cloudGameId: string
  readonly cloudRevision: number
  readonly backupId: string
  readonly localSnapshot: SyncSnapshot
  readonly backupManifest: SyncBackupManifest
  readonly createdAt: number
}

interface StoredPreview {
  readonly preview: CloudSyncPreview
  readonly localSnapshot: SyncSnapshot
  readonly remoteSnapshot: SyncSnapshot
}

const MAX_PREVIEWS = 32

function hasExactShape(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  )
}

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && Math.abs(value) <= 8.64e15
}

function isNormalizedCloudBaseUrl(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false
  }
  try {
    return normalizeCloudBaseUrl(value) === value
  } catch {
    return false
  }
}

function errorResult(
  code: 'invalid-request' | 'internal-error' | 'not-found' | 'plan-expired',
  message: string,
): OperationResult<never> {
  return {
    status: 'error',
    error: { code, message, canRetry: code === 'internal-error' },
  }
}

function isCloudServerView(value: unknown): value is CloudServerView {
  return (
    hasExactShape(value, [
      'id',
      'name',
      'baseUrl',
      'serverId',
      'createdAt',
      'hasToken',
      'isInsecureHttp',
    ]) &&
    isOpaqueId(value.id) &&
    typeof value.name === 'string' &&
    value.name.length > 0 &&
    value.name.length <= CLOUD_LIMITS.maxNameLength &&
    isNormalizedCloudBaseUrl(value.baseUrl) &&
    (value.serverId === null || isOpaqueId(value.serverId)) &&
    isTimestamp(value.createdAt) &&
    typeof value.hasToken === 'boolean' &&
    typeof value.isInsecureHttp === 'boolean'
  )
}

function isCloudStoreSnapshot(value: unknown): value is CloudStoreSnapshot {
  return (
    hasExactShape(value, ['servers', 'bindings']) &&
    Array.isArray(value.servers) &&
    value.servers.every(isCloudServerView) &&
    Array.isArray(value.bindings) &&
    value.bindings.every(isCloudGameBinding)
  )
}

function isCloudServerTestResult(value: unknown): value is CloudServerTestResult {
  return (
    hasExactShape(value, ['health', 'gameCount']) &&
    isCloudHealthInfo(value.health) &&
    typeof value.gameCount === 'number' &&
    Number.isSafeInteger(value.gameCount) &&
    value.gameCount >= 0
  )
}

function isCloudGameList(value: unknown): value is readonly CloudGameSummary[] {
  return Array.isArray(value) && value.every(isCloudGameSummary)
}

function isPosterHashResult(value: unknown): value is { readonly posterHash: string } {
  return hasExactShape(value, ['posterHash']) && isPosterHash(value.posterHash)
}

function isCloudSyncDirection(value: unknown): value is CloudSyncDirection {
  return value === 'local-to-cloud' || value === 'cloud-to-local'
}

function isRawSyncPreparation(value: unknown): value is RawSyncPreparation {
  return (
    hasExactShape(value, [
      'preparationId',
      'kind',
      'localGameId',
      'serverConfigId',
      'cloudGameId',
      'cloudRevision',
      'backupId',
      'localSnapshot',
      'remoteSnapshot',
      'createdAt',
    ]) &&
    isOpaqueId(value.preparationId) &&
    value.kind === 'sync' &&
    isOpaqueId(value.localGameId) &&
    isOpaqueId(value.serverConfigId) &&
    isOpaqueId(value.cloudGameId) &&
    isCloudRevision(value.cloudRevision) &&
    value.backupId === null &&
    isSyncSnapshot(value.localSnapshot) &&
    isSyncSnapshot(value.remoteSnapshot) &&
    isTimestamp(value.createdAt)
  )
}

function isRawRestorePreparation(value: unknown): value is RawRestorePreparation {
  return (
    hasExactShape(value, [
      'preparationId',
      'kind',
      'localGameId',
      'serverConfigId',
      'cloudGameId',
      'cloudRevision',
      'backupId',
      'localSnapshot',
      'backupManifest',
      'createdAt',
    ]) &&
    isOpaqueId(value.preparationId) &&
    value.kind === 'restore-backup' &&
    isOpaqueId(value.localGameId) &&
    isOpaqueId(value.serverConfigId) &&
    isOpaqueId(value.cloudGameId) &&
    isCloudRevision(value.cloudRevision) &&
    isOpaqueId(value.backupId) &&
    isSyncSnapshot(value.localSnapshot) &&
    isSyncBackupManifest(value.backupManifest) &&
    isTimestamp(value.createdAt)
  )
}

function isCloudSyncJobState(value: unknown): value is CloudSyncJobState {
  return (
    hasExactShape(value, [
      'jobId',
      'kind',
      'localGameId',
      'serverConfigId',
      'cloudGameId',
      'backupId',
      'direction',
      'status',
      'stage',
      'totalFiles',
      'completedFiles',
      'totalBytes',
      'transferredBytes',
      'currentPath',
      'expectedRevision',
      'resultRevision',
      'cloudBackupId',
      'localBackupId',
      'conversion',
      'error',
      'cleanupError',
      'updatedAt',
    ]) &&
    isOpaqueId(value.jobId) &&
    (value.kind === 'sync' || value.kind === 'restore-backup') &&
    isOpaqueId(value.localGameId) &&
    isOpaqueId(value.serverConfigId) &&
    isOpaqueId(value.cloudGameId) &&
    (value.backupId === null || isOpaqueId(value.backupId)) &&
    isCloudSyncDirection(value.direction) &&
    (value.status === 'running' ||
      value.status === 'succeeded' ||
      value.status === 'failed' ||
      value.status === 'cancelled') &&
    (value.stage === 'hashing' ||
      value.stage === 'uploading' ||
      value.stage === 'committing' ||
      value.stage === 'downloading' ||
      value.stage === 'backing-up' ||
      value.stage === 'writing' ||
      value.stage === 'done') &&
    typeof value.totalFiles === 'number' &&
    Number.isSafeInteger(value.totalFiles) &&
    value.totalFiles >= 0 &&
    typeof value.completedFiles === 'number' &&
    Number.isSafeInteger(value.completedFiles) &&
    value.completedFiles >= 0 &&
    typeof value.totalBytes === 'number' &&
    Number.isSafeInteger(value.totalBytes) &&
    value.totalBytes >= 0 &&
    typeof value.transferredBytes === 'number' &&
    Number.isSafeInteger(value.transferredBytes) &&
    value.transferredBytes >= 0 &&
    (value.currentPath === null || isSyncPath(value.currentPath)) &&
    isCloudRevision(value.expectedRevision) &&
    (value.resultRevision === null || isCloudRevision(value.resultRevision)) &&
    (value.cloudBackupId === null || isOpaqueId(value.cloudBackupId)) &&
    (value.localBackupId === null || isOpaqueId(value.localBackupId)) &&
    (value.conversion === null || isCloudConversionOutcome(value.conversion)) &&
    (value.error === null || isOperationError(value.error)) &&
    (value.cleanupError === null || isOperationError(value.cleanupError)) &&
    isTimestamp(value.updatedAt)
  )
}

function isCloudSyncJobList(value: unknown): value is readonly CloudSyncJobState[] {
  return Array.isArray(value) && value.every(isCloudSyncJobState)
}

function isNullValue(value: unknown): value is null {
  return value === null
}

function buildBackupSnapshot(
  manifest: SyncBackupManifest,
  deviceId: string,
  rootId: string,
): SyncSnapshot {
  const entries = new Map<string, SyncEntry>()
  for (const file of manifest.files) {
    for (let depth = 1; depth < file.path.length; depth++) {
      const path = file.path.slice(0, depth)
      const key = syncPathKey(path)
      if (!entries.has(key)) {
        entries.set(key, {
          entryId: `d${entries.size + 1}`,
          path,
          kind: 'directory',
          sizeBytes: null,
          modifiedAt: null,
          error: null,
        })
      }
    }
    entries.set(syncPathKey(file.path), {
      entryId: file.fileId,
      path: file.path,
      kind: 'file',
      sizeBytes: file.sizeBytes,
      modifiedAt: file.modifiedAt,
      error: null,
    })
  }
  const sorted = [...entries.values()].sort((left, right) =>
    compareSyncPaths(left.path, right.path),
  )
  return {
    schemaVersion: SYNC_SCHEMA_VERSION,
    scanId: crypto.randomUUID(),
    deviceId,
    rootId,
    observedAt: Date.now(),
    entries: sorted,
    error: null,
  }
}

/** 创建经过 DTO 严格校验的移动端云同步接口；令牌原文仅留在原生层。 */
export function createAndroidCloudBridge(plugin: CloudSyncNativePlugin): AndroidCloudApi {
  const previews = new Map<string, StoredPreview>()

  async function call<T>(
    invoke: () => Promise<unknown>,
    guard: (value: unknown) => value is T,
  ): Promise<OperationResult<T>> {
    try {
      const value = await invoke()
      if (isOperationResult(value, guard)) {
        return value
      }
    } catch {
      /* 插件未实现或异常时统一返回错误结果。 */
    }
    return errorResult('internal-error', '无法完成云同步操作。')
  }

  function savePreview(item: StoredPreview): void {
    if (previews.size >= MAX_PREVIEWS) {
      const oldest = previews.keys().next().value
      if (oldest !== undefined) {
        previews.delete(oldest)
      }
    }
    previews.set(item.preview.previewId, item)
  }

  function requireStoredPreview(previewId: string): StoredPreview | OperationResult<never> {
    if (!isOpaqueId(previewId)) {
      return errorResult('invalid-request', '同步预览引用无效。')
    }
    const stored = previews.get(previewId)
    if (!stored) {
      return errorResult('not-found', '云同步预览已失效，请重新扫描。')
    }
    if (Date.now() - stored.preview.createdAt > SYNC_LIMITS.snapshotLifetimeMs) {
      previews.delete(previewId)
      return errorResult('plan-expired', '云同步预览已过期，请重新扫描。')
    }
    return stored
  }

  function buildCopyPlan(
    projectId: string,
    direction: CloudSyncDirection,
    shouldBackup: boolean,
    shouldDeleteExtras: boolean,
    localSnapshot: SyncSnapshot,
    remoteSnapshot: SyncSnapshot,
  ): SyncPlan {
    return createSyncPlan({
      planId: crypto.randomUUID(),
      projectId,
      operation: 'copy',
      direction: direction === 'local-to-cloud' ? 'dialer-to-listener' : 'listener-to-dialer',
      shouldBackup,
      shouldDeleteExtras,
      source: direction === 'local-to-cloud' ? localSnapshot : remoteSnapshot,
      target: direction === 'local-to-cloud' ? remoteSnapshot : localSnapshot,
    })
  }

  return Object.freeze({
    read: () => call(() => plugin.read(), isCloudStoreSnapshot),
    addServer: (input: AddCloudServerInput) =>
      call(() => plugin.addServer(input), isCloudServerView),
    updateServer: (input: UpdateCloudServerInput) =>
      call(() => plugin.updateServer(input), isCloudServerView),
    removeServer: (serverConfigId: string) => {
      if (!isOpaqueId(serverConfigId)) {
        return Promise.resolve(errorResult('invalid-request', '云服务器引用无效。'))
      }
      return call(() => plugin.removeServer({ serverConfigId }), isCloudStoreSnapshot)
    },
    testServer: (input: TestCloudServerInput) =>
      call(() => plugin.testServer(input), isCloudServerTestResult),
    listConverters: (serverConfigId: string) => {
      if (!isOpaqueId(serverConfigId)) {
        return Promise.resolve(errorResult('invalid-request', '云服务器引用无效。'))
      }
      return call(() => plugin.listConverters({ serverConfigId }), isCloudConverterCatalog)
    },
    updateConverters: (serverConfigId: string) => {
      if (!isOpaqueId(serverConfigId)) {
        return Promise.resolve(errorResult('invalid-request', '云服务器引用无效。'))
      }
      return call(() => plugin.updateConverters({ serverConfigId }), isCloudConverterCatalog)
    },
    listGames: (serverConfigId: string) => {
      if (!isOpaqueId(serverConfigId)) {
        return Promise.resolve(errorResult('invalid-request', '云服务器引用无效。'))
      }
      return call(() => plugin.listGames({ serverConfigId }), isCloudGameList)
    },
    createGame: (serverConfigId: string, name: string) => {
      if (!isOpaqueId(serverConfigId)) {
        return Promise.resolve(errorResult('invalid-request', '云服务器引用无效。'))
      }
      return call(() => plugin.createGame({ serverConfigId, name }), isCloudGameSummary)
    },
    renameGame: (serverConfigId: string, cloudGameId: string, name: string) => {
      if (!isOpaqueId(serverConfigId) || !isOpaqueId(cloudGameId)) {
        return Promise.resolve(errorResult('invalid-request', '云端游戏引用无效。'))
      }
      return call(
        () => plugin.renameGame({ serverConfigId, cloudGameId, name }),
        isCloudGameSummary,
      )
    },
    setGameConverter: (serverConfigId: string, cloudGameId: string, converterId: string | null) => {
      if (
        !isOpaqueId(serverConfigId) ||
        !isOpaqueId(cloudGameId) ||
        (converterId !== null && !isCloudConverterId(converterId))
      ) {
        return Promise.resolve(errorResult('invalid-request', '存档转换工具参数无效。'))
      }
      return call(
        () => plugin.setGameConverter({ serverConfigId, cloudGameId, converterId }),
        isCloudGameSummary,
      )
    },
    deleteGame: (serverConfigId: string, cloudGameId: string) => {
      if (!isOpaqueId(serverConfigId) || !isOpaqueId(cloudGameId)) {
        return Promise.resolve(errorResult('invalid-request', '云端游戏引用无效。'))
      }
      return call(() => plugin.deleteGame({ serverConfigId, cloudGameId }), isNullValue)
    },
    bindGame: (localGameId: string, serverConfigId: string, cloudGameId: string) => {
      if (!isOpaqueId(localGameId) || !isOpaqueId(serverConfigId) || !isOpaqueId(cloudGameId)) {
        return Promise.resolve(errorResult('invalid-request', '游戏云绑定参数无效。'))
      }
      return call(
        () => plugin.bindGame({ localGameId, serverConfigId, cloudGameId }),
        isCloudStoreSnapshot,
      )
    },
    unbindGame: (localGameId: string, serverConfigId: string) => {
      if (!isOpaqueId(localGameId) || !isOpaqueId(serverConfigId)) {
        return Promise.resolve(errorResult('invalid-request', '游戏云绑定参数无效。'))
      }
      return call(() => plugin.unbindGame({ localGameId, serverConfigId }), isCloudStoreSnapshot)
    },
    pruneGames: (validGameIds: readonly string[]) =>
      call(() => plugin.pruneGames({ validGameIds }), isCloudStoreSnapshot),
    uploadPoster: (localGameId: string, serverConfigId: string, cloudGameId: string) => {
      if (!isOpaqueId(localGameId) || !isOpaqueId(serverConfigId) || !isOpaqueId(cloudGameId)) {
        return Promise.resolve(errorResult('invalid-request', '封面参数无效。'))
      }
      return call(
        () => plugin.uploadPoster({ localGameId, serverConfigId, cloudGameId }),
        isPosterHashResult,
      )
    },
    downloadPoster: (localGameId: string, serverConfigId: string, cloudGameId: string) => {
      if (!isOpaqueId(localGameId) || !isOpaqueId(serverConfigId) || !isOpaqueId(cloudGameId)) {
        return Promise.resolve(errorResult('invalid-request', '封面参数无效。'))
      }
      return call(
        () => plugin.downloadPoster({ localGameId, serverConfigId, cloudGameId }),
        isPosterHashResult,
      )
    },
    prepareSync: async (
      input: PrepareCloudSyncInput,
    ): Promise<OperationResult<CloudSyncPreview>> => {
      if (
        !isOpaqueId(input.localGameId) ||
        !isOpaqueId(input.serverConfigId) ||
        !isOpaqueId(input.cloudGameId) ||
        !isCloudSyncDirection(input.direction)
      ) {
        return errorResult('invalid-request', '云同步参数无效。')
      }
      const prepared = await call(
        () =>
          plugin.prepareSync({
            localGameId: input.localGameId,
            serverConfigId: input.serverConfigId,
            cloudGameId: input.cloudGameId,
          }),
        isRawSyncPreparation,
      )
      if (prepared.status === 'error') {
        return prepared
      }
      const raw = prepared.value
      const shouldBackup = input.shouldBackup ?? true
      const shouldDeleteExtras = input.shouldDeleteExtras ?? false
      const plan = buildCopyPlan(
        raw.localGameId,
        input.direction,
        shouldBackup,
        shouldDeleteExtras,
        raw.localSnapshot,
        raw.remoteSnapshot,
      )
      const preview: CloudSyncPreview = {
        previewId: plan.planId,
        preparationId: raw.preparationId,
        kind: 'sync',
        localGameId: raw.localGameId,
        serverConfigId: raw.serverConfigId,
        cloudGameId: raw.cloudGameId,
        cloudRevision: raw.cloudRevision,
        backupId: null,
        direction: input.direction,
        shouldBackup,
        shouldDeleteExtras,
        plan,
        createdAt: raw.createdAt,
      }
      savePreview({
        preview,
        localSnapshot: raw.localSnapshot,
        remoteSnapshot: raw.remoteSnapshot,
      })
      return { status: 'success', value: preview }
    },
    updatePreview: (input: UpdateCloudPreviewInput): OperationResult<CloudSyncPreview> => {
      const storedOrError = requireStoredPreview(input.previewId)
      if ('status' in storedOrError) {
        return storedOrError
      }
      if (storedOrError.preview.kind !== 'sync' || !isCloudSyncDirection(input.direction)) {
        return errorResult('invalid-request', '无法调整该预览的同步选项。')
      }
      const plan = buildCopyPlan(
        storedOrError.preview.localGameId,
        input.direction,
        input.shouldBackup,
        input.shouldDeleteExtras,
        storedOrError.localSnapshot,
        storedOrError.remoteSnapshot,
      )
      const updated: CloudSyncPreview = {
        ...storedOrError.preview,
        previewId: plan.planId,
        direction: input.direction,
        shouldBackup: input.shouldBackup,
        shouldDeleteExtras: input.shouldDeleteExtras,
        plan,
      }
      previews.delete(storedOrError.preview.previewId)
      savePreview({
        preview: updated,
        localSnapshot: storedOrError.localSnapshot,
        remoteSnapshot: storedOrError.remoteSnapshot,
      })
      return { status: 'success', value: updated }
    },
    executeSync: (previewId: string) => {
      const storedOrError = requireStoredPreview(previewId)
      if ('status' in storedOrError) {
        return Promise.resolve(storedOrError)
      }
      if (storedOrError.preview.kind !== 'sync') {
        return Promise.resolve(errorResult('invalid-request', '预览类型不匹配。'))
      }
      previews.delete(storedOrError.preview.previewId)
      return call(
        () =>
          plugin.executeSync({
            preparationId: storedOrError.preview.preparationId,
            direction: storedOrError.preview.direction,
            plan: storedOrError.preview.plan,
          }),
        isCloudSyncJobState,
      )
    },
    jobs: () => call(() => plugin.jobs(), isCloudSyncJobList),
    job: (jobId: string) => {
      if (!isOpaqueId(jobId)) {
        return Promise.resolve(errorResult('invalid-request', '同步任务引用无效。'))
      }
      return call(() => plugin.job({ jobId }), isCloudSyncJobState)
    },
    cancelJob: (jobId: string) => {
      if (!isOpaqueId(jobId)) {
        return Promise.resolve(errorResult('invalid-request', '同步任务引用无效。'))
      }
      return call(() => plugin.cancelJob({ jobId }), isCloudSyncJobState)
    },
    listBackups: (serverConfigId: string, cloudGameId: string) => {
      if (!isOpaqueId(serverConfigId) || !isOpaqueId(cloudGameId)) {
        return Promise.resolve(errorResult('invalid-request', '云端备份查询参数无效。'))
      }
      return call(() => plugin.listBackups({ serverConfigId, cloudGameId }), isCloudBackupList)
    },
    backupManifest: (serverConfigId: string, cloudGameId: string, backupId: string) => {
      if (!isOpaqueId(serverConfigId) || !isOpaqueId(cloudGameId) || !isOpaqueId(backupId)) {
        return Promise.resolve(errorResult('invalid-request', '云端备份引用无效。'))
      }
      return call(
        () => plugin.backupManifest({ serverConfigId, cloudGameId, backupId }),
        isSyncBackupManifest,
      )
    },
    deleteBackup: (serverConfigId: string, cloudGameId: string, backupId: string) => {
      if (!isOpaqueId(serverConfigId) || !isOpaqueId(cloudGameId) || !isOpaqueId(backupId)) {
        return Promise.resolve(errorResult('invalid-request', '云端备份引用无效。'))
      }
      return call(() => plugin.deleteBackup({ serverConfigId, cloudGameId, backupId }), isNullValue)
    },
    restoreBackupOnCloud: (
      serverConfigId: string,
      cloudGameId: string,
      backupId: string,
      expectedRevision: number,
      localGameId?: string,
    ) => {
      if (
        !isOpaqueId(serverConfigId) ||
        !isOpaqueId(cloudGameId) ||
        !isOpaqueId(backupId) ||
        !isCloudRevision(expectedRevision) ||
        (localGameId !== undefined && !isOpaqueId(localGameId))
      ) {
        return Promise.resolve(errorResult('invalid-request', '云端回滚参数无效。'))
      }
      return call(
        () =>
          plugin.restoreBackupOnCloud({
            serverConfigId,
            cloudGameId,
            backupId,
            expectedRevision,
            ...(localGameId !== undefined ? { localGameId } : {}),
          }),
        isCloudBackupRestoreResult,
      )
    },
    prepareRestoreBackup: async (
      input: PrepareCloudBackupRestoreInput,
    ): Promise<OperationResult<CloudSyncPreview>> => {
      if (
        !isOpaqueId(input.localGameId) ||
        !isOpaqueId(input.serverConfigId) ||
        !isOpaqueId(input.cloudGameId) ||
        !isOpaqueId(input.backupId)
      ) {
        return errorResult('invalid-request', '云端备份恢复参数无效。')
      }
      const prepared = await call(() => plugin.prepareRestoreBackup(input), isRawRestorePreparation)
      if (prepared.status === 'error') {
        return prepared
      }
      const raw = prepared.value
      const backupSnapshot = buildBackupSnapshot(
        raw.backupManifest,
        raw.localSnapshot.deviceId,
        raw.localSnapshot.rootId,
      )
      const plan = createSyncPlan({
        planId: crypto.randomUUID(),
        projectId: raw.localGameId,
        operation: 'restore',
        direction: 'local-restore',
        shouldBackup: true,
        shouldDeleteExtras: true,
        source: backupSnapshot,
        target: raw.localSnapshot,
      })
      const preview: CloudSyncPreview = {
        previewId: plan.planId,
        preparationId: raw.preparationId,
        kind: 'restore-backup',
        localGameId: raw.localGameId,
        serverConfigId: raw.serverConfigId,
        cloudGameId: raw.cloudGameId,
        cloudRevision: 0,
        backupId: raw.backupId,
        direction: 'cloud-to-local',
        shouldBackup: true,
        shouldDeleteExtras: true,
        plan,
        createdAt: raw.createdAt,
      }
      savePreview({
        preview,
        localSnapshot: raw.localSnapshot,
        remoteSnapshot: backupSnapshot,
      })
      return { status: 'success', value: preview }
    },
    executeRestoreBackup: (previewId: string) => {
      const storedOrError = requireStoredPreview(previewId)
      if ('status' in storedOrError) {
        return Promise.resolve(storedOrError)
      }
      if (storedOrError.preview.kind !== 'restore-backup') {
        return Promise.resolve(errorResult('invalid-request', '预览类型不匹配。'))
      }
      previews.delete(storedOrError.preview.previewId)
      return call(
        () =>
          plugin.executeRestoreBackup({
            preparationId: storedOrError.preview.preparationId,
            plan: storedOrError.preview.plan,
          }),
        isCloudSyncJobState,
      )
    },
  })
}
