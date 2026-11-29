#ifndef SAVEDATA_SYNC_SW_CORE_CLOUD_MODELS_HPP_
#define SAVEDATA_SYNC_SW_CORE_CLOUD_MODELS_HPP_

#include <cstdint>
#include <map>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace savedata_sync::sw {

/// 云同步 REST 协议版本。
constexpr int kCloudProtocolVersion = 1;
/// 单款游戏允许的最大文件数，与服务端 `BATCH_LIMITS.maxFiles` 一致。
constexpr std::size_t kMaxFiles = 1024;
/// 单个存档文件大小上限（字节），与服务端 `BATCH_LIMITS.maxFileBytes` 一致。
constexpr std::uint64_t kMaxFileBytes = 256ULL * 1024ULL * 1024ULL;
/// 单次同步事务允许写入的总字节上限。
constexpr std::uint64_t kMaxTotalFileBytes = 1024ULL * 1024ULL * 1024ULL;
/// 游戏名与服务器名称最大长度（字节/UTF-16 对齐上限）。
constexpr std::size_t kMaxNameLength = 128;
/// Bearer Token 最大长度。
constexpr std::size_t kMaxTokenLength = 512;
/// 单个路径段最大字节长度，与共享包规则对齐。
constexpr std::size_t kMaxSegmentBytes = 255;
/// SD 卡本地备份默认保留份数。
constexpr std::size_t kDefaultLocalBackupKeepCount = 10;
/// SD 卡本地备份允许设置的最小保留份数。
constexpr std::size_t kMinLocalBackupKeepCount = 1;
/// SD 卡本地备份允许设置的最大保留份数。
constexpr std::size_t kMaxLocalBackupKeepCount = 4096;

/// 云同步客户端与服务端共用的操作错误说明。
struct OperationError {
  std::string code;
  std::string message;
  bool can_retry = false;
};

/**
 * @brief 表示带业务错误的同步操作结果。
 *
 * @tparam T 成功载荷类型。
 */
template <typename T>
class Result {
 public:
  /** @brief 构造成功结果。 */
  [[nodiscard]] static Result<T> Ok(T value) { return Result<T>(std::move(value)); }

  /** @brief 构造失败结果。 */
  [[nodiscard]] static Result<T> Err(OperationError error) { return Result<T>(std::move(error)); }

  /** @brief 构造失败结果。 */
  [[nodiscard]] static Result<T> Err(std::string code, std::string message, bool can_retry = false) {
    return Result<T>(OperationError{std::move(code), std::move(message), can_retry});
  }

  /** @brief 是否成功。 */
  [[nodiscard]] bool IsOk() const { return value_.has_value(); }

  /** @brief 读取成功结果；调用前须确保 IsOk() 为 true。 */
  [[nodiscard]] const T& Value() const& { return *value_; }

  /** @brief 移动取出成功结果；调用前须确保 IsOk() 为 true。 */
  [[nodiscard]] T&& TakeValue() && { return std::move(*value_); }

  /** @brief 读取失败信息；调用前须确保 IsOk() 为 false。 */
  [[nodiscard]] const OperationError& Error() const& { return error_; }

 private:
  explicit Result(T value) : value_(std::move(value)) {}
  explicit Result(OperationError error) : error_(std::move(error)) {}

  std::optional<T> value_;
  OperationError error_;
};

/// Result<void> 特化，仅表达成功或错误。
template <>
class Result<void> {
 public:
  /** @brief 构造成功结果。 */
  [[nodiscard]] static Result<void> Ok() { return Result<void>(true, OperationError{}); }

  /** @brief 构造失败结果。 */
  [[nodiscard]] static Result<void> Err(OperationError error) {
    return Result<void>(false, std::move(error));
  }

  /** @brief 构造失败结果。 */
  [[nodiscard]] static Result<void> Err(std::string code, std::string message,
                                        bool can_retry = false) {
    return Result<void>(false, OperationError{std::move(code), std::move(message), can_retry});
  }

  /** @brief 是否成功。 */
  [[nodiscard]] bool IsOk() const { return ok_; }

  /** @brief 读取失败信息；调用前须确保 IsOk() 为 false。 */
  [[nodiscard]] const OperationError& Error() const& { return error_; }

 private:
  Result(bool ok, OperationError error) : ok_(ok), error_(std::move(error)) {}

  bool ok_ = false;
  OperationError error_;
};

/// Switch SD 卡保存的云服务器与别名映射配置。
struct SwitchCloudConfig {
  std::string server_name;
  std::string base_url;
  std::string token;
  std::string ca_cert_path;
  /// 每个游戏保留的 SD 卡保护与手动备份最大份数。
  std::size_t local_backup_keep_count = kDefaultLocalBackupKeepCount;
  /// Title ID（16 位十六进制）到目标云端游戏名称的显式别名映射。
  std::map<std::string, std::string> title_aliases;
};

/// `/api/v1/health` 返回的服务端信息。
struct CloudHealthInfo {
  int cloud_protocol_version = 0;
  std::string server_id;
  std::string server_name;
  std::int64_t backup_keep_count = 0;
};

