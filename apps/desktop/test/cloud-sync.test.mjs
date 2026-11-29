import assert from 'node:assert/strict'
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { SYNC_MODIFIED_TOLERANCE_MS } from '@savedata-sync/shared'
import { createCloudHttpServer } from '../../cloud-server/src/http.ts'
import { CloudStorage } from '../../cloud-server/src/storage.ts'
import { createDesktopBackupStore } from '../src/backend/backup-store.ts'
import { ChannelRouter } from '../src/backend/channel-registry.ts'
import { CloudHttpClient } from '../src/backend/cloud-http-client.ts'
import { registerCloudIpc } from '../src/backend/cloud-ipc.ts'
import { DesktopCloudStore } from '../src/backend/cloud-store.ts'
import { DesktopCloudSyncEngine } from '../src/backend/cloud-sync-engine.ts'
import { createDirectoryAdapter } from '../src/backend/directory-adapter.ts'
import { PosterStore } from '../src/backend/poster-store.ts'
import { DesktopSyncWriter } from '../src/backend/sync-writer.ts'
import { CLOUD_CHANNELS } from '../src/bridge/cloud-bridge.ts'

const API_TOKEN = 'test-cloud-sync-secret-token'

function unwrap(result) {
  assert.equal(result.status, 'success', JSON.stringify(result))
  return result.value
}

async function createDesktopNode(base, nodeName) {
  const nodeDir = join(base, nodeName)
  const dataDir = join(nodeDir, 'data')
  const cacheDir = join(nodeDir, 'cache')
  const backupDir = join(nodeDir, 'backups')
  const savesDir = join(nodeDir, 'saves')
  await mkdir(dataDir, { recursive: true })
  await mkdir(cacheDir, { recursive: true })
  await mkdir(backupDir, { recursive: true })
  await mkdir(savesDir, { recursive: true })

  const adapter = await createDirectoryAdapter(
    join(dataDir, 'directories.json'),
    join(dataDir, 'identity.json'),
  )
  adapter.excludePrivateDirectory(dataDir)
  adapter.excludePrivateDirectory(cacheDir)

  const posters = new PosterStore(join(dataDir, 'posters'))
  const root = unwrap(await adapter.registerDirectory(savesDir))
  const localGameId = crypto.randomUUID()
  const library = {
    snapshot: () => ({
      config: {
        schemaVersion: 3,
        games: [
          {
            id: localGameId,
            name: 'Cloud Sync Game',
            rootId: root.rootId,
            links: [],
          },
        ],
        devices: [],
      },
    }),
  }

  const backups = await createDesktopBackupStore(
    adapter,
    backupDir,
    dataDir,
    () => 'Cloud Sync Game',
  )
  const writer = new DesktopSyncWriter(adapter, backups, {
    authorize: () => undefined,
  })
  const cloudStore = new DesktopCloudStore(
    join(dataDir, 'cloud-servers.json'),
    join(dataDir, 'cloud-secrets.json'),
  )
  await cloudStore.load()

  const client = new CloudHttpClient()
  const engine = new DesktopCloudSyncEngine({
    store: cloudStore,
    client,
    library,
    adapter,
    writer,
    posters,
    cacheDirectory: cacheDir,
  })
  const router = new ChannelRouter()
  registerCloudIpc(router, cloudStore, engine)

  return {
    dataDir,
    savesDir,
    localGameId,
    backups,
    cloudStore,
    engine,
    router,
    async stop() {
      await engine.stop()
      await writer.stop()
      await backups.stop()
    },
  }
}

async function setupCloudEnv(t, options = {}) {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'savedata-cloud-sync-test-'))
  const serverDataDir = join(base, 'cloud-data')
  await mkdir(serverDataDir, { recursive: true })

  const config = {
    host: '127.0.0.1',
    port: 0,
    dataDir: serverDataDir,
    apiToken: API_TOKEN,
    serverName: 'Test Cloud Server',
    backupKeepCount: options.backupKeepCount ?? 5,
    convertersDir: options.convertersDir ?? null,
    isTrustProxy: false,
    limits: {
      maxFiles: 1024,
      maxFileBytes: 256 * 1024 * 1024,
      maxTotalFileBytes: 1024 * 1024 * 1024,
      maxJsonBytes: 8 * 1024 * 1024,
      maxPosterBytes: 4 * 1024 * 1024,
      transactionLifetimeMs: 30 * 60 * 1000,
      defaultBackupKeepCount: options.backupKeepCount ?? 5,
    },
  }
  const storage = new CloudStorage(config)
  await storage.initialize()
  const server = createCloudHttpServer(config, storage)
  const bound = await server.start()
  const baseUrl = `http://127.0.0.1:${bound.port}`

  const stops = []
  t.after(async () => {
    for (const fn of stops.reverse()) {
      await fn()
    }
    await server.stop()
    await rm(base, { recursive: true, force: true })
  })

  const createNode = async (name) => {
    const node = await createDesktopNode(base, name)
    stops.push(() => node.stop())
    return node
  }

  return { base, baseUrl, storage, createNode }
}

