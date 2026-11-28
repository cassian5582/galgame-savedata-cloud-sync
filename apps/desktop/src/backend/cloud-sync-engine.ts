import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { finished } from 'node:stream/promises'
import {
  BATCH_TIMEOUTS_MS,
  OFFICIAL_CLOUD_SERVER_URL,
  POSTER_MIME_TYPES,
  SYNC_LIMITS,
  SYNC_SCHEMA_VERSION,
  createSyncPlan,
  detectPosterFormat,
  isOpaqueId,
  isSyncFileWrite,
  isSyncWriteEntry,
  normalizeCloudBaseUrl,
  syncPathKey,
} from '@savedata-sync/shared'
import type {
  CloudAccountProfile,
  CloudAuthSessionResult,
  CloudBackupList,
  CloudBackupRestoreResult,
  CloudCreateTransactionRequest,
  CloudGameSummary,
  CloudLoginRequest,
  CloudRegisterRequest,
  CloudResetPasswordRequest,
  CloudSendCodeRequest,
  CloudSyncDirection,
  CloudUploadFileSpec,
  LibraryGame,
  OperationError,
  SyncApplyResult,
  SyncBackupManifest,
  SyncEntry,
  SyncPlan,
  SyncPlanEntry,
  SyncSnapshot,
} from '@savedata-sync/shared'
import type {
  CloudOfficialAuthResult,
  CloudServerTestResult,
  CloudSyncJobState,
  CloudSyncPreview,
  CloudSyncStage,
  PrepareCloudBackupRestoreInput,
  PrepareCloudSyncInput,
  TestCloudServerInput,
  UpdateCloudPreviewInput,
} from '../bridge/cloud-bridge.ts'
import { ArchiveCancelledError, ArchiveError } from './archive-errors.ts'
import type { CloudHttpClient } from './cloud-http-client.ts'
import type { DesktopCloudStore } from './cloud-store.ts'
import type { DesktopDirectoryAdapter } from './directory-adapter.ts'
import { HttpOperationError, toHttpError } from './http-errors.ts'
import type { DesktopLibrary } from './library-store.ts'
import type { PosterStore } from './poster-store.ts'
import { DesktopSyncScanner } from './sync-scanner.ts'
import type { DesktopSyncMaterial, DesktopSyncWriter } from './sync-writer.ts'

const MAX_RETAINED = 32

/** 云同步引擎的依赖参数。 */
export interface DesktopCloudSyncEngineOptions {
  readonly store: DesktopCloudStore
  readonly client: CloudHttpClient
  readonly library: Pick<DesktopLibrary, 'snapshot'>
  readonly adapter: DesktopDirectoryAdapter
  readonly writer: Pick<DesktopSyncWriter, 'apply' | 'checkSpace' | 'retryCleanup'>
  readonly posters: Pick<PosterStore, 'read' | 'save'>
  readonly cacheDirectory: string
}

interface StoredPreview {
  readonly preview: CloudSyncPreview
  readonly localSnapshot: SyncSnapshot
  readonly remoteSnapshot: SyncSnapshot
}

interface RunningJob {
  readonly controller: AbortController
  state: CloudSyncJobState
  worker: Promise<void> | null
  hasTimedOut: boolean
}

function buildPlanEntriesIndex(snapshot: SyncSnapshot): ReadonlyMap<string, SyncEntry> {
  return new Map(snapshot.entries.map((entry) => [entry.entryId, entry]))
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
        if (entries.size >= SYNC_LIMITS.maxEntries) {
          throw new HttpOperationError(
            'resource-limit',
            'The cloud backup directory tree exceeds restore limits.',
          )
        }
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
    if (entries.size >= SYNC_LIMITS.maxEntries) {
      throw new HttpOperationError(
        'resource-limit',
        'The cloud backup directory tree exceeds restore limits.',
      )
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
  return {
    schemaVersion: SYNC_SCHEMA_VERSION,
    scanId: randomUUID(),
    deviceId,
    rootId,
    observedAt: Date.now(),
    entries: [...entries.values()],
    error: null,
  }
}

async function computeFileSha256(
  adapter: DesktopDirectoryAdapter,
  rootId: string,
  entry: SyncEntry,
  signal: AbortSignal,
): Promise<string> {
  const opened = await adapter.openFile({ rootId, entryId: entry.entryId })
  if (opened.status === 'error') {
    throw new HttpOperationError(opened.error.code, opened.error.message)
  }
  const { stream, verifyUnchanged } = opened.value
  const hasher = createHash('sha256')
  let total = 0
  try {
    for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
      if (signal.aborted) {
        throw signal.reason
      }
      if (!Buffer.isBuffer(chunk)) {
        throw new HttpOperationError('io-failure', 'Unexpected local read chunk type.')
      }
      total += chunk.length
      hasher.update(chunk)
    }
    if (entry.sizeBytes !== null && total !== entry.sizeBytes) {
      throw new HttpOperationError('source-changed', 'The local save file changed while reading.')
    }
    await verifyUnchanged()
    return hasher.digest('hex')
  } finally {
    stream.destroy()
    await finished(stream).catch(() => undefined)
  }
}

/**
 * 桌面端云同步引擎：编排连通性检查、双向差异预览、流式上传事务、经 DesktopSyncWriter 的下载写入，以及云端备份管理。
 */
