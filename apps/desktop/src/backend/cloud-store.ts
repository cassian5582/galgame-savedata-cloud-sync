import { randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, open, rename, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import {
  CLOUD_LIMITS,
  CLOUD_SECRETS_SCHEMA_VERSION,
  CLOUD_SERVERS_SCHEMA_VERSION,
  OFFICIAL_CLOUD_SERVER_ID,
  OFFICIAL_CLOUD_SERVER_NAME,
  OFFICIAL_CLOUD_SERVER_URL,
  emptyCloudSecretsConfig,
  emptyCloudServersConfig,
  isCloudSecretsConfig,
  isCloudServersConfig,
  isInsecureCloudUrl,
  isOpaqueId,
  normalizeCloudBaseUrl,
} from '@savedata-sync/shared'
import type {
  CloudAuthMode,
  CloudGameBinding,
  CloudSecretsConfig,
  CloudServerView,
  CloudServersConfig,
  SavedCloudServer,
} from '@savedata-sync/shared'
import { HttpOperationError } from './http-errors.ts'

/** 云服务器配置文件的大小上限。 */
export const CLOUD_SERVERS_MAX_BYTES = 1024 * 1024

/** 云服务器凭据文件的大小上限。 */
export const CLOUD_SECRETS_MAX_BYTES = 256 * 1024

/** 新增云服务器配置的输入参数。 */
export interface AddCloudServerInput {
  readonly name: string
  readonly baseUrl: string
  readonly token: string
  readonly serverId?: string | null
}

/** 更新云服务器配置的输入参数；token 为 undefined 保留原令牌，null 移除令牌。 */
export interface UpdateCloudServerInput {
  readonly id: string
  readonly name?: string
  readonly baseUrl?: string
  readonly token?: string | null
  readonly serverId?: string | null
  readonly isOfficial?: boolean
  readonly authMode?: CloudAuthMode
  readonly accountEmail?: string | null
}

/** 绑定本机游戏与云端游戏的输入参数。 */
export interface BindCloudGameInput {
  readonly localGameId: string
  readonly serverConfigId: string
  readonly cloudGameId: string
}

/** 云同步后端读取到的服务器与游戏关联快照，不含令牌原文。 */
export interface CloudStoreSnapshot {
  readonly servers: readonly CloudServerView[]
  readonly bindings: readonly CloudGameBinding[]
}

/** 云同步后端内部使用的服务器凭据。 */
export interface CloudServerCredentials {
  readonly server: SavedCloudServer
  readonly token: string
}

function hasErrorCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

function assertName(name: string): string {
  if (
    typeof name !== 'string' ||
    name.trim().length === 0 ||
    name.length > CLOUD_LIMITS.maxNameLength ||
    /[\uD800-\uDFFF]/u.test(name)
  ) {
    throw new HttpOperationError('invalid-request', 'Enter a valid cloud server name.')
  }
  return name.trim()
}

function assertToken(token: string): string {
  if (
    typeof token !== 'string' ||
    token.trim().length === 0 ||
    token.trim().length > CLOUD_LIMITS.maxTokenLength
  ) {
    throw new HttpOperationError('invalid-request', 'Enter a valid cloud API token.')
  }
  return token.trim()
}

async function readValidatedJson<T>(
  filePath: string,
  maxBytes: number,
  guard: (value: unknown) => value is T,
  label: string,
): Promise<T | null> {
  if (!isAbsolute(filePath)) {
    throw new HttpOperationError('invalid-request', `The ${label} path must be absolute.`)
  }
  let stats
  try {
    stats = await lstat(filePath, { bigint: true })
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) {
      return null
    }
    throw new HttpOperationError('io-failure', `Failed to read the ${label} file.`, error)
  }
  if (!stats.isFile() || stats.isSymbolicLink() || stats.size > BigInt(maxBytes)) {
    throw new HttpOperationError('invalid-request', `The ${label} file type or size is invalid.`)
  }
  const handle = await open(filePath, 'r')
  try {
    const current = await handle.stat({ bigint: true })
    if (current.dev !== stats.dev || current.ino !== stats.ino) {
      throw new HttpOperationError('source-changed', `The ${label} file changed while reading.`)
    }
    const bytes = await handle.readFile()
    let parsed: unknown
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    } catch (error) {
      throw new HttpOperationError('invalid-request', `The ${label} file is damaged.`, error)
    }
    if (!guard(parsed)) {
      throw new HttpOperationError('invalid-request', `The ${label} format or version is invalid.`)
    }
    return parsed
  } finally {
    await handle.close()
  }
}