test('云服务器与凭据分开保存且不向界面返回令牌原文', async (t) => {
  const env = await setupCloudEnv(t)
  const nodeA = await env.createNode('node-a')

  const added = unwrap(
    await nodeA.router.invoke(CLOUD_CHANNELS.addServer, [
      { name: 'My Server', baseUrl: `${env.baseUrl}/`, token: API_TOKEN },
    ]),
  )
  assert.equal(added.name, 'My Server')
  assert.equal(added.baseUrl, env.baseUrl)
  assert.equal(added.hasToken, true)
  assert.equal(added.isInsecureHttp, false)
  assert.equal('token' in added, false)

  const snapshot = unwrap(await nodeA.router.invoke(CLOUD_CHANNELS.read, []))
  assert.equal(snapshot.servers.length, 1)
  assert.equal('token' in snapshot.servers[0], false)

  const serversRaw = await readFile(join(nodeA.dataDir, 'cloud-servers.json'), 'utf8')
  const secretsRaw = await readFile(join(nodeA.dataDir, 'cloud-secrets.json'), 'utf8')
  assert.equal(serversRaw.includes(API_TOKEN), false)
  assert.equal(secretsRaw.includes(API_TOKEN), true)
  if (process.platform !== 'win32') {
    const mode = (await lstat(join(nodeA.dataDir, 'cloud-secrets.json'))).mode & 0o777
    assert.equal(mode, 0o600)
  }

  // 编辑服务器时不传 token，原令牌保留且连通性测试仍可用。
  const renamed = unwrap(
    await nodeA.router.invoke(CLOUD_CHANNELS.updateServer, [
      { id: added.id, name: 'Renamed Server' },
    ]),
  )
  assert.equal(renamed.name, 'Renamed Server')
  assert.equal(renamed.hasToken, true)

  const tested = unwrap(
    await nodeA.router.invoke(CLOUD_CHANNELS.testServer, [{ serverConfigId: added.id }]),
  )
  assert.equal(tested.health.serverName, 'Test Cloud Server')
  assert.equal(tested.gameCount, 0)
})

