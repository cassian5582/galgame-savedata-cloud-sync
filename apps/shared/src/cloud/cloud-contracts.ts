import { BATCH_LIMITS } from '../protocol/batch-limits.ts'
import type { MigrationChain } from '../storage/migration.ts'
import type {
  SyncBackupReason,
  SyncIncompleteBackup,
  SyncSnapshot,
} from '../sync/sync-contracts.ts'
import { DEFAULT_BACKUP_KEEP_COUNT } from '../sync/backup-retention.ts'

/** 云同步 REST 协议版本。 */
export const CLOUD_PROTOCOL_VERSION = 1

/** 桌面端云服务器配置与关联文件的格式版本。 */
export const CLOUD_SERVERS_SCHEMA_VERSION = 1

/** 桌面端云服务器访问令牌文件的格式版本。 */
export const CLOUD_SECRETS_SCHEMA_VERSION = 1

/** 云服务端实例元数据文件的格式版本。 */
export const CLOUD_SERVER_META_SCHEMA_VERSION = 1

/** 云服务端游戏元数据文件的格式版本。 */
export const CLOUD_GAME_META_SCHEMA_VERSION = 1

/** 单用户模式下的默认用户目录标识。 */
export const CLOUD_DEFAULT_USER_ID = 'default'

/** 桌面端云服务器配置与关联文件的迁移链。 */
export const CLOUD_SERVERS_MIGRATIONS: MigrationChain = {
  baseVersion: 1,
  currentVersion: CLOUD_SERVERS_SCHEMA_VERSION,
  steps: {},
}

/** 桌面端云服务器访问令牌文件的迁移链。 */
export const CLOUD_SECRETS_MIGRATIONS: MigrationChain = {
  baseVersion: 1,
  currentVersion: CLOUD_SECRETS_SCHEMA_VERSION,
  steps: {},
}

/** 云同步与服务端默认资源上限。 */
export const CLOUD_LIMITS = Object.freeze({
  maxServers: 32,
  maxGames: 256,
  maxNameLength: 128,
  maxUrlLength: 512,
  maxTokenLength: 512,
  maxPosterBytes: 4 * 1024 * 1024,
  transactionLifetimeMs: 30 * 60 * 1000,
  defaultBackupKeepCount: DEFAULT_BACKUP_KEEP_COUNT,
  maxFiles: BATCH_LIMITS.maxFiles,
  maxFileBytes: BATCH_LIMITS.maxFileBytes,
  maxTotalFileBytes: BATCH_LIMITS.maxTotalFileBytes,
  maxJsonBytes: BATCH_LIMITS.maxJsonBytes,
} as const)

/** 云同步接口使用的 HTTP 头名称。 */
export const CLOUD_HEADERS = {
  authorization: 'authorization',
  platform: 'x-cloud-platform',
  sha256: 'x-cloud-sha256',
  modifiedAt: 'x-cloud-modified-at',
  revision: 'x-cloud-revision',
  protocolVersion: 'x-cloud-protocol-version',
} as const

/** 云端存档转换支持的客户端平台标识。 */
export const CLOUD_SAVE_PLATFORMS = ['windows', 'switch'] as const

/** 客户端平台类型；缺省或未知非 Switch 客户端统一按 windows 处理。 */
export type CloudSavePlatform = (typeof CLOUD_SAVE_PLATFORMS)[number]

/** 云端自动存档转换的执行结果状态。 */
export const CLOUD_CONVERSION_STATUSES = ['succeeded', 'partial', 'failed'] as const

/** 云端自动存档转换的执行结果状态。 */
export type CloudConversionStatus = (typeof CLOUD_CONVERSION_STATUSES)[number]

/** 云同步 REST 路由与模板；模板参数先校验并编码再代入。 */
export const CLOUD_ROUTES = {
  health: '/api/v1/health',
  converters: '/api/v1/converters',
  convertersUpdate: '/api/v1/converters/update',
  games: '/api/v1/games',
  game: '/api/v1/games/{gameId}',
  poster: '/api/v1/games/{gameId}/poster',
  snapshot: '/api/v1/games/{gameId}/snapshot',
  transactions: '/api/v1/games/{gameId}/transactions',
  transaction: '/api/v1/games/{gameId}/transactions/{txId}',
  transactionFile: '/api/v1/games/{gameId}/transactions/{txId}/files/{fileIndex}',
  transactionCommit: '/api/v1/games/{gameId}/transactions/{txId}/commit',
  files: '/api/v1/games/{gameId}/files',
  backups: '/api/v1/games/{gameId}/backups',
  backup: '/api/v1/games/{gameId}/backups/{backupId}',
  backupFiles: '/api/v1/games/{gameId}/backups/{backupId}/files',
  backupRestore: '/api/v1/games/{gameId}/backups/{backupId}/restore',
} as const

/** 云同步方向：本机上传到云端，或从云端下载到本机。 */
export type CloudSyncDirection = 'local-to-cloud' | 'cloud-to-local'

/** 云服务端对外声明的资源上限。 */
export interface CloudServerLimits {
  readonly maxFiles: number
  readonly maxFileBytes: number
  readonly maxTotalFileBytes: number
  readonly maxJsonBytes: number
  readonly maxPosterBytes: number
  readonly transactionLifetimeMs: number
  readonly defaultBackupKeepCount: number
}

/** 云服务端健康检查返回的信息。 */
export interface CloudHealthInfo {
  readonly cloudProtocolVersion: typeof CLOUD_PROTOCOL_VERSION
  readonly serverId: string
  readonly serverName: string
  readonly limits: CloudServerLimits
  readonly backupKeepCount: number
}

