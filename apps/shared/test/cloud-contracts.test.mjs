import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CLOUD_LIMITS,
  CLOUD_PROTOCOL_VERSION,
  CLOUD_SECRETS_SCHEMA_VERSION,
  CLOUD_SERVERS_SCHEMA_VERSION,
  HTTP_ERROR_STATUS,
  OFFICIAL_CLOUD_SERVER_NAME,
  OFFICIAL_CLOUD_SERVER_URL,
  OperationFailure,
  SYNC_SCHEMA_VERSION,
  decodeCloudRelativePath,
  emptyCloudSecretsConfig,
  emptyCloudServersConfig,
  encodeCloudRelativePath,
  isCloudAccountProfile,
  isCloudAuthSessionResult,
  isCloudCreateTransactionRequest,
  isCloudHealthInfo,
  isCloudRegisterRequest,
  isCloudRelativePath,
  isCloudSecretsConfig,
  isCloudServersConfig,
  isInsecureCloudUrl,
  isLocalOrPrivateCloudUrl,
  isOfficialCloudServerUrl,
  isOperationError,
  normalizeCloudBaseUrl,
} from '../src/index.ts'

test('云同步错误码纳入 HTTP_ERROR_STATUS 与 OperationError 守卫', () => {
  assert.equal(HTTP_ERROR_STATUS.unauthorized, 401)
  assert.equal(HTTP_ERROR_STATUS['revision-conflict'], 409)
  assert.equal(
    isOperationError({ code: 'unauthorized', message: 'Invalid token.', canRetry: false }),
    true,
  )
  assert.equal(
    isOperationError({
      code: 'revision-conflict',
      message: 'Cloud revision changed.',
      canRetry: true,
    }),
    true,
  )
})

test('normalizeCloudBaseUrl 规范化合法地址并拒绝不安全或畸形地址', () => {
  assert.equal(normalizeCloudBaseUrl('https://save.example.com/'), 'https://save.example.com')
  assert.equal(
    normalizeCloudBaseUrl('  https://save.example.com:8443/sync/  '),
    'https://save.example.com:8443/sync',
  )
  assert.equal(normalizeCloudBaseUrl('http://192.168.1.20:8787/'), 'http://192.168.1.20:8787')

  for (const badUrl of [
    '',
    'ftp://save.example.com',
    'https://user:pass@save.example.com',
    'https://save.example.com?token=1',
    'https://save.example.com#section',
    'not-a-url',
  ]) {
    assert.throws(
      () => normalizeCloudBaseUrl(badUrl),
      (error) => error instanceof OperationFailure && error.code === 'invalid-request',
    )
  }
})

test('isInsecureCloudUrl 区分 HTTPS、本机内网 HTTP 与公网明文 HTTP', () => {
  assert.equal(isLocalOrPrivateCloudUrl('https://save.example.com'), true)
  assert.equal(isInsecureCloudUrl('https://save.example.com'), false)
  assert.equal(isInsecureCloudUrl('http://localhost:8787'), false)
  assert.equal(isInsecureCloudUrl('http://127.0.0.1:8787'), false)
  assert.equal(isInsecureCloudUrl('http://[::1]:8787'), false)
  assert.equal(isInsecureCloudUrl('http://192.168.1.10:8787'), false)
  assert.equal(isInsecureCloudUrl('http://10.0.0.5:8787'), false)
  assert.equal(isInsecureCloudUrl('http://172.16.5.2:8787'), false)
  assert.equal(isInsecureCloudUrl('http://save.example.com:8787'), true)
})

test('云端相对路径校验和编解码拒绝非法路径段与 .nomedia', () => {
  assert.equal(isCloudRelativePath(['slot1', 'save01.dat']), true)
  assert.equal(encodeCloudRelativePath(['slot1', 'save01.dat']), 'slot1/save01.dat')
  assert.deepEqual(decodeCloudRelativePath('slot1/save01.dat'), ['slot1', 'save01.dat'])

  for (const invalidPath of [
    ['..', 'save.dat'],
    ['slot1', 'CON'],
    ['slot1', 'bad.'],
    ['slot1', '.nomedia'],
    [],
  ]) {
    assert.equal(isCloudRelativePath(invalidPath), false)
  }
  assert.equal(decodeCloudRelativePath(''), null)
  assert.equal(decodeCloudRelativePath('slot1\\save.dat'), null)
  assert.equal(decodeCloudRelativePath('slot1//save.dat'), null)
  assert.equal(decodeCloudRelativePath('slot1/.nomedia'), null)
})