/// 云端游戏摘要信息。
struct CloudGameSummary {
  std::string game_id;
  std::string name;
  std::int64_t revision = 0;
  std::int64_t updated_at = 0;
  std::int64_t file_count = 0;
  std::int64_t total_bytes = 0;
  std::optional<std::string> poster_hash;
  /// 启用的云端存档转换工具标识；未启用时为空。
  std::optional<std::string> converter_id;
};

/// 服务端在上传或回滚后自动转换另一平台存档的结果。
struct CloudConversionOutcome {
  std::string converter_id;
  std::string source_platform;
  std::string target_platform;
  std::string status;
  std::int64_t converted_records = 0;
  std::int64_t failed_records = 0;
  std::optional<std::string> message;
};

/// 扫描快照中的文件或目录条目。
struct FileEntry {
  /// 相对路径段列表，已按跨端规则校验。
  std::vector<std::string> path;
  bool is_directory = false;
  std::uint64_t size_bytes = 0;
  std::optional<std::int64_t> modified_at;
  /// 本机实测或缓存匹配的 SHA-256（64 位小写十六进制）；未知时为空字符串。
  std::string sha256;
};

/// 云端游戏当前快照与版本号。
struct CloudSnapshot {
  std::string game_id;
  std::int64_t revision = 0;
  std::int64_t observed_at = 0;
  std::vector<FileEntry> entries;
};

/// 云端单轮历史备份摘要。
struct CloudBackupSummary {
  std::string backup_id;
  std::int64_t created_at = 0;
  std::string reason;
  std::int64_t file_count = 0;
  std::int64_t total_bytes = 0;
};

/// 服务端已发现的单个存档转换工具摘要。
struct CloudConverterInfo {
  std::string id;
  std::string name;
  std::optional<std::string> version;
  std::optional<std::string> description;
};

/// 服务端存档转换工具列表与仓库状态。
struct CloudConverterCatalog {
  std::vector<CloudConverterInfo> converters;
  std::optional<std::string> repo_url;
  std::optional<std::string> git_commit;
  std::optional<std::int64_t> updated_at;
  bool can_update = false;
};

/// 云端单轮历史备份中的单个文件清单项。
struct CloudBackupFileEntry {
  std::string file_id;
  std::vector<std::string> path;
  std::uint64_t size_bytes = 0;
  std::optional<std::int64_t> modified_at;
};

/// 云端单轮历史备份的完整清单。
struct CloudBackupManifest {
  std::string backup_id;
  std::int64_t created_at = 0;
  std::string reason;
  std::vector<CloudBackupFileEntry> files;
};

/// 本机已记录的某个文件同步基线（用于不依赖不可靠 `mtime` 的差异比较）。
struct CachedFileRecord {
  std::uint64_t size_bytes = 0;
  std::string sha256;
};

/// 单款游戏在 SD 卡 `state.json` 保存的最近一次同步状态。
struct GameSyncRecord {
  std::string cloud_game_id;
  std::int64_t revision = 0;
  /// 键为归一化相对路径（`/` 拼接，ascii 小写）。
  std::map<std::string, CachedFileRecord> files;
};

/// SD 卡 `state.json` 中的全部游戏同步状态。
struct CloudSyncState {
  /// 键为规范化后的云端游戏名称或 Title ID。
  std::map<std::string, GameSyncRecord> games;
};

/// 同步方向。
enum class SyncDirection {
  kLocalToCloud,
  kCloudToLocal,
};

/// 待上传文件描述。
struct UploadFilePlanItem {
  std::vector<std::string> path;
  std::uint64_t size_bytes = 0;
  std::optional<std::int64_t> modified_at;
  std::string sha256;
};

/// 待下载文件描述。
struct DownloadFilePlanItem {
  std::vector<std::string> path;
  std::uint64_t size_bytes = 0;
  std::optional<std::int64_t> modified_at;
};

/// 基于文件大小与 SHA-256 计算得到的差异同步计划。
struct SyncPlan {
  SyncDirection direction = SyncDirection::kLocalToCloud;
  bool should_delete_extras = false;
  std::vector<std::vector<std::string>> create_directories;
  std::vector<UploadFilePlanItem> upload_files;
  std::vector<DownloadFilePlanItem> download_files;
  std::vector<std::vector<std::string>> delete_files;
  std::vector<std::vector<std::string>> delete_directories;
  std::size_t skipped_count = 0;
  std::uint64_t total_transfer_bytes = 0;
};

/// 事务提交成功返回的版本与云端备份摘要。
struct CloudCommitResult {
  std::int64_t revision = 0;
  std::optional<std::string> backup_id;
  std::int64_t updated_at = 0;
  std::optional<CloudConversionOutcome> conversion;
};

/// 云端备份回滚结果。
struct CloudRestoreResult {
  std::int64_t revision = 0;
  std::optional<std::string> protection_backup_id;
  std::int64_t updated_at = 0;
  std::optional<CloudConversionOutcome> conversion;
};

}  // namespace savedata_sync::sw

#endif
