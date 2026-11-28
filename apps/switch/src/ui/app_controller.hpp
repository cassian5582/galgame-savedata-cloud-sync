#ifndef SAVEDATA_SYNC_SW_UI_APP_CONTROLLER_HPP_
#define SAVEDATA_SYNC_SW_UI_APP_CONTROLLER_HPP_

#include <array>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "core/cloud_client.hpp"
#include "core/cloud_models.hpp"
#include "core/http_transport.hpp"
#include "platform/switch_library.hpp"
#include "platform/switch_save_fs.hpp"

namespace savedata_sync::sw {

/// Switch 端界面视图状态。
enum class UiScreen {
  kGameList,
  kGameDetail,
  kBackups,
  kConfirmAction,
  kStatusLog,
};

/// 抽象手柄与导航按键事件（与具体底层输入库解耦）。
enum class UiButton {
  kUp,
  kDown,
  kLeft,
  kRight,
  kConfirm,
  kBack,
  kActionX,
  kActionY,
  kShoulderL,
  kShoulderR,
  kPlus,
};

/// 二次确认弹窗关联的高风险操作类型。
enum class PendingActionKind {
  kNone,
  kUploadToCloud,
  kDownloadToSwitch,
  kRestoreLocalBackup,
  kRestoreCloudBackup,
};

/// 本机已安装游戏与云端游戏目录的匹配条目。
struct MatchedGameItem {
  std::optional<SwitchTitleInfo> local_title;
  std::optional<CloudGameSummary> cloud_game;
  std::string display_name;
  std::string normalized_key;
  bool is_alias_matched = false;
};

/// 选中游戏的本地扫描、云端快照、差异计划与双端备份列表。
struct GameInspection {
  std::vector<FileEntry> local_entries;
  std::optional<CloudSnapshot> remote_snapshot;
  std::optional<SyncPlan> upload_plan;
  std::optional<SyncPlan> download_plan;
  std::vector<LocalBackupSummary> local_backups;
  std::vector<CloudBackupSummary> cloud_backups;
};

/// 控制器运行所需的平台路径与服务工厂依赖。
struct AppEnvironment {
  std::string config_path = kDefaultConfigPath;
  std::string state_path = kDefaultStatePath;
  std::string backups_root = kDefaultBackupsRoot;
  std::string staging_root = kDefaultStagingRoot;
  std::function<Result<SwitchAccountInfo>()> select_account;
  std::function<Result<std::vector<SwitchTitleInfo>>(const std::map<std::string, std::string>&)>
      list_titles;
  std::function<Result<SaveMountGuard>(std::uint64_t, const std::array<std::uint64_t, 2>&)>
      mount_save;
  std::function<std::unique_ptr<HttpTransport>(const SwitchCloudConfig&)> create_transport;
};

/**
 * @brief 按规范化名称与 `title_aliases` 将 Switch 已安装游戏与云端游戏目录配对。
 *
 * 未在本地安装的云端游戏追加在列表末尾（`local_title` 为空）。
 */
[[nodiscard]] std::vector<MatchedGameItem> BuildMatchedGameList(
    const std::vector<SwitchTitleInfo>& installed_titles,
    const std::vector<CloudGameSummary>& cloud_games,
    const std::map<std::string, std::string>& title_aliases);

/**
 * @brief Switch 端状态机与同步/备份编排控制器（无 UI 渲染库依赖，支持宿主机单测）。
 *
 * 日志与状态信息绝不记录配置中的 Bearer Token；覆盖写盘均通过平台安全接口执行。
 */
class AppController {
 public:
  /** @brief 使用注入的平台适配依赖构造控制器实例。 */
  explicit AppController(AppEnvironment env);

  /**
   * @brief 加载 SD 卡配置与状态、选择账号、检查云端连通性并建立初始游戏匹配列表。
   *
   * 若配置缺失或云端不可达，仍将可读诊断写入状态与日志，供界面展示。
   */
  [[nodiscard]] Result<void> Initialize();

  /** @brief 刷新云端健康状态、云端游戏目录与本机已安装游戏匹配列表。 */
  [[nodiscard]] Result<void> RefreshCloudAndLibrary();

  /** @brief 只读挂载当前选中游戏 `save:/`，计算双向差异计划并读取本机与云端备份。 */
  [[nodiscard]] Result<void> InspectSelectedGame();

  /** @brief 将当前选中游戏的本地存档增量事务上传至云端，并更新 `state.json`。 */
  [[nodiscard]] Result<void> ExecuteUploadSelected();

  /** @brief 下载云端差异文件至暂存区核验 SHA-256，创建写前 SD 卡备份并提交到 `save:/`。 */
  [[nodiscard]] Result<void> ExecuteDownloadSelected();