test('桌面端经云服务端完成双向同步并保留修改时间与本地保护备份', async (t) => {
  const env = await setupCloudEnv(t)
  const nodeA = await env.createNode('node-a')
  const nodeB = await env.createNode('node-b')

  const serverA = unwrap(
    await nodeA.router.invoke(CLOUD_CHANNELS.addServer, [
      { name: 'Cloud A', baseUrl: env.baseUrl, token: API_TOKEN },
    ]),
  )
  const serverB = unwrap(
    await nodeB.router.invoke(CLOUD_CHANNELS.addServer, [
      { name: 'Cloud B', baseUrl: env.baseUrl, token: API_TOKEN },
    ]),
  )

  const cloudGame = unwrap(
    await nodeA.router.invoke(CLOUD_CHANNELS.createGame, [
      { serverConfigId: serverA.id, name: 'Shared Save Game' },
    ]),
  )
  unwrap(
    await nodeA.router.invoke(CLOUD_CHANNELS.bindGame, [
      { localGameId: nodeA.localGameId, serverConfigId: serverA.id, cloudGameId: cloudGame.gameId },
    ]),
  )
  unwrap(
    await nodeB.router.invoke(CLOUD_CHANNELS.bindGame, [
      { localGameId: nodeB.localGameId, serverConfigId: serverB.id, cloudGameId: cloudGame.gameId },
    ]),
  )

  // A 机准备合成存档文件并设置特定的历史修改时间。
  await mkdir(join(nodeA.savesDir, 'nested'), { recursive: true })
  const save1Path = join(nodeA.savesDir, 'save1.dat')
  const nestedPath = join(nodeA.savesDir, 'nested', 'slot.json')
  await writeFile(save1Path, Buffer.from('alpha-save-v1'))
  await writeFile(nestedPath, Buffer.from('{"slot":1}'))
  const oldTime = new Date(1700000000000)
  await utimes(save1Path, oldTime, oldTime)
  await utimes(nestedPath, oldTime, oldTime)

  // A 机预览并上传到云端。
  const previewA = unwrap(
    await nodeA.router.invoke(CLOUD_CHANNELS.prepareSync, [
      {
        localGameId: nodeA.localGameId,
        serverConfigId: serverA.id,
        cloudGameId: cloudGame.gameId,
        direction: 'local-to-cloud',
        shouldBackup: true,
        shouldDeleteExtras: false,
      },
    ]),
  )
  assert.equal(previewA.plan.transferFileCount, 2)
  const startedA = unwrap(
    await nodeA.router.invoke(CLOUD_CHANNELS.executeSync, [{ previewId: previewA.previewId }]),
  )
  const finishedA = await nodeA.engine.waitJob(startedA.jobId)
  assert.equal(finishedA.status, 'succeeded', JSON.stringify(finishedA.error))
  assert.equal(finishedA.resultRevision, 1)

  // B 机预先存在旧文件和多余文件。
  await writeFile(join(nodeB.savesDir, 'save1.dat'), Buffer.from('stale-b-save'))
  await writeFile(join(nodeB.savesDir, 'extra.dat'), Buffer.from('delete-me'))

  const previewB = unwrap(
    await nodeB.router.invoke(CLOUD_CHANNELS.prepareSync, [
      {
        localGameId: nodeB.localGameId,
        serverConfigId: serverB.id,
        cloudGameId: cloudGame.gameId,
        direction: 'cloud-to-local',
        shouldBackup: true,
        shouldDeleteExtras: true,
      },
    ]),
  )
  assert.equal(previewB.plan.transferFileCount, 2)
  const startedB = unwrap(
    await nodeB.router.invoke(CLOUD_CHANNELS.executeSync, [{ previewId: previewB.previewId }]),
  )
  const finishedB = await nodeB.engine.waitJob(startedB.jobId)
  assert.equal(finishedB.status, 'succeeded', JSON.stringify(finishedB.error))
  assert.ok(finishedB.localBackupId)

  // 核对 B 机文件内容与 modifiedAt 和 A 机一致，且多余文件已删除、写入前有本机备份。
  assert.equal(await readFile(join(nodeB.savesDir, 'save1.dat'), 'utf8'), 'alpha-save-v1')
  assert.equal(await readFile(join(nodeB.savesDir, 'nested', 'slot.json'), 'utf8'), '{"slot":1}')
  await assert.rejects(stat(join(nodeB.savesDir, 'extra.dat')), { code: 'ENOENT' })
  const bStat = await stat(join(nodeB.savesDir, 'save1.dat'))
  assert.ok(Math.abs(bStat.mtimeMs - 1700000000000) <= SYNC_MODIFIED_TOLERANCE_MS)

  const bBackups = await nodeB.backups.list(nodeB.localGameId)
  assert.equal(bBackups.backups.length, 1)
  assert.equal(bBackups.backups[0].backupId, finishedB.localBackupId)
})

