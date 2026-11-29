#ifndef SAVEDATA_SYNC_SW_CORE_CLOUD_CLIENT_HPP_
#define SAVEDATA_SYNC_SW_CORE_CLOUD_CLIENT_HPP_

#include <functional>
#include <optional>
#include <string>
#include <vector>

#include "core/cloud_models.hpp"
#include "core/http_transport.hpp"
#include "core/json_codec.hpp"

namespace savedata_sync::sw {

/** @brief 进度回调：传入已完成文件数、总文件数与当前文件相对路径。 */
using CloudProgressCallback = std::function<void(std::size_t completed, std::size_t total,
                                                 const std::string& current_path)>;

/**
 * @brief 自托管云同步 REST v1 客户端（不持有 `HttpTransport` 所有权）。
 */
class CloudClient {
 public:
  /**
   * @brief 构造客户端实例。
   *
   * @param config 服务器地址与 Bearer Token 配置（须先经 NormalizeCloudBaseUrl 规范化）。
   * @param transport 生命周期覆盖本对象的传输实现。
   */
  CloudClient(SwitchCloudConfig config, HttpTransport& transport);

  /** @brief 请求 `/api/v1/health`，校对 `kCloudProtocolVersion`。 */
  [[nodiscard]] Result<CloudHealthInfo> CheckHealth();

  /** @brief 列出云服务端自动发现的存档转换工具目录与仓库状态。 */
  [[nodiscard]] Result<CloudConverterCatalog> ListConverters();

  /** @brief 触发云服务端从配置仓库在线拉取更新存档转换工具并返回最新目录。 */
  [[nodiscard]] Result<CloudConverterCatalog> UpdateConverters();

  /** @brief 列出当前用户云端全部游戏摘要。 */
  [[nodiscard]] Result<std::vector<CloudGameSummary>> ListGames();

  /** @brief 在云端新建游戏目录（初始版本为 0）；若重名服务端返回 `name-conflict`。 */
  [[nodiscard]] Result<CloudGameSummary> CreateGame(const std::string& name);

  /** @brief 重命名指定云端游戏；若名称冲突或非法返回错误。 */
  [[nodiscard]] Result<CloudGameSummary> RenameGame(const std::string& game_id,
                                                    const std::string& name);

  /** @brief 为指定云端游戏设置或取消（传 `std::nullopt`）存档转换工具。 */
  [[nodiscard]] Result<CloudGameSummary> SetGameConverter(
      const std::string& game_id,
      const std::optional<std::string>& converter_id);

  /** @brief 删除指定云端游戏及其全部当前存档、备份与封面。 */
  [[nodiscard]] Result<void> DeleteGame(const std::string& game_id);

  /** @brief 按规范化名称查找既有云端游戏，不存在时自动新建；并发冲突时重新读取返回匹配项。 */
  [[nodiscard]] Result<CloudGameSummary> FindOrCreateGame(const std::string& name);

  /** @brief 扫描云端指定游戏的当前目录快照与版本号。 */
  [[nodiscard]] Result<CloudSnapshot> GetSnapshot(const std::string& game_id);

  /**
   * @brief 按差异计划向云端发起事务上传、逐文件传输并提交。
   *
   * 任意文件上传或提交前失败时会尽最大努力取消暂存事务。
   */
  [[nodiscard]] Result<CloudCommitResult> UploadByPlan(
      const std::string& game_id,
      std::int64_t expected_revision,
      bool should_backup,
      const std::string& local_root_dir,
      const SyncPlan& plan,
      const CloudProgressCallback& on_progress = nullptr);

  /**
   * @brief 按差异计划下载全部云端变更文件到 `staging_dir` 下，返回各索引对应的暂存文件绝对路径。
   *
   * 每个文件都会校验 `x-cloud-sha256` 响应头，不匹配或版本冲突时返回错误。
   */
  [[nodiscard]] Result<std::vector<std::string>> DownloadByPlan(
      const std::string& game_id,
      std::int64_t expected_revision,
      const std::string& staging_dir,
      const SyncPlan& plan,
      const CloudProgressCallback& on_progress = nullptr);

  /** @brief 列出云端指定游戏的已完成历史备份轮次。 */
  [[nodiscard]] Result<std::vector<CloudBackupSummary>> ListBackups(const std::string& game_id);

  /** @brief 读取云端指定历史备份轮次的完整文件清单。 */
  [[nodiscard]] Result<CloudBackupManifest> GetBackupManifest(const std::string& game_id,
                                                              const std::string& backup_id);

  /** @brief 删除云端指定的历史备份轮次。 */
  [[nodiscard]] Result<void> DeleteBackup(const std::string& game_id,
                                          const std::string& backup_id);

  /**
   * @brief 按备份清单逐文件下载云端历史备份到 `staging_dir` 下，返回各文件对应的暂存路径。
   *
   * 每个文件均校验协议版本与 `x-cloud-sha256` 响应头；失败时删除未完成临时文件并中止。
   */
  [[nodiscard]] Result<std::vector<std::string>> DownloadBackupByManifest(
      const std::string& game_id,
      const std::string& backup_id,
      const std::string& staging_dir,
      const CloudBackupManifest& manifest,
      const CloudProgressCallback& on_progress = nullptr);

  /** @brief 在云端将指定游戏回滚到某一历史备份版本（服务端自动创建保护备份）。 */
  [[nodiscard]] Result<CloudRestoreResult> RestoreBackupOnCloud(const std::string& game_id,
                                                                const std::string& backup_id,
                                                                std::int64_t expected_revision);

 private:
  [[nodiscard]] std::map<std::string, std::string> AuthHeaders(bool has_json_body) const;
  [[nodiscard]] Result<JsonValue> ExpectJsonEnvelope(const HttpResponse& response);
  [[nodiscard]] Result<void> DownloadVerifiedFile(const std::string& url,
                                                  const std::string& dest,
                                                  const std::string& rel);

  SwitchCloudConfig config_;
  HttpTransport& transport_;
};

}  // namespace savedata_sync::sw

#endif