test('isCloudHealthInfo 与 isCloudCreateTransactionRequest 严格校验协议字段与上限', () => {
  const health = {
    cloudProtocolVersion: CLOUD_PROTOCOL_VERSION,
    serverId: 'cloud-srv-1',
    serverName: 'Home NAS',
    backupKeepCount: CLOUD_LIMITS.defaultBackupKeepCount,
    limits: {
      maxFiles: CLOUD_LIMITS.maxFiles,
      maxFileBytes: CLOUD_LIMITS.maxFileBytes,
      maxTotalFileBytes: CLOUD_LIMITS.maxTotalFileBytes,
      maxJsonBytes: CLOUD_LIMITS.maxJsonBytes,
      maxPosterBytes: CLOUD_LIMITS.maxPosterBytes,
      transactionLifetimeMs: CLOUD_LIMITS.transactionLifetimeMs,
      defaultBackupKeepCount: CLOUD_LIMITS.defaultBackupKeepCount,
    },
  }
  assert.equal(isCloudHealthInfo(health), true)
  assert.equal(
    isCloudHealthInfo({ ...health, cloudProtocolVersion: CLOUD_PROTOCOL_VERSION + 1 }),
    false,
  )

  const sha = 'a'.repeat(64)
  const tx = {
    expectedRevision: 3,
    shouldBackup: true,
    createDirectories: [['slot1']],
    uploadFiles: [
      { path: ['slot1', 'save.dat'], sizeBytes: 128, modifiedAt: 1_700_000_000_000, sha256: sha },
    ],
    deleteFiles: [['old.dat']],
    deleteDirectories: [['empty_dir']],
  }
  assert.equal(isCloudCreateTransactionRequest(tx), true)
  assert.equal(
    isCloudCreateTransactionRequest({
      ...tx,
      deleteFiles: [['slot1', 'SAVE.DAT']],
    }),
    false,
  )
  assert.equal(
    isCloudCreateTransactionRequest({
      ...tx,
      uploadFiles: [
        { path: ['a.bin'], sizeBytes: CLOUD_LIMITS.maxFileBytes, modifiedAt: null, sha256: sha },
        { path: ['b.bin'], sizeBytes: CLOUD_LIMITS.maxFileBytes, modifiedAt: null, sha256: sha },
        { path: ['c.bin'], sizeBytes: CLOUD_LIMITS.maxFileBytes, modifiedAt: null, sha256: sha },
        { path: ['d.bin'], sizeBytes: CLOUD_LIMITS.maxFileBytes, modifiedAt: null, sha256: sha },
        { path: ['e.bin'], sizeBytes: 1, modifiedAt: null, sha256: sha },
      ],
    }),
    false,
  )
  assert.equal(SYNC_SCHEMA_VERSION, 1)
})

