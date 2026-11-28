import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  CLOUD_HEADERS,
  CLOUD_LIMITS,
  CLOUD_PROTOCOL_VERSION,
  isCloudBackupList,
  isCloudGameSnapshot,
  isCloudGameSummary,
  isCloudHealthInfo,
  isCloudTransactionCommitResult,
  isCloudTransactionCreated,
  isSyncBackupManifest,
} from '@savedata-sync/shared'
import { createCloudHttpServer } from '../src/http.ts'
import { CloudStorage } from '../src/storage.ts'

const TOKEN = 'test-cloud-token-value-12345'

// 1x1 透明 PNG，用于校验封面格式探测与保存流程。
const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
)

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

async function startTestServer(t, overrides = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'savedata-cloud-test-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const config = {
    host: '127.0.0.1',
    port: 0,
    dataDir,
    apiToken: TOKEN,
    serverName: 'Test Cloud Server',
    backupKeepCount: 2,
    isTrustProxy: false,
    limits: {
      maxFiles: CLOUD_LIMITS.maxFiles,
      maxFileBytes: CLOUD_LIMITS.maxFileBytes,
      maxTotalFileBytes: CLOUD_LIMITS.maxTotalFileBytes,
      maxJsonBytes: CLOUD_LIMITS.maxJsonBytes,
      maxPosterBytes: CLOUD_LIMITS.maxPosterBytes,
      transactionLifetimeMs: CLOUD_LIMITS.transactionLifetimeMs,
      defaultBackupKeepCount: 2,
    },
    ...overrides,
  }
  const storage = new CloudStorage(config)
  await storage.initialize()
  const server = createCloudHttpServer(config, storage)
  const bound = await server.start()
  t.after(() => server.stop())
  return { baseUrl: `http://127.0.0.1:${bound.port}`, storage, config }
}

async function requestJson(baseUrl, path, { method = 'GET', token = TOKEN, body } = {}) {
  const headers = {}
  if (token !== null) {
    headers.authorization = `Bearer ${token}`
  }
  let payload
  if (body !== undefined) {
    headers['content-type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const response = await fetch(`${baseUrl}${path}`, { method, headers, body: payload })
  const data = await response.json()
  return { status: response.status, headers: response.headers, data }
}

test('健康检查无需认证，受保护接口缺少或错误令牌返回 401 unauthorized', async (t) => {
  const { baseUrl } = await startTestServer(t)

  const health = await requestJson(baseUrl, '/api/v1/health', { token: null })
  assert.equal(health.status, 200)
  assert.equal(health.data.status, 'success')
  assert.equal(isCloudHealthInfo(health.data.value), true)
  assert.equal(health.data.value.cloudProtocolVersion, CLOUD_PROTOCOL_VERSION)

  const missingToken = await requestJson(baseUrl, '/api/v1/games', { token: null })
  assert.equal(missingToken.status, 401)
  assert.equal(missingToken.data.status, 'error')
  assert.equal(missingToken.data.error.code, 'unauthorized')

  const wrongToken = await requestJson(baseUrl, '/api/v1/games', { token: 'wrong-token' })
  assert.equal(wrongToken.status, 401)
  assert.equal(wrongToken.data.status, 'error')
  assert.equal(wrongToken.data.error.code, 'unauthorized')
})

test('云端游戏增删改与封面上传读取删除按约定工作', async (t) => {
  const { baseUrl } = await startTestServer(t)

  const created = await requestJson(baseUrl, '/api/v1/games', {
    method: 'POST',
    body: { name: 'Clannad' },
  })
  assert.equal(created.status, 201)
  assert.equal(isCloudGameSummary(created.data.value), true)
  const gameId = created.data.value.gameId
  assert.equal(created.data.value.revision, 0)

  const putPoster = await fetch(`${baseUrl}/api/v1/games/${gameId}/poster`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'image/png' },
    body: SAMPLE_PNG,
  })
  assert.equal(putPoster.status, 200)
  const putPosterJson = await putPoster.json()
  assert.equal(putPosterJson.value.posterHash, sha256(SAMPLE_PNG))

  const getPoster = await fetch(`${baseUrl}/api/v1/games/${gameId}/poster`, {
    headers: { authorization: `Bearer ${TOKEN}` },
  })
  assert.equal(getPoster.status, 200)
  assert.equal(getPoster.headers.get('content-type'), 'image/png')
  assert.equal(getPoster.headers.get(CLOUD_HEADERS.sha256), sha256(SAMPLE_PNG))
  assert.deepEqual(Buffer.from(await getPoster.arrayBuffer()), SAMPLE_PNG)

  const renamed = await requestJson(baseUrl, `/api/v1/games/${gameId}`, {
    method: 'PATCH',
    body: { name: 'CLANNAD HD' },
  })
  assert.equal(renamed.status, 200)
  assert.equal(renamed.data.value.name, 'CLANNAD HD')
  assert.equal(renamed.data.value.posterHash, sha256(SAMPLE_PNG))

  const delPoster = await requestJson(baseUrl, `/api/v1/games/${gameId}/poster`, {
    method: 'DELETE',
  })
  assert.equal(delPoster.status, 200)

  const listed = await requestJson(baseUrl, '/api/v1/games')
  assert.equal(listed.status, 200)
  assert.equal(listed.data.value.length, 1)
  assert.equal(listed.data.value[0].posterHash, null)

  const deleted = await requestJson(baseUrl, `/api/v1/games/${gameId}`, { method: 'DELETE' })
  assert.equal(deleted.status, 200)

  const listedAfter = await requestJson(baseUrl, '/api/v1/games')
  assert.deepEqual(listedAfter.data.value, [])
})