export class DesktopCloudSyncEngine {
  private readonly store: DesktopCloudStore
  private readonly client: CloudHttpClient
  private readonly library: Pick<DesktopLibrary, 'snapshot'>
  private readonly adapter: DesktopDirectoryAdapter
  private readonly writer: Pick<DesktopSyncWriter, 'apply' | 'checkSpace' | 'retryCleanup'>
  private readonly posters: Pick<PosterStore, 'read' | 'save'>
  private readonly cacheDirectory: string
  private readonly scanner: DesktopSyncScanner
  private readonly previews = new Map<string, StoredPreview>()
  private readonly jobs = new Map<string, RunningJob>()
  private isStopped = false

  constructor(options: DesktopCloudSyncEngineOptions) {
    this.store = options.store
    this.client = options.client
    this.library = options.library
    this.adapter = options.adapter
    this.writer = options.writer
    this.posters = options.posters
    this.cacheDirectory = options.cacheDirectory
    this.scanner = new DesktopSyncScanner(options.adapter)
  }

  /** 判断当前是否有运行中的云同步或云恢复任务。 */
  hasRunningWork(): boolean {
    return [...this.jobs.values()].some((job) => job.state.status === 'running')
  }

  /** 测试指定云服务器配置或填写的地址与令牌是否连通且鉴权有效。 */
  async testServer(input: TestCloudServerInput): Promise<CloudServerTestResult> {
    this.assertRunning()
    let baseUrl: string
    let token: string
    let serverConfigId: string | null = null
    if (input.serverConfigId !== undefined) {
      const saved = this.store.getCredentials(input.serverConfigId)
      serverConfigId = saved.server.id
      baseUrl =
        input.baseUrl === undefined ? saved.server.baseUrl : normalizeCloudBaseUrl(input.baseUrl)
      token =
        input.token === undefined
          ? saved.token
          : input.token.trim().length > 0
            ? input.token.trim()
            : saved.token
    } else {
      if (
        typeof input.baseUrl !== 'string' ||
        typeof input.token !== 'string' ||
        !input.token.trim()
      ) {
        throw new HttpOperationError(
          'invalid-request',
          'Enter both the cloud server URL and API token.',
        )
      }
      baseUrl = normalizeCloudBaseUrl(input.baseUrl)
      token = input.token.trim()
    }
    const health = await this.client.health(baseUrl)
    const games = await this.client.listGames(baseUrl, token)
    if (serverConfigId !== null && input.baseUrl === undefined) {
      await this.store.updateServerIdentity(serverConfigId, health.serverId)
    }
    return { health, gameCount: games.length }
  }

  /** 向官方服务器请求发送邮箱验证码。 */
  async sendOfficialAuthCode(payload: CloudSendCodeRequest): Promise<void> {
    this.assertRunning()
    await this.client.sendAuthCode(OFFICIAL_CLOUD_SERVER_URL, payload)
  }

  /** 注册官方服务器邮箱账号并保存个人会话配置。 */
  registerOfficialAccount(payload: CloudRegisterRequest): Promise<CloudOfficialAuthResult> {
    this.assertRunning()
    return this.completeOfficialAuth(
      this.client.registerAccount(OFFICIAL_CLOUD_SERVER_URL, payload),
    )
  }

  /** 登录官方服务器邮箱账号并更新个人会话令牌。 */
  loginOfficialAccount(payload: CloudLoginRequest): Promise<CloudOfficialAuthResult> {
    this.assertRunning()
    return this.completeOfficialAuth(this.client.loginAccount(OFFICIAL_CLOUD_SERVER_URL, payload))
  }

  /** 通过邮箱验证码重置官方服务器密码。 */
  async resetOfficialPassword(payload: CloudResetPasswordRequest): Promise<void> {
    this.assertRunning()
    await this.client.resetPassword(OFFICIAL_CLOUD_SERVER_URL, payload)
  }

  /** 退出登录并清理本地保存的会话令牌与账号标识。 */
  async logoutServerAccount(
    serverConfigId: string,
  ): Promise<ReturnType<DesktopCloudStore['snapshot']>> {
    this.assertRunning()
    const server = this.store.getServer(serverConfigId)
    try {
      const credentials = this.store.getCredentials(serverConfigId)
      await this.client.logoutAccount(server.baseUrl, credentials.token).catch(() => undefined)
    } catch {
      /* 本地已无令牌时仍需清空残留账号邮箱字段。 */
    }
    await this.store.updateServer({ id: serverConfigId, token: null, accountEmail: null })
    return this.store.snapshot()
  }

  /** 读取当前云服务器账号资料与已用下载流量统计。 */
  async getAccountProfile(serverConfigId: string): Promise<CloudAccountProfile> {
    this.assertRunning()
    const { server, token } = this.store.getCredentials(serverConfigId)
    return this.client.getAccountProfile(server.baseUrl, token)
  }

  private async completeOfficialAuth(
    sessionPromise: Promise<CloudAuthSessionResult>,
  ): Promise<CloudOfficialAuthResult> {
    const [health, session] = await Promise.all([
      this.client.health(OFFICIAL_CLOUD_SERVER_URL),
      sessionPromise,
    ])
    const server = await this.store.upsertOfficialServer({
      serverId: health.serverId,
      accountEmail: session.account.email,
      token: session.token,
    })
    return {
      server,
      profile: {
        account: session.account,
        usage: session.usage,
      },
    }
  }

