import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createTranslator } from '@savedata-sync/shared'
import { ChannelRouter } from '../src/backend/channel-registry.ts'
import { GAME_LAUNCHERS_FILE, GameLauncherStore } from '../src/backend/game-launcher-store.ts'
import { registerLauncherIpc } from '../src/backend/launcher-ipc.ts'
import { createLauncherBridge } from '../src/bridge/launcher-bridge.ts'

async function createTempBase(t) {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'savedata-launcher-test-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  return base
}

test('GameLauncherStore 持久化、路径校验、损坏隔离与孤儿清理', async (t) => {
  const base = await createTempBase(t)
  const filePath = join(base, GAME_LAUNCHERS_FILE)
  const exePath = join(base, 'game.exe')
  const plainDir = join(base, 'not-an-app')
  await writeFile(exePath, 'binary')
  await mkdir(plainDir)

  const store = new GameLauncherStore(filePath)
  await store.load()
  assert.deepEqual(store.list(), {})

  await assert.rejects(
    () => store.set('g1', 'relative/game.exe'),
    (err) => err.operationError?.code === 'invalid-request',
  )
  await assert.rejects(
    () => store.set('g1', join(base, 'missing.exe')),
    (err) => err.operationError?.code === 'not-found',
  )
  await assert.rejects(
    () => store.set('g1', plainDir),
    (err) => err.operationError?.code === 'invalid-request',
  )

  if (process.platform === 'darwin') {
    const appBundle = join(base, 'SampleGame.app')
    await mkdir(appBundle)
    assert.equal(await store.set('g-app', `  ${appBundle}  `), appBundle)
    assert.equal(store.get('g-app'), appBundle)
  }

  assert.equal(await store.set('g1', exePath), exePath)
  assert.equal(await store.set('g2', exePath), exePath)

  const reloaded = new GameLauncherStore(filePath)
  await reloaded.load()
  assert.equal(reloaded.get('g1'), exePath)
  assert.equal(reloaded.get('g2'), exePath)

  await reloaded.pruneRemovedGames(new Set(['g1']))
  assert.equal(reloaded.get('g1'), exePath)
  assert.equal(reloaded.get('g2'), null)

  await writeFile(filePath, '{corrupt json')
  const recovered = new GameLauncherStore(filePath)
  await recovered.load()
  assert.deepEqual(recovered.list(), {})
  const files = await readdir(base)
  assert.ok(files.some((name) => name.startsWith('game-launchers.unreadable-')))
})

test('registerLauncherIpc 与 createLauncherBridge 处理选择、设置、启动与清除流程', async (t) => {
  const base = await createTempBase(t)
  const exePath = join(base, 'launch.sh')
  await writeFile(exePath, '#!/bin/sh\n')

  const library = {
    snapshot: () => ({
      config: {
        games: [{ id: 'game-1', name: 'Test Game', rootId: null, links: [] }],
      },
    }),
  }

  const store = new GameLauncherStore(join(base, GAME_LAUNCHERS_FILE))
  await store.load()

  let chosenTitle = null
  let nextPickedPath = null
  const launchedPaths = []
  let shouldFailLaunch = false

  const router = new ChannelRouter()
  registerLauncherIpc(
    router,
    library,
    store,
    {
      chooseExecutableFile: async (title) => {
        chosenTitle = title
        return nextPickedPath
      },
      launchExecutable: async (path) => {
        if (shouldFailLaunch) {
          throw new Error('Failed to start process')
        }
        launchedPaths.push(path)
      },
    },
    () => createTranslator(['zh-CN']),
  )

  const bridge = createLauncherBridge((channel, ...args) => router.invoke(channel, args))

  assert.deepEqual(await bridge.list(), { status: 'success', value: {} })

  const unconfiguredLaunch = await bridge.launch('game-1')
  assert.equal(unconfiguredLaunch.status, 'error')
  assert.equal(unconfiguredLaunch.error.code, 'not-found')

  const cancelledChoose = await bridge.choose('game-1')
  assert.deepEqual(cancelledChoose, { status: 'success', value: null })
  assert.equal(chosenTitle, '选择可执行文件')

  nextPickedPath = exePath
  assert.deepEqual(await bridge.choose('game-1'), { status: 'success', value: exePath })
  assert.deepEqual(await bridge.list(), { status: 'success', value: { 'game-1': exePath } })

  assert.deepEqual(await bridge.launch('game-1'), { status: 'success', value: null })
  assert.deepEqual(launchedPaths, [exePath])

  shouldFailLaunch = true
  const failedLaunch = await bridge.launch('game-1')
  assert.equal(failedLaunch.status, 'error')
  assert.equal(failedLaunch.error.code, 'io-failure')
  assert.equal(failedLaunch.error.message, 'Failed to start process')

  assert.deepEqual(await bridge.clear('game-1'), { status: 'success', value: {} })
  const unknownSet = await bridge.set('missing-game', exePath)
  assert.equal(unknownSet.status, 'error')
  assert.equal(unknownSet.error.code, 'not-found')
})
