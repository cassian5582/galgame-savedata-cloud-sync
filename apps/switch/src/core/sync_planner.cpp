#include "core/sync_planner.hpp"

#include <algorithm>
#include <map>

#include "core/name_rules.hpp"

namespace savedata_sync::sw {

namespace {

bool MatchesCachedBaseline(
    const FileEntry& local_file,
    std::uint64_t remote_size_bytes,
    std::int64_t remote_revision,
    const std::string& path_key,
    const std::optional<GameSyncRecord>& cached_record) {
  if (local_file.size_bytes != remote_size_bytes || local_file.sha256.empty()) {
    return false;
  }
  if (!cached_record.has_value() || cached_record->revision != remote_revision) {
    return false;
  }
  const auto it = cached_record->files.find(path_key);
  if (it == cached_record->files.end()) {
    return false;
  }
  return it->second.size_bytes == local_file.size_bytes && it->second.sha256 == local_file.sha256;
}

Result<std::map<std::string, const FileEntry*>> IndexEntries(
    const std::vector<FileEntry>& entries,
    bool check_limits) {
  if (check_limits && entries.size() > kMaxFiles) {
    return Result<std::map<std::string, const FileEntry*>>::Err(
        "resource-limit", "Save directory file count exceeds limit.");
  }
  std::map<std::string, const FileEntry*> index;
  for (const auto& entry : entries) {
    if (!IsSafeRelativePath(entry.path)) {
      return Result<std::map<std::string, const FileEntry*>>::Err(
          "invalid-request", "Entry path contains invalid or forbidden segment.");
    }
    if (check_limits && !entry.is_directory && entry.size_bytes > kMaxFileBytes) {
      return Result<std::map<std::string, const FileEntry*>>::Err(
          "resource-limit", "Single save file size exceeds limit.");
    }
    const std::string key = NormalizedPathKey(entry.path);
    const auto [it, inserted] = index.emplace(key, &entry);
    if (!inserted) {
      return Result<std::map<std::string, const FileEntry*>>::Err(
          "name-conflict", "Case-insensitive duplicate path detected: " + key);
    }
  }
  return Result<std::map<std::string, const FileEntry*>>::Ok(std::move(index));
}

void SortPathsShallowToDeep(std::vector<std::vector<std::string>>& paths) {
  std::sort(paths.begin(), paths.end(), [](const auto& a, const auto& b) {
    if (a.size() != b.size()) {
      return a.size() < b.size();
    }
    return JoinRelativePath(a) < JoinRelativePath(b);
  });
}

void SortPathsDeepToShallow(std::vector<std::vector<std::string>>& paths) {
  std::sort(paths.begin(), paths.end(), [](const auto& a, const auto& b) {
    if (a.size() != b.size()) {
      return a.size() > b.size();
    }
    return JoinRelativePath(a) > JoinRelativePath(b);
  });
}

}  // namespace

Result<SyncPlan> BuildUploadPlan(
    const std::vector<FileEntry>& local_entries,
    const CloudSnapshot& remote_snapshot,
    const std::optional<GameSyncRecord>& cached_record,
    bool should_delete_extras) {
  auto local_index_res = IndexEntries(local_entries, true);
  if (!local_index_res.IsOk()) {
    return Result<SyncPlan>::Err(local_index_res.Error());
  }
  auto remote_index_res = IndexEntries(remote_snapshot.entries, false);
  if (!remote_index_res.IsOk()) {
    return Result<SyncPlan>::Err(remote_index_res.Error());
  }
  const auto& local_index = local_index_res.Value();
  const auto& remote_index = remote_index_res.Value();

  SyncPlan plan;
  plan.direction = SyncDirection::kLocalToCloud;
  plan.should_delete_extras = should_delete_extras;

  for (const auto& [key, local_ptr] : local_index) {
    const auto remote_it = remote_index.find(key);
    if (remote_it != remote_index.end() &&
        remote_it->second->is_directory != local_ptr->is_directory) {
      return Result<SyncPlan>::Err(
          "type-conflict", "File/directory type conflict at: " + JoinRelativePath(local_ptr->path));
    }
    if (local_ptr->is_directory) {
      if (remote_it == remote_index.end()) {
        plan.create_directories.push_back(local_ptr->path);
      }
      continue;
    }

    if (remote_it != remote_index.end() &&
        MatchesCachedBaseline(*local_ptr, remote_it->second->size_bytes, remote_snapshot.revision,
                              key, cached_record)) {
      ++plan.skipped_count;
      continue;
    }

    if (local_ptr->sha256.empty()) {
      return Result<SyncPlan>::Err(
          "io-failure", "Missing local SHA-256 for upload file: " + JoinRelativePath(local_ptr->path));
    }

    plan.total_transfer_bytes += local_ptr->size_bytes;
    if (plan.total_transfer_bytes > kMaxTotalFileBytes) {
      return Result<SyncPlan>::Err("resource-limit", "Total upload transfer bytes exceed limit.");
    }
    plan.upload_files.push_back(UploadFilePlanItem{
        local_ptr->path,
        local_ptr->size_bytes,
        local_ptr->modified_at,
        local_ptr->sha256,
    });
  }

  if (should_delete_extras) {
    for (const auto& [key, remote_ptr] : remote_index) {
      if (local_index.find(key) == local_index.end()) {
        if (remote_ptr->is_directory) {
          plan.delete_directories.push_back(remote_ptr->path);
        } else {
          plan.delete_files.push_back(remote_ptr->path);
        }
      }
    }
  }

  SortPathsShallowToDeep(plan.create_directories);
  SortPathsDeepToShallow(plan.delete_directories);
  return Result<SyncPlan>::Ok(std::move(plan));
}

Result<SyncPlan> BuildDownloadPlan(
    const CloudSnapshot& remote_snapshot,
    const std::vector<FileEntry>& local_entries,
    const std::optional<GameSyncRecord>& cached_record,
    bool should_delete_extras) {
  auto remote_index_res = IndexEntries(remote_snapshot.entries, true);
  if (!remote_index_res.IsOk()) {
    return Result<SyncPlan>::Err(remote_index_res.Error());
  }
  auto local_index_res = IndexEntries(local_entries, false);
  if (!local_index_res.IsOk()) {
    return Result<SyncPlan>::Err(local_index_res.Error());
  }
  const auto& remote_index = remote_index_res.Value();
  const auto& local_index = local_index_res.Value();

  SyncPlan plan;
  plan.direction = SyncDirection::kCloudToLocal;
  plan.should_delete_extras = should_delete_extras;

  for (const auto& [key, remote_ptr] : remote_index) {
    const auto local_it = local_index.find(key);
    if (local_it != local_index.end() &&
        local_it->second->is_directory != remote_ptr->is_directory) {
      return Result<SyncPlan>::Err(
          "type-conflict", "File/directory type conflict at: " + JoinRelativePath(remote_ptr->path));
    }
    if (remote_ptr->is_directory) {
      if (local_it == local_index.end()) {
        plan.create_directories.push_back(remote_ptr->path);
      }
      continue;
    }

    if (local_it != local_index.end() &&
        MatchesCachedBaseline(*local_it->second, remote_ptr->size_bytes, remote_snapshot.revision,
                              key, cached_record)) {
      ++plan.skipped_count;
      continue;
    }

    plan.total_transfer_bytes += remote_ptr->size_bytes;
    if (plan.total_transfer_bytes > kMaxTotalFileBytes) {
      return Result<SyncPlan>::Err("resource-limit", "Total download transfer bytes exceed limit.");
    }
    plan.download_files.push_back(DownloadFilePlanItem{
        remote_ptr->path,
        remote_ptr->size_bytes,
        remote_ptr->modified_at,
    });
  }

  if (should_delete_extras) {
    for (const auto& [key, local_ptr] : local_index) {
      if (remote_index.find(key) == remote_index.end()) {
        if (local_ptr->is_directory) {
          plan.delete_directories.push_back(local_ptr->path);
        } else {
          plan.delete_files.push_back(local_ptr->path);
        }
      }
    }
  }

  SortPathsShallowToDeep(plan.create_directories);
  SortPathsDeepToShallow(plan.delete_directories);
  return Result<SyncPlan>::Ok(std::move(plan));
}

}  // namespace savedata_sync::sw