/** 服务端已发现的单个存档转换工具描述。 */
export interface CloudConverterInfo {
  /** 工具目录标识，与服务端转换器文件夹名一致。 */
  readonly id: string
  readonly name: string
  readonly version: string | null
  readonly description: string | null
}

/** 服务端可用存档转换工具目录与仓库状态。 */
export interface CloudConverterCatalog {
  readonly converters: readonly CloudConverterInfo[]
  readonly repoUrl: string | null
  readonly gitCommit: string | null
  readonly updatedAt: number | null
  readonly canUpdate: boolean
}

/** 服务端在上传提交或云端回滚后自动转换另一平台存档的结果。 */
export interface CloudConversionOutcome {
  readonly converterId: string
  readonly sourcePlatform: CloudSavePlatform
  readonly targetPlatform: CloudSavePlatform
  readonly status: CloudConversionStatus
  readonly convertedRecords: number
  readonly failedRecords: number
  readonly message: string | null
}

/** 云端游戏列表中的单个游戏摘要。 */
export interface CloudGameSummary {
  readonly gameId: string
  readonly name: string
  /** 单调递增版本号，初始为 0。 */
  readonly revision: number
  readonly updatedAt: number
  readonly fileCount: number
  readonly totalBytes: number
  /** 云端封面文件的 SHA-256；没有封面时为 null。 */
  readonly posterHash: string | null
  /** 该游戏启用的存档转换工具标识；未启用时为 null。 */
  readonly converterId?: string | null
}

/** 云端游戏当前存档目录的快照与版本。 */
export interface CloudGameSnapshot {
  readonly gameId: string
  readonly revision: number
  readonly observedAt: number
  readonly snapshot: SyncSnapshot
}

/** 上传事务中单个待传输文件的描述。 */
export interface CloudUploadFileSpec {
  readonly path: readonly string[]
  readonly sizeBytes: number
  readonly modifiedAt: number | null
  readonly sha256: string
}

/** 创建上传事务的请求体。 */
export interface CloudCreateTransactionRequest {
  readonly expectedRevision: number
  readonly shouldBackup: boolean
  readonly createDirectories: readonly (readonly string[])[]
  readonly uploadFiles: readonly CloudUploadFileSpec[]
  readonly deleteFiles: readonly (readonly string[])[]
  readonly deleteDirectories: readonly (readonly string[])[]
}

/** 创建上传事务后的服务端响应。 */
export interface CloudTransactionCreated {
  readonly transactionId: string
  readonly expectedRevision: number
  readonly expiresAt: number
  readonly requiredFileIndexes: readonly number[]
}

/** 提交上传事务后的服务端响应。 */
export interface CloudTransactionCommitResult {
  readonly revision: number
  /** 本次提交生成的云端备份 ID；未生成备份时为 null。 */
  readonly backupId: string | null
  /** 云端备份包含的文件数；未生成备份时为 null。 */
  readonly backupFileCount: number | null
  readonly updatedAt: number
  /** 启用存档转换工具时附带的跨平台转换结果；未触发转换时为 null 或省略。 */
  readonly conversion?: CloudConversionOutcome | null
}

/** 云端单轮完整备份的摘要。 */
export interface CloudBackupSummary {
  readonly backupId: string
  readonly createdAt: number
  readonly reason: SyncBackupReason
  readonly fileCount: number
  readonly totalBytes: number
}

/** 云端游戏的备份轮次列表。 */
export interface CloudBackupList {
  readonly complete: readonly CloudBackupSummary[]
  readonly incomplete: readonly SyncIncompleteBackup[]
}

/** 云端回滚到指定备份的请求体。 */
export interface CloudBackupRestoreRequest {
  readonly expectedRevision: number
}

/** 云端回滚完成后的服务端响应。 */
export interface CloudBackupRestoreResult {
  readonly revision: number
  /** 回滚前为当前云端存档创建的保护备份 ID；原目录为空时为 null。 */
  readonly protectionBackupId: string | null
  readonly updatedAt: number
  /** 启用存档转换工具时附带的跨平台转换结果；未触发转换时为 null 或省略。 */
  readonly conversion?: CloudConversionOutcome | null
}

/** 本机保存的一台云服务器配置。 */
export interface SavedCloudServer {
  readonly id: string
  readonly name: string
  readonly baseUrl: string
  /** 最近一次健康检查返回的稳定服务端 ID；未连通时为 null。 */
  readonly serverId: string | null
  readonly createdAt: number
}

/** 本机游戏与云端游戏之间的关联。 */
export interface CloudGameBinding {
  readonly localGameId: string
  readonly serverConfigId: string
  readonly cloudGameId: string
  readonly lastSyncedRevision: number | null
  readonly lastSyncedAt: number | null
}

/** 桌面端保存的云服务器配置与游戏云关联。 */
export interface CloudServersConfig {
  readonly schemaVersion: typeof CLOUD_SERVERS_SCHEMA_VERSION
  readonly servers: readonly SavedCloudServer[]
  readonly bindings: readonly CloudGameBinding[]
}

/** 桌面端独立保存的云服务器访问令牌映射。 */
export interface CloudSecretsConfig {
  readonly schemaVersion: typeof CLOUD_SECRETS_SCHEMA_VERSION
  readonly tokens: Readonly<Record<string, string>>
}

/** 暴露给界面层的云服务器视图，隐藏令牌原文。 */
export type CloudServerView = SavedCloudServer & {
  readonly hasToken: boolean
  readonly isInsecureHttp: boolean
}