  /** @brief 将本机 SD 卡备份列表第 `index` 项恢复至 `save:/`（覆盖前先生成保护备份）。 */
  [[nodiscard]] Result<void> ExecuteRestoreLocalBackup(std::size_t index);

  /** @brief 在云端将游戏回滚至云端备份列表第 `index` 项（服务端自动备份当前版本）。 */
  [[nodiscard]] Result<void> ExecuteRestoreCloudBackup(std::size_t index);

  /** @brief 处理手柄按键输入并推进页面状态或触发相应同步/恢复操作。 */
  void HandleButton(UiButton button);

  /** @brief 当前所处界面视图。 */
  [[nodiscard]] UiScreen Screen() const { return screen_; }

  /** @brief 是否已请求退出应用主循环。 */
  [[nodiscard]] bool ShouldExit() const { return should_exit_; }

  /** @brief 是否已成功校验云端服务与协议版本。 */
  [[nodiscard]] bool IsCloudConnected() const { return is_cloud_connected_; }

  /** @brief 已加载的配置；未成功加载时返回空。 */
  [[nodiscard]] const std::optional<SwitchCloudConfig>& Config() const { return config_; }

  /** @brief 最近一次健康检查返回的服务端信息。 */
  [[nodiscard]] const std::optional<CloudHealthInfo>& Health() const { return health_; }

  /** @brief 当前选中的 Switch 账号。 */
  [[nodiscard]] const std::optional<SwitchAccountInfo>& Account() const { return account_; }

  /** @brief 本机与云端配对后的游戏列表。 */
  [[nodiscard]] const std::vector<MatchedGameItem>& MatchedGames() const { return matched_games_; }

  /** @brief 当前列表光标索引。 */
  [[nodiscard]] std::size_t SelectedGameIndex() const { return selected_game_index_; }

  /** @brief 当前正在检视的游戏差异与备份快照。 */
  [[nodiscard]] const std::optional<GameInspection>& Inspection() const { return inspection_; }

  /** @brief 同步时是否删除目标端多出的文件或目录。 */
  [[nodiscard]] bool ShouldDeleteExtras() const { return should_delete_extras_; }

  /** @brief 备份页当前查看云端备份（true）还是本机 SD 卡备份（false）。 */
  [[nodiscard]] bool IsViewingCloudBackups() const { return is_viewing_cloud_backups_; }

  /** @brief 备份列表当前光标索引。 */
  [[nodiscard]] std::size_t SelectedBackupIndex() const { return selected_backup_index_; }

  /** @brief 确认框等待执行的动作类型。 */
  [[nodiscard]] PendingActionKind PendingAction() const { return pending_action_; }

  /** @brief 确认框展示给用户的提示文本。 */
  [[nodiscard]] const std::string& ConfirmPrompt() const { return confirm_prompt_; }

  /** @brief 顶部或底部状态栏最新一行摘要。 */
  [[nodiscard]] const std::string& StatusMessage() const { return status_message_; }

  /** @brief 运行诊断日志列表（按时间先后追加）。 */
  [[nodiscard]] const std::vector<std::string>& Logs() const { return logs_; }

 private:
  void AppendLog(const std::string& message);
  void OpenConfirm(PendingActionKind action, UiScreen return_screen, const std::string& prompt);
  void ClampBackupSelection();
  [[nodiscard]] const MatchedGameItem* SelectedGame() const;
  [[nodiscard]] GameSyncRecord BuildRecordFromEntries(const std::string& cloud_game_id,
                                                      std::int64_t revision,
                                                      const std::vector<FileEntry>& entries) const;

  AppEnvironment env_;
  UiScreen screen_ = UiScreen::kGameList;
  UiScreen return_screen_ = UiScreen::kGameDetail;
  bool should_exit_ = false;
  bool is_cloud_connected_ = false;
  bool should_delete_extras_ = true;
  bool is_viewing_cloud_backups_ = false;

  std::optional<SwitchCloudConfig> config_;
  CloudSyncState state_;
  std::optional<CloudHealthInfo> health_;
  std::optional<SwitchAccountInfo> account_;
  std::unique_ptr<HttpTransport> transport_;
  std::unique_ptr<CloudClient> client_;

  std::vector<MatchedGameItem> matched_games_;
  std::size_t selected_game_index_ = 0;
  std::optional<GameInspection> inspection_;
  std::size_t selected_backup_index_ = 0;

  PendingActionKind pending_action_ = PendingActionKind::kNone;
  std::string confirm_prompt_;
  std::string status_message_;
  std::vector<std::string> logs_;
};

}  // namespace savedata_sync::sw

#endif
