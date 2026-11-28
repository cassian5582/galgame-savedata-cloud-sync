#ifndef SAVEDATA_SYNC_SW_CORE_SYNC_PLANNER_HPP_
#define SAVEDATA_SYNC_SW_CORE_SYNC_PLANNER_HPP_

#include <optional>
#include <vector>

#include "core/cloud_models.hpp"

namespace savedata_sync::sw {

/**
 * @brief 计算从 Switch 本机上传到云端服务器的差异同步计划。
 *
 * 依据文件大小、云端当前快照版本号与本地缓存的 `state.json` SHA-256 记录判定跳过或重传；
 * 若本地或目标条目违反 `kMaxFiles`、`kMaxFileBytes`、`kMaxTotalFileBytes` 或存在类型冲突则返回错误。
 */
[[nodiscard]] Result<SyncPlan> BuildUploadPlan(
    const std::vector<FileEntry>& local_entries,
    const CloudSnapshot& remote_snapshot,
    const std::optional<GameSyncRecord>& cached_record,
    bool should_delete_extras);

/**
 * @brief 计算从云端服务器下载到 Switch 本机的差异同步计划。
 *
 * 依据文件大小、云端当前快照版本号与本地缓存的 `state.json` SHA-256 记录判定跳过或下载；
 * 违反资源上限、路径安全或发生文件/目录类型冲突时返回错误。
 */
[[nodiscard]] Result<SyncPlan> BuildDownloadPlan(
    const CloudSnapshot& remote_snapshot,
    const std::vector<FileEntry>& local_entries,
    const std::optional<GameSyncRecord>& cached_record,
    bool should_delete_extras);

}  // namespace savedata_sync::sw

#endif