  /** 列出云端服务器上的游戏摘要。 */
  async listRemoteGames(serverConfigId: string): Promise<readonly CloudGameSummary[]> {
    this.assertRunning()
    const { server, token } = this.store.getCredentials(serverConfigId)
    return this.client.listGames(server.baseUrl, token)
  }

  /** 在云端创建新游戏。 */
  async createRemoteGame(serverConfigId: string, name: string): Promise<CloudGameSummary> {
    this.assertRunning()
    const { server, token } = this.store.getCredentials(serverConfigId)
    return this.client.createGame(server.baseUrl, token, name)
  }

  /** 重命名云端游戏。 */
  async renameRemoteGame(
    serverConfigId: string,
    cloudGameId: string,
    name: string,
  ): Promise<CloudGameSummary> {
    this.assertRunning()
    const { server, token } = this.store.getCredentials(serverConfigId)
    return this.client.renameGame(server.baseUrl, token, cloudGameId, name)
  }

  /** 删除云端游戏及其历史备份和封面。 */
  async deleteRemoteGame(serverConfigId: string, cloudGameId: string): Promise<void> {
    this.assertRunning()
    const { server, token } = this.store.getCredentials(serverConfigId)
    await this.client.deleteGame(server.baseUrl, token, cloudGameId)
  }

  /** 把本机游戏封面上传到云端游戏；本机没有封面时抛出 not-found。 */
  async uploadGamePoster(
    localGameId: string,
    serverConfigId: string,
    cloudGameId: string,
  ): Promise<{ readonly posterHash: string }> {
    this.assertRunning()
    const game = this.requireLocalGame(localGameId)
    if (!game.posterHash) {
      throw new HttpOperationError('not-found', 'This game has no local poster to upload.')
    }
    const { server, token } = this.store.getCredentials(serverConfigId)
    const base64 = await this.posters.read(localGameId, game.posterHash)
    const bytes = Buffer.from(base64, 'base64')
    const format = detectPosterFormat(bytes)
    if (format === null) {
      throw new HttpOperationError('invalid-request', 'The local poster format is unsupported.')
    }
    return this.client.putPoster(
      server.baseUrl,
      token,
      cloudGameId,
      bytes,
      POSTER_MIME_TYPES[format],
    )
  }

  /** 从云端下载游戏封面并保存到本机封面库。 */
  async downloadGamePoster(
    localGameId: string,
    serverConfigId: string,
    cloudGameId: string,
  ): Promise<{ readonly posterHash: string }> {
    this.assertRunning()
    this.requireLocalGame(localGameId)
    const { server, token } = this.store.getCredentials(serverConfigId)
    const downloaded = await this.client.getPoster(server.baseUrl, token, cloudGameId)
    const posterHash = await this.posters.save(localGameId, downloaded.data.toString('base64'))
    return { posterHash }
  }

  /** 扫描本机目录并拉取云端游戏当前快照，生成同步预览。 */
  async prepareSync(input: PrepareCloudSyncInput): Promise<CloudSyncPreview> {
    this.assertRunning()
    if (!isOpaqueId(input.cloudGameId)) {
      throw new HttpOperationError('invalid-request', 'The cloud game reference is invalid.')
    }
    const localGame = this.requireLocalGameWithRoot(input.localGameId)
    const { server, token } = this.store.getCredentials(input.serverConfigId)
    const localSnapshot = await this.scanLocalRoot(localGame.rootId)
    const remote = await this.client.getSnapshot(server.baseUrl, token, input.cloudGameId)
    const shouldBackup = input.shouldBackup ?? true
    const shouldDeleteExtras = input.shouldDeleteExtras ?? false
    const plan = this.buildSyncPlan(
      localGame.id,
      input.direction,
      shouldBackup,
      shouldDeleteExtras,
      localSnapshot,
      remote.snapshot,
    )
    const preview: CloudSyncPreview = {
      previewId: plan.planId,
      kind: 'sync',
      localGameId: localGame.id,
      serverConfigId: server.id,
      cloudGameId: input.cloudGameId,
      cloudRevision: remote.revision,
      backupId: null,
      direction: input.direction,
      shouldBackup,
      shouldDeleteExtras,
      plan,
      createdAt: Date.now(),
    }
    this.savePreview({ preview, localSnapshot, remoteSnapshot: remote.snapshot })
    return structuredClone(preview)
  }

  /** 使用已缓存的本机与云端快照重算同步方向和选项，无需重复扫描。 */
  updatePreview(input: UpdateCloudPreviewInput): CloudSyncPreview {
    this.assertRunning()
    const stored = this.requireValidPreview(input.previewId)
    if (stored.preview.kind !== 'sync') {
      throw new HttpOperationError(
        'invalid-request',
        'Cloud backup restore options cannot be changed.',
      )
    }
    const plan = this.buildSyncPlan(
      stored.preview.localGameId,
      input.direction,
      input.shouldBackup,
      input.shouldDeleteExtras,
      stored.localSnapshot,
      stored.remoteSnapshot,
    )
    const updated: CloudSyncPreview = {
      ...stored.preview,
      previewId: plan.planId,
      direction: input.direction,
      shouldBackup: input.shouldBackup,
      shouldDeleteExtras: input.shouldDeleteExtras,
      plan,
    }
    this.previews.delete(stored.preview.previewId)
    this.savePreview({
      preview: updated,
      localSnapshot: stored.localSnapshot,
      remoteSnapshot: stored.remoteSnapshot,
    })
    return structuredClone(updated)
  }

