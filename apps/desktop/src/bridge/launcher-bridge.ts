import { isOpaqueId, isOperationResult } from '@savedata-sync/shared'
import type { OperationResult } from '@savedata-sync/shared'

/** 桌面端游戏启动接口的 IPC 通道名。 */
export const LAUNCHER_CHANNELS = {
  list: 'launcher:list',
  choose: 'launcher:choose',
  set: 'launcher:set',
  clear: 'launcher:clear',
  launch: 'launcher:launch',
} as const

/** 桌面端游戏启动与可执行文件配置接口。 */
export interface DesktopLauncherApi {
  /** 读取所有已保存的游戏可执行文件路径（按 gameId 索引）。 */
  list(): Promise<OperationResult<Record<string, string>>>
  /** 打开系统文件选择器为指定游戏选择可执行文件并保存；用户取消时返回 null。 */
  choose(gameId: string): Promise<OperationResult<string | null>>
  /** 校验并保存指定游戏的可执行文件绝对路径。 */
  set(gameId: string, executablePath: string): Promise<OperationResult<string>>
  /** 清除指定游戏的启动配置并返回最新映射。 */
  clear(gameId: string): Promise<OperationResult<Record<string, string>>>
  /** 按游戏配置启动对应的可执行文件。 */
  launch(gameId: string): Promise<OperationResult<null>>
}

function isLauncherMap(value: unknown): value is Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  return Object.entries(value).every(
    ([key, item]) => isOpaqueId(key) && typeof item === 'string' && item.length > 0,
  )
}

function isExecutablePath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isNullableExecutablePath(value: unknown): value is string | null {
  return value === null || isExecutablePath(value)
}

function isNullValue(value: unknown): value is null {
  return value === null
}

/**
 * 用 invoke 创建冻结的 DesktopLauncherApi。
 *
 * @returns invoke 失败或返回格式不对时返回对应错误结果。
 */
export function createLauncherBridge(
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>,
): DesktopLauncherApi {
  async function call<T>(
    channel: string,
    args: readonly unknown[],
    guard: (value: unknown) => value is T,
  ): Promise<OperationResult<T>> {
    try {
      const value = await invoke(channel, ...args)
      if (isOperationResult(value, guard)) {
        return value
      }
    } catch {
      /* IPC 失效由外层返回统一的错误结果。 */
    }
    return {
      status: 'error',
      error: { code: 'internal-error', message: '无法读取或保存游戏启动配置。', canRetry: true },
    }
  }

  return Object.freeze({
    list: () => call(LAUNCHER_CHANNELS.list, [], isLauncherMap),
    choose: async (gameId: string): Promise<OperationResult<string | null>> => {
      if (!isOpaqueId(gameId)) {
        return {
          status: 'error',
          error: { code: 'invalid-request', message: '游戏 ID 无效。', canRetry: false },
        }
      }
      return call(LAUNCHER_CHANNELS.choose, [{ gameId }], isNullableExecutablePath)
    },
    set: async (gameId: string, executablePath: string): Promise<OperationResult<string>> => {
      if (!isOpaqueId(gameId) || typeof executablePath !== 'string' || !executablePath.trim()) {
        return {
          status: 'error',
          error: {
            code: 'invalid-request',
            message: '请输入有效游戏 ID 与可执行文件路径。',
            canRetry: false,
          },
        }
      }
      return call(LAUNCHER_CHANNELS.set, [{ gameId, executablePath }], isExecutablePath)
    },
    clear: async (gameId: string): Promise<OperationResult<Record<string, string>>> => {
      if (!isOpaqueId(gameId)) {
        return {
          status: 'error',
          error: { code: 'invalid-request', message: '游戏 ID 无效。', canRetry: false },
        }
      }
      return call(LAUNCHER_CHANNELS.clear, [{ gameId }], isLauncherMap)
    },
    launch: async (gameId: string): Promise<OperationResult<null>> => {
      if (!isOpaqueId(gameId)) {
        return {
          status: 'error',
          error: { code: 'invalid-request', message: '游戏 ID 无效。', canRetry: false },
        }
      }
      return call(LAUNCHER_CHANNELS.launch, [{ gameId }], isNullValue)
    },
  })
}