test('云配置与凭据守卫拒绝悬空引用、重复 ID 与空白令牌', () => {
  const emptyServers = emptyCloudServersConfig()
  const emptySecrets = emptyCloudSecretsConfig()
  assert.equal(isCloudServersConfig(emptyServers), true)
  assert.equal(isCloudSecretsConfig(emptySecrets), true)

  const validConfig = {
    schemaVersion: CLOUD_SERVERS_SCHEMA_VERSION,
    servers: [
      {
        id: 'srv-1',
        name: 'My VPS',
        baseUrl: 'https://save.example.com',
        serverId: 'cloud-1',
        createdAt: 1_700_000_000_000,
      },
    ],
    bindings: [
      {
        localGameId: 'game-1',
        serverConfigId: 'srv-1',
        cloudGameId: 'cloud-game-1',
        lastSyncedRevision: 2,
        lastSyncedAt: 1_700_000_001_000,
      },
    ],
  }
  assert.equal(isCloudServersConfig(validConfig), true)
  assert.equal(
    isCloudServersConfig({
      ...validConfig,
      bindings: [{ ...validConfig.bindings[0], serverConfigId: 'missing-srv' }],
    }),
    false,
  )
  assert.equal(
    isCloudServersConfig({
      ...validConfig,
      servers: [...validConfig.servers, { ...validConfig.servers[0], name: 'Dup' }],
    }),
    false,
  )

  assert.equal(
    isCloudSecretsConfig({
      schemaVersion: CLOUD_SECRETS_SCHEMA_VERSION,
      tokens: { 'srv-1': 'secret-token-value' },
    }),
    true,
  )
  assert.equal(
    isCloudSecretsConfig({
      schemaVersion: CLOUD_SECRETS_SCHEMA_VERSION,
      tokens: { 'srv-1': '   ' },
    }),
    false,
  )
})

test('官方服务器契约、账号请求与下载流量守卫校验正确', () => {
  assert.equal(OFFICIAL_CLOUD_SERVER_NAME, '官方服务器')
  assert.equal(isOfficialCloudServerUrl(OFFICIAL_CLOUD_SERVER_URL), true)
  assert.equal(isOfficialCloudServerUrl(`${OFFICIAL_CLOUD_SERVER_URL}/`), true)
  assert.equal(isOfficialCloudServerUrl('https://other.example.com:8443'), false)

  const accountHealth = {
    cloudProtocolVersion: CLOUD_PROTOCOL_VERSION,
    serverId: 'official-srv',
    serverName: OFFICIAL_CLOUD_SERVER_NAME,
    backupKeepCount: CLOUD_LIMITS.defaultBackupKeepCount,
    authMode: 'account',
    isEmailVerificationRequired: true,
    limits: {
      maxFiles: CLOUD_LIMITS.maxFiles,
      maxFileBytes: CLOUD_LIMITS.maxFileBytes,
      maxTotalFileBytes: CLOUD_LIMITS.maxTotalFileBytes,
      maxJsonBytes: CLOUD_LIMITS.maxJsonBytes,
      maxPosterBytes: CLOUD_LIMITS.maxPosterBytes,
      transactionLifetimeMs: CLOUD_LIMITS.transactionLifetimeMs,
      defaultBackupKeepCount: CLOUD_LIMITS.defaultBackupKeepCount,
    },
  }
  assert.equal(isCloudHealthInfo(accountHealth), true)

  const profile = {
    account: {
      userId: 'user-1',
      email: 'player@example.com',
      createdAt: 1_700_000_000_000,
    },
    usage: {
      monthKey: '2026-11',
      monthlyDownloadedBytes: 4096,
      totalDownloadedBytes: 8192,
      monthlyQuotaBytes: null,
    },
  }
  assert.equal(isCloudAccountProfile(profile), true)
  assert.equal(
    isCloudAuthSessionResult({
      ...profile,
      token: 'session-token-1234',
      expiresAt: 1_702_592_000_000,
    }),
    true,
  )
  assert.equal(
    isCloudRegisterRequest({
      email: 'player@example.com',
      password: 'password123',
      verificationCode: '123456',
    }),
    true,
  )
  assert.equal(
    isCloudRegisterRequest({
      email: 'bad-email',
      password: '123',
      verificationCode: 'abc',
    }),
    false,
  )

  const officialConfig = {
    schemaVersion: CLOUD_SERVERS_SCHEMA_VERSION,
    servers: [
      {
        id: 'official-cloud-server',
        name: OFFICIAL_CLOUD_SERVER_NAME,
        baseUrl: OFFICIAL_CLOUD_SERVER_URL,
        serverId: 'official-srv',
        createdAt: 1_700_000_000_000,
        isOfficial: true,
        authMode: 'account',
        accountEmail: 'player@example.com',
      },
    ],
    bindings: [],
  }
  assert.equal(isCloudServersConfig(officialConfig), true)
})
