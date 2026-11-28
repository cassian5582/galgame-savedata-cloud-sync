import {
  CLOUD_LIMITS,
  isCloudAccountProfile,
  isCloudAuthMode,
  isCloudBackupList,
  isCloudBackupRestoreResult,
  isCloudEmail,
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
  isSyncPlan,
  normalizeCloudBaseUrl,
} from '@savedata-sync/shared'
import type {
  CloudAccountProfile,
  CloudBackupList,
  CloudBackupRestoreResult,
  CloudGameSummary,
  CloudHealthInfo,
  CloudLoginRequest,
  CloudRegisterRequest,
  CloudResetPasswordRequest,
  CloudSendCodeRequest,
  CloudServerView,
  CloudSyncDirection,
  OperationError,
  OperationResult,
  SyncBackupManifest,
  SyncPlan,
} from '@savedata-sync/shared'
import type {
  AddCloudServerInput,
  CloudStoreSnapshot,
  UpdateCloudServerInput,
} from '../backend/cloud-store.ts'

export type { AddCloudServerInput, CloudStoreSnapshot, UpdateCloudServerInput }

/** 官方服务器登录或注册成功返回的配置与用量摘要。 */
export interface CloudOfficialAuthResult {
  readonly server: CloudServerView
  readonly profile: CloudAccountProfile
}

/** 连通性测试结果，包含服务端健康状态和当前可见游戏数量。 */
export interface CloudServerTestResult {
  readonly health: CloudHealthInfo
  readonly gameCount: number
}

/** 测试云服务器连接时的输入参数。 */
export interface TestCloudServerInput {
  readonly serverConfigId?: string
  readonly baseUrl?: string
  readonly token?: string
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
  readonly error: OperationError | null
  readonly cleanupError: OperationError | null
  readonly updatedAt: number
}

/** 云同步功能暴露给渲染进程的安全接口。 */
export interface DesktopCloudApi {
  /** 读取已保存的云服务器视图与游戏关联，不返回访问令牌原文。 */
  read(): Promise<OperationResult<CloudStoreSnapshot>>
  /** 新增云服务器配置并单独保存令牌。 */
  addServer(input: AddCloudServerInput): Promise<OperationResult<CloudServerView>>
  /** 修改云服务器配置或更新令牌。 */
  updateServer(input: UpdateCloudServerInput): Promise<OperationResult<CloudServerView>>
  /** 删除云服务器及其关联和令牌。 */
  removeServer(serverConfigId: string): Promise<OperationResult<CloudStoreSnapshot>>
  /** 测试云服务器健康检查与鉴权是否可用。 */
  testServer(input: TestCloudServerInput): Promise<OperationResult<CloudServerTestResult>>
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
  /** 把本机游戏的封面上传到对应的云端游戏。 */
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
  /** 扫描本机并拉取云端快照，生成云同步差异预览。 */
  prepareSync(input: PrepareCloudSyncInput): Promise<OperationResult<CloudSyncPreview>>
  /** 按新的方向或同步选项重算已有预览计划。 */
  updatePreview(input: UpdateCloudPreviewInput): Promise<OperationResult<CloudSyncPreview>>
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
  /** 下载并预览从云端备份恢复到本机目录的计划。 */
  prepareRestoreBackup(
    input: PrepareCloudBackupRestoreInput,
  ): Promise<OperationResult<CloudSyncPreview>>
  /** 执行云端备份恢复到本机的计划。 */
  executeRestoreBackup(previewId: string): Promise<OperationResult<CloudSyncJobState>>
  /** 向官方服务器请求发送邮箱验证码。 */
  authSendCode(input: CloudSendCodeRequest): Promise<OperationResult<null>>
  /** 使用邮箱验证码注册官方服务器账号并自动登录。 */
  authRegister(input: CloudRegisterRequest): Promise<OperationResult<CloudOfficialAuthResult>>
  /** 使用邮箱与密码登录官方服务器。 */
  authLogin(input: CloudLoginRequest): Promise<OperationResult<CloudOfficialAuthResult>>
  /** 通过邮箱验证码重置官方服务器密码。 */
  authResetPassword(input: CloudResetPasswordRequest): Promise<OperationResult<null>>
  /** 退出指定账号模式服务器的登录并清理会话令牌。 */
  authLogout(serverConfigId: string): Promise<OperationResult<CloudStoreSnapshot>>
  /** 读取当前云服务器的账号信息与出网下载流量统计。 */
  getAccountProfile(serverConfigId: string): Promise<OperationResult<CloudAccountProfile>>
}