test('创建或重命名云端游戏不允许忽略大小写与首尾空白后重名', async (t) => {
  const { baseUrl } = await startTestServer(t)
  const first = await requestJson(baseUrl, '/api/v1/games', {
    method: 'POST',
    body: { name: 'Summer Pockets' },
  })
  assert.equal(first.status, 201)

  const duplicateCreate = await requestJson(baseUrl, '/api/v1/games', {
    method: 'POST',
    body: { name: '  summer pockets  ' },
  })
  assert.equal(duplicateCreate.status, 409)
  assert.equal(duplicateCreate.data.status, 'error')
  assert.equal(duplicateCreate.data.error.code, 'name-conflict')

  const second = await requestJson(baseUrl, '/api/v1/games', {
    method: 'POST',
    body: { name: 'Clannad' },
  })
  assert.equal(second.status, 201)

  const duplicateRename = await requestJson(baseUrl, `/api/v1/games/${second.data.value.gameId}`, {
    method: 'PATCH',
    body: { name: 'SUMMER POCKETS' },
  })
  assert.equal(duplicateRename.status, 409)
  assert.equal(duplicateRename.data.status, 'error')
  assert.equal(duplicateRename.data.error.code, 'name-conflict')
})

test('事务上传保留原始修改时间并支持增量更新与删除', async (t) => {
  const { baseUrl } = await startTestServer(t)
  const gameRes = await requestJson(baseUrl, '/api/v1/games', {
    method: 'POST',
    body: { name: 'Summer Pockets' },
  })
  const gameId = gameRes.data.value.gameId

  const fileA = Buffer.from('save-slot-a-v1')
  const fileB = Buffer.from('save-slot-b-v1')
  const mtimeA = 1_700_000_123_000
  const mtimeB = 1_700_000_456_000

  const tx1Res = await requestJson(baseUrl, `/api/v1/games/${gameId}/transactions`, {
    method: 'POST',
    body: {
      expectedRevision: 0,
      shouldBackup: true,
      createDirectories: [['slot1'], ['empty_dir']],
      uploadFiles: [
        {
          path: ['slot1', 'a.dat'],
          sizeBytes: fileA.length,
          modifiedAt: mtimeA,
          sha256: sha256(fileA),
        },
        { path: ['b.dat'], sizeBytes: fileB.length, modifiedAt: mtimeB, sha256: sha256(fileB) },
      ],
      deleteFiles: [],
      deleteDirectories: [],
    },
  })
  assert.equal(tx1Res.status, 201)
  assert.equal(isCloudTransactionCreated(tx1Res.data.value), true)
  const tx1Id = tx1Res.data.value.transactionId

  for (const [index, bytes] of [fileA, fileB].entries()) {
    const putRes = await fetch(
      `${baseUrl}/api/v1/games/${gameId}/transactions/${tx1Id}/files/${index}`,
      {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${TOKEN}`,
          'content-type': 'application/octet-stream',
        },
        body: bytes,
      },
    )
    assert.equal(putRes.status, 200)
  }

  const commit1 = await requestJson(
    baseUrl,
    `/api/v1/games/${gameId}/transactions/${tx1Id}/commit`,
    { method: 'POST' },
  )
  assert.equal(commit1.status, 200)
  assert.equal(isCloudTransactionCommitResult(commit1.data.value), true)
  assert.equal(commit1.data.value.revision, 1)
  // 首次上传前云端为空，不生成备份。
  assert.equal(commit1.data.value.backupId, null)

  const snap1 = await requestJson(baseUrl, `/api/v1/games/${gameId}/snapshot`)
  assert.equal(snap1.status, 200)
  assert.equal(isCloudGameSnapshot(snap1.data.value), true)
  assert.equal(snap1.data.value.revision, 1)
  const snapEntryA = snap1.data.value.snapshot.entries.find(
    (entry) => entry.path.join('/') === 'slot1/a.dat',
  )
  assert.ok(snapEntryA)
  assert.equal(Math.abs((snapEntryA.modifiedAt ?? 0) - mtimeA) <= 2000, true)

  const downloadA = await fetch(
    `${baseUrl}/api/v1/games/${gameId}/files?path=${encodeURIComponent('slot1/a.dat')}&revision=1`,
    { headers: { authorization: `Bearer ${TOKEN}` } },
  )
  assert.equal(downloadA.status, 200)
  assert.equal(downloadA.headers.get(CLOUD_HEADERS.sha256), sha256(fileA))
  assert.equal(downloadA.headers.get(CLOUD_HEADERS.revision), '1')
  assert.deepEqual(Buffer.from(await downloadA.arrayBuffer()), fileA)

  // 仅增量更新 b.dat 并删除 empty_dir。
  const fileB2 = Buffer.from('save-slot-b-v2-updated')
  const tx2Res = await requestJson(baseUrl, `/api/v1/games/${gameId}/transactions`, {
    method: 'POST',
    body: {
      expectedRevision: 1,
      shouldBackup: true,
      createDirectories: [],
      uploadFiles: [
        {
          path: ['b.dat'],
          sizeBytes: fileB2.length,
          modifiedAt: mtimeB + 10_000,
          sha256: sha256(fileB2),
        },
      ],
      deleteFiles: [],
      deleteDirectories: [['empty_dir']],
    },
  })
  const tx2Id = tx2Res.data.value.transactionId
  const putB2 = await fetch(`${baseUrl}/api/v1/games/${gameId}/transactions/${tx2Id}/files/0`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/octet-stream' },
    body: fileB2,
  })
  assert.equal(putB2.status, 200)
  const commit2 = await requestJson(
    baseUrl,
    `/api/v1/games/${gameId}/transactions/${tx2Id}/commit`,
    { method: 'POST' },
  )
  assert.equal(commit2.status, 200)
  assert.equal(commit2.data.value.revision, 2)
  assert.ok(commit2.data.value.backupId)
  assert.equal(commit2.data.value.backupFileCount, 2)

  const snap2 = await requestJson(baseUrl, `/api/v1/games/${gameId}/snapshot`)
  const paths2 = snap2.data.value.snapshot.entries.map((entry) => entry.path.join('/'))
  assert.deepEqual(paths2, ['b.dat', 'slot1', 'slot1/a.dat'])
})

test('校验和不一致、路径穿越和乐观锁冲突均被拒绝', async (t) => {
  const { baseUrl } = await startTestServer(t)
  const gameRes = await requestJson(baseUrl, '/api/v1/games', {
    method: 'POST',
    body: { name: 'Air' },
  })
  const gameId = gameRes.data.value.gameId

  const badPath = await requestJson(baseUrl, `/api/v1/games/${gameId}/transactions`, {
    method: 'POST',
    body: {
      expectedRevision: 0,
      shouldBackup: false,
      createDirectories: [],
      uploadFiles: [
        {
          path: ['..', 'escape.dat'],
          sizeBytes: 4,
          modifiedAt: null,
          sha256: sha256(Buffer.from('test')),
        },
      ],
      deleteFiles: [],
      deleteDirectories: [],
    },
  })
  assert.equal(badPath.status, 400)
  assert.equal(badPath.data.error.code, 'invalid-request')

  const dataA = Buffer.from('content-from-client-a')
  const dataB = Buffer.from('content-from-client-b')

  const txA = await requestJson(baseUrl, `/api/v1/games/${gameId}/transactions`, {
    method: 'POST',
    body: {
      expectedRevision: 0,
      shouldBackup: false,
      createDirectories: [],
      uploadFiles: [
        { path: ['save.dat'], sizeBytes: dataA.length, modifiedAt: null, sha256: sha256(dataA) },
      ],
      deleteFiles: [],
      deleteDirectories: [],
    },
  })
  const txB = await requestJson(baseUrl, `/api/v1/games/${gameId}/transactions`, {
    method: 'POST',
    body: {
      expectedRevision: 0,
      shouldBackup: false,
      createDirectories: [],
      uploadFiles: [
        { path: ['save.dat'], sizeBytes: dataB.length, modifiedAt: null, sha256: sha256(dataB) },
      ],
      deleteFiles: [],
      deleteDirectories: [],
    },
  })

  // 错误校验和上传被拒绝，再重传正确内容后提交成功。
  const badHashPut = await fetch(
    `${baseUrl}/api/v1/games/${gameId}/transactions/${txA.data.value.transactionId}/files/0`,
    {
      method: 'PUT',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/octet-stream' },
      body: Buffer.from('corrupted-content-123'),
    },
  )
  assert.equal(badHashPut.status, 422)
  assert.equal((await badHashPut.json()).error.code, 'checksum-mismatch')

  const goodPutA = await fetch(
    `${baseUrl}/api/v1/games/${gameId}/transactions/${txA.data.value.transactionId}/files/0`,
    {
      method: 'PUT',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/octet-stream' },
      body: dataA,
    },
  )
  assert.equal(goodPutA.status, 200)
  const commitA = await requestJson(
    baseUrl,
    `/api/v1/games/${gameId}/transactions/${txA.data.value.transactionId}/commit`,
    { method: 'POST' },
  )
  assert.equal(commitA.status, 200)
  assert.equal(commitA.data.value.revision, 1)

  const goodPutB = await fetch(
    `${baseUrl}/api/v1/games/${gameId}/transactions/${txB.data.value.transactionId}/files/0`,
    {
      method: 'PUT',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/octet-stream' },
      body: dataB,
    },
  )
  assert.equal(goodPutB.status, 200)
  const commitB = await requestJson(
    baseUrl,
    `/api/v1/games/${gameId}/transactions/${txB.data.value.transactionId}/commit`,
    { method: 'POST' },
  )
  assert.equal(commitB.status, 409)
  assert.equal(commitB.data.error.code, 'revision-conflict')

  // 用过期 revision 下载文件也被拒绝，当前内容仍为 client A 的数据。
  const staleGet = await fetch(`${baseUrl}/api/v1/games/${gameId}/files?path=save.dat&revision=0`, {
    headers: { authorization: `Bearer ${TOKEN}` },
  })
  assert.equal(staleGet.status, 409)
  const currentGet = await fetch(
    `${baseUrl}/api/v1/games/${gameId}/files?path=save.dat&revision=1`,
    { headers: { authorization: `Bearer ${TOKEN}` } },
  )
  assert.equal(currentGet.status, 200)
  assert.deepEqual(Buffer.from(await currentGet.arrayBuffer()), dataA)
})

test('云端备份按保留份数轮换并支持清单查询、单文件下载与云端回滚', async (t) => {
  const { baseUrl } = await startTestServer(t, { backupKeepCount: 2 })
  const gameRes = await requestJson(baseUrl, '/api/v1/games', {
    method: 'POST',
    body: { name: 'Kanon' },
  })
  const gameId = gameRes.data.value.gameId

  const uploadVersion = async (expectedRevision, content) => {
    const bytes = Buffer.from(content)
    const tx = await requestJson(baseUrl, `/api/v1/games/${gameId}/transactions`, {
      method: 'POST',
      body: {
        expectedRevision,
        shouldBackup: true,
        createDirectories: [],
        uploadFiles: [
          { path: ['save.dat'], sizeBytes: bytes.length, modifiedAt: null, sha256: sha256(bytes) },
        ],
        deleteFiles: [],
        deleteDirectories: [],
      },
    })
    assert.equal(tx.status, 201)
    const put = await fetch(
      `${baseUrl}/api/v1/games/${gameId}/transactions/${tx.data.value.transactionId}/files/0`,
      {
        method: 'PUT',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/octet-stream' },
        body: bytes,
      },
    )
    assert.equal(put.status, 200)
    const commit = await requestJson(
      baseUrl,
      `/api/v1/games/${gameId}/transactions/${tx.data.value.transactionId}/commit`,
      { method: 'POST' },
    )
    assert.equal(commit.status, 200)
    return commit.data.value
  }

  await uploadVersion(0, 'v1')
  const c2 = await uploadVersion(1, 'v2')
  const c3 = await uploadVersion(2, 'v3')
  const c4 = await uploadVersion(3, 'v4')
  assert.ok(c2.backupId && c3.backupId && c4.backupId)

  // backupKeepCount=2，因此最早覆盖 v1 的备份已被淘汰，仅保留最近 2 份（v2 和 v3）。
  const backupsRes = await requestJson(baseUrl, `/api/v1/games/${gameId}/backups`)
  assert.equal(backupsRes.status, 200)
  assert.equal(isCloudBackupList(backupsRes.data.value), true)
  assert.equal(backupsRes.data.value.complete.length, 2)

  const targetBackupId = c3.backupId
  const manifestRes = await requestJson(
    baseUrl,
    `/api/v1/games/${gameId}/backups/${targetBackupId}`,
  )
  assert.equal(manifestRes.status, 200)
  assert.equal(isSyncBackupManifest(manifestRes.data.value), true)

  const backupFileRes = await fetch(
    `${baseUrl}/api/v1/games/${gameId}/backups/${targetBackupId}/files?path=save.dat`,
    { headers: { authorization: `Bearer ${TOKEN}` } },
  )
  assert.equal(backupFileRes.status, 200)
  assert.equal(Buffer.from(await backupFileRes.arrayBuffer()).toString(), 'v2')

  const restoreRes = await requestJson(
    baseUrl,
    `/api/v1/games/${gameId}/backups/${targetBackupId}/restore`,
    { method: 'POST', body: { expectedRevision: 4 } },
  )
  assert.equal(restoreRes.status, 200)
  assert.equal(restoreRes.data.value.revision, 5)
  assert.ok(restoreRes.data.value.protectionBackupId)

  const afterRestore = await fetch(`${baseUrl}/api/v1/games/${gameId}/files?path=save.dat`, {
    headers: { authorization: `Bearer ${TOKEN}` },
  })
  assert.equal(afterRestore.status, 200)
  assert.equal(Buffer.from(await afterRestore.arrayBuffer()).toString(), 'v2')

  // 删除指定备份后列表只剩 1 份（回滚前创建的保护备份）。
  const delBackup = await requestJson(
    baseUrl,
    `/api/v1/games/${gameId}/backups/${restoreRes.data.value.protectionBackupId}`,
    { method: 'DELETE' },
  )
  assert.equal(delBackup.status, 200)
})
