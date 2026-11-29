import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import {
  CLOUD_HEADERS,
  CLOUD_LIMITS,
  CLOUD_PROTOCOL_VERSION,
  isCloudBackupList,
  isCloudConverterCatalog,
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

async function requestJson(baseUrl, path, { method = 'GET', token = TOKEN, body, platform } = {}) {
  const headers = {}
  if (token !== null) {
    headers.authorization = `Bearer ${token}`
  }
  if (platform) {
    headers[CLOUD_HEADERS.platform] = platform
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

const execFileAsync = promisify(execFile)

async function writeSyntheticConverterTool(rootDir, toolName, scriptBody) {
  const toolDir = join(rootDir, toolName)
  await mkdir(join(toolDir, 'savebridge'), { recursive: true })
  await writeFile(join(toolDir, 'savebridge', '__init__.py'), "__version__ = '0.3.0'\n", 'utf8')
  await writeFile(join(toolDir, 'app.py'), scriptBody, 'utf8')
}

const SYNTHETIC_CONVERTER_SCRIPT = `
import argparse, json, sys
from pathlib import Path

p = argparse.ArgumentParser()
sub = p.add_subparsers(dest='cmd', required=True)
for name in ('to-switch', 'to-pc'):
    sp = sub.add_parser(name)
    sp.add_argument('--source', required=True)
    sp.add_argument('--output', required=True)
    if name == 'to-switch':
        sp.add_argument('--base')
    else:
        sp.add_argument('--template')
a = p.parse_args()
out = Path(a.output)
out.mkdir(parents=True, exist_ok=True)
src = Path(a.source)

if a.cmd == 'to-switch':
    sud_files = sorted(src.glob('*.sud'))
    first = sud_files[0].read_text('utf-8') if sud_files else ''
    if 'FAIL_CONV' in first:
        print('Simulated failure', file=sys.stderr)
        sys.exit(1)
    base_tag = Path(a.base).read_text('utf-8') if a.base else 'none'
    (out / 'savedata000').write_text(f'SW:{first}:BASE={base_tag}', 'utf-8')
    is_partial = 'PARTIAL_CONV' in first
    report = {'converted_records': 1, 'failed': [{'source_slot': 2, 'reason': 'slot 2 unsupported'}] if is_partial else []}
    (out / 'conversion_report.json').write_text(json.dumps(report), 'utf-8')
    sys.exit(2 if is_partial else 0)
else:
    raw = src.read_text('utf-8')
    if 'FAIL_PC' in raw:
        print('Simulated reverse failure', file=sys.stderr)
        sys.exit(1)
    tpl_tag = 'yes' if a.template else 'no'
    (out / 'Witch000.sud').write_text(f'PC:{raw}:TPL={tpl_tag}', 'utf-8')
    (out / 'conversion_report.json').write_text(json.dumps({'converted_records': 1, 'failed': []}), 'utf-8')
    sys.exit(0)
`

test('转换工具自动发现、Git 在线更新与双向共存转换按平台路由', async (t) => {
  const workRoot = await mkdtemp(join(tmpdir(), 'savedata-conv-test-'))
  t.after(() => rm(workRoot, { recursive: true, force: true }))
  const upstreamRepo = join(workRoot, 'upstream')
  const convertersDir = join(workRoot, 'converters')

  await writeSyntheticConverterTool(upstreamRepo, 'GameA', SYNTHETIC_CONVERTER_SCRIPT)
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: upstreamRepo })
  await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: upstreamRepo })
  await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: upstreamRepo })
  await execFileAsync('git', ['add', '.'], { cwd: upstreamRepo })
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: upstreamRepo })

  const { baseUrl } = await startTestServer(t, {
    convertersDir,
    convertersRepoUrl: pathToFileURL(upstreamRepo).href,
  })

  // 1. 初始目录为空，调用 update 从本地 git 仓库拉取第一个工具并自动发现。
  const emptyCatalog = await requestJson(baseUrl, '/api/v1/converters')
  assert.equal(emptyCatalog.status, 200)
  assert.equal(isCloudConverterCatalog(emptyCatalog.data.value), true)
  assert.equal(emptyCatalog.data.value.converters.length, 0)
  assert.equal(emptyCatalog.data.value.canUpdate, true)

  const updated1 = await requestJson(baseUrl, '/api/v1/converters/update', { method: 'POST' })
  assert.equal(updated1.status, 200)
  assert.deepEqual(
    updated1.data.value.converters.map((item) => item.id),
    ['GameA'],
  )
  assert.equal(updated1.data.value.converters[0].version, '0.3.0')

  // 2. 上游新增第二个工具文件夹后，调用更新接口无需改服务端即可自动发现。
  await writeSyntheticConverterTool(upstreamRepo, 'GameB', SYNTHETIC_CONVERTER_SCRIPT)
  await execFileAsync('git', ['add', '.'], { cwd: upstreamRepo })
  await execFileAsync('git', ['commit', '-m', 'add GameB'], { cwd: upstreamRepo })
  const updated2 = await requestJson(baseUrl, '/api/v1/converters/update', { method: 'POST' })
  assert.equal(updated2.status, 200)
  assert.deepEqual(
    updated2.data.value.converters.map((item) => item.id),
    ['GameA', 'GameB'],
  )

  // 3. 创建游戏并启用 GameA 转换工具。
  const gameRes = await requestJson(baseUrl, '/api/v1/games', {
    method: 'POST',
    body: { name: 'GameA' },
  })
  const gameId = gameRes.data.value.gameId
  const enableRes = await requestJson(baseUrl, `/api/v1/games/${gameId}`, {
    method: 'PATCH',
    body: { converterId: 'GameA' },
  })
  assert.equal(enableRes.status, 200)
  assert.equal(enableRes.data.value.converterId, 'GameA')

  const uploadPlatformFiles = async (platform, expectedRevision, files) => {
    const specs = files.map((file) => ({
      path: file.path,
      sizeBytes: file.bytes.length,
      modifiedAt: 1_700_000_000_000,
      sha256: sha256(file.bytes),
    }))
    const tx = await requestJson(baseUrl, `/api/v1/games/${gameId}/transactions`, {
      method: 'POST',
      platform,
      body: {
        expectedRevision,
        shouldBackup: false,
        createDirectories: [],
        uploadFiles: specs,
        deleteFiles: [],
        deleteDirectories: [],
      },
    })
    assert.equal(tx.status, 201)
    for (let i = 0; i < files.length; i++) {
      const put = await fetch(
        `${baseUrl}/api/v1/games/${gameId}/transactions/${tx.data.value.transactionId}/files/${i}`,
        {
          method: 'PUT',
          headers: {
            authorization: `Bearer ${TOKEN}`,
            [CLOUD_HEADERS.platform]: platform,
            'content-type': 'application/octet-stream',
          },
          body: files[i].bytes,
        },
      )
      assert.equal(put.status, 200)
    }
    const commit = await requestJson(
      baseUrl,
      `/api/v1/games/${gameId}/transactions/${tx.data.value.transactionId}/commit`,
      { method: 'POST', platform },
    )
    assert.equal(commit.status, 200)
    assert.equal(isCloudTransactionCommitResult(commit.data.value), true)
    return commit.data.value
  }

  // 4. Windows 上传系统档与 .sud：自动转换 Switch 版并剥离 conversion_report.json。
  const commitWin = await uploadPlatformFiles('windows', 0, [
    { path: ['SystemData.dat'], bytes: Buffer.from('SYS_KEEP') },
    { path: ['Witch000.sud'], bytes: Buffer.from('WIN_SLOT_1') },
  ])
  assert.equal(commitWin.revision, 1)
  assert.equal(commitWin.conversion?.status, 'succeeded')
  assert.equal(commitWin.conversion?.targetPlatform, 'switch')

  const swSnap = await requestJson(baseUrl, `/api/v1/games/${gameId}/snapshot`, {
    platform: 'switch',
  })
  assert.equal(swSnap.status, 200)
  assert.deepEqual(
    swSnap.data.value.snapshot.entries.map((item) => item.path.join('/')),
    ['savedata000'],
  )

  const dlSwitch = await fetch(`${baseUrl}/api/v1/games/${gameId}/files?path=savedata000`, {
    headers: { authorization: `Bearer ${TOKEN}`, [CLOUD_HEADERS.platform]: 'switch' },
  })
  assert.equal(dlSwitch.status, 200)
  assert.equal(Buffer.from(await dlSwitch.arrayBuffer()).toString(), 'SW:WIN_SLOT_1:BASE=none')

  // 5. Switch 端上传新版 savedata000：自动转换 Windows 版，传 --template 且保留 SystemData.dat。
  const commitSw = await uploadPlatformFiles('switch', 1, [
    { path: ['savedata000'], bytes: Buffer.from('SW_UPDATED') },
  ])
  assert.equal(commitSw.revision, 2)
  assert.equal(commitSw.conversion?.status, 'succeeded')
  assert.equal(commitSw.conversion?.targetPlatform, 'windows')

  const winSnap = await requestJson(baseUrl, `/api/v1/games/${gameId}/snapshot`, {
    platform: 'windows',
  })
  assert.deepEqual(
    winSnap.data.value.snapshot.entries.map((item) => item.path.join('/')),
    ['SystemData.dat', 'Witch000.sud'],
  )
  const dlWinSud = await fetch(`${baseUrl}/api/v1/games/${gameId}/files?path=Witch000.sud`, {
    headers: { authorization: `Bearer ${TOKEN}`, [CLOUD_HEADERS.platform]: 'windows' },
  })
  assert.equal(Buffer.from(await dlWinSud.arrayBuffer()).toString(), 'PC:SW_UPDATED:TPL=yes')

  // 6. 退出码 2（partial）与退出码 1（failed）时源平台存档不丢失，failed 不覆盖另一平台。
  const commitPartial = await uploadPlatformFiles('windows', 2, [
    { path: ['Witch000.sud'], bytes: Buffer.from('PARTIAL_CONV') },
  ])
  assert.equal(commitPartial.revision, 3)
  assert.equal(commitPartial.conversion?.status, 'partial')
  assert.equal(commitPartial.conversion?.failedRecords, 1)

  const dlSwitchPartial = await fetch(`${baseUrl}/api/v1/games/${gameId}/files?path=savedata000`, {
    headers: { authorization: `Bearer ${TOKEN}`, [CLOUD_HEADERS.platform]: 'switch' },
  })
  assert.equal(
    Buffer.from(await dlSwitchPartial.arrayBuffer()).toString(),
    'SW:PARTIAL_CONV:BASE=SW_UPDATED',
  )

  const commitFailed = await uploadPlatformFiles('windows', 3, [
    { path: ['Witch000.sud'], bytes: Buffer.from('FAIL_CONV') },
  ])
  assert.equal(commitFailed.revision, 4)
  assert.equal(commitFailed.conversion?.status, 'failed')
  // Windows 源档已更新，Switch 旧转换版仍保持不变。
  const dlWinFailed = await fetch(`${baseUrl}/api/v1/games/${gameId}/files?path=Witch000.sud`, {
    headers: { authorization: `Bearer ${TOKEN}` },
  })
  assert.equal(Buffer.from(await dlWinFailed.arrayBuffer()).toString(), 'FAIL_CONV')
  const dlSwitchPreserved = await fetch(
    `${baseUrl}/api/v1/games/${gameId}/files?path=savedata000`,
    { headers: { authorization: `Bearer ${TOKEN}`, [CLOUD_HEADERS.platform]: 'switch' } },
  )
  assert.equal(
    Buffer.from(await dlSwitchPreserved.arrayBuffer()).toString(),
    'SW:PARTIAL_CONV:BASE=SW_UPDATED',
  )
})
