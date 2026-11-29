import { isOpaqueId } from '@savedata-sync/shared'
import type { Translate } from '@savedata-sync/shared'
import { LAUNCHER_CHANNELS } from '../bridge/launcher-bridge.ts'
import type { DesktopHost } from './backend.ts'
import type { ChannelRegistry } from './channel-registry.ts'
import { validateLauncherExecutablePath } from './game-launcher-store.ts'
import type { GameLauncherStore } from './game-launcher-store.ts'
import { HttpOperationError, toHttpError } from './http-errors.ts'
import type { DesktopLibrary } from './library-store.ts'

function assertKnownGame(library: Pick<DesktopLibrary, 'snapshot'>, gameId: string): void {
  if (!library.snapshot().config.games.some((game) => game.id === gameId)) {
    throw new HttpOperationError('not-found', 'The selected game could not be found.')
  }
}

function readGameIdPayload(args: readonly unknown[]): string {
  const value = args[0]
  if (
    args.length !== 1 ||
    typeof value !== 'object' ||
    value === null ||
    !('gameId' in value) ||
    Object.keys(value).length !== 1 ||
    !isOpaqueId(value.gameId)
  ) {
    throw new HttpOperationError('invalid-request', 'The launcher request parameters are invalid.')
  }
  return value.gameId
}

/**
 * 注册桌面端游戏启动与可执行文件配置通道处理函数。
 *
 * @returns 移除这些处理函数的函数。
 */
export function registerLauncherIpc(
  ipc: ChannelRegistry,
  library: Pick<DesktopLibrary, 'snapshot'>,
  store: GameLauncherStore,
  host: Pick<DesktopHost, 'chooseExecutableFile' | 'launchExecutable'>,
  translate: () => Translate,
): () => void {
  ipc.handle(LAUNCHER_CHANNELS.list, (...args: unknown[]) => {
    try {
      if (args.length !== 0) {
        throw new HttpOperationError('invalid-request', 'The parameters are invalid.')
      }
      return Promise.resolve({ status: 'success', value: store.list() })
    } catch (error) {
      return Promise.resolve({ status: 'error', error: toHttpError(error).operationError })
    }
  })

  ipc.handle(LAUNCHER_CHANNELS.choose, async (...args: unknown[]) => {
    try {
      const gameId = readGameIdPayload(args)
      assertKnownGame(library, gameId)
      const selected = await host.chooseExecutableFile(translate()('game.chooseExecutable'))
      if (selected === null) {
        return { status: 'success', value: null }
      }
      const saved = await store.set(gameId, selected)
      return { status: 'success', value: saved }
    } catch (error) {
      return { status: 'error', error: toHttpError(error).operationError }
    }
  })

  ipc.handle(LAUNCHER_CHANNELS.set, async (...args: unknown[]) => {
    try {
      const value = args[0]
      if (
        args.length !== 1 ||
        typeof value !== 'object' ||
        value === null ||
        !('gameId' in value) ||
        !('executablePath' in value) ||
        Object.keys(value).length !== 2 ||
        !isOpaqueId(value.gameId) ||
        typeof value.executablePath !== 'string'
      ) {
        throw new HttpOperationError('invalid-request', 'The launcher path payload is invalid.')
      }
      assertKnownGame(library, value.gameId)
      const saved = await store.set(value.gameId, value.executablePath)
      return { status: 'success', value: saved }
    } catch (error) {
      return { status: 'error', error: toHttpError(error).operationError }
    }
  })

  ipc.handle(LAUNCHER_CHANNELS.clear, async (...args: unknown[]) => {
    try {
      const gameId = readGameIdPayload(args)
      assertKnownGame(library, gameId)
      return { status: 'success', value: await store.clear(gameId) }
    } catch (error) {
      return { status: 'error', error: toHttpError(error).operationError }
    }
  })

  ipc.handle(LAUNCHER_CHANNELS.launch, async (...args: unknown[]) => {
    try {
      const gameId = readGameIdPayload(args)
      assertKnownGame(library, gameId)
      const savedPath = store.get(gameId)
      if (!savedPath) {
        throw new HttpOperationError('not-found', 'No game executable is configured.')
      }
      const validatedPath = await validateLauncherExecutablePath(savedPath)
      try {
        await host.launchExecutable(validatedPath)
      } catch (error) {
        const message =
          error instanceof Error && error.message
            ? error.message
            : 'Failed to launch the game executable.'
        throw new HttpOperationError('io-failure', message, error)
      }
      return { status: 'success', value: null }
    } catch (error) {
      return { status: 'error', error: toHttpError(error).operationError }
    }
  })

  return () => {
    for (const channel of Object.values(LAUNCHER_CHANNELS)) {
      ipc.removeHandler(channel)
    }
  }
}