test('增量上传仅传输变更文件且过期版本号会触发 revision-conflict', async (t) => {
  const env = await setupCloudEnv(t, { backupKeepCount: 3 })
  const nodeA = await env.createNode('node-a')
  const nodeB = await env.createNode('node-b')

  const serverA = unwrap(
    await nodeA.router.invoke(CLOUD_CHANNELS.addServer, [
      { name: 'Cloud A', baseUrl: env.baseUrl, token: API_TOKEN },
    ]),
  )
  const serverB = unwrap(
    await nodeB.router.invoke(CLOUD_CHANNELS.addServer, [
      { name: 'Cloud B', baseUrl: env.baseUrl, token: API_TOKEN },
    ]),
  )
  const cloudGame = unwrap(
    await nodeA.router.invoke(CLOUD_CHANNELS.createGame, [
      { serverConfigId: serverA.id, name: 'Conflict Test' },
    ]),
  )

  await writeFile(join(nodeA.savesDir, 'a.sav'), Buffer.from('v1-a'))
  await writeFile(join(nodeA.savesDir, 'b.sav'), Buffer.from('v1-b'))

  const preview1 = unwrap(
    await nodeA.router.invoke(CLOUD_CHANNELS.prepareSync, [
      {
        localGameId: nodeA.localGameId,
        serverConfigId: serverA.id,
        cloudGameId: cloudGame.gameId,
        direction: 'local-to-cloud',
      },
    ]),
  )
  const job1 = unwrap(
    await nodeA.router.invoke(CLOUD_CHANNELS.executeSync, [{ previewId: preview1.previewId }]),
  )
  assert.equal((await nodeA.engine.waitJob(job1.jobId)).status, 'succeeded')

  // B 机在版本 1 时就准备了上传预览；同时 A 机先修改 a.sav 并上传到版本 2。
  await writeFile(join(nodeB.savesDir, 'a.sav'), Buffer.from('from-b-stale'))
  const stalePreviewB = unwrap(
    await nodeB.router.invoke(CLOUD_CHANNELS.prepareSync, [
      {
        localGameId: nodeB.localGameId,
        serverConfigId: serverB.id,
        cloudGameId: cloudGame.gameId,
        direction: 'local-to-cloud',
      },
    ]),
  )
  assert.equal(stalePreviewB.cloudRevision, 1)

  const newTime = new Date(1700000010000)
  await writeFile(join(nodeA.savesDir, 'a.sav'), Buffer.from('v2-a'))
  await utimes(join(nodeA.savesDir, 'a.sav'), newTime, newTime)

  const incrementalPreview = unwrap(
    await nodeA.router.invoke(CLOUD_CHANNELS.prepareSync, [
      {
        localGameId: nodeA.localGameId,
        serverConfigId: serverA.id,
        cloudGameId: cloudGame.gameId,
        direction: 'local-to-cloud',
        shouldBackup: true,
        shouldDeleteExtras: false,
      },
    ]),
  )
  assert.equal(incrementalPreview.plan.transferFileCount, 1)
  const job2 = unwrap(
    await nodeA.router.invoke(CLOUD_CHANNELS.executeSync, [
      { previewId: incrementalPreview.previewId },
    ]),
  )
  const finished2 = await nodeA.engine.waitJob(job2.jobId)
  assert.equal(finished2.status, 'succeeded')
  assert.equal(finished2.resultRevision, 2)
  assert.ok(finished2.cloudBackupId)

  // B 机持版本 1 预览执行上传，必须被 409 revision-conflict 拦截，不能覆盖版本 2。
  const conflictJob = unwrap(
    await nodeB.router.invoke(CLOUD_CHANNELS.executeSync, [{ previewId: stalePreviewB.previewId }]),
  )
  const finishedConflict = await nodeB.engine.waitJob(conflictJob.jobId)
  assert.equal(finishedConflict.status, 'failed')
  assert.equal(finishedConflict.error?.code, 'revision-conflict')

  // 用恢复云备份到本地以及云端直接回滚验证历史版本仍完整保留为 v1-a。
  const backupList = unwrap(
    await nodeB.router.invoke(CLOUD_CHANNELS.listBackups, [
      { serverConfigId: serverB.id, cloudGameId: cloudGame.gameId },
    ]),
  )
  assert.equal(backupList.complete.length, 1)
  const backupId = backupList.complete[0].backupId

  const restorePreview = unwrap(
    await nodeB.router.invoke(CLOUD_CHANNELS.prepareRestoreBackup, [
      {
        localGameId: nodeB.localGameId,
        serverConfigId: serverB.id,
        cloudGameId: cloudGame.gameId,
        backupId,
      },
    ]),
  )
  const restoreJob = unwrap(
    await nodeB.router.invoke(CLOUD_CHANNELS.executeRestoreBackup, [
      { previewId: restorePreview.previewId },
    ]),
  )
  const finishedRestore = await nodeB.engine.waitJob(restoreJob.jobId)
  assert.equal(finishedRestore.status, 'succeeded', JSON.stringify(finishedRestore.error))
  assert.equal(await readFile(join(nodeB.savesDir, 'a.sav'), 'utf8'), 'v1-a')
  assert.ok(finishedRestore.localBackupId)

  const cloudRollback = unwrap(
    await nodeA.router.invoke(CLOUD_CHANNELS.restoreBackupOnCloud, [
      {
        serverConfigId: serverA.id,
        cloudGameId: cloudGame.gameId,
        backupId,
        expectedRevision: 2,
        localGameId: nodeA.localGameId,
      },
    ]),
  )
  assert.equal(cloudRollback.revision, 3)
  assert.ok(cloudRollback.protectionBackupId)
})

