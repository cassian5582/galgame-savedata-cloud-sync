import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Readable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { CLOUD_DEFAULT_USER_ID, CLOUD_LIMITS, isCloudConverterCatalog } from '@savedata-sync/shared'
import { CloudStorage } from '../src/storage.ts'

const execFileAsync = promisify(execFile)

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

async function readStreamText(stream) {
  const chunks = []
  for await (const chunk of stream) {
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function writeSyntheticTool(rootDir, toolName) {
  const toolDir = join(rootDir, toolName)
  await mkdir(join(toolDir, 'savebridge'), { recursive: true })
  await writeFile(join(toolDir, 'savebridge', '__init__.py'), "__version__ = '0.3.0'\n", 'utf8')
  await writeFile(
    join(toolDir, 'app.py'),
    `import argparse, json, sys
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
    report = {
        'converted_records': 1,
        'failed': [{'source_slot': 2, 'reason': 'slot 2 unsupported'}] if is_partial else [],
    }
    (out / 'conversion_report.json').write_text(json.dumps(report), 'utf-8')
    sys.exit(2 if is_partial else 0)
else:
    raw = src.read_text('utf-8')
    if 'FAIL_PC' in raw:
        print('Simulated reverse failure', file=sys.stderr)
        sys.exit(1)
    tpl_tag = 'yes' if a.template else 'no'
    (out / 'Witch000.sud').write_text(f'PC:{raw}:TPL={tpl_tag}', 'utf-8')
    (out / 'conversion_report.json').write_text(
        json.dumps({'converted_records': 1, 'failed': []}), 'utf-8'
    )
    sys.exit(0)
`,
    'utf8',
  )
}

async function commitPlatformUpload(storage, gameId, platform, expectedRevision, files) {
  const specs = files.map((file) => ({
    path: file.path,
    sizeBytes: file.bytes.length,
    modifiedAt: 1_700_000_000_000,
    sha256: sha256(file.bytes),
  }))
  const tx = await storage.createTransaction(
    CLOUD_DEFAULT_USER_ID,
    gameId,
    {
      expectedRevision,
      shouldBackup: false,
      createDirectories: [],
      uploadFiles: specs,
      deleteFiles: [],
      deleteDirectories: [],
    },
    platform,
  )
  for (let index = 0; index < files.length; index++) {
    await storage.uploadTransactionFile(
      CLOUD_DEFAULT_USER_ID,
      gameId,
      tx.transactionId,
      index,
      Readable.from([files[index].bytes]),
    )
  }
  return storage.commitTransaction(CLOUD_DEFAULT_USER_ID, gameId, tx.transactionId, platform)
}

test('CloudStorage 与 SaveBridgeManager 支持工具拉取发现、双平台共存转换与失败保留', async (t) => {
  const workRoot = await mkdtemp(join(tmpdir(), 'savedata-converters-unit-'))
  t.after(() => rm(workRoot, { recursive: true, force: true }))
  const dataDir = join(workRoot, 'data')
  const upstreamRepo = join(workRoot, 'upstream')
  const convertersDir = join(workRoot, 'converters')

  await writeSyntheticTool(upstreamRepo, 'GameA')
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: upstreamRepo })
  await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: upstreamRepo })
  await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: upstreamRepo })
  await execFileAsync('git', ['add', '.'], { cwd: upstreamRepo })
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: upstreamRepo })

  const storage = new CloudStorage({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    apiToken: 'unused-token',
    serverName: 'Converter Test',
    backupKeepCount: 3,
    isTrustProxy: false,
    convertersDir,
    convertersRepoUrl: pathToFileURL(upstreamRepo).href,
    limits: {
      maxFiles: CLOUD_LIMITS.maxFiles,
      maxFileBytes: CLOUD_LIMITS.maxFileBytes,
      maxTotalFileBytes: CLOUD_LIMITS.maxTotalFileBytes,
      maxJsonBytes: CLOUD_LIMITS.maxJsonBytes,
      maxPosterBytes: CLOUD_LIMITS.maxPosterBytes,
      transactionLifetimeMs: CLOUD_LIMITS.transactionLifetimeMs,
      defaultBackupKeepCount: 3,
    },
  })
  await storage.initialize()

  const initialCatalog = await storage.listConverters()
  assert.equal(isCloudConverterCatalog(initialCatalog), true)
  assert.equal(initialCatalog.converters.length, 0)
  assert.equal(initialCatalog.canUpdate, true)

  const afterClone = await storage.updateConverters()
  assert.deepEqual(
    afterClone.converters.map((item) => item.id),
    ['GameA'],
  )
  assert.equal(afterClone.converters[0].version, '0.3.0')

  await writeSyntheticTool(upstreamRepo, 'GameB')
  await execFileAsync('git', ['add', '.'], { cwd: upstreamRepo })
  await execFileAsync('git', ['commit', '-m', 'add GameB'], { cwd: upstreamRepo })
  const afterPull = await storage.updateConverters()
  assert.deepEqual(
    afterPull.converters.map((item) => item.id),
    ['GameA', 'GameB'],
  )

  const game = await storage.createGame(CLOUD_DEFAULT_USER_ID, 'GameA')
  const plainGame = await storage.createGame(CLOUD_DEFAULT_USER_ID, 'PlainGame')

  const updatedGame = await storage.updateGame(CLOUD_DEFAULT_USER_ID, game.gameId, {
    converterId: 'GameA',
  })
  assert.equal(updatedGame.converterId, 'GameA')

  // Windows 上传系统档与 .sud：自动转换 Switch 版且过滤 conversion_report.json。
  const winCommit = await commitPlatformUpload(storage, game.gameId, 'windows', 0, [
    { path: ['SystemData.dat'], bytes: Buffer.from('SYS_KEEP') },
    { path: ['Witch000.sud'], bytes: Buffer.from('WIN_SLOT_1') },
  ])
  assert.equal(winCommit.revision, 1)
  assert.equal(winCommit.conversion?.status, 'succeeded')
  assert.equal(winCommit.conversion?.targetPlatform, 'switch')

  const switchSnap = await storage.scanGame(CLOUD_DEFAULT_USER_ID, game.gameId, 'switch')
  assert.deepEqual(
    switchSnap.snapshot.entries.map((entry) => entry.path.join('/')),
    ['savedata000'],
  )
  const switchOpened = await storage.openGameFile(
    CLOUD_DEFAULT_USER_ID,
    game.gameId,
    ['savedata000'],
    1,
    'switch',
  )
  assert.equal(await readStreamText(switchOpened.stream), 'SW:WIN_SLOT_1:BASE=none')

  // Switch 上传新版 savedata000：自动转换 Windows 版，传 --template 且保留 SystemData.dat。
  const swCommit = await commitPlatformUpload(storage, game.gameId, 'switch', 1, [
    { path: ['savedata000'], bytes: Buffer.from('SW_UPDATED') },
  ])
  assert.equal(swCommit.revision, 2)
  assert.equal(swCommit.conversion?.status, 'succeeded')
  assert.equal(swCommit.conversion?.targetPlatform, 'windows')

  const winSnap = await storage.scanGame(CLOUD_DEFAULT_USER_ID, game.gameId, 'windows')
  assert.deepEqual(
    winSnap.snapshot.entries.map((entry) => entry.path.join('/')),
    ['SystemData.dat', 'Witch000.sud'],
  )
  const winSud = await storage.openGameFile(
    CLOUD_DEFAULT_USER_ID,
    game.gameId,
    ['Witch000.sud'],
    2,
    'windows',
  )
  assert.equal(await readStreamText(winSud.stream), 'PC:SW_UPDATED:TPL=yes')

  // 退出码 2（partial）更新目标端；退出码 1（failed）保留源端且不覆盖另一平台。
  const partialCommit = await commitPlatformUpload(storage, game.gameId, 'windows', 2, [
    { path: ['Witch000.sud'], bytes: Buffer.from('PARTIAL_CONV') },
  ])
  assert.equal(partialCommit.conversion?.status, 'partial')
  assert.equal(partialCommit.conversion?.failedRecords, 1)
  const switchPartial = await storage.openGameFile(
    CLOUD_DEFAULT_USER_ID,
    game.gameId,
    ['savedata000'],
    3,
    'switch',
  )
  assert.equal(await readStreamText(switchPartial.stream), 'SW:PARTIAL_CONV:BASE=SW_UPDATED')

  const failedCommit = await commitPlatformUpload(storage, game.gameId, 'windows', 3, [
    { path: ['Witch000.sud'], bytes: Buffer.from('FAIL_CONV') },
  ])
  assert.equal(failedCommit.revision, 4)
  assert.equal(failedCommit.conversion?.status, 'failed')
  const switchPreserved = await storage.openGameFile(
    CLOUD_DEFAULT_USER_ID,
    game.gameId,
    ['savedata000'],
    4,
    'switch',
  )
  assert.equal(await readStreamText(switchPreserved.stream), 'SW:PARTIAL_CONV:BASE=SW_UPDATED')

  // 未启用转换器的游戏在双平台下仍共用同一目录，保持向后兼容。
  const plainCommit = await commitPlatformUpload(storage, plainGame.gameId, 'switch', 0, [
    { path: ['shared.sav'], bytes: Buffer.from('PLAIN') },
  ])
  assert.equal(plainCommit.conversion, undefined)
  const plainWinSnap = await storage.scanGame(CLOUD_DEFAULT_USER_ID, plainGame.gameId, 'windows')
  assert.deepEqual(
    plainWinSnap.snapshot.entries.map((entry) => entry.path.join('/')),
    ['shared.sav'],
  )
})