  /** 开始执行已预览的双向云同步任务并立即返回初始任务状态。 */
  executeSync(previewId: string): CloudSyncJobState {
    this.assertRunning()
    const stored = this.requireValidPreview(previewId)
    if (stored.preview.kind !== 'sync') {
      throw new HttpOperationError(
        'invalid-request',
        'Use executeRestoreBackup for backup restores.',
      )
    }
    return this.startJob(stored)
  }

  /** 列出云端游戏的备份列表。 */
  async listCloudBackups(serverConfigId: string, cloudGameId: string): Promise<CloudBackupList> {
    this.assertRunning()
    const { server, token } = this.store.getCredentials(serverConfigId)
    return this.client.listBackups(server.baseUrl, token, cloudGameId)
  }

  /** 读取云端单轮备份的详细清单。 */
  async getCloudBackupManifest(
    serverConfigId: string,
    cloudGameId: string,
    backupId: string,
  ): Promise<SyncBackupManifest> {
    this.assertRunning()
    const { server, token } = this.store.getCredentials(serverConfigId)
    return this.client.getBackupManifest(server.baseUrl, token, cloudGameId, backupId)
  }

  /** 删除云端指定历史备份轮次。 */
  async deleteCloudBackup(
    serverConfigId: string,
    cloudGameId: string,
    backupId: string,
  ): Promise<void> {
    this.assertRunning()
    const { server, token } = this.store.getCredentials(serverConfigId)
    await this.client.deleteBackup(server.baseUrl, token, cloudGameId, backupId)
  }

  /** 在云端将游戏当前存档直接回滚到指定历史备份；成功后若绑定存在则更新同步版本号。 */
  async restoreCloudBackupOnServer(
    serverConfigId: string,
    cloudGameId: string,
    backupId: string,
    expectedRevision: number,
    localGameId?: string,
  ): Promise<CloudBackupRestoreResult> {
    this.assertRunning()
    const { server, token } = this.store.getCredentials(serverConfigId)
    const result = await this.client.restoreBackupOnCloud(
      server.baseUrl,
      token,
      cloudGameId,
      backupId,
      expectedRevision,
    )
    if (localGameId !== undefined) {
      const binding = this.store.getBinding(localGameId, serverConfigId)
      if (binding && binding.cloudGameId === cloudGameId) {
        await this.store.recordSyncSuccess(
          localGameId,
          serverConfigId,
          cloudGameId,
          result.revision,
          result.updatedAt,
        )
      }
    }
    return result
  }

  /** 扫描本机目录并读取云端备份清单，生成恢复到本机的预览计划。 */
  async prepareRestoreCloudBackup(
    input: PrepareCloudBackupRestoreInput,
  ): Promise<CloudSyncPreview> {
    this.assertRunning()
    if (!isOpaqueId(input.cloudGameId) || !isOpaqueId(input.backupId)) {
      throw new HttpOperationError('invalid-request', 'The cloud backup reference is invalid.')
    }
    const localGame = this.requireLocalGameWithRoot(input.localGameId)
    const { server, token } = this.store.getCredentials(input.serverConfigId)
    const localSnapshot = await this.scanLocalRoot(localGame.rootId)
    const manifest = await this.client.getBackupManifest(
      server.baseUrl,
      token,
      input.cloudGameId,
      input.backupId,
    )
    const backupSnapshot = buildBackupSnapshot(manifest, this.adapter.deviceId, localGame.rootId)
    const plan = createSyncPlan({
      planId: randomUUID(),
      projectId: localGame.id,
      operation: 'restore',
      direction: 'local-restore',
      shouldBackup: true,
      shouldDeleteExtras: true,
      source: backupSnapshot,
      target: localSnapshot,
    })
    const preview: CloudSyncPreview = {
      previewId: plan.planId,
      kind: 'restore-backup',
      localGameId: localGame.id,
      serverConfigId: server.id,
      cloudGameId: input.cloudGameId,
      cloudRevision: 0,
      backupId: input.backupId,
      direction: 'cloud-to-local',
      shouldBackup: true,
      shouldDeleteExtras: true,
      plan,
      createdAt: Date.now(),
    }
    this.savePreview({ preview, localSnapshot, remoteSnapshot: backupSnapshot })
    return structuredClone(preview)
  }

  /** 开始执行云端备份恢复到本机的任务并立即返回初始任务状态。 */
  executeRestoreBackup(previewId: string): CloudSyncJobState {
    this.assertRunning()
    const stored = this.requireValidPreview(previewId)
    if (stored.preview.kind !== 'restore-backup') {
      throw new HttpOperationError('invalid-request', 'Use executeSync for regular cloud syncs.')
    }
    return this.startJob(stored)
  }

