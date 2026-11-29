#include "platform/switch_save_fs.hpp"

#include <algorithm>
#include <cstdio>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <sstream>

#include "core/name_rules.hpp"
#include "core/sha256.hpp"

#ifdef __SWITCH__
#include <switch.h>
#endif

namespace savedata_sync::sw {

namespace {

namespace fs = std::filesystem;

std::vector<std::string> ExtractSegments(const fs::path& rel_path) {
  std::vector<std::string> segments;
  for (const auto& part : rel_path) {
    const std::string s = part.string();
    if (s.empty() || s == ".") {
      continue;
    }
    segments.push_back(s);
  }
  return segments;
}

fs::path ResolveUnderRoot(const std::string& root_dir, const std::vector<std::string>& segments) {
  fs::path result(root_dir);
  for (const auto& seg : segments) {
    result /= fs::path(seg);
  }
  return result;
}

Result<std::string> ReadTextFile(const std::string& path) {
  std::ifstream ifs(path, std::ios::binary);
  if (!ifs.is_open()) {
    return Result<std::string>::Err("IO_ERROR", "无法打开文件: " + path);
  }
  std::ostringstream oss;
  oss << ifs.rdbuf();
  if (ifs.bad()) {
    return Result<std::string>::Err("IO_ERROR", "读取文件失败: " + path);
  }
  return Result<std::string>::Ok(oss.str());
}

Result<void> CopyFileVerified(const fs::path& src, const fs::path& dst, std::uint64_t expected_size) {
  std::error_code ec;
  if (dst.has_parent_path()) {
    fs::create_directories(dst.parent_path(), ec);
    if (ec) {
      return Result<void>::Err("IO_ERROR", "创建目标父目录失败: " + dst.parent_path().string());
    }
  }
  fs::copy_file(src, dst, fs::copy_options::overwrite_existing, ec);
  if (ec) {
    return Result<void>::Err("IO_ERROR", "复制存档文件失败: " + dst.string());
  }
  const std::uint64_t copied_size = fs::file_size(dst, ec);
  if (ec || copied_size != expected_size) {
    return Result<void>::Err("IO_ERROR", "写入字节数核对失败: " + dst.string());
  }
  return Result<void>::Ok();
}

Result<std::pair<std::size_t, std::uint64_t>> CopyTreeContents(const fs::path& src_root,
                                                               const fs::path& dst_root) {
  std::error_code ec;
  fs::create_directories(dst_root, ec);
  if (ec) {
    return Result<std::pair<std::size_t, std::uint64_t>>::Err(
        "IO_ERROR", "创建备份/目标目录失败: " + dst_root.string());
  }

  std::size_t file_count = 0;
  std::uint64_t total_bytes = 0;
  fs::recursive_directory_iterator it(src_root, fs::directory_options::skip_permission_denied, ec);
  if (ec) {
    return Result<std::pair<std::size_t, std::uint64_t>>::Err(
        "IO_ERROR", "遍历源目录失败: " + src_root.string());
  }

  for (const fs::recursive_directory_iterator end; it != end; it.increment(ec)) {
    if (ec) {
      return Result<std::pair<std::size_t, std::uint64_t>>::Err(
          "IO_ERROR", "读取目录项失败: " + src_root.string());
    }
    const fs::file_status st = it->symlink_status(ec);
    if (ec || fs::is_symlink(st)) {
      continue;
    }

    const fs::path rel = fs::relative(it->path(), src_root, ec);
    if (ec) {
      return Result<std::pair<std::size_t, std::uint64_t>>::Err(
          "IO_ERROR", "计算相对路径失败: " + it->path().string());
    }
    const std::vector<std::string> segments = ExtractSegments(rel);
    if (!IsSafeRelativePath(segments)) {
      if (fs::is_directory(st)) {
        it.disable_recursion_pending();
      }
      continue;
    }

    const fs::path target = ResolveUnderRoot(dst_root.string(), segments);
    if (fs::is_directory(st)) {
      fs::create_directories(target, ec);
      if (ec) {
        return Result<std::pair<std::size_t, std::uint64_t>>::Err(
            "IO_ERROR", "创建子目录失败: " + target.string());
      }
      continue;
    }

    if (fs::is_regular_file(st)) {
      const std::uint64_t file_size = it->file_size(ec);
      if (ec) {
        return Result<std::pair<std::size_t, std::uint64_t>>::Err(
            "IO_ERROR", "读取文件大小失败: " + it->path().string());
      }
      const auto copy_res = CopyFileVerified(it->path(), target, file_size);
      if (!copy_res.IsOk()) {
        return Result<std::pair<std::size_t, std::uint64_t>>::Err(copy_res.Error());
      }
      ++file_count;
      total_bytes += file_size;
    }
  }

  return Result<std::pair<std::size_t, std::uint64_t>>::Ok({file_count, total_bytes});
}

Result<void> ClearDirectoryChildren(const fs::path& dir_path) {
  std::error_code ec;
  fs::directory_iterator it(dir_path, ec);
  if (ec) {
    return Result<void>::Err("IO_ERROR", "列举待清理目录失败: " + dir_path.string());
  }
  for (const fs::directory_iterator end; it != end; it.increment(ec)) {
    if (ec) {
      return Result<void>::Err("IO_ERROR", "遍历待清理目录失败: " + dir_path.string());
    }
    fs::remove_all(it->path(), ec);
    if (ec) {
      return Result<void>::Err("IO_ERROR", "清理旧存档条目失败: " + it->path().string());
    }
  }
  return Result<void>::Ok();
}

}  // namespace

SaveMountGuard::SaveMountGuard(std::string root_path, bool is_switch_mounted)
    : root_path_(std::move(root_path)), is_switch_mounted_(is_switch_mounted) {}

SaveMountGuard::~SaveMountGuard() { Release(); }

SaveMountGuard::SaveMountGuard(SaveMountGuard&& other) noexcept
    : root_path_(std::move(other.root_path_)), is_switch_mounted_(other.is_switch_mounted_) {
  other.root_path_.clear();
  other.is_switch_mounted_ = false;
}

SaveMountGuard& SaveMountGuard::operator=(SaveMountGuard&& other) noexcept {
  if (this != &other) {
    Release();
    root_path_ = std::move(other.root_path_);
    is_switch_mounted_ = other.is_switch_mounted_;
    other.root_path_.clear();
    other.is_switch_mounted_ = false;
  }
  return *this;
}

void SaveMountGuard::Release() noexcept {
#ifdef __SWITCH__
  if (is_switch_mounted_) {
    ::fsdevUnmountDevice(kSaveMountName);
  }
#endif
  is_switch_mounted_ = false;
}

#ifdef __SWITCH__

Result<SaveMountGuard> SaveMountGuard::MountSwitchSave(std::uint64_t title_id,
                                                       const std::array<std::uint64_t, 2>& uid) {
  ::AccountUid nx_uid{};
  nx_uid.uid[0] = uid[0];
  nx_uid.uid[1] = uid[1];
  const int rc = ::fsdevMountSaveData(kSaveMountName, title_id, nx_uid);
  if (rc < 0) {
    return Result<SaveMountGuard>::Err("SAVE_MOUNT_FAILED", "挂载 Switch 存档分区失败");
  }
  return Result<SaveMountGuard>::Ok(SaveMountGuard("save:/", true));
}

Result<void> SaveMountGuard::Commit() {
  if (is_switch_mounted_) {
    const int rc = ::fsdevCommitDevice(kSaveMountName);
    if (rc < 0) {
      return Result<void>::Err("SAVE_COMMIT_FAILED", "提交 Switch 存档分区变更失败");
    }
  }
  return Result<void>::Ok();
}

#else

Result<SaveMountGuard> SaveMountGuard::MountSwitchSave(std::uint64_t,
                                                       const std::array<std::uint64_t, 2>&) {
  return Result<SaveMountGuard>::Err("PLATFORM_UNAVAILABLE",
                                     "Switch save:/ 挂载仅在 Horizon OS 上可用");
}

Result<void> SaveMountGuard::Commit() { return Result<void>::Ok(); }

#endif

Result<SaveMountGuard> SaveMountGuard::FromHostDirectory(std::string root_path) {
  std::error_code ec;
  const fs::file_status st = fs::status(root_path, ec);
  if (ec || !fs::is_directory(st)) {
    return Result<SaveMountGuard>::Err("IO_ERROR", "宿主机存档目录不存在: " + root_path);
  }
  return Result<SaveMountGuard>::Ok(SaveMountGuard(std::move(root_path), false));
}

std::string MakeTimestampBackupId() {
  const std::time_t now = std::time(nullptr);
  std::tm utc_tm{};
  gmtime_r(&now, &utc_tm);
  char buf[20] = {};
  std::strftime(buf, sizeof(buf), "%Y%m%d_%H%M%S", &utc_tm);
  return std::string(buf);
}

Result<std::vector<FileEntry>> ScanSaveDirectory(const std::string& root_dir) {
  std::error_code ec;
  const fs::path root_path(root_dir);
  const fs::file_status root_st = fs::status(root_path, ec);
  if (ec || !fs::is_directory(root_st)) {
    return Result<std::vector<FileEntry>>::Err("IO_ERROR", "存档根目录不存在: " + root_dir);
  }

  std::vector<FileEntry> entries;
  std::uint64_t total_bytes = 0;

  fs::recursive_directory_iterator it(root_path, fs::directory_options::skip_permission_denied, ec);
  if (ec) {
    return Result<std::vector<FileEntry>>::Err("IO_ERROR", "无法扫描存档目录: " + root_dir);
  }

  for (const fs::recursive_directory_iterator end; it != end; it.increment(ec)) {
    if (ec) {
      return Result<std::vector<FileEntry>>::Err("IO_ERROR", "遍历存档目录时发生错误: " + root_dir);
    }

    const fs::file_status st = it->symlink_status(ec);
    if (ec || fs::is_symlink(st)) {
      continue;
    }

    const fs::path rel = fs::relative(it->path(), root_path, ec);
    if (ec) {
      return Result<std::vector<FileEntry>>::Err("IO_ERROR",
                                                 "计算存档相对路径失败: " + it->path().string());
    }
    std::vector<std::string> segments = ExtractSegments(rel);
    if (!IsSafeRelativePath(segments)) {
      if (fs::is_directory(st)) {
        it.disable_recursion_pending();
      }
      continue;
    }

    if (entries.size() + 1 > kMaxFiles) {
      return Result<std::vector<FileEntry>>::Err("LIMIT_EXCEEDED", "存档文件与目录总数超过上限");
    }

    if (fs::is_directory(st)) {
      FileEntry dir_entry;
      dir_entry.path = std::move(segments);
      dir_entry.is_directory = true;
      entries.push_back(std::move(dir_entry));
      continue;
    }

    if (fs::is_regular_file(st)) {
      const std::uint64_t size_bytes = it->file_size(ec);
      if (ec) {
        return Result<std::vector<FileEntry>>::Err("IO_ERROR",
                                                   "读取文件大小失败: " + it->path().string());
      }
      if (size_bytes > kMaxFileBytes || total_bytes + size_bytes > kMaxTotalFileBytes) {
        return Result<std::vector<FileEntry>>::Err("LIMIT_EXCEEDED", "存档文件体积超过上限");
      }

      auto sha_res = ComputeFileSha256Hex(it->path().string());
      if (!sha_res.IsOk()) {
        return Result<std::vector<FileEntry>>::Err(sha_res.Error());
      }

      FileEntry file_entry;
      file_entry.path = std::move(segments);
      file_entry.is_directory = false;
      file_entry.size_bytes = size_bytes;
      file_entry.sha256 = std::move(sha_res).TakeValue();
      total_bytes += size_bytes;
      entries.push_back(std::move(file_entry));
    }
  }

  std::sort(entries.begin(), entries.end(), [](const FileEntry& a, const FileEntry& b) {
    return NormalizedPathKey(a.path) < NormalizedPathKey(b.path);
  });
  return Result<std::vector<FileEntry>>::Ok(std::move(entries));
}

Result<LocalBackupSummary> CreateProtectiveBackup(const std::string& save_root_dir,
                                                  const std::string& backups_root_dir,
                                                  const std::string& title_id_hex,
                                                  const std::string& backup_id) {
  if (!IsPortableSegment(title_id_hex) || !IsPortableSegment(backup_id)) {
    return Result<LocalBackupSummary>::Err("INVALID_PATH", "非法的备份目录名称参数");
  }

  std::error_code ec;
  const fs::path src_root(save_root_dir);
  if (!fs::is_directory(fs::status(src_root, ec)) || ec) {
    return Result<LocalBackupSummary>::Err("IO_ERROR", "待备份存档目录不存在: " + save_root_dir);
  }

  const fs::path backup_dir = fs::path(backups_root_dir) / title_id_hex / backup_id;
  auto copy_res = CopyTreeContents(src_root, backup_dir);
  if (!copy_res.IsOk()) {
    return Result<LocalBackupSummary>::Err(copy_res.Error());
  }

  LocalBackupSummary summary;
  summary.backup_id = backup_id;
  summary.full_path = backup_dir.string();
  summary.file_count = copy_res.Value().first;
  summary.total_bytes = copy_res.Value().second;
  return Result<LocalBackupSummary>::Ok(std::move(summary));
}

Result<std::vector<LocalBackupSummary>> ListLocalBackups(const std::string& backups_root_dir,
                                                         const std::string& title_id_hex) {
  if (!IsPortableSegment(title_id_hex)) {
    return Result<std::vector<LocalBackupSummary>>::Err("INVALID_PATH", "非法的 Title ID 路径段");
  }

  const fs::path title_dir = fs::path(backups_root_dir) / title_id_hex;
  std::error_code ec;
  if (!fs::exists(title_dir, ec) || ec) {
    return Result<std::vector<LocalBackupSummary>>::Ok({});
  }
  if (!fs::is_directory(fs::status(title_dir, ec)) || ec) {
    return Result<std::vector<LocalBackupSummary>>::Err("IO_ERROR",
                                                        "备份路径不是目录: " + title_dir.string());
  }

  std::vector<LocalBackupSummary> backups;
  fs::directory_iterator dir_it(title_dir, ec);
  if (ec) {
    return Result<std::vector<LocalBackupSummary>>::Err("IO_ERROR",
                                                        "读取保护备份目录失败: " + title_dir.string());
  }

  for (const fs::directory_iterator end; dir_it != end; dir_it.increment(ec)) {
    if (ec) {
      break;
    }
    const fs::file_status st = dir_it->symlink_status(ec);
    if (ec || fs::is_symlink(st) || !fs::is_directory(st)) {
      continue;
    }

    const std::string id = dir_it->path().filename().string();
    if (!IsPortableSegment(id)) {
      continue;
    }

    std::size_t file_count = 0;
    std::uint64_t total_bytes = 0;
    fs::recursive_directory_iterator file_it(
        dir_it->path(), fs::directory_options::skip_permission_denied, ec);
    for (const fs::recursive_directory_iterator file_end; !ec && file_it != file_end;
         file_it.increment(ec)) {
      const fs::file_status entry_st = file_it->symlink_status(ec);
      if (!ec && !fs::is_symlink(entry_st) && fs::is_regular_file(entry_st)) {
        const std::uint64_t size_bytes = file_it->file_size(ec);
        if (!ec) {
          ++file_count;
          total_bytes += size_bytes;
        }
      }
    }

    LocalBackupSummary summary;
    summary.backup_id = id;
    summary.full_path = dir_it->path().string();
    summary.file_count = file_count;
    summary.total_bytes = total_bytes;
    backups.push_back(std::move(summary));
  }

  std::sort(backups.begin(), backups.end(),
            [](const LocalBackupSummary& a, const LocalBackupSummary& b) {
              return a.backup_id > b.backup_id;
            });
  return Result<std::vector<LocalBackupSummary>>::Ok(std::move(backups));
}

Result<void> DeleteLocalBackup(const std::string& backups_root_dir,
                               const std::string& title_id_hex,
                               const std::string& backup_id) {
  if (!IsPortableSegment(title_id_hex) || !IsPortableSegment(backup_id)) {
    return Result<void>::Err("INVALID_PATH", "非法的备份目录名称参数");
  }
  const fs::path backup_dir = fs::path(backups_root_dir) / title_id_hex / backup_id;
  std::error_code ec;
  const fs::file_status st = fs::symlink_status(backup_dir, ec);
  if (ec || fs::is_symlink(st) || !fs::is_directory(st)) {
    return Result<void>::Err("IO_ERROR", "指定的本地备份目录不存在或无效: " + backup_id);
  }
  fs::remove_all(backup_dir, ec);
  if (ec) {
    return Result<void>::Err("IO_ERROR", "删除本地备份失败: " + backup_id);
  }
  return Result<void>::Ok();
}

Result<std::size_t> RotateLocalBackups(const std::string& backups_root_dir,
                                       const std::string& title_id_hex,
                                       std::size_t keep_count) {
  if (!IsPortableSegment(title_id_hex)) {
    return Result<std::size_t>::Err("INVALID_PATH", "非法的 Title ID 路径段");
  }
  if (keep_count < kMinLocalBackupKeepCount || keep_count > kMaxLocalBackupKeepCount) {
    return Result<std::size_t>::Err("INVALID_ARGUMENT", "本地备份保留份数超出允许范围");
  }
  auto list_res = ListLocalBackups(backups_root_dir, title_id_hex);
  if (!list_res.IsOk()) {
    return Result<std::size_t>::Err(list_res.Error());
  }
  const auto& backups = list_res.Value();
  std::size_t removed = 0;
  for (std::size_t i = keep_count; i < backups.size(); ++i) {
    const auto del_res =
        DeleteLocalBackup(backups_root_dir, title_id_hex, backups[i].backup_id);
    if (!del_res.IsOk()) {
      return Result<std::size_t>::Err(del_res.Error());
    }
    ++removed;
  }
  return Result<std::size_t>::Ok(removed);
}

Result<void> ApplyStagedDownloadToSaveDir(const std::string& save_root_dir,
                                          const std::string& staging_dir,
                                          const SyncPlan& plan,
                                          const std::string& backups_root_dir,
                                          const std::string& title_id_hex,
                                          const std::string& backup_id,
                                          const std::function<Result<void>()>& commit_save_fn) {
  std::error_code ec;
  if (!fs::is_directory(fs::status(save_root_dir, ec)) || ec) {
    return Result<void>::Err("IO_ERROR", "目标存档目录不存在: " + save_root_dir);
  }

  // 写入任何文件前先逐项核验暂存区文件完整性，失败即中止且不触发写前备份或修改 save:/。
  for (const auto& item : plan.download_files) {
    if (!IsSafeRelativePath(item.path)) {
      return Result<void>::Err("INVALID_PATH", "待写入文件路径包含非法路径段");
    }
    const fs::path staged_path = ResolveUnderRoot(staging_dir, item.path);
    const fs::file_status st = fs::symlink_status(staged_path, ec);
    if (ec || fs::is_symlink(st) || !fs::is_regular_file(st)) {
      return Result<void>::Err("STAGED_FILE_MISSING",
                               "暂存区缺少待写入文件: " + staged_path.string());
    }
    const std::uint64_t staged_size = fs::file_size(staged_path, ec);
    if (ec || staged_size != item.size_bytes) {
      return Result<void>::Err("STAGED_SIZE_MISMATCH",
                               "暂存区文件体积核对失败: " + staged_path.string());
    }
  }

  const auto backup_res =
      CreateProtectiveBackup(save_root_dir, backups_root_dir, title_id_hex, backup_id);
  if (!backup_res.IsOk()) {
    return Result<void>::Err(backup_res.Error());
  }

  for (const auto& dir_segments : plan.create_directories) {
    if (!IsSafeRelativePath(dir_segments)) {
      return Result<void>::Err("INVALID_PATH", "待创建目录包含非法路径段");
    }
    const fs::path dst_dir = ResolveUnderRoot(save_root_dir, dir_segments);
    fs::create_directories(dst_dir, ec);
    if (ec) {
      return Result<void>::Err("IO_ERROR", "创建存档子目录失败: " + dst_dir.string());
    }
  }

  for (const auto& item : plan.download_files) {
    const fs::path src = ResolveUnderRoot(staging_dir, item.path);
    const fs::path dst = ResolveUnderRoot(save_root_dir, item.path);
    const auto copy_res = CopyFileVerified(src, dst, item.size_bytes);
    if (!copy_res.IsOk()) {
      return copy_res;
    }
  }

  if (plan.should_delete_extras) {
    for (const auto& file_segments : plan.delete_files) {
      if (!IsSafeRelativePath(file_segments)) {
        continue;
      }
      fs::remove(ResolveUnderRoot(save_root_dir, file_segments), ec);
    }
    for (const auto& dir_segments : plan.delete_directories) {
      if (!IsSafeRelativePath(dir_segments)) {
        continue;
      }
      fs::remove_all(ResolveUnderRoot(save_root_dir, dir_segments), ec);
    }
  }

  if (commit_save_fn) {
    return commit_save_fn();
  }
  return Result<void>::Ok();
}

Result<void> RestoreLocalBackupToSaveDir(const std::string& save_root_dir,
                                         const std::string& backup_dir,
                                         const std::string& backups_root_dir,
                                         const std::string& title_id_hex,
                                         const std::string& pre_restore_backup_id,
                                         const std::function<Result<void>()>& commit_save_fn) {
  std::error_code ec;
  if (!fs::is_directory(fs::status(backup_dir, ec)) || ec) {
    return Result<void>::Err("IO_ERROR", "指定本地备份目录不存在: " + backup_dir);
  }
  if (!fs::is_directory(fs::status(save_root_dir, ec)) || ec) {
    return Result<void>::Err("IO_ERROR", "目标存档目录不存在: " + save_root_dir);
  }

  const auto pre_backup_res = CreateProtectiveBackup(save_root_dir, backups_root_dir, title_id_hex,
                                                     pre_restore_backup_id);
  if (!pre_backup_res.IsOk()) {
    return Result<void>::Err(pre_backup_res.Error());
  }

  const auto clear_res = ClearDirectoryChildren(save_root_dir);
  if (!clear_res.IsOk()) {
    return clear_res;
  }

  const auto copy_res = CopyTreeContents(backup_dir, save_root_dir);
  if (!copy_res.IsOk()) {
    return Result<void>::Err(copy_res.Error());
  }

  if (commit_save_fn) {
    return commit_save_fn();
  }
  return Result<void>::Ok();
}

Result<SwitchCloudConfig> LoadConfigFile(const std::string& config_path) {
  auto text_res = ReadTextFile(config_path);
  if (!text_res.IsOk()) {
    return Result<SwitchCloudConfig>::Err(text_res.Error());
  }
  auto config_res = ParseSwitchCloudConfig(text_res.Value());
  if (!config_res.IsOk()) {
    return config_res;
  }
  SwitchCloudConfig config = std::move(config_res).TakeValue();
  if (config.ca_cert_path.empty()) {
    config.ca_cert_path = kDefaultCaCertPath;
  }
  return Result<SwitchCloudConfig>::Ok(std::move(config));
}

Result<CloudSyncState> LoadStateFile(const std::string& state_path) {
  std::error_code ec;
  if (!fs::exists(state_path, ec) || ec) {
    return Result<CloudSyncState>::Ok(CloudSyncState{});
  }
  auto text_res = ReadTextFile(state_path);
  if (!text_res.IsOk()) {
    return Result<CloudSyncState>::Err(text_res.Error());
  }
  return ParseSyncState(text_res.Value());
}

Result<void> SaveStateFile(const std::string& state_path, const CloudSyncState& state) {
  const fs::path target_path(state_path);
  std::error_code ec;
  if (target_path.has_parent_path()) {
    fs::create_directories(target_path.parent_path(), ec);
    if (ec) {
      return Result<void>::Err("IO_ERROR",
                               "创建状态文件父目录失败: " + target_path.parent_path().string());
    }
  }

  const fs::path tmp_path(state_path + ".tmp");
  {
    std::ofstream ofs(tmp_path, std::ios::binary | std::ios::trunc);
    if (!ofs.is_open()) {
      return Result<void>::Err("IO_ERROR", "无法写入临时状态文件: " + tmp_path.string());
    }
    const std::string serialized = SerializeSyncState(state);
    ofs.write(serialized.data(), static_cast<std::streamsize>(serialized.size()));
    ofs.flush();
    if (!ofs.good()) {
      return Result<void>::Err("IO_ERROR", "刷新状态文件写入缓冲区失败: " + tmp_path.string());
    }
  }

  fs::rename(tmp_path, target_path, ec);
  if (ec) {
    fs::remove(tmp_path, ec);
    return Result<void>::Err("IO_ERROR", "原子替换状态文件失败: " + state_path);
  }
  return Result<void>::Ok();
}

void CleanupDirectoryBestEffort(const std::string& dir_path) {
  std::error_code ec;
  fs::remove_all(dir_path, ec);
}

}  // namespace savedata_sync::sw
