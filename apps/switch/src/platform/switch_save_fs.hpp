#ifndef SAVEDATA_SYNC_SW_PLATFORM_SWITCH_SAVE_FS_HPP_
#define SAVEDATA_SYNC_SW_PLATFORM_SWITCH_SAVE_FS_HPP_

#include <array>
#include <cstdint>
#include <functional>
#include <string>
#include <vector>

#include "core/cloud_models.hpp"

namespace savedata_sync::sw {

/// Switch 存档挂载设备名，与 `fsdevMountSaveData` / `fsdevCommitDevice` 一致。
constexpr const char* kSaveMountName = "save";
/// Switch SD 卡配置与状态根目录。
constexpr const char* kDefaultConfigDir = "sdmc:/config/galgame-cloud-sync";
/// Switch SD 卡配置文件默认路径。
constexpr const char* kDefaultConfigPath = "sdmc:/config/galgame-cloud-sync/config.json";
/// Switch SD 卡同步状态文件默认路径。
constexpr const char* kDefaultStatePath = "sdmc:/config/galgame-cloud-sync/state.json";
/// Switch SD 卡本地保护备份根目录。
constexpr const char* kDefaultBackupsRoot = "sdmc:/config/galgame-cloud-sync/backups";
/// Switch SD 卡下载校验暂存根目录。
constexpr const char* kDefaultStagingRoot = "sdmc:/config/galgame-cloud-sync/staging";
/// Switch SD 卡默认 Mozilla CA 根证书路径。
constexpr const char* kDefaultCaCertPath = "sdmc:/switch/galgame-cloud-sync/cacert.pem";

/// SD 卡保护备份摘要信息。
struct LocalBackupSummary {
  std::string backup_id;
  std::string full_path;
  std::size_t file_count = 0;
  std::uint64_t total_bytes = 0;
};

/**
 * @brief RAII 管理 Switch 存档分区（或宿主机测试目录）的挂载与卸载周期。
 *
 * 移动语义保证同一时间只有最后一个活跃所有者在析构时调用 `fsdevUnmountDevice`；
 * 析构函数不抛出异常。
 */
class SaveMountGuard {
 public:
  /** @brief 在 Horizon OS 上以指定账号 UID 挂载目标游戏的 `save:/` 分区。 */
  [[nodiscard]] static Result<SaveMountGuard> MountSwitchSave(
      std::uint64_t title_id,
      const std::array<std::uint64_t, 2>& uid);

  /** @brief 包装已存在的宿主机目录（用于单元测试，不触发 `libnx` 挂载调用）。 */
  [[nodiscard]] static Result<SaveMountGuard> FromHostDirectory(std::string root_path);

  ~SaveMountGuard();
  SaveMountGuard(const SaveMountGuard&) = delete;
  SaveMountGuard& operator=(const SaveMountGuard&) = delete;
  SaveMountGuard(SaveMountGuard&& other) noexcept;
  SaveMountGuard& operator=(SaveMountGuard&& other) noexcept;

  /** @brief 返回当前挂载根目录路径。 */
  [[nodiscard]] const std::string& RootPath() const { return root_path_; }

  /** @brief 提交当前挂载存档设备的写入日志；宿主机目录包装直接返回成功。 */
  [[nodiscard]] Result<void> Commit();

 private:
  SaveMountGuard(std::string root_path, bool is_switch_mounted);

  void Release() noexcept;

