#include "ui/app_controller.hpp"

#include <cctype>
#include <filesystem>
#include <unordered_set>

#include "core/name_rules.hpp"
#include "core/sync_planner.hpp"

namespace savedata_sync::sw {

namespace {

constexpr std::size_t kMaxLogEntries = 64;

std::string ToLowerAscii(std::string_view text) {
  std::string out;
  out.reserve(text.size());
  for (const unsigned char ch : text) {
    out.push_back(static_cast<char>(std::tolower(ch)));
  }
  return out;
}

std::string FormatConversionSummary(const CloudConversionOutcome& conv) {
  if (conv.status == "succeeded") {
    return "云端已同步生成 " + conv.target_platform + " 端存档 (" + conv.converter_id + ")";
  }
  if (conv.status == "partial") {
    return "源存档已上传，" + conv.target_platform + " 端转换部分成功 (成功 " +
           std::to_string(conv.converted_records) + "，失败 " +
           std::to_string(conv.failed_records) + ")";
  }
  const std::string detail = conv.message.has_value() ? *conv.message : "未知原因";
  return "源存档已上传，但 " + conv.target_platform + " 端转换失败: " + detail;
}

}  // namespace

std::vector<MatchedGameItem> BuildMatchedGameList(
    const std::vector<SwitchTitleInfo>& installed_titles,
    const std::vector<CloudGameSummary>& cloud_games,
    const std::map<std::string, std::string>& title_aliases) {
  std::map<std::string, CloudGameSummary> cloud_by_key;
  for (const auto& cloud : cloud_games) {
    const std::string key = NormalizeGameNameKey(cloud.name);
    if (!key.empty()) {
      cloud_by_key.emplace(key, cloud);
    }
  }

  std::unordered_set<std::string> matched_cloud_keys;
  std::vector<MatchedGameItem> result;
  result.reserve(installed_titles.size() + cloud_games.size());

  for (const auto& title : installed_titles) {
    const std::string resolved_name =
        title.cloud_game_name.empty()
            ? ResolveCloudGameName(title.title_id_hex, title.name, title_aliases)
            : title.cloud_game_name;
    const std::string key = NormalizeGameNameKey(resolved_name);
    const std::string lower_tid = ToLowerAscii(title.title_id_hex);

    MatchedGameItem item;
    item.local_title = title;
    item.local_title->cloud_game_name = resolved_name;
    item.display_name = resolved_name;
    item.normalized_key = key;
    item.is_alias_matched = (title_aliases.find(lower_tid) != title_aliases.end());

    const auto cloud_it = cloud_by_key.find(key);
    if (cloud_it != cloud_by_key.end()) {
      item.cloud_game = cloud_it->second;
      matched_cloud_keys.insert(key);
    }
    result.push_back(std::move(item));
  }

  for (const auto& cloud : cloud_games) {
    const std::string key = NormalizeGameNameKey(cloud.name);
    if (matched_cloud_keys.find(key) != matched_cloud_keys.end()) {
      continue;
    }
    MatchedGameItem cloud_only;
    cloud_only.cloud_game = cloud;
    cloud_only.display_name = cloud.name;
    cloud_only.normalized_key = key;
    result.push_back(std::move(cloud_only));
  }

  return result;
}

AppController::AppController(AppEnvironment env) : env_(std::move(env)) {}

void AppController::AppendLog(const std::string& message) {
  status_message_ = message;
  logs_.push_back(message);
  if (logs_.size() > kMaxLogEntries) {
    logs_.erase(logs_.begin());
  }
}

const MatchedGameItem* AppController::SelectedGame() const {
  if (matched_games_.empty() || selected_game_index_ >= matched_games_.size()) {
    return nullptr;
  }
  return &matched_games_[selected_game_index_];
}

GameSyncRecord AppController::BuildRecordFromEntries(const std::string& cloud_game_id,
                                                     std::int64_t revision,
                                                     const std::vector<FileEntry>& entries) const {
  GameSyncRecord record;
  record.cloud_game_id = cloud_game_id;
  record.revision = revision;
  for (const auto& entry : entries) {
    if (!entry.is_directory && !entry.sha256.empty()) {
      record.files[NormalizedPathKey(entry.path)] =
          CachedFileRecord{entry.size_bytes, entry.sha256};
    }
  }
  return record;
}

void AppController::ClampBackupSelection() {
  if (!inspection_.has_value()) {
    selected_backup_index_ = 0;
    return;
  }
  const std::size_t count = is_viewing_cloud_backups_ ? inspection_->cloud_backups.size()
                                                      : inspection_->local_backups.size();
  if (count == 0) {
    selected_backup_index_ = 0;
  } else if (selected_backup_index_ >= count) {
    selected_backup_index_ = count - 1;
  }
}

void AppController::OpenConfirm(PendingActionKind action,
                                UiScreen return_screen,
                                const std::string& prompt) {
  pending_action_ = action;
  return_screen_ = return_screen;
  confirm_prompt_ = prompt;
  screen_ = UiScreen::kConfirmAction;
}

Result<void> AppController::Initialize() {
  is_cloud_connected_ = false;
  health_.reset();
  inspection_.reset();
  matched_games_.clear();

  auto cfg_res = LoadConfigFile(env_.config_path);
  if (!cfg_res.IsOk()) {
    AppendLog("读取配置失败: " + cfg_res.Error().message);
    return Result<void>::Err(cfg_res.Error());
  }
  config_ = std::move(cfg_res).TakeValue();

  auto state_res = LoadStateFile(env_.state_path);
  if (!state_res.IsOk()) {
    AppendLog("读取同步状态失败: " + state_res.Error().message);
    return Result<void>::Err(state_res.Error());
  }
  state_ = std::move(state_res).TakeValue();

  if (env_.select_account) {
    auto acc_res = env_.select_account();
    if (!acc_res.IsOk()) {
      AppendLog("读取 Switch 账号失败: " + acc_res.Error().message);
      return Result<void>::Err(acc_res.Error());
    }
    account_ = std::move(acc_res).TakeValue();
  }

  if (!env_.create_transport) {
    AppendLog("缺少 HTTP 传输工厂配置");
    return Result<void>::Err("CONFIG_ERROR", "缺少 HTTP 传输工厂配置");
  }
  transport_ = env_.create_transport(*config_);
  if (!transport_) {
    AppendLog("初始化网络传输实例失败");
    return Result<void>::Err("TRANSPORT_ERROR", "初始化网络传输实例失败");
  }
  client_ = std::make_unique<CloudClient>(*config_, *transport_);
  AppendLog("已加载服务器配置: " + config_->server_name);
  return RefreshCloudAndLibrary();
}

Result<void> AppController::RefreshCloudAndLibrary() {
  if (!config_.has_value()) {
    return Result<void>::Err("CONFIG_MISSING", "尚未加载配置");
  }

  std::vector<SwitchTitleInfo> local_titles;
  if (env_.list_titles) {
    auto titles_res = env_.list_titles(config_->title_aliases);
    if (!titles_res.IsOk()) {
      AppendLog("读取本机游戏列表失败: " + titles_res.Error().message);
      return Result<void>::Err(titles_res.Error());
    }
    local_titles = std::move(titles_res).TakeValue();
  }

  std::vector<CloudGameSummary> cloud_games;
  if (client_) {
    auto health_res = client_->CheckHealth();
    if (health_res.IsOk()) {
      health_ = std::move(health_res).TakeValue();
      auto games_res = client_->ListGames();
      if (games_res.IsOk()) {
        cloud_games = std::move(games_res).TakeValue();
        is_cloud_connected_ = true;
      } else {
        is_cloud_connected_ = false;
        AppendLog("获取云端游戏列表失败: " + games_res.Error().message);
      }
    } else {
      is_cloud_connected_ = false;
      AppendLog("连接云服务器失败: " + health_res.Error().message);
    }
  }

  std::string prev_key;
  if (const MatchedGameItem* prev = SelectedGame()) {
    prev_key = prev->normalized_key;
  }

  matched_games_ = BuildMatchedGameList(local_titles, cloud_games, config_->title_aliases);
  selected_game_index_ = 0;
  if (!prev_key.empty()) {
    for (std::size_t i = 0; i < matched_games_.size(); ++i) {
      if (matched_games_[i].normalized_key == prev_key) {
        selected_game_index_ = i;
        break;
      }
    }
  }

  if (is_cloud_connected_) {
    AppendLog("已同步列表: 本机 " + std::to_string(local_titles.size()) + " 款，云端 " +
              std::to_string(cloud_games.size()) + " 款");
  }
  return is_cloud_connected_
             ? Result<void>::Ok()
             : Result<void>::Err("CLOUD_UNREACHABLE", status_message_);
}

Result<void> AppController::InspectSelectedGame() {
  const MatchedGameItem* selected = SelectedGame();
  if (selected == nullptr) {
    return Result<void>::Err("NO_SELECTION", "当前列表为空");
  }
  if (!selected->local_title.has_value()) {
    AppendLog("该游戏仅在云端存在，Switch 本机尚未安装");
    return Result<void>::Err("LOCAL_NOT_INSTALLED", "本机未安装该游戏");
  }
  if (!account_.has_value() || !env_.mount_save) {
    return Result<void>::Err("NO_ACCOUNT", "缺少可用账号或存档挂载器");
  }

  GameInspection insp;
  {
    auto mount_res = env_.mount_save(selected->local_title->title_id, account_->uid);
    if (!mount_res.IsOk()) {
      AppendLog("挂载 save:/ 失败: " + mount_res.Error().message);
      return Result<void>::Err(mount_res.Error());
    }
    auto scan_res = ScanSaveDirectory(mount_res.Value().RootPath());
    if (!scan_res.IsOk()) {
      AppendLog("扫描本地存档失败: " + scan_res.Error().message);
      return Result<void>::Err(scan_res.Error());
    }
    insp.local_entries = std::move(scan_res).TakeValue();
  }

  auto local_backups_res =
      ListLocalBackups(env_.backups_root, selected->local_title->title_id_hex);
  if (local_backups_res.IsOk()) {
    insp.local_backups = std::move(local_backups_res).TakeValue();
  }

  std::optional<GameSyncRecord> cached;
  const auto state_it = state_.games.find(selected->normalized_key);
  if (state_it != state_.games.end()) {
    cached = state_it->second;
  }

  if (client_ && selected->cloud_game.has_value()) {
    auto snap_res = client_->GetSnapshot(selected->cloud_game->game_id);
    if (!snap_res.IsOk()) {
      AppendLog("读取云端快照失败: " + snap_res.Error().message);
      return Result<void>::Err(snap_res.Error());
    }
    insp.remote_snapshot = std::move(snap_res).TakeValue();

    auto up_res = BuildUploadPlan(insp.local_entries, *insp.remote_snapshot, cached,
                                  should_delete_extras_);
    if (!up_res.IsOk()) {
      AppendLog("计算上传差异失败: " + up_res.Error().message);
      return Result<void>::Err(up_res.Error());
    }
    insp.upload_plan = std::move(up_res).TakeValue();

    auto down_res = BuildDownloadPlan(*insp.remote_snapshot, insp.local_entries, cached,
                                      should_delete_extras_);
    if (!down_res.IsOk()) {
      AppendLog("计算下载差异失败: " + down_res.Error().message);
      return Result<void>::Err(down_res.Error());
    }
    insp.download_plan = std::move(down_res).TakeValue();

    auto cloud_backups_res = client_->ListBackups(selected->cloud_game->game_id);
    if (cloud_backups_res.IsOk()) {
      insp.cloud_backups = std::move(cloud_backups_res).TakeValue();
    }
  } else {
    CloudSnapshot empty_remote;
    auto up_res = BuildUploadPlan(insp.local_entries, empty_remote, std::nullopt,
                                  should_delete_extras_);
    if (up_res.IsOk()) {
      insp.upload_plan = std::move(up_res).TakeValue();
    }
  }

  inspection_ = std::move(insp);
  selected_backup_index_ = 0;
  AppendLog("已检查存档: " + selected->display_name);
  return Result<void>::Ok();
}

Result<void> AppController::ExecuteUploadSelected() {
  const MatchedGameItem* selected = SelectedGame();
  if (selected == nullptr || !selected->local_title.has_value()) {
    return Result<void>::Err("NO_SELECTION", "未选中可上传的本地游戏");
  }
  if (!client_ || !account_.has_value() || !env_.mount_save) {
    return Result<void>::Err("NOT_READY", "云同步客户端或账号尚未就绪");
  }

  const SwitchTitleInfo local_title = *selected->local_title;
  const std::string norm_key = selected->normalized_key;

  auto mount_res = env_.mount_save(local_title.title_id, account_->uid);
  if (!mount_res.IsOk()) {
    AppendLog("挂载 save:/ 失败: " + mount_res.Error().message);
    return Result<void>::Err(mount_res.Error());
  }
  const SaveMountGuard& guard = mount_res.Value();

  auto scan_res = ScanSaveDirectory(guard.RootPath());
  if (!scan_res.IsOk()) {
    AppendLog("扫描本地存档失败: " + scan_res.Error().message);
    return Result<void>::Err(scan_res.Error());
  }
  const std::vector<FileEntry> local_entries = std::move(scan_res).TakeValue();

  auto game_res = client_->FindOrCreateGame(local_title.cloud_game_name);
  if (!game_res.IsOk()) {
    AppendLog("匹配或创建云端游戏失败: " + game_res.Error().message);
    return Result<void>::Err(game_res.Error());
  }
  const CloudGameSummary cloud_game = std::move(game_res).TakeValue();

  auto snap_res = client_->GetSnapshot(cloud_game.game_id);
  if (!snap_res.IsOk()) {
    AppendLog("获取云端快照失败: " + snap_res.Error().message);
    return Result<void>::Err(snap_res.Error());
  }
  const CloudSnapshot snapshot = std::move(snap_res).TakeValue();

  std::optional<GameSyncRecord> cached;
  if (const auto it = state_.games.find(norm_key); it != state_.games.end()) {
    cached = it->second;
  }

  auto plan_res = BuildUploadPlan(local_entries, snapshot, cached, should_delete_extras_);
  if (!plan_res.IsOk()) {
    AppendLog("计算上传计划失败: " + plan_res.Error().message);
    return Result<void>::Err(plan_res.Error());
  }
  const SyncPlan plan = std::move(plan_res).TakeValue();

  auto commit_res =
      client_->UploadByPlan(cloud_game.game_id, snapshot.revision, true, guard.RootPath(), plan);
  if (!commit_res.IsOk()) {
    AppendLog("上传失败: " + commit_res.Error().message);
    return Result<void>::Err(commit_res.Error());
  }

  state_.games[norm_key] =
      BuildRecordFromEntries(cloud_game.game_id, commit_res.Value().revision, local_entries);
  const auto save_state_res = SaveStateFile(env_.state_path, state_);
  if (!save_state_res.IsOk()) {
    AppendLog("警告: 上传已提交但写入 state.json 失败: " + save_state_res.Error().message);
  } else {
    AppendLog("上传成功，云端版本 rev " + std::to_string(commit_res.Value().revision));
  }
  if (commit_res.Value().conversion.has_value()) {
    AppendLog(FormatConversionSummary(*commit_res.Value().conversion));
  }

  (void)RefreshCloudAndLibrary();
  (void)InspectSelectedGame();
  return Result<void>::Ok();
}

Result<void> AppController::ExecuteDownloadSelected() {
  const MatchedGameItem* selected = SelectedGame();
  if (selected == nullptr || !selected->local_title.has_value() ||
      !selected->cloud_game.has_value()) {
    return Result<void>::Err("NO_SELECTION", "当前游戏未关联本地与云端存档");
  }
  if (!client_ || !account_.has_value() || !env_.mount_save) {
    return Result<void>::Err("NOT_READY", "云同步客户端或账号尚未就绪");
  }

  const SwitchTitleInfo local_title = *selected->local_title;
  const CloudGameSummary cloud_game = *selected->cloud_game;
  const std::string norm_key = selected->normalized_key;

  auto snap_res = client_->GetSnapshot(cloud_game.game_id);
  if (!snap_res.IsOk()) {
    AppendLog("获取云端快照失败: " + snap_res.Error().message);
    return Result<void>::Err(snap_res.Error());
  }
  const CloudSnapshot snapshot = std::move(snap_res).TakeValue();

  std::vector<FileEntry> local_entries;
  {
    auto mount_res = env_.mount_save(local_title.title_id, account_->uid);
    if (!mount_res.IsOk()) {
      AppendLog("挂载 save:/ 失败: " + mount_res.Error().message);
      return Result<void>::Err(mount_res.Error());
    }
    auto scan_res = ScanSaveDirectory(mount_res.Value().RootPath());
    if (!scan_res.IsOk()) {
      AppendLog("扫描本地存档失败: " + scan_res.Error().message);
      return Result<void>::Err(scan_res.Error());
    }
    local_entries = std::move(scan_res).TakeValue();
  }

  std::optional<GameSyncRecord> cached;
  if (const auto it = state_.games.find(norm_key); it != state_.games.end()) {
    cached = it->second;
  }

  auto plan_res = BuildDownloadPlan(snapshot, local_entries, cached, should_delete_extras_);
  if (!plan_res.IsOk()) {
    AppendLog("计算下载计划失败: " + plan_res.Error().message);
    return Result<void>::Err(plan_res.Error());
  }
  const SyncPlan plan = std::move(plan_res).TakeValue();

  const std::string staging_dir = env_.staging_root + "/" + local_title.title_id_hex;
  const std::string staged_tree_dir = staging_dir + "/tree";
  CleanupDirectoryBestEffort(staging_dir);

  auto download_res =
      client_->DownloadByPlan(cloud_game.game_id, snapshot.revision, staging_dir, plan);
  if (!download_res.IsOk()) {
    CleanupDirectoryBestEffort(staging_dir);
    AppendLog("下载云端文件失败（未触碰 save:/）: " + download_res.Error().message);
    return Result<void>::Err(download_res.Error());
  }
  const auto& staged_paths = download_res.Value();
  if (staged_paths.size() != plan.download_files.size()) {
    CleanupDirectoryBestEffort(staging_dir);
    AppendLog("下载暂存文件数量与计划不一致（未触碰 save:/）");
    return Result<void>::Err("STAGED_COUNT_MISMATCH", "暂存文件数量与下载计划不一致");
  }
  {
    std::error_code ec;
    std::filesystem::create_directories(staged_tree_dir, ec);
    if (ec) {
      CleanupDirectoryBestEffort(staging_dir);
      AppendLog("创建暂存目录树失败（未触碰 save:/）");
      return Result<void>::Err("IO_ERROR", "创建暂存目录树失败: " + staged_tree_dir);
    }
    for (std::size_t i = 0; i < plan.download_files.size(); ++i) {
      std::filesystem::path target(staged_tree_dir);
      for (const auto& seg : plan.download_files[i].path) {
        target /= seg;
      }
      if (target.has_parent_path()) {
        std::filesystem::create_directories(target.parent_path(), ec);
      }
      if (!ec) {
        std::filesystem::rename(staged_paths[i], target, ec);
      }
      if (ec) {
        CleanupDirectoryBestEffort(staging_dir);
        AppendLog("整理下载暂存路径失败（未触碰 save:/）");
        return Result<void>::Err("IO_ERROR", "整理下载暂存文件失败: " + target.string());
      }
    }
  }

  std::vector<FileEntry> post_entries;
  {
    auto mount_res = env_.mount_save(local_title.title_id, account_->uid);
    if (!mount_res.IsOk()) {
      CleanupDirectoryBestEffort(staging_dir);
      AppendLog("写入前重新挂载 save:/ 失败: " + mount_res.Error().message);
      return Result<void>::Err(mount_res.Error());
    }
    SaveMountGuard guard = std::move(mount_res).TakeValue();

    const std::string backup_id = MakeTimestampBackupId();
    auto apply_res = ApplyStagedDownloadToSaveDir(
        guard.RootPath(), staged_tree_dir, plan, env_.backups_root, local_title.title_id_hex,
        backup_id, [&guard]() { return guard.Commit(); });
    CleanupDirectoryBestEffort(staging_dir);
    if (!apply_res.IsOk()) {
      AppendLog("写回 save:/ 失败: " + apply_res.Error().message);
      return Result<void>::Err(apply_res.Error());
    }

    auto rescan_res = ScanSaveDirectory(guard.RootPath());
    if (rescan_res.IsOk()) {
      post_entries = std::move(rescan_res).TakeValue();
    }
  }

  state_.games[norm_key] =
      BuildRecordFromEntries(cloud_game.game_id, snapshot.revision, post_entries);
  const auto save_state_res = SaveStateFile(env_.state_path, state_);
  if (!save_state_res.IsOk()) {
    AppendLog("警告: 下载已写回 save:/，但写入 state.json 失败");
  } else {
    AppendLog("下载并写回成功（已创建 SD 卡写前保护备份，rev " +
              std::to_string(snapshot.revision) + "）");
  }

  (void)RefreshCloudAndLibrary();
  (void)InspectSelectedGame();
  return Result<void>::Ok();
}

Result<void> AppController::ExecuteRestoreLocalBackup(std::size_t index) {
  const MatchedGameItem* selected = SelectedGame();
  if (selected == nullptr || !selected->local_title.has_value() || !inspection_.has_value()) {
    return Result<void>::Err("NO_SELECTION", "未进入本地游戏检视状态");
  }
  if (index >= inspection_->local_backups.size()) {
    return Result<void>::Err("INVALID_INDEX", "选中的本地备份索引越界");
  }
  if (!account_.has_value() || !env_.mount_save) {
    return Result<void>::Err("NO_ACCOUNT", "缺少可用账号或存档挂载器");
  }

  const SwitchTitleInfo local_title = *selected->local_title;
  const LocalBackupSummary backup = inspection_->local_backups[index];
  const std::string pre_backup_id = MakeTimestampBackupId() + "_pre_restore";

  std::vector<FileEntry> post_entries;
  {
    auto mount_res = env_.mount_save(local_title.title_id, account_->uid);
    if (!mount_res.IsOk()) {
      AppendLog("挂载 save:/ 失败: " + mount_res.Error().message);
      return Result<void>::Err(mount_res.Error());
    }
    SaveMountGuard guard = std::move(mount_res).TakeValue();

    auto restore_res = RestoreLocalBackupToSaveDir(
        guard.RootPath(), backup.full_path, env_.backups_root, local_title.title_id_hex,
        pre_backup_id, [&guard]() { return guard.Commit(); });
    if (!restore_res.IsOk()) {
      AppendLog("恢复本地备份失败: " + restore_res.Error().message);
      return Result<void>::Err(restore_res.Error());
    }

    auto rescan_res = ScanSaveDirectory(guard.RootPath());
    if (rescan_res.IsOk()) {
      post_entries = std::move(rescan_res).TakeValue();
    }
  }

  const std::string cloud_id =
      selected->cloud_game.has_value() ? selected->cloud_game->game_id : "";
  state_.games[selected->normalized_key] = BuildRecordFromEntries(cloud_id, 0, post_entries);
  (void)SaveStateFile(env_.state_path, state_);
  AppendLog("已从 SD 卡备份恢复: " + backup.backup_id);

  (void)InspectSelectedGame();
  return Result<void>::Ok();
}

Result<void> AppController::ExecuteRestoreCloudBackup(std::size_t index) {
  const MatchedGameItem* selected = SelectedGame();
  if (selected == nullptr || !selected->cloud_game.has_value() || !inspection_.has_value() ||
      !client_) {
    return Result<void>::Err("NO_SELECTION", "当前游戏未关联云端备份");
  }
  if (index >= inspection_->cloud_backups.size()) {
    return Result<void>::Err("INVALID_INDEX", "选中的云端备份索引越界");
  }

  const CloudGameSummary cloud_game = *selected->cloud_game;
  const CloudBackupSummary backup = inspection_->cloud_backups[index];
  const std::int64_t expected_rev = inspection_->remote_snapshot.has_value()
                                        ? inspection_->remote_snapshot->revision
                                        : cloud_game.revision;

  auto res = client_->RestoreBackupOnCloud(cloud_game.game_id, backup.backup_id, expected_rev);
  if (!res.IsOk()) {
    AppendLog("云端回滚失败: " + res.Error().message);
    return Result<void>::Err(res.Error());
  }

  AppendLog("已回滚云端版本至 rev " + std::to_string(res.Value().revision));
  if (res.Value().conversion.has_value()) {
    AppendLog(FormatConversionSummary(*res.Value().conversion));
  }
  (void)RefreshCloudAndLibrary();
  (void)InspectSelectedGame();
  return Result<void>::Ok();
}

void AppController::HandleButton(UiButton button) {
  if (button == UiButton::kPlus) {
    should_exit_ = true;
    return;
  }

  switch (screen_) {
    case UiScreen::kGameList: {
      if (button == UiButton::kUp && !matched_games_.empty()) {
        selected_game_index_ =
            (selected_game_index_ == 0) ? matched_games_.size() - 1 : selected_game_index_ - 1;
      } else if (button == UiButton::kDown && !matched_games_.empty()) {
        selected_game_index_ = (selected_game_index_ + 1) % matched_games_.size();
      } else if (button == UiButton::kConfirm) {
        if (InspectSelectedGame().IsOk()) {
          screen_ = UiScreen::kGameDetail;
        }
      } else if (button == UiButton::kActionY) {
        (void)RefreshCloudAndLibrary();
      } else if (button == UiButton::kShoulderR) {
        screen_ = UiScreen::kStatusLog;
      }
      break;
    }

    case UiScreen::kGameDetail: {
      const MatchedGameItem* selected = SelectedGame();
      if (button == UiButton::kBack) {
        screen_ = UiScreen::kGameList;
      } else if (button == UiButton::kShoulderL) {
        should_delete_extras_ = !should_delete_extras_;
        (void)InspectSelectedGame();
      } else if (button == UiButton::kShoulderR) {
        is_viewing_cloud_backups_ = false;
        ClampBackupSelection();
        screen_ = UiScreen::kBackups;
      } else if (button == UiButton::kActionX && selected != nullptr &&
                 selected->local_title.has_value()) {
        OpenConfirm(PendingActionKind::kUploadToCloud, UiScreen::kGameDetail,
                    "确认将本机存档增量上传到云端（服务端将先备份当前版本）？");
      } else if (button == UiButton::kActionY && selected != nullptr &&
                 selected->local_title.has_value() && selected->cloud_game.has_value()) {
        OpenConfirm(PendingActionKind::kDownloadToSwitch, UiScreen::kGameDetail,
                    "确认下载云端存档覆盖 save:/？（写入前会自动在 SD 卡创建保护备份）");
      }
      break;
    }

    case UiScreen::kBackups: {
      if (button == UiButton::kBack) {
        screen_ = UiScreen::kGameDetail;
      } else if (button == UiButton::kLeft || button == UiButton::kRight ||
                 button == UiButton::kShoulderL || button == UiButton::kShoulderR) {
        is_viewing_cloud_backups_ = !is_viewing_cloud_backups_;
        ClampBackupSelection();
      } else if (button == UiButton::kUp && inspection_.has_value()) {
        const std::size_t count = is_viewing_cloud_backups_ ? inspection_->cloud_backups.size()
                                                            : inspection_->local_backups.size();
        if (count > 0) {
          selected_backup_index_ =
              (selected_backup_index_ == 0) ? count - 1 : selected_backup_index_ - 1;
        }
      } else if (button == UiButton::kDown && inspection_.has_value()) {
        const std::size_t count = is_viewing_cloud_backups_ ? inspection_->cloud_backups.size()
                                                            : inspection_->local_backups.size();
        if (count > 0) {
          selected_backup_index_ = (selected_backup_index_ + 1) % count;
        }
      } else if (button == UiButton::kConfirm && inspection_.has_value()) {
        if (is_viewing_cloud_backups_ &&
            selected_backup_index_ < inspection_->cloud_backups.size()) {
          OpenConfirm(PendingActionKind::kRestoreCloudBackup, UiScreen::kBackups,
                      "确认将云端存档回滚到所选历史备份？");
        } else if (!is_viewing_cloud_backups_ &&
                   selected_backup_index_ < inspection_->local_backups.size()) {
          OpenConfirm(PendingActionKind::kRestoreLocalBackup, UiScreen::kBackups,
                      "确认将 SD 卡保护备份写回 save:/？（将先再次备份当前 save:/）");
        }
      }
      break;
    }

    case UiScreen::kConfirmAction: {
      if (button == UiButton::kBack) {
        pending_action_ = PendingActionKind::kNone;
        screen_ = return_screen_;
      } else if (button == UiButton::kConfirm) {
        const PendingActionKind action = pending_action_;
        pending_action_ = PendingActionKind::kNone;
        screen_ = return_screen_;
        if (action == PendingActionKind::kUploadToCloud) {
          (void)ExecuteUploadSelected();
        } else if (action == PendingActionKind::kDownloadToSwitch) {
          (void)ExecuteDownloadSelected();
        } else if (action == PendingActionKind::kRestoreLocalBackup) {
          (void)ExecuteRestoreLocalBackup(selected_backup_index_);
        } else if (action == PendingActionKind::kRestoreCloudBackup) {
          (void)ExecuteRestoreCloudBackup(selected_backup_index_);
        }
      }
      break;
    }

    case UiScreen::kStatusLog: {
      if (button == UiButton::kBack || button == UiButton::kShoulderR) {
        screen_ = UiScreen::kGameList;
      }
      break;
    }
  }
}

}  // namespace savedata_sync::sw
