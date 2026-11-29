import { randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import { isOpaqueId, unreadableFileName } from '@savedata-sync/shared'
import { HttpOperationError } from './http-errors.ts'

/** 桌面端游戏启动配置文件名。 */
export const GAME_LAUNCHERS_FILE = 'game-launchers.json'
/** 游戏启动配置文件的格式版本。 */
export const GAME_LAUNCHERS_SCHEMA_VERSION = 1
/** 游戏启动配置文件允许读取的最大字节数。 */
export const GAME_LAUNCHERS_MAX_BYTES = 256 * 1024

/** 单个游戏的本机启动配置。 */
export interface GameLauncherEntry {
  readonly gameId: string
  readonly executablePath: string
}

/** 本机游戏启动配置持久化结构。 */
export interface GameLaunchersConfig {
  readonly schemaVersion: typeof GAME_LAUNCHERS_SCHEMA_VERSION
  readonly launchers: readonly GameLauncherEntry[]
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSafePathText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= 4096 &&
    Array.from(value).every((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127)
  )
}

function isLauncherEntry(value: unknown): value is GameLauncherEntry {
  return (
    isPlainRecord(value) &&
    Object.keys(value).length === 2 &&
    isOpaqueId(value.gameId) &&
    isSafePathText(value.executablePath) &&
    isAbsolute(value.executablePath)
  )
}

/** 校验整份游戏启动配置对象。 */
export function isGameLaunchersConfig(value: unknown): value is GameLaunchersConfig {
  if (
    !isPlainRecord(value) ||
    Object.keys(value).length !== 2 ||
    value.schemaVersion !== GAME_LAUNCHERS_SCHEMA_VERSION ||
    !Array.isArray(value.launchers)
  ) {
    return false
  }
  const entries: unknown[] = value.launchers
  const seen = new Set<string>()
  for (const entry of entries) {
    if (!isLauncherEntry(entry) || seen.has(entry.gameId)) {
      return false
    }
    seen.add(entry.gameId)
  }
  return true
}

function emptyConfig(): GameLaunchersConfig {
  return { schemaVersion: GAME_LAUNCHERS_SCHEMA_VERSION, launchers: [] }
}

function hasErrorCode(error: unknown, codes: readonly string[]): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    codes.includes(error.code)
  )
}

/**
 * 校验并返回规范化后的游戏可执行文件绝对路径。
 * Windows 与 Linux 要求指向普通文件；macOS 额外允许 `.app` 应用包目录。
 *
 * @throws HttpOperationError 路径不合法或目标不存在/不可启动时抛出。
 */
export async function validateLauncherExecutablePath(rawPath: string): Promise<string> {
  const normalized = rawPath.trim()
  if (!isSafePathText(normalized) || !isAbsolute(normalized)) {
    throw new HttpOperationError(
      'invalid-request',
      'The game executable path must be a valid absolute path.',
    )
  }
  let targetStats
  try {
    targetStats = await stat(normalized)
  } catch (error) {
    if (hasErrorCode(error, ['ENOENT', 'ENOTDIR'])) {
      throw new HttpOperationError('not-found', 'The selected game executable does not exist.')
    }
    throw new HttpOperationError(
      'io-failure',
      'Cannot inspect the selected game executable.',
      error,
    )
  }
  const isMacosAppBundle =
    process.platform === 'darwin' &&
    targetStats.isDirectory() &&
    extname(normalized).toLowerCase() === '.app'
  if (!targetStats.isFile() && !isMacosAppBundle) {
    throw new HttpOperationError(
      'invalid-request',
      'The selected path is not an executable file or application bundle.',
    )
  }
  return normalized
}