  std::string root_path_;
  bool is_switch_mounted_ = false;
};

/** @brief 生成 UTC 时间格式（`YYYYMMDD_HHMMSS`）的本地保护备份目录名。 */
[[nodiscard]] std::string MakeTimestampBackupId();

/**
 * @brief 递归扫描存档目录并计算全部普通文件的流式 SHA-256。
 *
 * 自动跳过符号链接、`.nomedia` 及不符合跨端安全路径规则的条目；
 * 若条目总数超过 `kMaxFiles`、单文件超过 `kMaxFileBytes` 或总大小超过 `kMaxTotalFileBytes`，
 * 返回 `LIMIT_EXCEEDED` 错误。
 */
[[nodiscard]] Result<std::vector<FileEntry>> ScanSaveDirectory(const std::string& root_dir);

/**
 * @brief 将当前 `save_root_dir` 完整复制到 `<backups_root_dir>/<title_id_hex>/<backup_id>`。
 *
 * 若 `title_id_hex` 或 `backup_id` 不满足安全单段路径规则或写入/校验失败，返回错误。
 */
[[nodiscard]] Result<LocalBackupSummary> CreateProtectiveBackup(
    const std::string& save_root_dir,
    const std::string& backups_root_dir,
    const std::string& title_id_hex,
    const std::string& backup_id);

/**
 * @brief 列出指定游戏已存在的 SD 卡保护备份并按 `backup_id` 降序排列。
 *
 * 游戏备份目录尚不存在时返回空列表。
 */
[[nodiscard]] Result<std::vector<LocalBackupSummary>> ListLocalBackups(
    const std::string& backups_root_dir,
    const std::string& title_id_hex);

/**
 * @brief 删除指定游戏的一份 SD 卡保护/手动备份。
 *
 * 校验 `title_id_hex` 与 `backup_id` 为安全单段路径且目标为非符号链接目录后递归删除。
 */
[[nodiscard]] Result<void> DeleteLocalBackup(const std::string& backups_root_dir,
                                             const std::string& title_id_hex,
                                             const std::string& backup_id);

/**
 * @brief 按最新优先顺序保留最多 `keep_count` 份 SD 卡备份，删除更早的轮次并返回删除份数。
 */
[[nodiscard]] Result<std::size_t> RotateLocalBackups(const std::string& backups_root_dir,
                                                     const std::string& title_id_hex,
                                                     std::size_t keep_count);

/**
 * @brief 将已完成 SHA-256 校验的暂存文件安全写入存档目录。
 *
 * 先逐项核对 `staging_dir` 文件存在性与字节数（任意缺失或尺寸不符直接中止而不触碰 `save_root_dir`），
 * 随后创建 SD 卡写前保护备份、写入目标文件、按需清理多余条目并调用 `commit_save_fn`。
 */
[[nodiscard]] Result<void> ApplyStagedDownloadToSaveDir(
    const std::string& save_root_dir,
    const std::string& staging_dir,
    const SyncPlan& plan,
    const std::string& backups_root_dir,
    const std::string& title_id_hex,
    const std::string& backup_id,
    const std::function<Result<void>()>& commit_save_fn);

/**
 * @brief 将本地保护备份恢复到存档目录，并在覆盖前生成一次恢复前保护备份。
 *
 * @param pre_restore_backup_id 覆盖前生成保护备份所用的目录名。
 * @param commit_save_fn 全部文件写回后执行的设备提交回调。
 */
[[nodiscard]] Result<void> RestoreLocalBackupToSaveDir(
    const std::string& save_root_dir,
    const std::string& backup_dir,
    const std::string& backups_root_dir,
    const std::string& title_id_hex,
    const std::string& pre_restore_backup_id,
    const std::function<Result<void>()>& commit_save_fn);

/** @brief 读取并解析 `config.json`；未显式填写 `caCertPath` 时回落为 `kDefaultCaCertPath`。 */
[[nodiscard]] Result<SwitchCloudConfig> LoadConfigFile(const std::string& config_path);

/** @brief 读取并解析 `state.json`；文件尚不存在时返回空状态。 */
[[nodiscard]] Result<CloudSyncState> LoadStateFile(const std::string& state_path);

/** @brief 通过临时文件写出并原子重命名保存 `state.json`。 */
[[nodiscard]] Result<void> SaveStateFile(const std::string& state_path,
                                         const CloudSyncState& state);

/** @brief 尽力删除临时目录及内部全部文件；忽略清理失败。 */
void CleanupDirectoryBestEffort(const std::string& dir_path);

}  // namespace savedata_sync::sw

#endif