  /** 列出最近保存的云同步任务状态。 */
  listJobs(): readonly CloudSyncJobState[] {
    return [...this.jobs.values()]
      .map((item) => structuredClone(item.state))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /** 读取单个云同步任务的状态。 */
  getJob(jobId: string): CloudSyncJobState {
    const job = this.jobs.get(jobId)
    if (!isOpaqueId(jobId) || !job) {
      throw new HttpOperationError('not-found', 'The cloud sync task does not exist.')
    }
    return structuredClone(job.state)
  }

  /** 取消进行中的云同步任务。 */
  cancelJob(jobId: string): CloudSyncJobState {
    const job = this.jobs.get(jobId)
    if (!isOpaqueId(jobId) || !job) {
      throw new HttpOperationError('not-found', 'The cloud sync task does not exist.')
    }
    if (job.state.status === 'running') {
      job.controller.abort(new ArchiveCancelledError())
    }
    return structuredClone(job.state)
  }

  /** 等待指定任务到达终态并返回最终状态。 */
  async waitJob(jobId: string): Promise<CloudSyncJobState> {
    const job = this.jobs.get(jobId)
    if (!isOpaqueId(jobId) || !job) {
      throw new HttpOperationError('not-found', 'The cloud sync task does not exist.')
    }
    await job.worker
    return structuredClone(job.state)
  }

  /** 取消所有运行中的云同步任务并清理缓存，等待任务退出。 */
  async stop(): Promise<void> {
    this.isStopped = true
    for (const job of this.jobs.values()) {
      if (job.state.status === 'running') {
        job.controller.abort(new ArchiveCancelledError())
      }
    }
    await Promise.allSettled(
      [...this.jobs.values()].flatMap((job) => (job.worker ? [job.worker] : [])),
    )
    await this.scanner.stop()
    await rm(join(this.cacheDirectory, 'cloud-downloads'), { recursive: true, force: true }).catch(
      () => undefined,
    )
  }

  private assertRunning(): void {
    if (this.isStopped) {
      throw new HttpOperationError('busy', 'The cloud sync engine is stopping.')
    }
  }

  private requireLocalGame(localGameId: string): LibraryGame {
    if (!isOpaqueId(localGameId)) {
      throw new HttpOperationError('invalid-request', 'The local game reference is invalid.')
    }
    const game = this.library.snapshot().config.games.find((item) => item.id === localGameId)
    if (!game) {
      throw new HttpOperationError('not-found', 'The local game does not exist.')
    }
    return game
  }

  private requireLocalGameWithRoot(localGameId: string): LibraryGame & { readonly rootId: string } {
    const game = this.requireLocalGame(localGameId)
    if (game.rootId === null) {
      throw new HttpOperationError('not-found', 'Choose a local save folder for this game first.')
    }
    return game as LibraryGame & { readonly rootId: string }
  }

  private async scanLocalRoot(rootId: string): Promise<SyncSnapshot> {
    const started = this.scanner.start(rootId)
    const finishedScan = await this.scanner.wait(started.scanId)
    if (finishedScan.status === 'failed') {
      throw new HttpOperationError(
        finishedScan.error?.code ?? 'io-failure',
        finishedScan.error?.message ?? 'Failed to scan the local save directory.',
      )
    }
    if (finishedScan.status !== 'succeeded' || !finishedScan.snapshot) {
      throw new HttpOperationError('io-failure', 'The local directory scan did not finish.')
    }
    return finishedScan.snapshot
  }

  private buildSyncPlan(
    projectId: string,
    direction: CloudSyncDirection,
    shouldBackup: boolean,
    shouldDeleteExtras: boolean,
    localSnapshot: SyncSnapshot,
    remoteSnapshot: SyncSnapshot,
  ): SyncPlan {
    return createSyncPlan({
      planId: randomUUID(),
      projectId,
      operation: 'copy',
      direction: direction === 'local-to-cloud' ? 'dialer-to-listener' : 'listener-to-dialer',
      shouldBackup,
      shouldDeleteExtras,
      source: direction === 'local-to-cloud' ? localSnapshot : remoteSnapshot,
      target: direction === 'local-to-cloud' ? remoteSnapshot : localSnapshot,
    })
  }

  private savePreview(item: StoredPreview): void {
    if (this.previews.size >= MAX_RETAINED) {
      const oldestKey = this.previews.keys().next().value
      if (oldestKey !== undefined) {
        this.previews.delete(oldestKey)
      }
    }
    this.previews.set(item.preview.previewId, item)
  }

  private requireValidPreview(previewId: string): StoredPreview {
    if (!isOpaqueId(previewId)) {
      throw new HttpOperationError('invalid-request', 'The preview reference is invalid.')
    }
    const stored = this.previews.get(previewId)
    if (!stored) {
      throw new HttpOperationError('not-found', 'The cloud sync preview expired. Scan again.')
    }
    if (Date.now() - stored.preview.createdAt > SYNC_LIMITS.snapshotLifetimeMs) {
      this.previews.delete(previewId)
      throw new HttpOperationError('plan-expired', 'The cloud sync preview expired. Scan again.')
    }
    return stored
  }

  private evictOldJobs(): void {
    while (this.jobs.size >= MAX_RETAINED) {
      const finishedKey = [...this.jobs.entries()].find(
        ([, job]) => job.state.status !== 'running',
      )?.[0]
      if (!finishedKey) {
        break
      }
      this.jobs.delete(finishedKey)
    }
  }

  private startJob(stored: StoredPreview): CloudSyncJobState {
    const { preview } = stored
    if (!preview.plan.canExecute) {
      throw new HttpOperationError(
        'invalid-request',
        'Resolve directory conflicts or limits before starting sync.',
      )
    }
    const expectedRootId =
      preview.direction === 'local-to-cloud'
        ? preview.plan.source.rootId
        : preview.plan.target.rootId
    const localGame = this.requireLocalGameWithRoot(preview.localGameId)
    if (localGame.rootId !== expectedRootId) {
      throw new HttpOperationError(
        'session-mismatch',
        'The local save directory changed. Scan again.',
      )
    }
    this.store.getCredentials(preview.serverConfigId)
    if (
      [...this.jobs.values()].some(
        (item) => item.state.localGameId === preview.localGameId && item.state.status === 'running',
      )
    ) {
      throw new HttpOperationError('busy', 'Another cloud sync task is running for this game.')
    }

    this.previews.delete(preview.previewId)
    this.evictOldJobs()

    const jobId = randomUUID()
    const controller = new AbortController()
    const totalFiles = preview.plan.transferFileCount
    const totalBytes = preview.plan.totalFileBytes ?? 0
    const initialStage: CloudSyncStage =
      preview.direction === 'local-to-cloud' ? 'hashing' : 'downloading'

    const job: RunningJob = {
      controller,
      hasTimedOut: false,
      worker: null,
      state: {
        jobId,
        kind: preview.kind,
        localGameId: preview.localGameId,
        serverConfigId: preview.serverConfigId,
        cloudGameId: preview.cloudGameId,
        backupId: preview.backupId,
        direction: preview.direction,
        status: 'running',
        stage: initialStage,
        totalFiles,
        completedFiles: 0,
        totalBytes,
        transferredBytes: 0,
        currentPath: null,
        expectedRevision: preview.cloudRevision,
        resultRevision: null,
        cloudBackupId: null,
        localBackupId: null,
        error: null,
        cleanupError: null,
        updatedAt: Date.now(),
      },
    }
    this.jobs.set(jobId, job)

    const timeout = setTimeout(() => {
      job.hasTimedOut = true
      controller.abort(new HttpOperationError('timeout', 'The cloud sync operation timed out.'))
    }, BATCH_TIMEOUTS_MS.total)
    timeout.unref()

    job.worker = (
      preview.direction === 'local-to-cloud'
        ? this.runUploadJob(job, preview)
        : this.runDownloadJob(job, preview)
    ).finally(() => {
      clearTimeout(timeout)
    })

    return structuredClone(job.state)
  }

  private setJobState(job: RunningJob, patch: Partial<CloudSyncJobState>): void {
    job.state = {
      ...job.state,
      ...patch,
      updatedAt: Date.now(),
    }
  }

  private verifyGameRootStillBound(preview: CloudSyncPreview, expectedRootId: string): void {
    const game = this.requireLocalGameWithRoot(preview.localGameId)
    if (game.rootId !== expectedRootId) {
      throw new HttpOperationError(
        'session-mismatch',
        'The local save directory changed during sync.',
      )
    }
  }

  private async runUploadJob(job: RunningJob, preview: CloudSyncPreview): Promise<void> {
    let createdTxId: string | null = null
    let hasCommitted = false
    const { server, token } = this.store.getCredentials(preview.serverConfigId)
    try {
      const localRootId = preview.plan.source.rootId
      this.verifyGameRootStillBound(preview, localRootId)
      const writes = preview.plan.entries.filter(isSyncWriteEntry)
      if (writes.length === 0) {
        await this.store.recordSyncSuccess(
          preview.localGameId,
          preview.serverConfigId,
          preview.cloudGameId,
          preview.cloudRevision,
          Date.now(),
        )
        this.setJobState(job, {
          status: 'succeeded',
          stage: 'done',
          resultRevision: preview.cloudRevision,
          currentPath: null,
        })
        return
      }

      const sourceById = buildPlanEntriesIndex(preview.plan.source)
      const createDirectories: (readonly string[])[] = []
      const deleteFiles: (readonly string[])[] = []
      const deleteDirectories: (readonly string[])[] = []
      const uploadTargets: { readonly op: SyncPlanEntry; readonly entry: SyncEntry }[] = []

      for (const op of writes) {
        if (op.action === 'create-directory') {
          createDirectories.push(op.path)
        } else if (op.action === 'delete-file') {
          deleteFiles.push(op.path)
        } else if (op.action === 'delete-directory') {
          deleteDirectories.push(op.path)
        } else if (isSyncFileWrite(op.action)) {
          const entry = op.sourceEntryId ? sourceById.get(op.sourceEntryId) : undefined
          if (!entry || entry.kind !== 'file' || entry.sizeBytes === null) {
            throw new HttpOperationError('invalid-request', 'Missing file metadata in sync plan.')
          }
          uploadTargets.push({ op, entry })
        }
      }

      this.setJobState(job, { stage: 'hashing', currentPath: null })
      const uploadSpecs: CloudUploadFileSpec[] = []
      for (const target of uploadTargets) {
        if (job.controller.signal.aborted) {
          throw job.controller.signal.reason
        }
        this.verifyGameRootStillBound(preview, localRootId)
        this.setJobState(job, { currentPath: target.entry.path })
        const sha256 = await computeFileSha256(
          this.adapter,
          localRootId,
          target.entry,
          job.controller.signal,
        )
        uploadSpecs.push({
          path: target.entry.path,
          sizeBytes: target.entry.sizeBytes ?? 0,
          modifiedAt: target.entry.modifiedAt,
          sha256,
        })
      }

      const txRequest: CloudCreateTransactionRequest = {
        expectedRevision: preview.cloudRevision,
        shouldBackup: preview.shouldBackup,
        createDirectories,
        uploadFiles: uploadSpecs,
        deleteFiles,
        deleteDirectories,
      }
      const created = await this.client.createTransaction(
        server.baseUrl,
        token,
        preview.cloudGameId,
        txRequest,
        job.controller.signal,
      )
      createdTxId = created.transactionId

      this.setJobState(job, { stage: 'uploading', currentPath: null })
      let completedBytes = 0
      let completedFiles = 0
      for (const fileIndex of created.requiredFileIndexes) {
        const target = uploadTargets[fileIndex]
        const spec = uploadSpecs[fileIndex]
        if (!target || !spec) {
          throw new HttpOperationError('protocol-mismatch', 'Server returned invalid file index.')
        }
        this.verifyGameRootStillBound(preview, localRootId)
        this.setJobState(job, { currentPath: spec.path })
        const opened = await this.adapter.openFile({
          rootId: localRootId,
          entryId: target.entry.entryId,
        })
        if (opened.status === 'error') {
          throw new HttpOperationError(opened.error.code, opened.error.message)
        }
        const { stream, verifyUnchanged } = opened.value
        try {
          const uploaded = await this.client.uploadTransactionFile(
            server.baseUrl,
            token,
            preview.cloudGameId,
            created.transactionId,
            fileIndex,
            stream,
            spec.sizeBytes,
            {
              signal: job.controller.signal,
              onBytesSent: (bytesSent) => {
                this.setJobState(job, {
                  transferredBytes: completedBytes + bytesSent,
                })
              },
            },
          )
          await verifyUnchanged()
          if (uploaded.sha256 !== spec.sha256) {
            throw new HttpOperationError(
              'source-changed',
              'The local save file changed during upload.',
            )
          }
          completedBytes += spec.sizeBytes
          completedFiles += 1
          this.setJobState(job, {
            completedFiles,
            transferredBytes: completedBytes,
          })
        } finally {
          stream.destroy()
          await finished(stream).catch(() => undefined)
        }
      }

      this.setJobState(job, { stage: 'committing', currentPath: null })
      const commitResult = await this.client.commitTransaction(
        server.baseUrl,
        token,
        preview.cloudGameId,
        created.transactionId,
        job.controller.signal,
      )
      hasCommitted = true
      await this.store.recordSyncSuccess(
        preview.localGameId,
        preview.serverConfigId,
        preview.cloudGameId,
        commitResult.revision,
        commitResult.updatedAt,
      )
      this.setJobState(job, {
        status: 'succeeded',
        stage: 'done',
        completedFiles: preview.plan.transferFileCount,
        transferredBytes: job.state.totalBytes,
        currentPath: null,
        resultRevision: commitResult.revision,
        cloudBackupId: commitResult.backupId,
      })
    } catch (error) {
      this.finishWithError(job, error)
    } finally {
      if (createdTxId !== null && !hasCommitted) {
        await this.client
          .cancelTransaction(server.baseUrl, token, preview.cloudGameId, createdTxId)
          .catch(() => undefined)
      }
    }
  }

  private async runDownloadJob(job: RunningJob, preview: CloudSyncPreview): Promise<void> {
    const { server, token } = this.store.getCredentials(preview.serverConfigId)
    const stagedDir = join(this.cacheDirectory, 'cloud-downloads', job.state.jobId)
    try {
      const localRootId = preview.plan.target.rootId
      this.verifyGameRootStillBound(preview, localRootId)
      const writes = preview.plan.entries.filter(isSyncWriteEntry)
      if (writes.length === 0) {
        if (preview.kind === 'sync') {
          const snapshot = await this.client.getSnapshot(
            server.baseUrl,
            token,
            preview.cloudGameId,
            job.controller.signal,
          )
          if (snapshot.revision !== preview.cloudRevision) {
            throw new HttpOperationError(
              'revision-conflict',
              'The cloud game changed before sync ran. Scan again.',
            )
          }
          await this.store.recordSyncSuccess(
            preview.localGameId,
            preview.serverConfigId,
            preview.cloudGameId,
            preview.cloudRevision,
            Date.now(),
          )
        }
        this.setJobState(job, {
          status: 'succeeded',
          stage: 'done',
          resultRevision: preview.kind === 'sync' ? preview.cloudRevision : null,
          currentPath: null,
        })
        return
      }

      await this.writer.checkSpace(preview.plan)

      const sourceById = buildPlanEntriesIndex(preview.plan.source)
      const downloadTargets = writes
        .filter((op) => isSyncFileWrite(op.action))
        .map((op, index) => {
          const entry = op.sourceEntryId ? sourceById.get(op.sourceEntryId) : undefined
          if (!entry || entry.kind !== 'file' || entry.sizeBytes === null) {
            throw new HttpOperationError('invalid-request', 'Missing file metadata in sync plan.')
          }
          return { index, entry }
        })

      if (downloadTargets.length === 0 && preview.kind === 'sync') {
        const snapshot = await this.client.getSnapshot(
          server.baseUrl,
          token,
          preview.cloudGameId,
          job.controller.signal,
        )
        if (snapshot.revision !== preview.cloudRevision) {
          throw new HttpOperationError(
            'revision-conflict',
            'The cloud game changed before sync ran. Scan again.',
          )
        }
      }

      const stagedFiles = new Map<string, string>()
      this.setJobState(job, { stage: 'downloading', currentPath: null })
      let completedBytes = 0
      let completedFiles = 0

      for (const target of downloadTargets) {
        if (job.controller.signal.aborted) {
          throw job.controller.signal.reason
        }
        this.verifyGameRootStillBound(preview, localRootId)
        this.setJobState(job, { currentPath: target.entry.path })
        const destPath = join(stagedDir, `${target.index}.bin`)
        const downloaded =
          preview.kind === 'restore-backup'
            ? await this.client.downloadBackupFile(
                server.baseUrl,
                token,
                preview.cloudGameId,
                preview.backupId ?? '',
                target.entry.path,
                destPath,
                {
                  signal: job.controller.signal,
                  onBytesReceived: (received) => {
                    this.setJobState(job, { transferredBytes: completedBytes + received })
                  },
                },
              )
            : await this.client.downloadCurrentFile(
                server.baseUrl,
                token,
                preview.cloudGameId,
                target.entry.path,
                preview.cloudRevision,
                destPath,
                {
                  signal: job.controller.signal,
                  onBytesReceived: (received) => {
                    this.setJobState(job, { transferredBytes: completedBytes + received })
                  },
                },
              )
        if (target.entry.sizeBytes !== null && downloaded.sizeBytes !== target.entry.sizeBytes) {
          throw new HttpOperationError(
            'checksum-mismatch',
            'The downloaded file size differs from the sync plan.',
          )
        }
        stagedFiles.set(target.entry.entryId, destPath)
        completedBytes += downloaded.sizeBytes
        completedFiles += 1
        this.setJobState(job, {
          completedFiles,
          transferredBytes: completedBytes,
        })
      }

      const material: DesktopSyncMaterial | null =
        downloadTargets.length === 0
          ? null
          : {
              snapshot: preview.plan.source,
              openFile: async (entryId: string) => {
                const filePath = stagedFiles.get(entryId)
                if (!filePath) {
                  throw new ArchiveError('not-found', 'The staged cloud file does not exist.')
                }
                const before = await lstat(filePath, { bigint: true })
                const stream = createReadStream(filePath, {
                  autoClose: true,
                  highWaterMark: 65536,
                })
                return {
                  stream,
                  verifyUnchanged: async () => {
                    const current = await lstat(filePath, { bigint: true })
                    if (
                      current.dev !== before.dev ||
                      current.ino !== before.ino ||
                      current.size !== before.size
                    ) {
                      throw new ArchiveError('source-changed', 'The staged cloud file changed.')
                    }
                  },
                }
              },
            }

      const applyResult: SyncApplyResult = await this.writer.apply(preview.plan, material, {
        signal: job.controller.signal,
        verifyContext: () => this.verifyGameRootStillBound(preview, localRootId),
        onStage: (stage, path) => {
          this.setJobState(job, {
            stage: stage === 'backing-up' ? 'backing-up' : 'writing',
            currentPath: path,
          })
        },
      })

      const hasSucceeded =
        applyResult.error === null &&
        applyResult.outcomes.every((item) => item.status === 'succeeded')
      const wasCancelled =
        !job.hasTimedOut && applyResult.outcomes.some((item) => item.status === 'cancelled')

      if (hasSucceeded) {
        if (preview.kind === 'sync') {
          await this.store.recordSyncSuccess(
            preview.localGameId,
            preview.serverConfigId,
            preview.cloudGameId,
            preview.cloudRevision,
            Date.now(),
          )
        }
        this.setJobState(job, {
          status: 'succeeded',
          stage: 'done',
          currentPath: null,
          resultRevision: preview.kind === 'sync' ? preview.cloudRevision : null,
          localBackupId: applyResult.backupId,
          cleanupError: applyResult.cleanupError,
        })
      } else {
        const failedOutcomeError =
          applyResult.outcomes.find((item) => item.error !== null)?.error ?? null
        const resolvedError: OperationError | null = job.hasTimedOut
          ? toHttpError(new HttpOperationError('timeout', 'The cloud sync operation timed out.'))
              .operationError
          : wasCancelled
            ? null
            : (applyResult.error ?? failedOutcomeError)
        this.setJobState(job, {
          status: wasCancelled ? 'cancelled' : 'failed',
          stage: 'done',
          currentPath: null,
          localBackupId: applyResult.backupId,
          error: resolvedError,
          cleanupError: applyResult.cleanupError,
        })
      }
    } catch (error) {
      this.finishWithError(job, error)
    } finally {
      await rm(stagedDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  private finishWithError(job: RunningJob, cause: unknown): void {
    const wasCancelled =
      !job.hasTimedOut && (cause instanceof ArchiveCancelledError || job.controller.signal.aborted)
    const error = wasCancelled
      ? null
      : toHttpError(
          job.hasTimedOut
            ? new HttpOperationError('timeout', 'The cloud sync operation timed out.')
            : cause,
        ).operationError
    this.setJobState(job, {
      status: wasCancelled ? 'cancelled' : 'failed',
      stage: 'done',
      currentPath: null,
      error,
    })
  }
}