async function writeAtomicJson(filePath: string, value: GameLaunchersConfig): Promise<void> {
  const directory = dirname(filePath)
  await mkdir(directory, { recursive: true })
  const temporaryPath = join(directory, `.game-launchers-${randomUUID()}.tmp`)
  const handle = await open(temporaryPath, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(value)}\n`, 'utf8')
    await handle.sync()
  } catch (error) {
    await handle.close().catch(() => undefined)
    await unlink(temporaryPath).catch(() => undefined)
    throw new HttpOperationError('io-failure', 'Failed to write the game launchers file.', error)
  }
  await handle.close()
  if (process.platform !== 'win32') {
    await chmod(temporaryPath, 0o600).catch(() => undefined)
  }
  try {
    await rename(temporaryPath, filePath)
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined)
    throw new HttpOperationError('io-failure', 'Failed to save the game launchers file.', error)
  }
}

/** 管理桌面端每个游戏的本机可执行文件启动路径。 */
export class GameLauncherStore {
  private readonly filePath: string
  private config: GameLaunchersConfig = emptyConfig()
  private saving: Promise<void> = Promise.resolve()

  constructor(filePath: string) {
    this.filePath = filePath
  }

  /** 读取启动配置；文件不存在时初始化为空，格式损坏或超限时改名保留并按空配置启动。 */
  async load(): Promise<void> {
    let stats
    try {
      stats = await lstat(this.filePath)
    } catch (error) {
      if (hasErrorCode(error, ['ENOENT'])) {
        this.config = emptyConfig()
        return
      }
      throw error
    }
    if (!stats.isFile() || stats.size > GAME_LAUNCHERS_MAX_BYTES) {
      await this.quarantineUnreadable()
      this.config = emptyConfig()
      return
    }
    try {
      const rawText = new TextDecoder('utf-8', { fatal: true }).decode(
        await readFile(this.filePath),
      )
      const parsed: unknown = JSON.parse(rawText)
      if (!isGameLaunchersConfig(parsed)) {
        await this.quarantineUnreadable()
        this.config = emptyConfig()
        return
      }
      this.config = parsed
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof TypeError) {
        await this.quarantineUnreadable()
        this.config = emptyConfig()
        return
      }
      throw error
    }
  }

  private async quarantineUnreadable(): Promise<void> {
    await rename(
      this.filePath,
      join(dirname(this.filePath), unreadableFileName(basename(this.filePath), Date.now())),
    )
    console.error('Set aside an unreadable game launchers file and used defaults.')
  }

  private enqueue(work: (current: GameLaunchersConfig) => GameLaunchersConfig): Promise<void> {
    const next = this.saving.then(async () => {
      const updated = work(this.config)
      if (!isGameLaunchersConfig(updated)) {
        throw new HttpOperationError(
          'invalid-request',
          'The game launchers configuration is invalid.',
        )
      }
      if (JSON.stringify(updated) === JSON.stringify(this.config)) {
        return
      }
      await writeAtomicJson(this.filePath, updated)
      this.config = updated
    })
    this.saving = next.catch(() => undefined)
    return next
  }

  /** 返回按游戏 ID 索引的可执行文件路径映射。 */
  list(): Record<string, string> {
    const result: Record<string, string> = {}
    for (const entry of this.config.launchers) {
      result[entry.gameId] = entry.executablePath
    }
    return result
  }

  /** 读取单个游戏已配置的可执行文件路径；未配置时返回 null。 */
  get(gameId: string): string | null {
    return this.config.launchers.find((entry) => entry.gameId === gameId)?.executablePath ?? null
  }

  /** 校验并保存指定游戏的可执行文件路径，返回规范化后的路径。 */
  async set(gameId: string, rawPath: string): Promise<string> {
    if (!isOpaqueId(gameId)) {
      throw new HttpOperationError('invalid-request', 'The game ID is invalid.')
    }
    const executablePath = await validateLauncherExecutablePath(rawPath)
    await this.enqueue((current) => ({
      ...current,
      launchers: [
        ...current.launchers.filter((entry) => entry.gameId !== gameId),
        { gameId, executablePath },
      ],
    }))
    return executablePath
  }

  /** 清除指定游戏的启动程序配置并返回最新映射。 */
  async clear(gameId: string): Promise<Record<string, string>> {
    if (!isOpaqueId(gameId)) {
      throw new HttpOperationError('invalid-request', 'The game ID is invalid.')
    }
    await this.enqueue((current) => ({
      ...current,
      launchers: current.launchers.filter((entry) => entry.gameId !== gameId),
    }))
    return this.list()
  }

  /** 移除已不在本机游戏库中的孤儿启动配置。 */
  async pruneRemovedGames(existingGameIds: ReadonlySet<string>): Promise<void> {
    await this.enqueue((current) => ({
      ...current,
      launchers: current.launchers.filter((entry) => existingGameIds.has(entry.gameId)),
    }))
  }
}
