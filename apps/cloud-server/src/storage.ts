import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import type { ReadStream } from 'node:fs'
import {
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  unlink,
  utimes,
} from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import {
  BACKUP_MANIFEST_SCHEMA_VERSION,
  CLOUD_GAME_META_SCHEMA_VERSION,
  CLOUD_LIMITS,
  CLOUD_PROTOCOL_VERSION,
  CLOUD_SERVER_META_SCHEMA_VERSION,
  NOMEDIA_NAME,
  POSTER_ENCODINGS,
  POSTER_MIME_TYPES,
  SYNC_LIMITS,
  SYNC_SCHEMA_VERSION,
  compareSyncPaths,
  detectPosterFormat,
  encodeCloudRelativePath,
  isCloudConverterId,
  isCloudCreateTransactionRequest,
  isCloudRelativePath,
  isCloudSavePlatform,
  isOpaqueId,
  isPosterHash,
  isUnsyncedFileName,
  normalizeGameNameKey,
  readSyncBackupManifest,
  syncNameKey,
  syncPathKey,
  writeCandidateName,
} from '@savedata-sync/shared'
import type {
  CloudBackupList,
  CloudBackupRestoreResult,
  CloudBackupSummary,
  CloudConversionOutcome,
  CloudConverterCatalog,
  CloudCreateTransactionRequest,
  CloudGameSnapshot,
  CloudGameSummary,
  CloudHealthInfo,
  CloudSavePlatform,
  CloudTransactionCommitResult,
  CloudTransactionCreated,
  CloudUploadFileSpec,
  PosterFormat,
  SyncBackupFile,
  SyncBackupManifest,
  SyncBackupReason,
  SyncEntry,
  SyncIncompleteBackup,
  SyncSnapshot,
} from '@savedata-sync/shared'
import type { CloudServerConfig } from './config.ts'
import { SaveBridgeManager } from './converters.ts'
import { CloudServerError } from './errors.ts'
import { KeyedAsyncLock } from './locks.ts'

interface ServerMetadata {
  readonly schemaVersion: typeof CLOUD_SERVER_META_SCHEMA_VERSION
  readonly serverId: string
  readonly name: string
  readonly createdAt: number
}

interface GameMetadata {
  readonly schemaVersion: typeof CLOUD_GAME_META_SCHEMA_VERSION
  readonly gameId: string
  readonly name: string
  readonly revision: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly posterHash: string | null
  readonly posterFormat: PosterFormat | null
  readonly converterId?: string | null
}

interface StoredTransaction extends CloudCreateTransactionRequest {
  readonly transactionId: string
  readonly createdAt: number
  readonly expiresAt: number
  readonly platform?: CloudSavePlatform
}

interface ScannedFile {
  readonly path: readonly string[]
  readonly sizeBytes: number
  readonly modifiedAt: number | null
}

/** 服务端打开待下载的存档或备份文件流。 */
export interface OpenedCloudFile {
  readonly stream: ReadStream
  readonly sizeBytes: number
  readonly modifiedAt: number | null
  readonly sha256: string
  readonly revision: number | null
}

/** 服务端读取到的封面图片内容与校验信息。 */
export interface ReadCloudPoster {
  readonly bytes: Buffer
  readonly format: PosterFormat
  readonly hash: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isNonEmptyText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= CLOUD_LIMITS.maxNameLength &&
    !/[\uD800-\uDFFF]/u.test(value)
  )
}

function isValidTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && Math.abs(value) <= 8.64e15
}

function isSupportedPosterFormat(value: unknown): value is PosterFormat {
  return typeof value === 'string' && POSTER_ENCODINGS.some((item) => item === value)
}

function isServerMetadata(value: unknown): value is ServerMetadata {
  return (
    isRecord(value) &&
    value.schemaVersion === CLOUD_SERVER_META_SCHEMA_VERSION &&
    isOpaqueId(value.serverId) &&
    isNonEmptyText(value.name) &&
    isValidTimestamp(value.createdAt)
  )
}

function isGameMetadata(value: unknown): value is GameMetadata {
  return (
    isRecord(value) &&
    value.schemaVersion === CLOUD_GAME_META_SCHEMA_VERSION &&
    isOpaqueId(value.gameId) &&
    isNonEmptyText(value.name) &&
    isNonNegativeInt(value.revision) &&
    isValidTimestamp(value.createdAt) &&
    isValidTimestamp(value.updatedAt) &&
    (value.posterHash === null || isPosterHash(value.posterHash)) &&
    (value.posterFormat === null || isSupportedPosterFormat(value.posterFormat)) &&
    (value.converterId === undefined ||
      value.converterId === null ||
      isCloudConverterId(value.converterId))
  )
}

function isStoredTransaction(value: unknown): value is StoredTransaction {
  return (
    isRecord(value) &&
    isOpaqueId(value.transactionId) &&
    isValidTimestamp(value.createdAt) &&
    isValidTimestamp(value.expiresAt) &&
    (value.platform === undefined || isCloudSavePlatform(value.platform)) &&
    isCloudCreateTransactionRequest({
      expectedRevision: value.expectedRevision,
      shouldBackup: value.shouldBackup,
      createDirectories: value.createDirectories,
      uploadFiles: value.uploadFiles,
      deleteFiles: value.deleteFiles,
      deleteDirectories: value.deleteDirectories,
    })
  )
}

function hasFsCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const tempPath = join(dirname(filePath), `.tmp-${randomUUID()}.json`)
  const handle = await open(tempPath, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(value)}\n`, 'utf8')
    await handle.sync()
  } catch (error) {
    await handle.close()
    await unlink(tempPath).catch(() => undefined)
    throw error
  }
  await handle.close()
  try {
    await rename(tempPath, filePath)
  } catch (error) {
    await unlink(tempPath).catch(() => undefined)
    throw error
  }
}

async function writeBytesAtomic(filePath: string, bytes: Buffer): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const tempPath = join(dirname(filePath), `.tmp-${randomUUID()}.bin`)
  const handle = await open(tempPath, 'wx', 0o600)
  try {
    await handle.writeFile(bytes)
    await handle.sync()
  } catch (error) {
    await handle.close()
    await unlink(tempPath).catch(() => undefined)
    throw error
  }
  await handle.close()
  try {
    await rename(tempPath, filePath)
  } catch (error) {
    await unlink(tempPath).catch(() => undefined)
    throw error
  }
}

async function computeFileSha256(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  const stream = createReadStream(filePath)
  for await (const chunk of stream) {
    hash.update(chunk as Buffer)
  }
  return hash.digest('hex')
}

function isInsideRoot(rootRealPath: string, candidateRealPath: string): boolean {
  const rel = relative(rootRealPath, candidateRealPath)
  return rel === '' || (!rel.startsWith('..') && !rel.includes(`..${sep}`) && rel !== '..')
}

async function resolveSafePath(
  rootDir: string,
  segments: readonly string[],
  options: { readonly mustExist: boolean; readonly expectedKind?: 'file' | 'directory' },
): Promise<string> {
  const rootReal = await realpath(rootDir)
  let current = rootDir
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index]
    if (!segment || segment === '.' || segment === '..') {
      throw new CloudServerError('invalid-request', 'Invalid relative path.')
    }
    current = join(current, segment)
    try {
      const stats = await lstat(current)
      if (stats.isSymbolicLink()) {
        throw new CloudServerError('path-outside-root', 'Symbolic links are not allowed.')
      }
      const isLast = index === segments.length - 1
      if (!isLast && !stats.isDirectory()) {
        throw new CloudServerError('name-conflict', 'A file blocks a directory segment.')
      }
      if (isLast && options.expectedKind === 'file' && !stats.isFile()) {
        throw new CloudServerError('name-conflict', 'Expected a regular file.')
      }
      if (isLast && options.expectedKind === 'directory' && !stats.isDirectory()) {
        throw new CloudServerError('name-conflict', 'Expected a directory.')
      }
      const realCurrent = await realpath(current)
      if (!isInsideRoot(rootReal, realCurrent)) {
        throw new CloudServerError('path-outside-root', 'Path escapes the game directory.')
      }
    } catch (error) {
      if (hasFsCode(error, 'ENOENT')) {
        if (options.mustExist) {
          throw new CloudServerError('not-found', 'The requested file or directory does not exist.')
        }
        return join(rootDir, ...segments)
      }
      throw error
    }
  }
  return current
}

async function copyFileWithMtime(
  sourcePath: string,
  targetPath: string,
  modifiedAt: number | null,
  candidateName: string,
): Promise<void> {
  const parentDir = dirname(targetPath)
  await mkdir(parentDir, { recursive: true })
  const tempPath = join(parentDir, candidateName)
  try {
    await pipeline(createReadStream(sourcePath), createWriteStream(tempPath, { mode: 0o600 }))
    if (modifiedAt !== null) {
      const mtimeDate = new Date(modifiedAt)
      await utimes(tempPath, mtimeDate, mtimeDate)
    }
    await rename(tempPath, targetPath)
  } catch (error) {
    await unlink(tempPath).catch(() => undefined)
    throw error
  }
}

async function scanDirectoryTree(
  currentDir: string,
  maxFiles: number,
): Promise<{ readonly entries: readonly SyncEntry[]; readonly files: readonly ScannedFile[] }> {
  const entries: SyncEntry[] = []
  const files: ScannedFile[] = []
  let entrySeq = 0

  const walk = async (dirPath: string, prefix: readonly string[]): Promise<void> => {
    const dirents = await readdir(dirPath, { withFileTypes: true })
    dirents.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
    for (const dirent of dirents) {
      if (isUnsyncedFileName(dirent.name)) {
        continue
      }
      if (dirent.isSymbolicLink()) {
        throw new CloudServerError('path-outside-root', 'Symbolic links are not allowed.')
      }
      const relPath = [...prefix, dirent.name]
      if (relPath.length > SYNC_LIMITS.maxDepth || !isCloudRelativePath(relPath)) {
        throw new CloudServerError('resource-limit', 'Save directory depth or path exceeds limit.')
      }
      const fullPath = join(dirPath, dirent.name)
      const stats = await lstat(fullPath)
      if (stats.isSymbolicLink()) {
        throw new CloudServerError('path-outside-root', 'Symbolic links are not allowed.')
      }
      entrySeq += 1
      if (entrySeq > SYNC_LIMITS.maxEntries) {
        throw new CloudServerError('resource-limit', 'Save directory entry count exceeds limit.')
      }
      const entryId = `e${String(entrySeq).padStart(6, '0')}`
      const modifiedAt = Math.trunc(stats.mtimeMs)
      if (stats.isDirectory()) {
        entries.push({
          entryId,
          path: relPath,
          kind: 'directory',
          sizeBytes: null,
          modifiedAt,
          error: null,
        })
        await walk(fullPath, relPath)
      } else if (stats.isFile()) {
        if (files.length + 1 > maxFiles) {
          throw new CloudServerError('resource-limit', 'Save file count exceeds server limit.')
        }
        entries.push({
          entryId,
          path: relPath,
          kind: 'file',
          sizeBytes: stats.size,
          modifiedAt,
          error: null,
        })
        files.push({
          path: relPath,
          sizeBytes: stats.size,
          modifiedAt,
        })
      } else {
        throw new CloudServerError('unsupported-operation', 'Unsupported file entry type.')
      }
    }
  }

  await walk(currentDir, [])
  entries.sort((left, right) => compareSyncPaths(left.path, right.path))
  files.sort((left, right) => compareSyncPaths(left.path, right.path))
  return { entries, files }
}

async function scanDirectoryTreeOptional(
  currentDir: string,
  maxFiles: number,
): Promise<{ readonly entries: readonly SyncEntry[]; readonly files: readonly ScannedFile[] }> {
  try {
    return await scanDirectoryTree(currentDir, maxFiles)
  } catch (error) {
    if (hasFsCode(error, 'ENOENT')) {
      return { entries: [], files: [] }
    }
    throw error
  }
}

async function computeDirectoryStats(directory: string): Promise<number> {
  let total = 0
  const walk = async (dirPath: string): Promise<void> => {
    let dirents
    try {
      dirents = await readdir(dirPath, { withFileTypes: true })
    } catch (error) {
      if (hasFsCode(error, 'ENOENT')) {
        return
      }
      throw error
    }
    for (const dirent of dirents) {
      const full = join(dirPath, dirent.name)
      if (dirent.isDirectory()) {
        await walk(full)
      } else if (dirent.isFile()) {
        const stats = await lstat(full)
        total += stats.size
      }
    }
  }
  await walk(directory)
  return total
}

/** 更新云端游戏元数据时的可修改字段。 */
export interface UpdateCloudGamePatch {
  readonly name?: string
  readonly converterId?: string | null
}

/** 管理自托管云端存档、上传事务与历史备份的存储引擎。 */
export class CloudStorage {
  private readonly config: CloudServerConfig
  private readonly converters: SaveBridgeManager
  private readonly locks = new KeyedAsyncLock()
  private serverMeta: ServerMetadata | null = null

  constructor(config: CloudServerConfig, converters = new SaveBridgeManager(config)) {
    this.config = config
    this.converters = converters
  }

  /** 列出服务端当前已发现的存档转换工具目录。 */
  listConverters(): Promise<CloudConverterCatalog> {
    return this.converters.listCatalog()
  }

  /** 从配置仓库拉取并刷新存档转换工具目录。 */
  updateConverters(): Promise<CloudConverterCatalog> {
    return this.converters.updateFromRepo()
  }

  /** 初始化存储根目录、服务端元数据，并清理已过期的暂存事务。 */
  async initialize(): Promise<void> {
    await mkdir(this.config.dataDir, { recursive: true })
    await mkdir(join(this.config.dataDir, 'users'), { recursive: true })
    const serverFile = join(this.config.dataDir, 'server.json')
    try {
      const raw = JSON.parse(await readFile(serverFile, 'utf8')) as unknown
      if (!isServerMetadata(raw)) {
        throw new Error('Invalid server metadata.')
      }
      this.serverMeta = raw
    } catch (error) {
      if (!hasFsCode(error, 'ENOENT')) {
        throw error
      }
      const created: ServerMetadata = {
        schemaVersion: CLOUD_SERVER_META_SCHEMA_VERSION,
        serverId: randomUUID(),
        name: this.config.serverName,
        createdAt: Date.now(),
      }
      await writeJsonAtomic(serverFile, created)
      this.serverMeta = created
    }
    await this.cleanupExpiredTransactions()
  }

  /** 返回服务端健康状态、实例 ID 与资源上限。 */
  health(): CloudHealthInfo {
    const meta = this.requireServerMeta()
    return {
      cloudProtocolVersion: CLOUD_PROTOCOL_VERSION,
      serverId: meta.serverId,
      serverName: this.config.serverName,
      limits: this.config.limits,
      backupKeepCount: this.config.backupKeepCount,
    }
  }

  /** 列出指定用户目录下的全部云端游戏摘要，按最近更新时间倒序排列。 */
  async listGames(
    userId: string,
    platform: CloudSavePlatform = 'windows',
  ): Promise<readonly CloudGameSummary[]> {
    const gamesDir = this.userGamesDir(userId)
    let dirents
    try {
      dirents = await readdir(gamesDir, { withFileTypes: true })
    } catch (error) {
      if (hasFsCode(error, 'ENOENT')) {
        return []
      }
      throw error
    }
    const summaries: CloudGameSummary[] = []
    for (const dirent of dirents) {
      if (!dirent.isDirectory() || !isOpaqueId(dirent.name)) {
        continue
      }
      const gameId = dirent.name
      const meta = await this.readGameMetaOptional(userId, gameId)
      if (!meta) {
        continue
      }
      const { currentDir } = this.resolvePlatformDirs(userId, gameId, meta, platform)
      const { files } = await scanDirectoryTreeOptional(currentDir, this.config.limits.maxFiles)
      const totalBytes = files.reduce((sum, file) => sum + file.sizeBytes, 0)
      summaries.push({
        gameId: meta.gameId,
        name: meta.name,
        revision: meta.revision,
        updatedAt: meta.updatedAt,
        fileCount: files.length,
        totalBytes,
        posterHash: meta.posterHash,
        converterId: meta.converterId ?? null,
      })
    }
    summaries.sort((left, right) => right.updatedAt - left.updatedAt)
    return summaries
  }

  /** 在云端创建新的游戏目录，初始版本为 0。 */
  async createGame(userId: string, name: string): Promise<CloudGameSummary> {
    if (!isNonEmptyText(name) || name.trim().length > CLOUD_LIMITS.maxNameLength) {
      throw new CloudServerError('invalid-request', 'Invalid cloud game name.')
    }
    const gamesDir = this.userGamesDir(userId)
    await mkdir(gamesDir, { recursive: true })
    const existing = await this.listGames(userId)
    if (existing.length >= CLOUD_LIMITS.maxGames) {
      throw new CloudServerError('resource-limit', 'Maximum number of cloud games reached.')
    }
    const targetNameKey = normalizeGameNameKey(name)
    if (existing.some((item) => normalizeGameNameKey(item.name) === targetNameKey)) {
      throw new CloudServerError('name-conflict', 'A cloud game with the same name already exists.')
    }
    const gameId = randomUUID()
    const now = Date.now()
    const meta: GameMetadata = {
      schemaVersion: CLOUD_GAME_META_SCHEMA_VERSION,
      gameId,
      name: name.trim(),
      revision: 0,
      createdAt: now,
      updatedAt: now,
      posterHash: null,
      posterFormat: null,
      converterId: null,
    }
    await mkdir(this.gameCurrentDir(userId, gameId), { recursive: true })
    await mkdir(this.gameBackupsDir(userId, gameId), { recursive: true })
    await mkdir(this.gameStagingDir(userId, gameId), { recursive: true })
    await writeJsonAtomic(this.gameMetaPath(userId, gameId), meta)
    return {
      gameId: meta.gameId,
      name: meta.name,
      revision: meta.revision,
      updatedAt: meta.updatedAt,
      fileCount: 0,
      totalBytes: 0,
      posterHash: null,
      converterId: null,
    }
  }

  /** 修改云端游戏名称或绑定的存档转换工具。 */
  async updateGame(
    userId: string,
    gameId: string,
    patch: UpdateCloudGamePatch,
    platform: CloudSavePlatform = 'windows',
  ): Promise<CloudGameSummary> {
    if (!isOpaqueId(gameId)) {
      throw new CloudServerError('invalid-request', 'Invalid cloud game ID.')
    }
    if (patch.name === undefined && patch.converterId === undefined) {
      throw new CloudServerError('invalid-request', 'No cloud game fields to update.')
    }
    if (
      patch.name !== undefined &&
      (!isNonEmptyText(patch.name) || patch.name.trim().length > CLOUD_LIMITS.maxNameLength)
    ) {
      throw new CloudServerError('invalid-request', 'Invalid cloud game name.')
    }
    if (patch.converterId !== undefined && patch.converterId !== null) {
      await this.converters.requireConverter(patch.converterId)
    }

    return this.locks.runExclusive(this.lockKey(userId, gameId), async () => {
      const meta = await this.requireGameMeta(userId, gameId)
      if (patch.name !== undefined) {
        const existing = await this.listGames(userId, platform)
        const targetNameKey = normalizeGameNameKey(patch.name)
        if (
          existing.some(
            (item) => item.gameId !== gameId && normalizeGameNameKey(item.name) === targetNameKey,
          )
        ) {
          throw new CloudServerError(
            'name-conflict',
            'A cloud game with the same name already exists.',
          )
        }
      }
      const nextConverterId =
        patch.converterId !== undefined ? patch.converterId : (meta.converterId ?? null)
      const next: GameMetadata = {
        ...meta,
        name: patch.name !== undefined ? patch.name.trim() : meta.name,
        converterId: nextConverterId,
        updatedAt: Date.now(),
      }
      if (nextConverterId !== null) {
        const switchCurrent = this.gameSwitchCurrentDir(userId, gameId)
        await mkdir(switchCurrent, { recursive: true })
        await mkdir(this.gameSwitchBackupsDir(userId, gameId), { recursive: true })
        if ((meta.converterId ?? null) !== nextConverterId) {
          const { files: winFiles } = await scanDirectoryTreeOptional(
            this.gameCurrentDir(userId, gameId),
            this.config.limits.maxFiles,
          )
          const { files: switchFiles } = await scanDirectoryTreeOptional(
            switchCurrent,
            this.config.limits.maxFiles,
          )
          if (winFiles.length > 0 && switchFiles.length === 0) {
            await this.publishCrossPlatformConversion(userId, gameId, next, 'windows')
          }
        }
      }
      await writeJsonAtomic(this.gameMetaPath(userId, gameId), next)
      const { currentDir } = this.resolvePlatformDirs(userId, gameId, next, platform)
      const { files } = await scanDirectoryTreeOptional(currentDir, this.config.limits.maxFiles)
      return {
        gameId: next.gameId,
        name: next.name,
        revision: next.revision,
        updatedAt: next.updatedAt,
        fileCount: files.length,
        totalBytes: files.reduce((sum, file) => sum + file.sizeBytes, 0),
        posterHash: next.posterHash,
        converterId: next.converterId ?? null,
      }
    })
  }

  /** 修改云端游戏名称。 */
  renameGame(userId: string, gameId: string, name: string): Promise<CloudGameSummary> {
    return this.updateGame(userId, gameId, { name })
  }

  /** 删除云端游戏及其全部存档、备份、暂存事务与封面。 */
  async deleteGame(userId: string, gameId: string): Promise<void> {
    if (!isOpaqueId(gameId)) {
      throw new CloudServerError('invalid-request', 'Invalid cloud game ID.')
    }
    await this.locks.runExclusive(this.lockKey(userId, gameId), async () => {
      await this.requireGameMeta(userId, gameId)
      await rm(this.gameDir(userId, gameId), { recursive: true, force: true })
    })
  }

  /** 读取云端游戏封面图片；没有封面时抛出 not-found。 */
  async readPoster(userId: string, gameId: string): Promise<ReadCloudPoster> {
    if (!isOpaqueId(gameId)) {
      throw new CloudServerError('invalid-request', 'Invalid cloud game ID.')
    }
    const meta = await this.requireGameMeta(userId, gameId)
    if (!meta.posterHash || !meta.posterFormat) {
      throw new CloudServerError('not-found', 'Poster not found.')
    }
    const posterPath = this.posterPath(userId, gameId, meta.posterFormat)
    const bytes = await readFile(posterPath)
    return { bytes, format: meta.posterFormat, hash: meta.posterHash }
  }

  /** 校验并保存云端游戏封面，返回新的封面 SHA-256。 */
  async savePoster(userId: string, gameId: string, bytes: Buffer): Promise<string> {
    if (!isOpaqueId(gameId)) {
      throw new CloudServerError('invalid-request', 'Invalid cloud game ID.')
    }
    if (bytes.length === 0 || bytes.length > this.config.limits.maxPosterBytes) {
      throw new CloudServerError('resource-limit', 'Poster exceeds size limit.')
    }
    const format = detectPosterFormat(bytes)
    if (!format) {
      throw new CloudServerError('invalid-request', 'Poster must be WebP, JPEG, or PNG.')
    }
    const posterHash = createHash('sha256').update(bytes).digest('hex')
    return this.locks.runExclusive(this.lockKey(userId, gameId), async () => {
      const meta = await this.requireGameMeta(userId, gameId)
      const previousFormat = meta.posterFormat
      await writeBytesAtomic(this.posterPath(userId, gameId, format), bytes)
      if (previousFormat && previousFormat !== format) {
        await unlink(this.posterPath(userId, gameId, previousFormat)).catch(() => undefined)
      }
      const next: GameMetadata = {
        ...meta,
        posterHash,
        posterFormat: format,
        updatedAt: Date.now(),
      }
      await writeJsonAtomic(this.gameMetaPath(userId, gameId), next)
      return posterHash
    })
  }

  /** 删除云端游戏封面。 */
  async deletePoster(userId: string, gameId: string): Promise<void> {
    if (!isOpaqueId(gameId)) {
      throw new CloudServerError('invalid-request', 'Invalid cloud game ID.')
    }
    await this.locks.runExclusive(this.lockKey(userId, gameId), async () => {
      const meta = await this.requireGameMeta(userId, gameId)
      if (meta.posterFormat) {
        await unlink(this.posterPath(userId, gameId, meta.posterFormat)).catch(() => undefined)
      }
      const next: GameMetadata = {
        ...meta,
        posterHash: null,
        posterFormat: null,
        updatedAt: Date.now(),
      }
      await writeJsonAtomic(this.gameMetaPath(userId, gameId), next)
    })
  }

  /** 扫描云端游戏当前存档目录，返回标准 SyncSnapshot 与当前 revision。 */
  async scanGame(
    userId: string,
    gameId: string,
    platform: CloudSavePlatform = 'windows',
  ): Promise<CloudGameSnapshot> {
    if (!isOpaqueId(gameId)) {
      throw new CloudServerError('invalid-request', 'Invalid cloud game ID.')
    }
    const serverMeta = this.requireServerMeta()
    const meta = await this.requireGameMeta(userId, gameId)
    const { currentDir } = this.resolvePlatformDirs(userId, gameId, meta, platform)
    const { entries } = await scanDirectoryTreeOptional(currentDir, this.config.limits.maxFiles)
    const observedAt = Date.now()
    const snapshot: SyncSnapshot = {
      schemaVersion: SYNC_SCHEMA_VERSION,
      scanId: randomUUID(),
      deviceId: serverMeta.serverId,
      rootId: gameId,
      observedAt,
      entries,
      error: null,
    }
    return {
      gameId,
      revision: meta.revision,
      observedAt,
      snapshot,
    }
  }

  /**
   * 校验预期版本号与差异文件列表并创建上传暂存事务。
   *
   * @throws CloudServerError 版本号冲突时抛出 revision-conflict，请求越限时抛出 resource-limit。
   */
  async createTransaction(
    userId: string,
    gameId: string,
    request: CloudCreateTransactionRequest,
    platform: CloudSavePlatform = 'windows',
  ): Promise<CloudTransactionCreated> {
    if (!isOpaqueId(gameId) || !isCloudCreateTransactionRequest(request)) {
      throw new CloudServerError('invalid-request', 'Invalid upload transaction request.')
    }
    if (request.uploadFiles.length > this.config.limits.maxFiles) {
      throw new CloudServerError('resource-limit', 'Upload file count exceeds server limit.')
    }
    let totalBytes = 0
    for (const file of request.uploadFiles) {
      if (file.sizeBytes > this.config.limits.maxFileBytes) {
        throw new CloudServerError('resource-limit', 'Upload file exceeds server limit.')
      }
      totalBytes += file.sizeBytes
      if (totalBytes > this.config.limits.maxTotalFileBytes) {
        throw new CloudServerError('resource-limit', 'Upload batch total size exceeds limit.')
      }
    }

    const meta = await this.requireGameMeta(userId, gameId)
    if (meta.revision !== request.expectedRevision) {
      throw new CloudServerError(
        'revision-conflict',
        'Cloud revision changed before creating transaction.',
      )
    }

    const now = Date.now()
    const transactionId = randomUUID()
    const expiresAt = now + this.config.limits.transactionLifetimeMs
    const stored: StoredTransaction = {
      ...request,
      transactionId,
      createdAt: now,
      expiresAt,
      platform,
    }
    const txDir = this.transactionDir(userId, gameId, transactionId)
    await mkdir(txDir, { recursive: true })
    await writeJsonAtomic(join(txDir, 'tx.json'), stored)
    return {
      transactionId,
      expectedRevision: request.expectedRevision,
      expiresAt,
      requiredFileIndexes: request.uploadFiles.map((_, index) => index),
    }
  }

  /**
   * 流式接收上传事务中的单个差异文件，校验字节数和 SHA-256 后存入暂存区。
   *
   * @throws CloudServerError 事务过期、序号越界或校验失败时抛出。
   */
  async uploadTransactionFile(
    userId: string,
    gameId: string,
    txId: string,
    fileIndex: number,
    stream: AsyncIterable<Buffer>,
  ): Promise<void> {
    if (!isOpaqueId(gameId) || !isOpaqueId(txId)) {
      throw new CloudServerError('invalid-request', 'Invalid game or transaction ID.')
    }
    if (!Number.isSafeInteger(fileIndex) || fileIndex < 0) {
      throw new CloudServerError('invalid-request', 'Invalid transaction file index.')
    }
    const tx = await this.readActiveTransaction(userId, gameId, txId)
    const spec: CloudUploadFileSpec | undefined = tx.uploadFiles[fileIndex]
    if (!spec) {
      throw new CloudServerError('not-found', 'Transaction file index does not exist.')
    }

    const txDir = this.transactionDir(userId, gameId, txId)
    const tempPath = join(txDir, `.part-${fileIndex}-${randomUUID()}`)
    const hash = createHash('sha256')
    let receivedBytes = 0
    const writer = createWriteStream(tempPath, { flags: 'wx', mode: 0o600 })
    try {
      for await (const chunk of stream) {
        if (!Buffer.isBuffer(chunk)) {
          throw new CloudServerError('invalid-request', 'Invalid binary stream chunk.')
        }
        receivedBytes += chunk.length
        if (receivedBytes > this.config.limits.maxFileBytes) {
          throw new CloudServerError('resource-limit', 'Uploaded file exceeds server limit.')
        }
        if (receivedBytes > spec.sizeBytes) {
          throw new CloudServerError('checksum-mismatch', 'Uploaded file size exceeds declared.')
        }
        hash.update(chunk)
        if (!writer.write(chunk)) {
          await new Promise<void>((resolve, reject) => {
            writer.once('drain', resolve)
            writer.once('error', reject)
          })
        }
      }
      await new Promise<void>((resolve, reject) => {
        writer.end((error?: Error | null) => {
          if (error) {
            reject(error)
          } else {
            resolve()
          }
        })
      })
      if (receivedBytes !== spec.sizeBytes || hash.digest('hex') !== spec.sha256) {
        throw new CloudServerError(
          'checksum-mismatch',
          'Uploaded file size or checksum does not match declaration.',
        )
      }
      await rename(tempPath, this.stagedBlobPath(txDir, fileIndex))
    } catch (error) {
      writer.destroy()
      await unlink(tempPath).catch(() => undefined)
      throw error
    }
  }

  /**
   * 在游戏写锁下提交上传事务：复核版本号与暂存文件，按需创建云端备份，原子发布变更并递增 revision；
   * 若游戏启用了存档转换工具，随后自动转换并发布共存的另一平台存档。
   *
   * @throws CloudServerError 版本号冲突、暂存不完整或写入冲突时抛出。
   */
  async commitTransaction(
    userId: string,
    gameId: string,
    txId: string,
    platform: CloudSavePlatform = 'windows',
  ): Promise<CloudTransactionCommitResult> {
    if (!isOpaqueId(gameId) || !isOpaqueId(txId)) {
      throw new CloudServerError('invalid-request', 'Invalid game or transaction ID.')
    }
    return this.locks.runExclusive(this.lockKey(userId, gameId), async () => {
      const meta = await this.requireGameMeta(userId, gameId)
      const tx = await this.readActiveTransaction(userId, gameId, txId)
      const txPlatform: CloudSavePlatform = tx.platform ?? 'windows'
      if (txPlatform !== platform) {
        throw new CloudServerError(
          'invalid-request',
          'Upload transaction platform does not match commit request.',
        )
      }
      if (meta.revision !== tx.expectedRevision) {
        await rm(this.transactionDir(userId, gameId, txId), { recursive: true, force: true })
        throw new CloudServerError('revision-conflict', 'Cloud revision changed before commit.')
      }

      const txDir = this.transactionDir(userId, gameId, txId)
      for (let index = 0; index < tx.uploadFiles.length; index++) {
        const spec = tx.uploadFiles[index]
        if (!spec) {
          continue
        }
        const blobPath = this.stagedBlobPath(txDir, index)
        let stats
        try {
          stats = await lstat(blobPath)
        } catch (error) {
          if (hasFsCode(error, 'ENOENT')) {
            throw new CloudServerError(
              'task-conflict',
              'Not all required transaction files were uploaded.',
            )
          }
          throw error
        }
        if (!stats.isFile() || stats.size !== spec.sizeBytes) {
          throw new CloudServerError('checksum-mismatch', 'Staged transaction file size mismatch.')
        }
      }

      const { currentDir, backupsDir } = this.resolvePlatformDirs(userId, gameId, meta, txPlatform)
      await mkdir(currentDir, { recursive: true })
      await this.verifyTransactionTargetState(currentDir, tx)

      let backupId: string | null = null
      let backupFileCount: number | null = null
      if (tx.shouldBackup) {
        const backup = await this.createBackupFromDirectory(currentDir, backupsDir, gameId, 'copy')
        backupId = backup.backupId
        backupFileCount = backup.backupFileCount
      }

      const sortedCreateDirs = [...tx.createDirectories].sort((left, right) =>
        left.length !== right.length ? left.length - right.length : compareSyncPaths(left, right),
      )
      for (const dirSegments of sortedCreateDirs) {
        const target = await resolveSafePath(currentDir, dirSegments, {
          mustExist: false,
          expectedKind: 'directory',
        })
        await mkdir(target, { recursive: true })
      }

      for (let index = 0; index < tx.uploadFiles.length; index++) {
        const spec = tx.uploadFiles[index]
        if (!spec) {
          continue
        }
        const target = await resolveSafePath(currentDir, spec.path, {
          mustExist: false,
          expectedKind: 'file',
        })
        const stagedPath = this.stagedBlobPath(txDir, index)
        await copyFileWithMtime(
          stagedPath,
          target,
          spec.modifiedAt,
          writeCandidateName('copy', randomUUID()),
        )
      }

      for (const fileSegments of tx.deleteFiles) {
        const target = await resolveSafePath(currentDir, fileSegments, {
          mustExist: false,
          expectedKind: 'file',
        })
        await unlink(target).catch((error) => {
          if (!hasFsCode(error, 'ENOENT')) {
            throw error
          }
        })
      }

      const sortedDeleteDirs = [...tx.deleteDirectories].sort((left, right) =>
        left.length !== right.length ? right.length - left.length : compareSyncPaths(right, left),
      )
      for (const dirSegments of sortedDeleteDirs) {
        const target = await resolveSafePath(currentDir, dirSegments, {
          mustExist: false,
          expectedKind: 'directory',
        })
        await this.removeEmptyOrNomediaDirectory(target)
      }

      const updatedAt = Date.now()
      const nextMeta: GameMetadata = {
        ...meta,
        revision: meta.revision + 1,
        updatedAt,
      }
      await writeJsonAtomic(this.gameMetaPath(userId, gameId), nextMeta)
      await rm(txDir, { recursive: true, force: true })

      const conversion = await this.publishCrossPlatformConversion(
        userId,
        gameId,
        nextMeta,
        txPlatform,
      )

      return {
        revision: nextMeta.revision,
        backupId,
        backupFileCount,
        updatedAt,
        ...(conversion ? { conversion } : {}),
      }
    })
  }

  /** 取消并清理指定的上传暂存事务。 */
  async cancelTransaction(userId: string, gameId: string, txId: string): Promise<void> {
    if (!isOpaqueId(gameId) || !isOpaqueId(txId)) {
      throw new CloudServerError('invalid-request', 'Invalid game or transaction ID.')
    }
    await this.requireGameMeta(userId, gameId)
    await rm(this.transactionDir(userId, gameId, txId), { recursive: true, force: true })
  }

  /**
   * 打开当前云端存档目录中的单个文件流，必要时校验 revision 一致性。
   *
   * @throws CloudServerError 版本号冲突或文件不存在时抛出。
   */
  async openGameFile(
    userId: string,
    gameId: string,
    relativePath: readonly string[],
    expectedRevision?: number,
    platform: CloudSavePlatform = 'windows',
  ): Promise<OpenedCloudFile> {
    if (!isOpaqueId(gameId) || !isCloudRelativePath(relativePath)) {
      throw new CloudServerError('invalid-request', 'Invalid game ID or file path.')
    }
    const meta = await this.requireGameMeta(userId, gameId)
    if (expectedRevision !== undefined && meta.revision !== expectedRevision) {
      throw new CloudServerError('revision-conflict', 'Cloud revision changed before download.')
    }
    const { currentDir } = this.resolvePlatformDirs(userId, gameId, meta, platform)
    const targetPath = await resolveSafePath(currentDir, relativePath, {
      mustExist: true,
      expectedKind: 'file',
    })
    const stats = await lstat(targetPath)
    if (!stats.isFile() || stats.isSymbolicLink()) {
      throw new CloudServerError('not-found', 'Requested file not found.')
    }
    const sha256 = await computeFileSha256(targetPath)
    return {
      stream: createReadStream(targetPath),
      sizeBytes: stats.size,
      modifiedAt: Math.trunc(stats.mtimeMs),
      sha256,
      revision: meta.revision,
    }
  }

  /** 列出云端游戏的完整备份轮次与不完整残留轮次。 */
  async listBackups(
    userId: string,
    gameId: string,
    platform: CloudSavePlatform = 'windows',
  ): Promise<CloudBackupList> {
    if (!isOpaqueId(gameId)) {
      throw new CloudServerError('invalid-request', 'Invalid cloud game ID.')
    }
    const meta = await this.requireGameMeta(userId, gameId)
    const { backupsDir } = this.resolvePlatformDirs(userId, gameId, meta, platform)
    let dirents
    try {
      dirents = await readdir(backupsDir, { withFileTypes: true })
    } catch (error) {
      if (hasFsCode(error, 'ENOENT')) {
        return { complete: [], incomplete: [] }
      }
      throw error
    }

    const complete: CloudBackupSummary[] = []
    const incomplete: SyncIncompleteBackup[] = []
    for (const dirent of dirents) {
      if (!dirent.isDirectory() || !isOpaqueId(dirent.name)) {
        continue
      }
      const backupId = dirent.name
      const roundDir = join(backupsDir, backupId)
      const manifest = await this.readVerifiedBackupManifest(roundDir, gameId, backupId)
      if (!manifest) {
        const occupiedBytes = await computeDirectoryStats(roundDir).catch(() => null)
        incomplete.push({ backupId, occupiedBytes })
        continue
      }
      const totalBytes = manifest.files.reduce((sum, file) => sum + file.sizeBytes, 0)
      complete.push({
        backupId: manifest.backupId,
        createdAt: manifest.createdAt,
        reason: manifest.reason,
        fileCount: manifest.files.length,
        totalBytes,
      })
    }
    complete.sort((left, right) =>
      left.createdAt !== right.createdAt
        ? right.createdAt - left.createdAt
        : left.backupId.localeCompare(right.backupId),
    )
    return { complete, incomplete }
  }

  /** 读取单轮已提交云端备份的清单。 */
  async readBackupManifest(
    userId: string,
    gameId: string,
    backupId: string,
    platform: CloudSavePlatform = 'windows',
  ): Promise<SyncBackupManifest> {
    if (!isOpaqueId(gameId) || !isOpaqueId(backupId)) {
      throw new CloudServerError('invalid-request', 'Invalid game or backup ID.')
    }
    const meta = await this.requireGameMeta(userId, gameId)
    const { backupsDir } = this.resolvePlatformDirs(userId, gameId, meta, platform)
    const roundDir = join(backupsDir, backupId)
    const manifest = await this.readVerifiedBackupManifest(roundDir, gameId, backupId)
    if (!manifest) {
      throw new CloudServerError('not-found', 'Cloud backup was not found or is incomplete.')
    }
    return manifest
  }

  /** 打开云端某轮备份中的单个文件流。 */
  async openBackupFile(
    userId: string,
    gameId: string,
    backupId: string,
    relativePath: readonly string[],
    platform: CloudSavePlatform = 'windows',
  ): Promise<OpenedCloudFile> {
    if (!isCloudRelativePath(relativePath)) {
      throw new CloudServerError('invalid-request', 'Invalid backup file path.')
    }
    const meta = await this.requireGameMeta(userId, gameId)
    const { backupsDir } = this.resolvePlatformDirs(userId, gameId, meta, platform)
    const manifest = await this.readBackupManifest(userId, gameId, backupId, platform)
    const key = syncPathKey(relativePath)
    const entry = manifest.files.find((file) => syncPathKey(file.path) === key)
    if (!entry) {
      throw new CloudServerError('not-found', 'File does not exist in cloud backup.')
    }
    const filePath = join(backupsDir, backupId, 'files', entry.fileId)
    const stats = await lstat(filePath)
    if (!stats.isFile() || stats.isSymbolicLink() || stats.size !== entry.sizeBytes) {
      throw new CloudServerError('backup-unavailable', 'Cloud backup file is damaged.')
    }
    const sha256 = await computeFileSha256(filePath)
    return {
      stream: createReadStream(filePath),
      sizeBytes: entry.sizeBytes,
      modifiedAt: entry.modifiedAt,
      sha256,
      revision: null,
    }
  }

  /**
   * 在云端将指定游戏的当前存档回滚到指定备份轮次，回滚前先创建保护备份并递增 revision。
   *
   * @throws CloudServerError 版本号冲突或备份不可用时抛出。
   */
  async restoreBackup(
    userId: string,
    gameId: string,
    backupId: string,
    expectedRevision: number,
    platform: CloudSavePlatform = 'windows',
  ): Promise<CloudBackupRestoreResult> {
    if (!isOpaqueId(gameId) || !isOpaqueId(backupId)) {
      throw new CloudServerError('invalid-request', 'Invalid game or backup ID.')
    }
    return this.locks.runExclusive(this.lockKey(userId, gameId), async () => {
      const meta = await this.requireGameMeta(userId, gameId)
      if (meta.revision !== expectedRevision) {
        throw new CloudServerError(
          'revision-conflict',
          'Cloud revision changed before backup restore.',
        )
      }
      const { currentDir, backupsDir } = this.resolvePlatformDirs(userId, gameId, meta, platform)
      const roundDir = join(backupsDir, backupId)
      const manifest = await this.readVerifiedBackupManifest(roundDir, gameId, backupId)
      if (!manifest) {
        throw new CloudServerError('backup-unavailable', 'Cloud backup is unavailable.')
      }

      await mkdir(currentDir, { recursive: true })
      const protection = await this.createBackupFromDirectory(
        currentDir,
        backupsDir,
        gameId,
        'restore',
        { shouldSkipRotate: true },
      )
      const { entries: currentEntries } = await scanDirectoryTreeOptional(
        currentDir,
        this.config.limits.maxFiles,
      )

      const targetFileKeys = new Set(manifest.files.map((file) => syncPathKey(file.path)))
      const targetDirKeys = new Set<string>()
      for (const file of manifest.files) {
        for (let depth = 1; depth < file.path.length; depth++) {
          targetDirKeys.add(syncPathKey(file.path.slice(0, depth)))
        }
      }

      for (const entry of currentEntries) {
        if (entry.kind === 'file' && !targetFileKeys.has(syncPathKey(entry.path))) {
          await unlink(join(currentDir, ...entry.path)).catch((error) => {
            if (!hasFsCode(error, 'ENOENT')) {
              throw error
            }
          })
        }
      }

      const dirsToRemove = currentEntries
        .filter(
          (entry) => entry.kind === 'directory' && !targetDirKeys.has(syncPathKey(entry.path)),
        )
        .sort((left, right) =>
          left.path.length !== right.path.length
            ? right.path.length - left.path.length
            : compareSyncPaths(right.path, left.path),
        )
      for (const dirEntry of dirsToRemove) {
        await this.removeEmptyOrNomediaDirectory(join(currentDir, ...dirEntry.path))
      }

      for (const file of manifest.files) {
        const sourcePath = join(roundDir, 'files', file.fileId)
        const targetPath = join(currentDir, ...file.path)
        await copyFileWithMtime(
          sourcePath,
          targetPath,
          file.modifiedAt,
          writeCandidateName('copy', randomUUID()),
        )
      }

      const updatedAt = Date.now()
      const nextMeta: GameMetadata = {
        ...meta,
        revision: meta.revision + 1,
        updatedAt,
      }
      await writeJsonAtomic(this.gameMetaPath(userId, gameId), nextMeta)
      await this.rotateBackups(backupsDir, gameId)

      const conversion = await this.publishCrossPlatformConversion(
        userId,
        gameId,
        nextMeta,
        platform,
      )
      return {
        revision: nextMeta.revision,
        protectionBackupId: protection.backupId,
        updatedAt,
        ...(conversion ? { conversion } : {}),
      }
    })
  }

  /** 删除指定云端备份轮次。 */
  async deleteBackup(
    userId: string,
    gameId: string,
    backupId: string,
    platform: CloudSavePlatform = 'windows',
  ): Promise<void> {
    if (!isOpaqueId(gameId) || !isOpaqueId(backupId)) {
      throw new CloudServerError('invalid-request', 'Invalid game or backup ID.')
    }
    await this.locks.runExclusive(this.lockKey(userId, gameId), async () => {
      const meta = await this.requireGameMeta(userId, gameId)
      const { backupsDir } = this.resolvePlatformDirs(userId, gameId, meta, platform)
      const roundDir = join(backupsDir, backupId)
      await rm(roundDir, { recursive: true, force: true })
    })
  }

  /** 清理全部已过期或损坏的上传暂存事务目录。 */
  async cleanupExpiredTransactions(): Promise<void> {
    const usersDir = join(this.config.dataDir, 'users')
    let userDirs
    try {
      userDirs = await readdir(usersDir, { withFileTypes: true })
    } catch (error) {
      if (hasFsCode(error, 'ENOENT')) {
        return
      }
      throw error
    }
    const now = Date.now()
    for (const userDir of userDirs) {
      if (!userDir.isDirectory()) {
        continue
      }
      const gamesDir = join(usersDir, userDir.name, 'games')
      let gameDirs
      try {
        gameDirs = await readdir(gamesDir, { withFileTypes: true })
      } catch (error) {
        if (hasFsCode(error, 'ENOENT')) {
          continue
        }
        throw error
      }
      for (const gameDir of gameDirs) {
        if (!gameDir.isDirectory()) {
          continue
        }
        const stagingDir = join(gamesDir, gameDir.name, 'staging')
        let txDirs
        try {
          txDirs = await readdir(stagingDir, { withFileTypes: true })
        } catch (error) {
          if (hasFsCode(error, 'ENOENT')) {
            continue
          }
          throw error
        }
        for (const txDir of txDirs) {
          if (!txDir.isDirectory()) {
            continue
          }
          const fullTxDir = join(stagingDir, txDir.name)
          const shouldRemove = await this.isTransactionExpiredOrCorrupt(fullTxDir, now)
          if (shouldRemove) {
            await rm(fullTxDir, { recursive: true, force: true })
          }
        }
      }
    }
  }

  private async isTransactionExpiredOrCorrupt(txDir: string, now: number): Promise<boolean> {
    try {
      const raw = JSON.parse(await readFile(join(txDir, 'tx.json'), 'utf8')) as unknown
      return !isStoredTransaction(raw) || raw.expiresAt <= now
    } catch {
      const stats = await lstat(txDir).catch(() => null)
      return !stats || now - stats.mtimeMs > this.config.limits.transactionLifetimeMs
    }
  }

  private async verifyTransactionTargetState(
    currentDir: string,
    tx: StoredTransaction,
  ): Promise<void> {
    const { entries } = await scanDirectoryTree(currentDir, this.config.limits.maxFiles)
    const entryKindByKey = new Map<string, 'file' | 'directory'>()
    const fileKeys = new Set<string>()
    for (const entry of entries) {
      const key = syncNameKey(entry.path)
      entryKindByKey.set(key, entry.kind)
      if (entry.kind === 'file') {
        fileKeys.add(key)
      }
    }
    for (const dirSegments of tx.createDirectories) {
      if (entryKindByKey.get(syncNameKey(dirSegments)) === 'file') {
        throw new CloudServerError('name-conflict', 'A file exists at target directory path.')
      }
    }
    for (const spec of tx.uploadFiles) {
      const key = syncNameKey(spec.path)
      if (entryKindByKey.get(key) === 'directory') {
        throw new CloudServerError('name-conflict', 'A directory exists at target file path.')
      }
      fileKeys.add(key)
    }
    for (const fileSegments of tx.deleteFiles) {
      fileKeys.delete(syncNameKey(fileSegments))
    }
    if (fileKeys.size > this.config.limits.maxFiles) {
      throw new CloudServerError('resource-limit', 'Resulting file count exceeds server limit.')
    }
  }

  private async removeEmptyOrNomediaDirectory(dirPath: string): Promise<void> {
    let entries
    try {
      entries = await readdir(dirPath)
    } catch (error) {
      if (hasFsCode(error, 'ENOENT')) {
        return
      }
      throw error
    }
    if (entries.length === 1 && entries[0] === NOMEDIA_NAME) {
      await unlink(join(dirPath, NOMEDIA_NAME))
      await rmdir(dirPath)
      return
    }
    if (entries.length === 0) {
      await rmdir(dirPath)
      return
    }
    throw new CloudServerError('name-conflict', 'Target directory is not empty.')
  }

  private async createBackupFromDirectory(
    currentDir: string,
    backupsDir: string,
    gameId: string,
    reason: SyncBackupReason,
    options?: { readonly shouldSkipRotate?: boolean },
  ): Promise<{ readonly backupId: string | null; readonly backupFileCount: number | null }> {
    const serverMeta = this.requireServerMeta()
    const { files } = await scanDirectoryTreeOptional(currentDir, this.config.limits.maxFiles)
    if (files.length === 0) {
      return { backupId: null, backupFileCount: null }
    }

    const backupId = randomUUID()
    await mkdir(backupsDir, { recursive: true })
    const existingBackups = await this.listCompleteBackups(backupsDir, gameId)
    const latestCreatedAt = existingBackups[0]?.createdAt ?? 0
    const createdAt = Math.max(Date.now(), latestCreatedAt + 1)

    const roundDir = join(backupsDir, backupId)
    const filesDir = join(roundDir, 'files')
    await mkdir(filesDir, { recursive: true })

    const manifestFiles: SyncBackupFile[] = []
    for (const [index, file] of files.entries()) {
      const fileId = `f${String(index + 1).padStart(6, '0')}`
      const sourcePath = join(currentDir, ...file.path)
      const targetPath = join(filesDir, fileId)
      await copyFileWithMtime(
        sourcePath,
        targetPath,
        file.modifiedAt,
        writeCandidateName('new', randomUUID()),
      )
      manifestFiles.push({
        fileId,
        path: file.path,
        sizeBytes: file.sizeBytes,
        modifiedAt: file.modifiedAt,
      })
    }

    const manifest: SyncBackupManifest = {
      schemaVersion: BACKUP_MANIFEST_SCHEMA_VERSION,
      backupId,
      projectId: gameId,
      deviceId: serverMeta.serverId,
      rootId: gameId,
      createdAt,
      reason,
      files: manifestFiles,
    }
    const inProgressPath = join(roundDir, 'in-progress.json')
    await writeJsonAtomic(inProgressPath, manifest)
    await rename(inProgressPath, join(roundDir, 'backup.json'))
    if (!options?.shouldSkipRotate) {
      await this.rotateBackups(backupsDir, gameId)
    }
    return { backupId, backupFileCount: manifestFiles.length }
  }

  private async publishCrossPlatformConversion(
    userId: string,
    gameId: string,
    meta: GameMetadata,
    sourcePlatform: CloudSavePlatform,
  ): Promise<CloudConversionOutcome | null> {
    if (!meta.converterId) {
      return null
    }
    const sourceDirs = this.resolvePlatformDirs(userId, gameId, meta, sourcePlatform)
    const { files: sourceFiles } = await scanDirectoryTreeOptional(
      sourceDirs.currentDir,
      this.config.limits.maxFiles,
    )
    if (sourceFiles.length === 0) {
      return null
    }
    const targetPlatform: CloudSavePlatform = sourcePlatform === 'windows' ? 'switch' : 'windows'
    const targetDirs = this.resolvePlatformDirs(userId, gameId, meta, targetPlatform)
    const workDir = join(this.gameStagingDir(userId, gameId), `.convert-${randomUUID()}`)
    await mkdir(workDir, { recursive: true })
    try {
      const result = await this.converters.convertSave({
        converterId: meta.converterId,
        sourcePlatform,
        sourceDir: sourceDirs.currentDir,
        existingTargetDir: targetDirs.currentDir,
        workDir,
      })
      if (result.outcome.status !== 'failed' && result.files.length > 0) {
        await mkdir(targetDirs.currentDir, { recursive: true })
        await mkdir(targetDirs.backupsDir, { recursive: true })
        await this.createBackupFromDirectory(
          targetDirs.currentDir,
          targetDirs.backupsDir,
          gameId,
          'copy',
        )
        if (targetPlatform === 'switch') {
          await this.clearDirectoryForConvertedReplacement(targetDirs.currentDir)
        }
        const writtenAt = Date.now()
        for (const item of result.files) {
          const targetPath = await resolveSafePath(targetDirs.currentDir, item.path, {
            mustExist: false,
            expectedKind: 'file',
          })
          await copyFileWithMtime(
            item.fullPath,
            targetPath,
            writtenAt,
            writeCandidateName('copy', randomUUID()),
          )
        }
      }
      return result.outcome
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  private async clearDirectoryForConvertedReplacement(dirPath: string): Promise<void> {
    const { entries } = await scanDirectoryTreeOptional(dirPath, this.config.limits.maxFiles)
    for (const entry of entries) {
      if (entry.kind === 'file') {
        await unlink(join(dirPath, ...entry.path)).catch((error) => {
          if (!hasFsCode(error, 'ENOENT')) {
            throw error
          }
        })
      }
    }
    const dirs = entries
      .filter((entry) => entry.kind === 'directory')
      .sort((left, right) =>
        left.path.length !== right.path.length
          ? right.path.length - left.path.length
          : compareSyncPaths(right.path, left.path),
      )
    for (const dirEntry of dirs) {
      await this.removeEmptyOrNomediaDirectory(join(dirPath, ...dirEntry.path))
    }
  }

  private resolvePlatformDirs(
    userId: string,
    gameId: string,
    meta: GameMetadata,
    platform: CloudSavePlatform,
  ): { readonly currentDir: string; readonly backupsDir: string } {
    if (!meta.converterId || platform === 'windows') {
      return {
        currentDir: this.gameCurrentDir(userId, gameId),
        backupsDir: this.gameBackupsDir(userId, gameId),
      }
    }
    return {
      currentDir: this.gameSwitchCurrentDir(userId, gameId),
      backupsDir: this.gameSwitchBackupsDir(userId, gameId),
    }
  }

  private async listCompleteBackups(
    backupsDir: string,
    gameId: string,
  ): Promise<readonly { readonly backupId: string; readonly createdAt: number }[]> {
    const dirents = await readdir(backupsDir, { withFileTypes: true })
    const complete: { readonly backupId: string; readonly createdAt: number }[] = []
    for (const dirent of dirents) {
      if (!dirent.isDirectory() || !isOpaqueId(dirent.name)) {
        continue
      }
      const roundDir = join(backupsDir, dirent.name)
      const manifest = await this.readVerifiedBackupManifest(roundDir, gameId, dirent.name)
      if (manifest) {
        complete.push({ backupId: dirent.name, createdAt: manifest.createdAt })
      }
    }
    complete.sort((left, right) =>
      left.createdAt !== right.createdAt
        ? right.createdAt - left.createdAt
        : left.backupId.localeCompare(right.backupId),
    )
    return complete
  }

  private async rotateBackups(backupsDir: string, gameId: string): Promise<void> {
    const complete = await this.listCompleteBackups(backupsDir, gameId)
    for (const stale of complete.slice(this.config.backupKeepCount)) {
      await rm(join(backupsDir, stale.backupId), { recursive: true, force: true })
    }
  }

  private async readVerifiedBackupManifest(
    roundDir: string,
    gameId: string,
    backupId: string,
  ): Promise<SyncBackupManifest | null> {
    const serverMeta = this.requireServerMeta()
    let raw: unknown
    try {
      raw = JSON.parse(await readFile(join(roundDir, 'backup.json'), 'utf8')) as unknown
    } catch {
      return null
    }
    const manifest = readSyncBackupManifest(raw)
    if (
      !manifest ||
      manifest.backupId !== backupId ||
      manifest.projectId !== gameId ||
      manifest.deviceId !== serverMeta.serverId ||
      manifest.rootId !== gameId
    ) {
      return null
    }
    for (const entry of manifest.files) {
      const stats = await lstat(join(roundDir, 'files', entry.fileId)).catch(() => null)
      if (!stats || !stats.isFile() || stats.isSymbolicLink() || stats.size !== entry.sizeBytes) {
        return null
      }
    }
    return manifest
  }

  private async readActiveTransaction(
    userId: string,
    gameId: string,
    txId: string,
  ): Promise<StoredTransaction> {
    const txDir = this.transactionDir(userId, gameId, txId)
    let raw: unknown
    try {
      raw = JSON.parse(await readFile(join(txDir, 'tx.json'), 'utf8')) as unknown
    } catch (error) {
      if (hasFsCode(error, 'ENOENT')) {
        throw new CloudServerError('not-found', 'Upload transaction was not found.')
      }
      throw error
    }
    if (!isStoredTransaction(raw)) {
      throw new CloudServerError('invalid-request', 'Upload transaction record is invalid.')
    }
    if (raw.expiresAt <= Date.now()) {
      await rm(txDir, { recursive: true, force: true })
      throw new CloudServerError('plan-expired', 'Upload transaction expired.')
    }
    return raw
  }

  private requireServerMeta(): ServerMetadata {
    if (!this.serverMeta) {
      throw new CloudServerError('internal-error', 'Cloud storage has not been initialized.')
    }
    return this.serverMeta
  }

  private async readGameMetaOptional(userId: string, gameId: string): Promise<GameMetadata | null> {
    try {
      const raw = JSON.parse(await readFile(this.gameMetaPath(userId, gameId), 'utf8')) as unknown
      return isGameMetadata(raw) ? raw : null
    } catch {
      return null
    }
  }

  private async requireGameMeta(userId: string, gameId: string): Promise<GameMetadata> {
    let raw: unknown
    try {
      raw = JSON.parse(await readFile(this.gameMetaPath(userId, gameId), 'utf8')) as unknown
    } catch (error) {
      if (hasFsCode(error, 'ENOENT')) {
        throw new CloudServerError('not-found', 'Cloud game was not found.')
      }
      throw error
    }
    if (!isGameMetadata(raw)) {
      throw new CloudServerError('internal-error', 'Cloud game metadata is invalid.')
    }
    return raw
  }

  private lockKey(userId: string, gameId: string): string {
    return `${userId}:${gameId}`
  }

  private userGamesDir(userId: string): string {
    return join(this.config.dataDir, 'users', userId, 'games')
  }

  private gameDir(userId: string, gameId: string): string {
    return join(this.userGamesDir(userId), gameId)
  }

  private gameMetaPath(userId: string, gameId: string): string {
    return join(this.gameDir(userId, gameId), 'meta.json')
  }

  private gameCurrentDir(userId: string, gameId: string): string {
    return join(this.gameDir(userId, gameId), 'current')
  }

  private gameBackupsDir(userId: string, gameId: string): string {
    return join(this.gameDir(userId, gameId), 'backups')
  }

  private gameSwitchCurrentDir(userId: string, gameId: string): string {
    return join(this.gameDir(userId, gameId), 'platforms', 'switch', 'current')
  }

  private gameSwitchBackupsDir(userId: string, gameId: string): string {
    return join(this.gameDir(userId, gameId), 'platforms', 'switch', 'backups')
  }

  private gameStagingDir(userId: string, gameId: string): string {
    return join(this.gameDir(userId, gameId), 'staging')
  }

  private transactionDir(userId: string, gameId: string, txId: string): string {
    return join(this.gameStagingDir(userId, gameId), txId)
  }

  private stagedBlobPath(txDir: string, fileIndex: number): string {
    return join(txDir, `f${String(fileIndex).padStart(6, '0')}`)
  }

  private posterPath(userId: string, gameId: string, format: PosterFormat): string {
    return join(this.gameDir(userId, gameId), `poster.${format}`)
  }
}

/** 根据封面格式返回对应的 MIME 类型。 */
export function posterMimeType(format: PosterFormat): string {
  return POSTER_MIME_TYPES[format]
}

/** 根据文件相对路径生成下载响应的文件名提示。 */
export function downloadPathLabel(path: readonly string[]): string {
  return encodeCloudRelativePath(path)
}
