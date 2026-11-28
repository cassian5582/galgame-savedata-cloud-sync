import { SYNC_LIMITS, isUnsyncedFileName } from '@savedata-sync/shared'
import type { AndroidDirectoryApi } from './directory-bridge'

/**
 * 读取各根目录内已观察到的最新文件修改时间（Unix 毫秒），跳过不参与同步的文件。
 * 每个根受 SYNC_LIMITS 的条目数、深度与扫描期限限制；空目录或读取失败时返回 null。
 * signal 取消后停止发起后续目录查询，已经发出的查询仍等待原生层返回。
 */
export async function readRootLatestModifiedAt(
  rootIds: readonly string[],
  directories: Pick<AndroidDirectoryApi, 'listDirectory'>,
  signal?: AbortSignal,
): Promise<Readonly<Record<string, number | null>>> {
  const result: Record<string, number | null> = {}
  for (const rootId of new Set(rootIds)) {
    signal?.throwIfAborted()
    let latest: number | null = null
    let inspectedEntries = 0
    const deadline = Date.now() + SYNC_LIMITS.scanTimeoutMs
    const queue: Array<{ readonly parentId: string | null; readonly depth: number }> = [
      { parentId: null, depth: 0 },
    ]
    const visited = new Set<string>()
    try {
      while (queue.length > 0 && inspectedEntries < SYNC_LIMITS.maxEntries) {
        signal?.throwIfAborted()
        if (Date.now() >= deadline) {
          break
        }
        const current = queue.shift()
        if (!current) {
          break
        }
        const listing = await directories.listDirectory(rootId, current.parentId)
        signal?.throwIfAborted()
        if (listing.status === 'error') {
          latest = null
          break
        }
        for (const entry of listing.value.entries) {
          if (inspectedEntries >= SYNC_LIMITS.maxEntries) {
            break
          }
          if (entry.kind === 'file' && isUnsyncedFileName(entry.name)) {
            continue
          }
          inspectedEntries++
          if (entry.kind === 'directory') {
            if (current.depth < SYNC_LIMITS.maxDepth && !visited.has(entry.entryId)) {
              visited.add(entry.entryId)
              queue.push({ parentId: entry.entryId, depth: current.depth + 1 })
            }
          } else if (entry.modifiedAt !== null && (latest === null || entry.modifiedAt > latest)) {
            latest = entry.modifiedAt
          }
        }
      }
    } catch {
      signal?.throwIfAborted()
      // 排序只影响显示，目录暂时失效时仍展示游戏并退回名称排序。
      latest = null
    }
    result[rootId] = latest
  }
  return result
}