async function writeAtomicJson(
  filePath: string,
  value: unknown,
  prefix: string,
  label: string,
): Promise<void> {
  if (!isAbsolute(filePath)) {
    throw new HttpOperationError('invalid-request', `The ${label} path must be absolute.`)
  }
  const directory = dirname(filePath)
  await mkdir(directory, { recursive: true })
  const temporaryPath = join(directory, `.${prefix}-${randomUUID()}.tmp`)
  const handle = await open(temporaryPath, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(value)}\n`, 'utf8')
    await handle.sync()
  } catch (error) {
    await handle.close().catch(() => undefined)
    await unlink(temporaryPath).catch(() => undefined)
    throw new HttpOperationError('io-failure', `Failed to write the ${label} file.`, error)
  }
  await handle.close()
  if (process.platform !== 'win32') {
    await chmod(temporaryPath, 0o600).catch(() => undefined)
  }
  try {
    await rename(temporaryPath, filePath)
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined)
    throw new HttpOperationError('io-failure', `Failed to save the ${label} file.`, error)
  }
}

/**
 * 读取云服务器与游戏关联配置文件。
 *
 * @returns 配置；文件不存在时返回 null。
 * @throws HttpOperationError 文件是符号链接、超过 CLOUD_SERVERS_MAX_BYTES、JSON 损坏或格式版本不符时抛出。
 */
export async function loadCloudServersConfig(filePath: string): Promise<CloudServersConfig | null> {
  return readValidatedJson(
    filePath,
    CLOUD_SERVERS_MAX_BYTES,
    isCloudServersConfig,
    'cloud servers config',
  )
}

/**
 * 原子保存云服务器与游戏关联配置文件；出错时保留原文件。
 *
 * @throws HttpOperationError config 不符合当前 schemaVersion 或写入失败时抛出。
 */
export async function saveCloudServersConfig(
  filePath: string,
  config: CloudServersConfig,
): Promise<void> {
  if (!isCloudServersConfig(config)) {
    throw new HttpOperationError('invalid-request', 'The cloud servers config is invalid.')
  }
  await writeAtomicJson(filePath, config, 'cloud-servers', 'cloud servers config')
}

/**
 * 读取独立保存的云服务器访问令牌文件。
 *
 * @returns 凭据配置；文件不存在时返回 null。
 * @throws HttpOperationError 文件是符号链接、超过 CLOUD_SECRETS_MAX_BYTES、JSON 损坏或格式版本不符时抛出。
 */
export async function loadCloudSecretsConfig(filePath: string): Promise<CloudSecretsConfig | null> {
  return readValidatedJson(
    filePath,
    CLOUD_SECRETS_MAX_BYTES,
    isCloudSecretsConfig,
    'cloud secrets config',
  )
}

/**
 * 以受限权限原子保存云服务器访问令牌文件；出错时保留原文件。
 *
 * @throws HttpOperationError config 不符合当前 schemaVersion 或写入失败时抛出。
 */
export async function saveCloudSecretsConfig(
  filePath: string,
  config: CloudSecretsConfig,
): Promise<void> {
  if (!isCloudSecretsConfig(config)) {
    throw new HttpOperationError('invalid-request', 'The cloud secrets config is invalid.')
  }
  await writeAtomicJson(filePath, config, 'cloud-secrets', 'cloud secrets config')
}

function toServerView(server: SavedCloudServer, secrets: CloudSecretsConfig): CloudServerView {
  return {
    ...server,
    hasToken: Boolean(secrets.tokens[server.id]),
    isInsecureHttp: isInsecureCloudUrl(server.baseUrl),
  }
}

/**
 * 管理桌面端云服务器配置、访问令牌和本地游戏关联；对外视图不暴露明文令牌。
 */
export class DesktopCloudStore {
  private readonly serversFile: string
  private readonly secretsFile: string
  private serversConfig: CloudServersConfig = emptyCloudServersConfig()
  private secretsConfig: CloudSecretsConfig = emptyCloudSecretsConfig()
  private saving: Promise<void> = Promise.resolve()

  constructor(serversFile: string, secretsFile: string) {
    this.serversFile = serversFile
    this.secretsFile = secretsFile
  }

  /** 读取云服务器与凭据文件；文件不存在时使用空配置，损坏或格式不符时抛出错误。 */
  async load(): Promise<void> {
    const [servers, secrets] = await Promise.all([
      loadCloudServersConfig(this.serversFile),
      loadCloudSecretsConfig(this.secretsFile),
    ])
    this.serversConfig = servers ?? emptyCloudServersConfig()
    this.secretsConfig = secrets ?? emptyCloudSecretsConfig()
  }

  /** 返回当前云服务器列表与游戏关联副本，服务器视图仅含 hasToken 与明文地址提示。 */
  snapshot(): CloudStoreSnapshot {
    return {
      servers: this.serversConfig.servers.map((server) => toServerView(server, this.secretsConfig)),
      bindings: structuredClone(this.serversConfig.bindings),
    }
  }

  /** 按配置 ID 读取云服务器配置副本；找不到时抛出 not-found。 */
  getServer(serverConfigId: string): SavedCloudServer {
    if (!isOpaqueId(serverConfigId)) {
      throw new HttpOperationError('invalid-request', 'The cloud server reference is invalid.')
    }
    const server = this.serversConfig.servers.find((item) => item.id === serverConfigId)
    if (!server) {
      throw new HttpOperationError('not-found', 'The cloud server does not exist.')
    }
    return { ...server }
  }

  /** 读取云服务器配置与对应的 Bearer 令牌，仅供后端网络请求使用。 */
  getCredentials(serverConfigId: string): CloudServerCredentials {
    const server = this.getServer(serverConfigId)
    const token = this.secretsConfig.tokens[server.id]
    if (!token) {
      throw new HttpOperationError('unauthorized', 'No API token is saved for this cloud server.')
    }
    return { server, token }
  }

  /** 查找本机游戏在指定云服务端的关联；不存在时返回 null。 */
  getBinding(localGameId: string, serverConfigId: string): CloudGameBinding | null {
    const binding = this.serversConfig.bindings.find(
      (item) => item.localGameId === localGameId && item.serverConfigId === serverConfigId,
    )
    return binding ? { ...binding } : null
  }

  /** 新增一台云服务器及访问令牌并落盘；超出 CLOUD_LIMITS.maxServers 时抛出 resource-limit。 */
  async addServer(input: AddCloudServerInput): Promise<CloudServerView> {
    let created: CloudServerView | null = null
    await this.enqueueUpdate((servers, secrets) => {
      if (servers.servers.length >= CLOUD_LIMITS.maxServers) {
        throw new HttpOperationError(
          'resource-limit',
          'The number of saved cloud servers reached the limit.',
        )
      }
      const name = assertName(input.name)
      const baseUrl = normalizeCloudBaseUrl(input.baseUrl)
      const token = assertToken(input.token)
      const serverId =
        input.serverId === undefined || input.serverId === null ? null : input.serverId
      if (serverId !== null && !isOpaqueId(serverId)) {
        throw new HttpOperationError('invalid-request', 'The cloud server identity is invalid.')
      }
      const id = randomUUID()
      const nextServer: SavedCloudServer = {
        id,
        name,
        baseUrl,
        serverId,
        createdAt: Date.now(),
      }
      const nextServers: CloudServersConfig = {
        schemaVersion: CLOUD_SERVERS_SCHEMA_VERSION,
        servers: [...servers.servers, nextServer],
        bindings: servers.bindings,
      }
      const nextSecrets: CloudSecretsConfig = {
        schemaVersion: CLOUD_SECRETS_SCHEMA_VERSION,
        tokens: { ...secrets.tokens, [id]: token },
      }
      created = toServerView(nextServer, nextSecrets)
      return { servers: nextServers, secrets: nextSecrets }
    })
    if (!created) {
      throw new HttpOperationError('internal-error', 'Failed to create cloud server state.')
    }
    return created
  }

  /** 修改云服务器配置或访问令牌并落盘；token 省略时保留原令牌，传 null 时清除令牌。 */
  async updateServer(input: UpdateCloudServerInput): Promise<CloudServerView> {
    if (!isOpaqueId(input.id)) {
      throw new HttpOperationError('invalid-request', 'The cloud server reference is invalid.')
    }
    let updated: CloudServerView | null = null
    await this.enqueueUpdate((servers, secrets) => {
      const existing = servers.servers.find((item) => item.id === input.id)
      if (!existing) {
        throw new HttpOperationError('not-found', 'The cloud server does not exist.')
      }
      const nextBaseUrl =
        input.baseUrl === undefined ? existing.baseUrl : normalizeCloudBaseUrl(input.baseUrl)
      const nextServerId =
        input.serverId !== undefined
          ? input.serverId
          : nextBaseUrl === existing.baseUrl
            ? existing.serverId
            : null
      if (nextServerId !== null && !isOpaqueId(nextServerId)) {
        throw new HttpOperationError('invalid-request', 'The cloud server identity is invalid.')
      }
      const nextServer: SavedCloudServer = {
        ...existing,
        name: input.name === undefined ? existing.name : assertName(input.name),
        baseUrl: nextBaseUrl,
        serverId: nextServerId,
        ...(input.isOfficial !== undefined
          ? { isOfficial: input.isOfficial }
          : existing.isOfficial !== undefined
            ? { isOfficial: existing.isOfficial }
            : {}),
        ...(input.authMode !== undefined
          ? { authMode: input.authMode }
          : existing.authMode !== undefined
            ? { authMode: existing.authMode }
            : {}),
        ...(input.accountEmail !== undefined
          ? { accountEmail: input.accountEmail }
          : existing.accountEmail !== undefined
            ? { accountEmail: existing.accountEmail }
            : {}),
      }
      const nextTokens = { ...secrets.tokens }
      if (input.token === null) {
        delete nextTokens[existing.id]
      } else if (input.token !== undefined) {
        nextTokens[existing.id] = assertToken(input.token)
      }
      const nextServers: CloudServersConfig = {
        schemaVersion: CLOUD_SERVERS_SCHEMA_VERSION,
        servers: servers.servers.map((item) => (item.id === existing.id ? nextServer : item)),
        bindings: servers.bindings,
      }
      const nextSecrets: CloudSecretsConfig = {
        schemaVersion: CLOUD_SECRETS_SCHEMA_VERSION,
        tokens: nextTokens,
      }
      updated = toServerView(nextServer, nextSecrets)
      return { servers: nextServers, secrets: nextSecrets }
    })
    if (!updated) {
      throw new HttpOperationError('internal-error', 'Failed to update cloud server state.')
    }
    return updated
  }

  /** 删除云服务器配置，并同步清理该服务器的关联与访问令牌。 */
  async removeServer(id: string): Promise<void> {
    if (!isOpaqueId(id)) {
      throw new HttpOperationError('invalid-request', 'The cloud server reference is invalid.')
    }
    await this.enqueueUpdate((servers, secrets) => {
      if (!servers.servers.some((item) => item.id === id)) {
        return { servers, secrets }
      }
      const nextTokens = { ...secrets.tokens }
      delete nextTokens[id]
      return {
        servers: {
          schemaVersion: CLOUD_SERVERS_SCHEMA_VERSION,
          servers: servers.servers.filter((item) => item.id !== id),
          bindings: servers.bindings.filter((item) => item.serverConfigId !== id),
        },
        secrets: {
          schemaVersion: CLOUD_SECRETS_SCHEMA_VERSION,
          tokens: nextTokens,
        },
      }
    })
  }

  /** 记录最近一次连通性检查返回的远端服务端 ID。 */
  async updateServerIdentity(id: string, serverId: string): Promise<CloudServerView> {
    return this.updateServer({ id, serverId })
  }

  /** 新增或更新内置官方服务器配置与当前登录账号的个人会话令牌。 */
  async upsertOfficialServer(input: {
    readonly serverId: string | null
    readonly accountEmail: string
    readonly token: string
  }): Promise<CloudServerView> {
    let saved: CloudServerView | null = null
    await this.enqueueUpdate((servers, secrets) => {
      const token = assertToken(input.token)
      const existing = servers.servers.find((item) => item.id === OFFICIAL_CLOUD_SERVER_ID)
      if (!existing && servers.servers.length >= CLOUD_LIMITS.maxServers) {
        throw new HttpOperationError(
          'resource-limit',
          'The number of saved cloud servers reached the limit.',
        )
      }
      const nextServer: SavedCloudServer = {
        id: OFFICIAL_CLOUD_SERVER_ID,
        name: OFFICIAL_CLOUD_SERVER_NAME,
        baseUrl: OFFICIAL_CLOUD_SERVER_URL,
        serverId: input.serverId ?? existing?.serverId ?? null,
        createdAt: existing?.createdAt ?? Date.now(),
        isOfficial: true,
        authMode: 'account',
        accountEmail: input.accountEmail,
      }
      const nextServersList = existing
        ? servers.servers.map((item) => (item.id === OFFICIAL_CLOUD_SERVER_ID ? nextServer : item))
        : [...servers.servers, nextServer]
      const nextServers: CloudServersConfig = {
        schemaVersion: CLOUD_SERVERS_SCHEMA_VERSION,
        servers: nextServersList,
        bindings: servers.bindings,
      }
      const nextSecrets: CloudSecretsConfig = {
        schemaVersion: CLOUD_SECRETS_SCHEMA_VERSION,
        tokens: { ...secrets.tokens, [OFFICIAL_CLOUD_SERVER_ID]: token },
      }
      saved = toServerView(nextServer, nextSecrets)
      return { servers: nextServers, secrets: nextSecrets }
    })
    if (!saved) {
      throw new HttpOperationError('internal-error', 'Failed to save official cloud server state.')
    }
    return saved
  }

  /** 绑定或更新本机游戏与云端游戏的关联；目标云端游戏变更时清空上次同步版本号。 */
  async bindGame(input: BindCloudGameInput): Promise<CloudGameBinding> {
    if (
      !isOpaqueId(input.localGameId) ||
      !isOpaqueId(input.serverConfigId) ||
      !isOpaqueId(input.cloudGameId)
    ) {
      throw new HttpOperationError(
        'invalid-request',
        'The cloud game binding parameters are invalid.',
      )
    }
    let result: CloudGameBinding | null = null
    await this.enqueueUpdate((servers, secrets) => {
      if (!servers.servers.some((item) => item.id === input.serverConfigId)) {
        throw new HttpOperationError('not-found', 'The cloud server does not exist.')
      }
      const existing = servers.bindings.find(
        (item) =>
          item.localGameId === input.localGameId && item.serverConfigId === input.serverConfigId,
      )
      const isSameCloudGame = existing?.cloudGameId === input.cloudGameId
      const nextBinding: CloudGameBinding = {
        localGameId: input.localGameId,
        serverConfigId: input.serverConfigId,
        cloudGameId: input.cloudGameId,
        lastSyncedRevision: isSameCloudGame ? existing.lastSyncedRevision : null,
        lastSyncedAt: isSameCloudGame ? existing.lastSyncedAt : null,
      }
      const others = servers.bindings.filter(
        (item) =>
          !(item.localGameId === input.localGameId && item.serverConfigId === input.serverConfigId),
      )
      result = nextBinding
      return {
        servers: {
          schemaVersion: CLOUD_SERVERS_SCHEMA_VERSION,
          servers: servers.servers,
          bindings: [...others, nextBinding],
        },
        secrets,
      }
    })
    if (!result) {
      throw new HttpOperationError('internal-error', 'Failed to update cloud game binding.')
    }
    return result
  }

  /** 解除本机游戏在指定云服务器上的关联。 */
  async unbindGame(localGameId: string, serverConfigId: string): Promise<void> {
    if (!isOpaqueId(localGameId) || !isOpaqueId(serverConfigId)) {
      throw new HttpOperationError(
        'invalid-request',
        'The cloud game binding parameters are invalid.',
      )
    }
    await this.enqueueUpdate((servers, secrets) => ({
      servers: {
        schemaVersion: CLOUD_SERVERS_SCHEMA_VERSION,
        servers: servers.servers,
        bindings: servers.bindings.filter(
          (item) => !(item.localGameId === localGameId && item.serverConfigId === serverConfigId),
        ),
      },
      secrets,
    }))
  }

  /** 清理本机已删除游戏残留的云端关联。 */
  async pruneRemovedGames(activeLocalGameIds: ReadonlySet<string>): Promise<void> {
    await this.enqueueUpdate((servers, secrets) => ({
      servers: {
        schemaVersion: CLOUD_SERVERS_SCHEMA_VERSION,
        servers: servers.servers,
        bindings: servers.bindings.filter((item) => activeLocalGameIds.has(item.localGameId)),
      },
      secrets,
    }))
  }

  /** 在云同步或云回滚完成后更新对应游戏关联的最近同步版本号和时间。 */
  async recordSyncSuccess(
    localGameId: string,
    serverConfigId: string,
    cloudGameId: string,
    revision: number,
    syncedAt: number,
  ): Promise<void> {
    await this.enqueueUpdate((servers, secrets) => {
      if (!servers.servers.some((item) => item.id === serverConfigId)) {
        return { servers, secrets }
      }
      const others = servers.bindings.filter(
        (item) => !(item.localGameId === localGameId && item.serverConfigId === serverConfigId),
      )
      const nextBinding: CloudGameBinding = {
        localGameId,
        serverConfigId,
        cloudGameId,
        lastSyncedRevision: revision,
        lastSyncedAt: syncedAt,
      }
      return {
        servers: {
          schemaVersion: CLOUD_SERVERS_SCHEMA_VERSION,
          servers: servers.servers,
          bindings: [...others, nextBinding],
        },
        secrets,
      }
    })
  }

  private enqueueUpdate(
    work: (
      servers: CloudServersConfig,
      secrets: CloudSecretsConfig,
    ) => { readonly servers: CloudServersConfig; readonly secrets: CloudSecretsConfig },
  ): Promise<void> {
    const next = this.saving.then(async () => {
      const target = work(this.serversConfig, this.secretsConfig)
      const isServersChanged = JSON.stringify(target.servers) !== JSON.stringify(this.serversConfig)
      const isSecretsChanged = JSON.stringify(target.secrets) !== JSON.stringify(this.secretsConfig)
      if (!isServersChanged && !isSecretsChanged) {
        return
      }
      if (!isCloudServersConfig(target.servers) || !isCloudSecretsConfig(target.secrets)) {
        throw new HttpOperationError('invalid-request', 'The cloud configuration is invalid.')
      }
      if (isSecretsChanged) {
        await saveCloudSecretsConfig(this.secretsFile, target.secrets)
        this.secretsConfig = target.secrets
      }
      if (isServersChanged) {
        await saveCloudServersConfig(this.serversFile, target.servers)
        this.serversConfig = target.servers
      }
    })
    this.saving = next.catch(() => {
      /* 保存失败时保留队列继续可用，错误由持有 next 的调用方处理。 */
    })
    return next
  }
}