test('错误访问令牌在连通性测试时返回 unauthorized', async (t) => {
  const env = await setupCloudEnv(t)
  const nodeA = await env.createNode('node-a')

  const result = await nodeA.router.invoke(CLOUD_CHANNELS.testServer, [
    { baseUrl: env.baseUrl, token: 'wrong-token' },
  ])
  assert.equal(result.status, 'error')
  assert.equal(result.error.code, 'unauthorized')
})

test('桌面端可查询并设置云端游戏存档转换工具且接收转换结果', async (t) => {
  const workRoot = await mkdtemp(join(tmpdir(), 'savedata-desktop-conv-'))
  t.after(() => rm(workRoot, { recursive: true, force: true }))
  const toolDir = join(workRoot, 'converters', 'SampleGame')
  await mkdir(toolDir, { recursive: true })
  await writeFile(
    join(toolDir, 'converter.json'),
    JSON.stringify({ name: 'SampleGame', version: 'test', entrypoint: 'app.py' }),
    'utf8',
  )
  await writeFile(
    join(toolDir, 'app.py'),
    [
      'import argparse, json',
      'from pathlib import Path',
      'p = argparse.ArgumentParser()',
      'sub = p.add_subparsers(dest="cmd", required=True)',
      'sp = sub.add_parser("to-switch")',
      'sp.add_argument("--source", required=True)',
      'sp.add_argument("--output", required=True)',
      'sp.add_argument("--base")',
      'a = p.parse_args()',
      'out = Path(a.output)',
      'out.mkdir(parents=True, exist_ok=True)',
      '(out / "savedata000").write_text("converted", "utf-8")',
      '(out / "conversion_report.json").write_text(json.dumps({"converted_records": 1, "failed": []}), "utf-8")',
    ].join('\n'),
    'utf8',
  )

  const env = await setupCloudEnv(t, { convertersDir: join(workRoot, 'converters') })
  const nodeA = await env.createNode('node-a')
  const serverA = unwrap(
    await nodeA.router.invoke(CLOUD_CHANNELS.addServer, [
      { name: 'Conv Server', baseUrl: env.baseUrl, token: API_TOKEN },
    ]),
  )

  const catalog = unwrap(
    await nodeA.router.invoke(CLOUD_CHANNELS.listConverters, [{ serverConfigId: serverA.id }]),
  )
  assert.deepEqual(
    catalog.converters.map((item) => item.id),
    ['SampleGame'],
  )

  const created = unwrap(
    await nodeA.router.invoke(CLOUD_CHANNELS.createGame, [
      { serverConfigId: serverA.id, name: 'SampleGame' },
    ]),
  )
  const updated = unwrap(
    await nodeA.router.invoke(CLOUD_CHANNELS.setGameConverter, [
      { serverConfigId: serverA.id, cloudGameId: created.gameId, converterId: 'SampleGame' },
    ]),
  )
  assert.equal(updated.converterId, 'SampleGame')

  await writeFile(join(nodeA.savesDir, 'slot01.sud'), 'win-save', 'utf8')
  const preview = unwrap(
    await nodeA.router.invoke(CLOUD_CHANNELS.prepareSync, [
      {
        localGameId: nodeA.localGameId,
        serverConfigId: serverA.id,
        cloudGameId: created.gameId,
        direction: 'local-to-cloud',
      },
    ]),
  )
  const job = unwrap(
    await nodeA.router.invoke(CLOUD_CHANNELS.executeSync, [{ previewId: preview.previewId }]),
  )
  const finished = await nodeA.engine.waitJob(job.jobId)
  assert.equal(finished.status, 'succeeded')
  assert.equal(finished.conversion?.converterId, 'SampleGame')
  assert.equal(finished.conversion?.targetPlatform, 'switch')
  assert.equal(finished.conversion?.status, 'succeeded')
})