/** 云同步安全桥的 IPC 通道名。 */
export const CLOUD_CHANNELS = {
  read: 'cloud:read',
  addServer: 'cloud:server-add',
  updateServer: 'cloud:server-update',
  removeServer: 'cloud:server-remove',
  testServer: 'cloud:server-test',
  authSendCode: 'cloud:auth-send-code',
  authRegister: 'cloud:auth-register',
  authLogin: 'cloud:auth-login',
  authResetPassword: 'cloud:auth-reset-password',
  authLogout: 'cloud:auth-logout',
  accountProfile: 'cloud:account-profile',
  listGames: 'cloud:games',
  createGame: 'cloud:game-create',
  renameGame: 'cloud:game-rename',
  deleteGame: 'cloud:game-delete',
  bindGame: 'cloud:game-bind',
  unbindGame: 'cloud:game-unbind',
  uploadPoster: 'cloud:poster-upload',
  downloadPoster: 'cloud:poster-download',
  prepareSync: 'cloud:sync-prepare',
  updatePreview: 'cloud:sync-update-preview',
  executeSync: 'cloud:sync-execute',
  jobs: 'cloud:sync-jobs',
  job: 'cloud:sync-job',
  cancelJob: 'cloud:sync-cancel',
  listBackups: 'cloud:backups',
  backupManifest: 'cloud:backup-manifest',
  deleteBackup: 'cloud:backup-delete',
  restoreBackupOnCloud: 'cloud:backup-restore-cloud',
  prepareRestoreBackup: 'cloud:backup-prepare-restore',
  executeRestoreBackup: 'cloud:backup-execute-restore',
} as const

function hasExactShape(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  )
}

function hasShapeWithOptional(
  value: unknown,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[],
): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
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

function invalidResult(message: string): Promise<OperationResult<never>> {
  return Promise.resolve({
    status: 'error',
    error: { code: 'invalid-request', message, canRetry: false },
  })
}

function isCloudServerView(value: unknown): value is CloudServerView {
  return (
    hasShapeWithOptional(
      value,
      ['id', 'name', 'baseUrl', 'serverId', 'createdAt', 'hasToken', 'isInsecureHttp'],
      ['isOfficial', 'authMode', 'accountEmail'],
    ) &&
    isOpaqueId(value.id) &&
    typeof value.name === 'string' &&
    value.name.trim().length > 0 &&
    value.name.length <= CLOUD_LIMITS.maxNameLength &&
    isNormalizedCloudBaseUrl(value.baseUrl) &&
    (value.serverId === null || isOpaqueId(value.serverId)) &&
    isTimestamp(value.createdAt) &&
    typeof value.hasToken === 'boolean' &&
    typeof value.isInsecureHttp === 'boolean' &&
    (value.isOfficial === undefined || typeof value.isOfficial === 'boolean') &&
    (value.authMode === undefined || isCloudAuthMode(value.authMode)) &&
    (value.accountEmail === undefined ||
      value.accountEmail === null ||
      isCloudEmail(value.accountEmail))
  )
}

function isCloudOfficialAuthResult(value: unknown): value is CloudOfficialAuthResult {
  return (
    hasExactShape(value, ['server', 'profile']) &&
    isCloudServerView(value.server) &&
    isCloudAccountProfile(value.profile)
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

function isCloudSyncPreview(value: unknown): value is CloudSyncPreview {
  return (
    hasExactShape(value, [
      'previewId',
      'kind',
      'localGameId',
      'serverConfigId',
      'cloudGameId',
      'cloudRevision',
      'backupId',
      'direction',
      'shouldBackup',
      'shouldDeleteExtras',
      'plan',
      'createdAt',
    ]) &&
    isOpaqueId(value.previewId) &&
    (value.kind === 'sync' || value.kind === 'restore-backup') &&
    isOpaqueId(value.localGameId) &&
    isOpaqueId(value.serverConfigId) &&
    isOpaqueId(value.cloudGameId) &&
    isCloudRevision(value.cloudRevision) &&
    (value.backupId === null || isOpaqueId(value.backupId)) &&
    isCloudSyncDirection(value.direction) &&
    typeof value.shouldBackup === 'boolean' &&
    typeof value.shouldDeleteExtras === 'boolean' &&
    isSyncPlan(value.plan) &&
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

/**
 * 用 invoke 创建冻结的 DesktopCloudApi；所有返回结构经过校验，且不传递令牌原文。
 *
 * @returns invoke 失败或返回格式不符时返回 internal-error 错误结果。
 */
export function createCloudBridge(
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>,
): DesktopCloudApi {
  async function call<T>(
    channel: string,
    args: readonly unknown[],
    guard: (value: unknown) => value is T,
  ): Promise<OperationResult<T>> {
    try {
      const value = await invoke(channel, ...args)
      if (isOperationResult(value, guard)) {
        return value
      }
    } catch {
      /* IPC 失败由统一兜底返回错误结构。 */
    }
    return {
      status: 'error',
      error: { code: 'internal-error', message: '无法完成云同步操作。', canRetry: true },
    }
  }

  return Object.freeze({
    read: () => call(CLOUD_CHANNELS.read, [], isCloudStoreSnapshot),
    addServer: (input: AddCloudServerInput) =>
      call(CLOUD_CHANNELS.addServer, [input], isCloudServerView),
    updateServer: (input: UpdateCloudServerInput) =>
      call(CLOUD_CHANNELS.updateServer, [input], isCloudServerView),
    removeServer: (serverConfigId: string) => {
      if (!isOpaqueId(serverConfigId)) {
        return invalidResult('云服务器引用无效。')
      }
      return call(CLOUD_CHANNELS.removeServer, [{ serverConfigId }], isCloudStoreSnapshot)
    },
    testServer: (input: TestCloudServerInput) =>
      call(CLOUD_CHANNELS.testServer, [input], isCloudServerTestResult),
    listGames: (serverConfigId: string) => {
      if (!isOpaqueId(serverConfigId)) {
        return invalidResult('云服务器引用无效。')
      }
      return call(CLOUD_CHANNELS.listGames, [{ serverConfigId }], isCloudGameList)
    },
    createGame: (serverConfigId: string, name: string) => {
      if (!isOpaqueId(serverConfigId)) {
        return invalidResult('云服务器引用无效。')
      }
      return call(CLOUD_CHANNELS.createGame, [{ serverConfigId, name }], isCloudGameSummary)
    },
    renameGame: (serverConfigId: string, cloudGameId: string, name: string) => {
      if (!isOpaqueId(serverConfigId) || !isOpaqueId(cloudGameId)) {
        return invalidResult('云端游戏引用无效。')
      }
      return call(
        CLOUD_CHANNELS.renameGame,
        [{ serverConfigId, cloudGameId, name }],
        isCloudGameSummary,
      )
    },
    deleteGame: (serverConfigId: string, cloudGameId: string) => {
      if (!isOpaqueId(serverConfigId) || !isOpaqueId(cloudGameId)) {
        return invalidResult('云端游戏引用无效。')
      }
      return call(CLOUD_CHANNELS.deleteGame, [{ serverConfigId, cloudGameId }], isNullValue)
    },
    bindGame: (localGameId: string, serverConfigId: string, cloudGameId: string) => {
      if (!isOpaqueId(localGameId) || !isOpaqueId(serverConfigId) || !isOpaqueId(cloudGameId)) {
        return invalidResult('游戏云绑定参数无效。')
      }
      return call(
        CLOUD_CHANNELS.bindGame,
        [{ localGameId, serverConfigId, cloudGameId }],
        isCloudStoreSnapshot,
      )
    },
    unbindGame: (localGameId: string, serverConfigId: string) => {
      if (!isOpaqueId(localGameId) || !isOpaqueId(serverConfigId)) {
        return invalidResult('游戏云绑定参数无效。')
      }
      return call(
        CLOUD_CHANNELS.unbindGame,
        [{ localGameId, serverConfigId }],
        isCloudStoreSnapshot,
      )
    },
    uploadPoster: (localGameId: string, serverConfigId: string, cloudGameId: string) => {
      if (!isOpaqueId(localGameId) || !isOpaqueId(serverConfigId) || !isOpaqueId(cloudGameId)) {
        return invalidResult('封面参数无效。')
      }
      return call(
        CLOUD_CHANNELS.uploadPoster,
        [{ localGameId, serverConfigId, cloudGameId }],
        isPosterHashResult,
      )
    },
    downloadPoster: (localGameId: string, serverConfigId: string, cloudGameId: string) => {
      if (!isOpaqueId(localGameId) || !isOpaqueId(serverConfigId) || !isOpaqueId(cloudGameId)) {
        return invalidResult('封面参数无效。')
      }
      return call(
        CLOUD_CHANNELS.downloadPoster,
        [{ localGameId, serverConfigId, cloudGameId }],
        isPosterHashResult,
      )
    },
    prepareSync: (input: PrepareCloudSyncInput) =>
      call(CLOUD_CHANNELS.prepareSync, [input], isCloudSyncPreview),
    updatePreview: (input: UpdateCloudPreviewInput) =>
      call(CLOUD_CHANNELS.updatePreview, [input], isCloudSyncPreview),
    executeSync: (previewId: string) => {
      if (!isOpaqueId(previewId)) {
        return invalidResult('同步预览引用无效。')
      }
      return call(CLOUD_CHANNELS.executeSync, [{ previewId }], isCloudSyncJobState)
    },
    jobs: () => call(CLOUD_CHANNELS.jobs, [], isCloudSyncJobList),
    job: (jobId: string) => {
      if (!isOpaqueId(jobId)) {
        return invalidResult('同步任务引用无效。')
      }
      return call(CLOUD_CHANNELS.job, [{ jobId }], isCloudSyncJobState)
    },
    cancelJob: (jobId: string) => {
      if (!isOpaqueId(jobId)) {
        return invalidResult('同步任务引用无效。')
      }
      return call(CLOUD_CHANNELS.cancelJob, [{ jobId }], isCloudSyncJobState)
    },
    listBackups: (serverConfigId: string, cloudGameId: string) => {
      if (!isOpaqueId(serverConfigId) || !isOpaqueId(cloudGameId)) {
        return invalidResult('云端备份查询参数无效。')
      }
      return call(CLOUD_CHANNELS.listBackups, [{ serverConfigId, cloudGameId }], isCloudBackupList)
    },
    backupManifest: (serverConfigId: string, cloudGameId: string, backupId: string) => {
      if (!isOpaqueId(serverConfigId) || !isOpaqueId(cloudGameId) || !isOpaqueId(backupId)) {
        return invalidResult('云端备份引用无效。')
      }
      return call(
        CLOUD_CHANNELS.backupManifest,
        [{ serverConfigId, cloudGameId, backupId }],
        isSyncBackupManifest,
      )
    },
    deleteBackup: (serverConfigId: string, cloudGameId: string, backupId: string) => {
      if (!isOpaqueId(serverConfigId) || !isOpaqueId(cloudGameId) || !isOpaqueId(backupId)) {
        return invalidResult('云端备份引用无效。')
      }
      return call(
        CLOUD_CHANNELS.deleteBackup,
        [{ serverConfigId, cloudGameId, backupId }],
        isNullValue,
      )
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
        return invalidResult('云端回滚参数无效。')
      }
      return call(
        CLOUD_CHANNELS.restoreBackupOnCloud,
        [
          {
            serverConfigId,
            cloudGameId,
            backupId,
            expectedRevision,
            ...(localGameId !== undefined ? { localGameId } : {}),
          },
        ],
        isCloudBackupRestoreResult,
      )
    },
    prepareRestoreBackup: (input: PrepareCloudBackupRestoreInput) =>
      call(CLOUD_CHANNELS.prepareRestoreBackup, [input], isCloudSyncPreview),
    executeRestoreBackup: (previewId: string) => {
      if (!isOpaqueId(previewId)) {
        return invalidResult('恢复预览引用无效。')
      }
      return call(CLOUD_CHANNELS.executeRestoreBackup, [{ previewId }], isCloudSyncJobState)
    },
    authSendCode: (input: CloudSendCodeRequest) =>
      call(CLOUD_CHANNELS.authSendCode, [input], isNullValue),
    authRegister: (input: CloudRegisterRequest) =>
      call(CLOUD_CHANNELS.authRegister, [input], isCloudOfficialAuthResult),
    authLogin: (input: CloudLoginRequest) =>
      call(CLOUD_CHANNELS.authLogin, [input], isCloudOfficialAuthResult),
    authResetPassword: (input: CloudResetPasswordRequest) =>
      call(CLOUD_CHANNELS.authResetPassword, [input], isNullValue),
    authLogout: (serverConfigId: string) => {
      if (!isOpaqueId(serverConfigId)) {
        return invalidResult('云服务器引用无效。')
      }
      return call(CLOUD_CHANNELS.authLogout, [{ serverConfigId }], isCloudStoreSnapshot)
    },
    getAccountProfile: (serverConfigId: string) => {
      if (!isOpaqueId(serverConfigId)) {
        return invalidResult('云服务器引用无效。')
      }
      return call(CLOUD_CHANNELS.accountProfile, [{ serverConfigId }], isCloudAccountProfile)
    },
  })
}
