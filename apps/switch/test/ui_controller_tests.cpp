#include <cassert>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <map>
#include <memory>
#include <string>
#include <vector>

#include "core/json_codec.hpp"
#include "core/name_rules.hpp"
#include "core/sha256.hpp"
#include "ui/app_controller.hpp"

namespace savedata_sync::sw {
namespace {

namespace fs = std::filesystem;

class TempDirGuard {
 public:
  explicit TempDirGuard(const std::string& label) {
    const auto ticks = std::chrono::steady_clock::now().time_since_epoch().count();
    path_ = fs::temp_directory_path() / ("savedata_sync_sw_ui_" + label + "_" + std::to_string(ticks));
    fs::remove_all(path_);
    fs::create_directories(path_);
  }

  ~TempDirGuard() {
    std::error_code ec;
    fs::remove_all(path_, ec);
  }

  const fs::path& Path() const { return path_; }

 private:
  fs::path path_;
};

void WriteBinaryFile(const fs::path& path, const std::string& content) {
  if (path.has_parent_path()) {
    fs::create_directories(path.parent_path());
  }
  std::ofstream ofs(path, std::ios::binary | std::ios::trunc);
  assert(ofs.is_open());
  ofs.write(content.data(), static_cast<std::streamsize>(content.size()));
  assert(ofs.good());
}

std::string ReadBinaryFile(const fs::path& path) {
  std::ifstream ifs(path, std::ios::binary);
  assert(ifs.is_open());
  return std::string((std::istreambuf_iterator<char>(ifs)), std::istreambuf_iterator<char>());
}

struct MockCloudStore {
  struct BackupRecord {
    std::string backup_id;
    std::string reason;
    std::map<std::string, std::string> files;
  };
  struct GameRecord {
    std::string id;
    std::string name;
    std::int64_t revision = 0;
    std::optional<std::string> converter_id;
    std::map<std::string, std::string> files;
    std::vector<BackupRecord> backups;
  };
  std::map<std::string, GameRecord> games;
  std::vector<std::string> converter_ids{"WITCH ON THE HOLY NIGHT"};
  std::string active_tx_game_id;
  std::vector<std::string> active_tx_upload_paths;
  std::map<std::string, std::string> active_tx_files;
  bool active_tx_backup = true;
  int next_id = 1;
  int next_backup_id = 1;
};

class MockCloudTransport final : public HttpTransport {
 public:
  explicit MockCloudTransport(MockCloudStore* store) : store_(store) {}

  Result<HttpResponse> Request(const std::string& method,
                               const std::string& url,
                               const std::map<std::string, std::string>&,
                               const std::string& body) override {
    HttpResponse resp;
    resp.headers["x-cloud-protocol-version"] = std::to_string(kCloudProtocolVersion);

    const std::string path = ExtractPathAndQuery(url);
    if (method == "GET" && path == "/api/v1/health") {
      resp.status_code = 200;
      resp.body =
          R"({"status":"success","value":{"cloudProtocolVersion":1,"serverId":"srv-1","serverName":"Mock","backupKeepCount":5}})";
      return Result<HttpResponse>::Ok(resp);
    }

    if (method == "GET" && path == "/api/v1/converters") {
      resp.status_code = 200;
      resp.body = EnvelopeOk(BuildConvertersJson());
      return Result<HttpResponse>::Ok(resp);
    }

    if (method == "POST" && path == "/api/v1/converters/update") {
      if (store_->converter_ids.size() == 1) {
        store_->converter_ids.push_back("CLANNAD_CONVERTER");
      }
      resp.status_code = 200;
      resp.body = EnvelopeOk(BuildConvertersJson());
      return Result<HttpResponse>::Ok(resp);
    }

    if (method == "GET" && path == "/api/v1/games") {
      JsonValue::Array arr;
      for (const auto& [id, g] : store_->games) {
        arr.emplace_back(BuildGameSummaryJson(g));
      }
      resp.status_code = 200;
      resp.body = EnvelopeOk(JsonValue(std::move(arr)));
      return Result<HttpResponse>::Ok(resp);
    }

    if (method == "POST" && path == "/api/v1/games") {
      auto parsed = ParseJson(body);
      assert(parsed.IsOk());
      const std::string name(*parsed.Value().Find("name")->AsString());
      const std::string id = "g-" + std::to_string(store_->next_id++);
      MockCloudStore::GameRecord rec{id, name, 0, std::nullopt, {}, {}};
      store_->games[id] = rec;
      resp.status_code = 201;
      resp.body = EnvelopeOk(BuildGameSummaryJson(rec));
      return Result<HttpResponse>::Ok(resp);
    }

    const std::string games_prefix = "/api/v1/games/";
    if (path.rfind(games_prefix, 0) == 0 && path.find('/', games_prefix.size()) == std::string::npos) {
      const std::string gid = path.substr(games_prefix.size());
      auto it = store_->games.find(gid);
      if (it == store_->games.end()) {
        resp.status_code = 404;
        resp.body = R"({"status":"error","error":{"code":"not-found","message":"missing"}})";
        return Result<HttpResponse>::Ok(resp);
      }
      if (method == "PATCH") {
        auto parsed = ParseJson(body);
        assert(parsed.IsOk());
        if (const auto* n = parsed.Value().Find("name")) {
          if (const auto s = n->AsString()) {
            it->second.name = std::string(*s);
          }
        }
        if (const auto* c = parsed.Value().Find("converterId")) {
          if (c->IsNull()) {
            it->second.converter_id.reset();
          } else if (const auto s = c->AsString()) {
            it->second.converter_id = std::string(*s);
          }
        }
        resp.status_code = 200;
        resp.body = EnvelopeOk(BuildGameSummaryJson(it->second));
        return Result<HttpResponse>::Ok(resp);
      }
      if (method == "DELETE") {
        store_->games.erase(it);
        resp.status_code = 200;
        resp.body = EnvelopeOk(JsonValue::Null());
        return Result<HttpResponse>::Ok(resp);
      }
    }

    if (method == "GET" && path.find("/snapshot") != std::string::npos) {
      const std::string gid = ExtractGameId(path);
      const auto& g = store_->games.at(gid);
      JsonValue::Array entries;
      for (const auto& [rel, data] : g.files) {
        JsonValue::Object e;
        JsonValue::Array segs;
        segs.emplace_back(rel);
        e.emplace("path", JsonValue(std::move(segs)));
        e.emplace("kind", JsonValue("file"));
        e.emplace("sizeBytes", JsonValue(static_cast<std::int64_t>(data.size())));
        entries.emplace_back(std::move(e));
      }
      JsonValue::Object snap;
      snap.emplace("entries", JsonValue(std::move(entries)));

      JsonValue::Object out;
      out.emplace("gameId", JsonValue(gid));
      out.emplace("revision", JsonValue(g.revision));
      out.emplace("observedAt", JsonValue(static_cast<std::int64_t>(2000)));
      out.emplace("snapshot", JsonValue(std::move(snap)));
      resp.status_code = 200;
      resp.body = EnvelopeOk(JsonValue(std::move(out)));
      return Result<HttpResponse>::Ok(resp);
    }

    if (path.find("/backups") != std::string::npos) {
      const std::string gid = ExtractGameId(path);
      auto& g = store_->games.at(gid);
      const auto backups_pos = path.find("/backups");
      const std::string tail = path.substr(backups_pos + 8);
      if (method == "GET" && tail.empty()) {
        JsonValue::Array complete;
        for (const auto& b : g.backups) {
          std::int64_t total_bytes = 0;
          for (const auto& [_, content] : b.files) {
            total_bytes += static_cast<std::int64_t>(content.size());
          }
          JsonValue::Object obj;
          obj.emplace("backupId", JsonValue(b.backup_id));
          obj.emplace("createdAt", JsonValue(static_cast<std::int64_t>(1500)));
          obj.emplace("reason", JsonValue(b.reason));
          obj.emplace("fileCount", JsonValue(static_cast<std::int64_t>(b.files.size())));
          obj.emplace("totalBytes", JsonValue(total_bytes));
          complete.emplace_back(std::move(obj));
        }
        JsonValue::Object out;
        out.emplace("complete", JsonValue(std::move(complete)));
        resp.status_code = 200;
        resp.body = EnvelopeOk(JsonValue(std::move(out)));
        return Result<HttpResponse>::Ok(resp);
      }
      if (tail.size() > 1 && tail[0] == '/') {
        const std::string rest = tail.substr(1);
        const auto slash = rest.find('/');
        const std::string bid = (slash == std::string::npos) ? rest : rest.substr(0, slash);
        auto b_it = g.backups.end();
        for (auto it = g.backups.begin(); it != g.backups.end(); ++it) {
          if (it->backup_id == bid) {
            b_it = it;
            break;
          }
        }
        if (b_it == g.backups.end()) {
          resp.status_code = 404;
          resp.body = R"({"status":"error","error":{"code":"not-found","message":"no backup"}})";
          return Result<HttpResponse>::Ok(resp);
        }
        if (method == "GET" && slash == std::string::npos) {
          JsonValue::Array files_arr;
          int fid = 1;
          for (const auto& [rel, content] : b_it->files) {
            JsonValue::Array segs;
            segs.emplace_back(rel);
            JsonValue::Object fobj;
            fobj.emplace("fileId", JsonValue("f-" + std::to_string(fid++)));
            fobj.emplace("path", JsonValue(std::move(segs)));
            fobj.emplace("sizeBytes", JsonValue(static_cast<std::int64_t>(content.size())));
            files_arr.emplace_back(std::move(fobj));
          }
          JsonValue::Object out;
          out.emplace("schemaVersion", JsonValue(static_cast<std::int64_t>(1)));
          out.emplace("backupId", JsonValue(b_it->backup_id));
          out.emplace("createdAt", JsonValue(static_cast<std::int64_t>(1500)));
          out.emplace("reason", JsonValue(b_it->reason));
          out.emplace("files", JsonValue(std::move(files_arr)));
          resp.status_code = 200;
          resp.body = EnvelopeOk(JsonValue(std::move(out)));
          return Result<HttpResponse>::Ok(resp);
        }
        if (method == "DELETE" && slash == std::string::npos) {
          g.backups.erase(b_it);
          resp.status_code = 200;
          resp.body = EnvelopeOk(JsonValue::Null());
          return Result<HttpResponse>::Ok(resp);
        }
        if (method == "POST" && rest.find("/restore") != std::string::npos) {
          g.files = b_it->files;
          ++g.revision;
          JsonValue::Object out;
          out.emplace("revision", JsonValue(g.revision));
          out.emplace("updatedAt", JsonValue(static_cast<std::int64_t>(4000)));
          resp.status_code = 200;
          resp.body = EnvelopeOk(JsonValue(std::move(out)));
          return Result<HttpResponse>::Ok(resp);
        }
      }
    }

    if (method == "POST" && path.find("/transactions") != std::string::npos &&
        path.find("/commit") == std::string::npos) {
      const std::string gid = ExtractGameId(path);
      auto parsed = ParseJson(body);
      assert(parsed.IsOk());
      const auto* up_arr = parsed.Value().Find("uploadFiles")->AsArray();
      const std::optional<bool> should_bk = parsed.Value().Find("shouldBackup")->AsBool();
      store_->active_tx_game_id = gid;
      store_->active_tx_files = store_->games.at(gid).files;
      store_->active_tx_backup = should_bk ? *should_bk : true;
      store_->active_tx_upload_paths.clear();
      JsonValue::Array req_indexes;
      for (std::size_t i = 0; i < up_arr->size(); ++i) {
        const auto* segs = (*up_arr)[i].Find("path")->AsArray();
        std::string rel;
        for (std::size_t s = 0; s < segs->size(); ++s) {
          if (s > 0) {
            rel += "/";
          }
          rel += *(*segs)[s].AsString();
        }
        store_->active_tx_upload_paths.push_back(rel);
        req_indexes.emplace_back(static_cast<std::int64_t>(i));
      }
      JsonValue::Object out;
      out.emplace("transactionId", JsonValue("tx-1"));
      out.emplace("requiredFileIndexes", JsonValue(std::move(req_indexes)));
      resp.status_code = 201;
      resp.body = EnvelopeOk(JsonValue(std::move(out)));
      return Result<HttpResponse>::Ok(resp);
    }

    if (method == "POST" && path.find("/commit") != std::string::npos) {
      auto& g = store_->games.at(store_->active_tx_game_id);
      std::optional<std::string> created_backup_id;
      if (store_->active_tx_backup && !g.files.empty()) {
        created_backup_id = "cloud-bk-" + std::to_string(store_->next_backup_id++);
        g.backups.insert(g.backups.begin(),
                         MockCloudStore::BackupRecord{*created_backup_id, "copy", g.files});
      }
      g.files = store_->active_tx_files;
      ++g.revision;
      JsonValue::Object out;
      out.emplace("revision", JsonValue(g.revision));
      out.emplace("updatedAt", JsonValue(static_cast<std::int64_t>(3000)));
      if (created_backup_id.has_value()) {
        out.emplace("backupId", JsonValue(*created_backup_id));
      }
      resp.status_code = 200;
      resp.body = EnvelopeOk(JsonValue(std::move(out)));
      return Result<HttpResponse>::Ok(resp);
    }

    resp.status_code = 404;
    resp.body = R"({"status":"error","error":{"code":"not-found","message":"unknown"}})";
    return Result<HttpResponse>::Ok(resp);
  }

  Result<HttpResponse> UploadFile(const std::string& url,
                                  const std::map<std::string, std::string>&,
                                  const std::string& local_file_path) override {
    const auto slash = url.rfind('/');
    const std::size_t idx = static_cast<std::size_t>(std::stoull(url.substr(slash + 1)));
    const std::string rel = store_->active_tx_upload_paths.at(idx);
    store_->active_tx_files[rel] = ReadBinaryFile(local_file_path);
    HttpResponse resp;
    resp.status_code = 200;
    resp.headers["x-cloud-protocol-version"] = std::to_string(kCloudProtocolVersion);
    resp.body = EnvelopeOk(JsonValue(JsonValue::Object{}));
    return Result<HttpResponse>::Ok(resp);
  }

  Result<HttpResponse> DownloadFile(const std::string& url,
                                    const std::map<std::string, std::string>&,
                                    const std::string& local_dest_path) override {
    const std::string path = ExtractPathAndQuery(url);
    const std::string gid = ExtractGameId(path);
    const std::string rel = ExtractQueryParam(url, "path");
    std::string data;
    const auto& g = store_->games.at(gid);
    const auto backups_pos = path.find("/backups/");
    if (backups_pos != std::string::npos) {
      const std::string rest = path.substr(backups_pos + 9);
      const std::string bid = rest.substr(0, rest.find('/'));
      for (const auto& b : g.backups) {
        if (b.backup_id == bid) {
          data = b.files.at(rel);
          break;
        }
      }
    } else {
      data = g.files.at(rel);
    }
    WriteBinaryFile(local_dest_path, data);

    HttpResponse resp;
    resp.status_code = 200;
    resp.headers["x-cloud-protocol-version"] = std::to_string(kCloudProtocolVersion);
    resp.headers["x-cloud-sha256"] = ComputeSha256Hex(data);
    return Result<HttpResponse>::Ok(resp);
  }

 private:
  JsonValue BuildConvertersJson() const {
    JsonValue::Array arr;
    for (const auto& cid : store_->converter_ids) {
      JsonValue::Object item;
      item.emplace("id", JsonValue(cid));
      item.emplace("name", JsonValue(cid));
      arr.emplace_back(std::move(item));
    }
    JsonValue::Object obj;
    obj.emplace("converters", JsonValue(std::move(arr)));
    obj.emplace("canUpdate", JsonValue(true));
    obj.emplace("gitCommit", JsonValue("deadbeef1234"));
    return JsonValue(std::move(obj));
  }

  static JsonValue BuildGameSummaryJson(const MockCloudStore::GameRecord& g) {
    JsonValue::Object obj;
    obj.emplace("gameId", JsonValue(g.id));
    obj.emplace("name", JsonValue(g.name));
    obj.emplace("revision", JsonValue(g.revision));
    obj.emplace("updatedAt", JsonValue(static_cast<std::int64_t>(1000)));
    obj.emplace("fileCount", JsonValue(static_cast<std::int64_t>(g.files.size())));
    obj.emplace("totalBytes", JsonValue(static_cast<std::int64_t>(0)));
    obj.emplace("converterId",
                g.converter_id.has_value() ? JsonValue(*g.converter_id) : JsonValue::Null());
    return JsonValue(std::move(obj));
  }
  static std::string EnvelopeOk(JsonValue data) {
    JsonValue::Object root;
    root.emplace("status", JsonValue("success"));
    root.emplace("value", std::move(data));
    return JsonValue(std::move(root)).Dump(false);
  }

  static std::string ExtractPathAndQuery(const std::string& url) {
    const auto pos = url.find("/api/v1");
    return (pos == std::string::npos) ? url : url.substr(pos);
  }

  static std::string ExtractGameId(const std::string& path) {
    const std::string prefix = "/api/v1/games/";
    const auto start = path.find(prefix) + prefix.size();
    const auto end = path.find('/', start);
    return path.substr(start, end - start);
  }

  static std::string ExtractQueryParam(const std::string& url, const std::string& key) {
    const auto pos = url.find(key + "=");
    if (pos == std::string::npos) {
      return "";
    }
    const auto val_start = pos + key.size() + 1;
    const auto val_end = url.find('&', val_start);
    return url.substr(val_start, val_end - val_start);
  }

  MockCloudStore* store_;
};

void TestBuildMatchedGameList() {
  std::vector<SwitchTitleInfo> titles;
  titles.push_back(SwitchTitleInfo{0x0100000000000001ULL, "0100000000000001", "CLANNAD JP",
                                   "Key", "CLANNAD"});
  titles.push_back(SwitchTitleInfo{0x0100000000000002ULL, "0100000000000002", "Summer Pockets",
                                   "Key", "Summer Pockets"});

  std::vector<CloudGameSummary> cloud;
  cloud.push_back(CloudGameSummary{"g-1", " clannad ", 3, 100, 2, 1024, std::nullopt, std::nullopt});
  cloud.push_back(CloudGameSummary{"g-2", "STEINS;GATE", 1, 200, 1, 512, std::nullopt, std::nullopt});

  std::map<std::string, std::string> aliases;
  aliases["0100000000000001"] = "CLANNAD";

  const auto matched = BuildMatchedGameList(titles, cloud, aliases);
  assert(matched.size() == 3);
  assert(matched[0].local_title.has_value() && matched[0].cloud_game.has_value());
  assert(matched[0].cloud_game->game_id == "g-1");
  assert(matched[0].is_alias_matched);

  assert(matched[1].local_title.has_value() && !matched[1].cloud_game.has_value());
  assert(matched[1].display_name == "Summer Pockets");

  assert(!matched[2].local_title.has_value() && matched[2].cloud_game.has_value());
  assert(matched[2].display_name == "STEINS;GATE");
}

void TestControllerUploadDownloadAndLocalRestore() {
  TempDirGuard temp("ctrl");
  const fs::path save_dir = temp.Path() / "save";
  const fs::path config_path = temp.Path() / "config.json";
  const fs::path state_path = temp.Path() / "state.json";
  const fs::path backups_root = temp.Path() / "backups";
  const fs::path staging_root = temp.Path() / "staging";

  WriteBinaryFile(save_dir / "slot01.dat", "save-from-switch-v1");
  WriteBinaryFile(config_path,
                  R"({"serverName":"Test Cloud","baseUrl":"http://127.0.0.1:8080","token":"secret_token"})");

  MockCloudStore cloud_store;
  AppEnvironment env;
  env.config_path = config_path.string();
  env.state_path = state_path.string();
  env.backups_root = backups_root.string();
  env.staging_root = staging_root.string();
  env.select_account = []() {
    SwitchAccountInfo acc;
    acc.uid = {1, 2};
    acc.uid_hex = FormatAccountUidHex(acc.uid);
    acc.nickname = "Tester";
    return Result<SwitchAccountInfo>::Ok(acc);
  };
  env.list_titles = [](const std::map<std::string, std::string>& aliases) {
    std::vector<SwitchTitleInfo> titles;
    titles.push_back(SwitchTitleInfo{0x0100AABBCCDDEEFFULL, "0100AABBCCDDEEFF", "AIR", "Key", ""});
    ResolveInstalledTitleCloudNames(titles, aliases);
    return Result<std::vector<SwitchTitleInfo>>::Ok(std::move(titles));
  };
  env.mount_save = [save_dir](std::uint64_t, const std::array<std::uint64_t, 2>&) {
    return SaveMountGuard::FromHostDirectory(save_dir.string());
  };
  env.create_transport = [&cloud_store](const SwitchCloudConfig&) {
    return std::make_unique<MockCloudTransport>(&cloud_store);
  };

  AppController controller(std::move(env));
  assert(controller.Initialize().IsOk());
  assert(controller.IsCloudConnected());
  assert(controller.MatchedGames().size() == 1);

  assert(controller.InspectSelectedGame().IsOk());
  assert(controller.ExecuteUploadSelected().IsOk());
  assert(cloud_store.games.size() == 1);
  assert(cloud_store.games.begin()->second.revision == 1);
  assert(cloud_store.games.begin()->second.files.at("slot01.dat") == "save-from-switch-v1");

  // 本机篡改后通过手柄交互触发下载，确认云端版本恢复且 SD 卡保留修改前保护备份。
  WriteBinaryFile(save_dir / "slot01.dat", "corrupted-local-edit");
  controller.HandleButton(UiButton::kConfirm);
  assert(controller.Screen() == UiScreen::kGameDetail);
  controller.HandleButton(UiButton::kActionY);
  assert(controller.Screen() == UiScreen::kConfirmAction);
  controller.HandleButton(UiButton::kConfirm);
  assert(controller.Screen() == UiScreen::kGameDetail);
  assert(ReadBinaryFile(save_dir / "slot01.dat") == "save-from-switch-v1");

  assert(controller.Inspection().has_value());
  assert(!controller.Inspection()->local_backups.empty());
  assert(controller.ExecuteRestoreLocalBackup(0).IsOk());
  assert(ReadBinaryFile(save_dir / "slot01.dat") == "corrupted-local-edit");
}

void TestControllerExtendedCloudAndBackupFeatures() {
  TempDirGuard temp("ext");
  const fs::path save_u1 = temp.Path() / "save_u1";
  const fs::path save_u2 = temp.Path() / "save_u2";
  const fs::path config_path = temp.Path() / "config.json";
  const fs::path state_path = temp.Path() / "state.json";
  const fs::path backups_root = temp.Path() / "backups";
  const fs::path staging_root = temp.Path() / "staging";

  WriteBinaryFile(save_u1 / "slot01.dat", "u1-v1");
  WriteBinaryFile(save_u2 / "slot01.dat", "u2-v1");
  WriteBinaryFile(
      config_path,
      R"({"serverName":"Test Cloud","baseUrl":"http://127.0.0.1:8080","token":"secret_token","localBackupKeepCount":2})");

  MockCloudStore cloud_store;
  AppEnvironment env;
  env.config_path = config_path.string();
  env.state_path = state_path.string();
  env.backups_root = backups_root.string();
  env.staging_root = staging_root.string();
  env.list_accounts = []() {
    return Result<std::vector<SwitchAccountInfo>>::Ok({
        SwitchAccountInfo{{1, 0}, FormatAccountUidHex({1, 0}), "UserA"},
        SwitchAccountInfo{{2, 0}, FormatAccountUidHex({2, 0}), "UserB"},
    });
  };
  env.select_account = []() {
    return Result<SwitchAccountInfo>::Ok(
        SwitchAccountInfo{{1, 0}, FormatAccountUidHex({1, 0}), "UserA"});
  };
  env.list_titles = [](const std::map<std::string, std::string>& aliases) {
    std::vector<SwitchTitleInfo> titles;
    titles.push_back(SwitchTitleInfo{0x0100AABBCCDDEEFFULL, "0100AABBCCDDEEFF", "AIR", "Key", ""});
    ResolveInstalledTitleCloudNames(titles, aliases);
    return Result<std::vector<SwitchTitleInfo>>::Ok(std::move(titles));
  };
  env.mount_save = [save_u1, save_u2](std::uint64_t, const std::array<std::uint64_t, 2>& uid) {
    return SaveMountGuard::FromHostDirectory((uid[0] == 1 ? save_u1 : save_u2).string());
  };
  env.create_transport = [&cloud_store](const SwitchCloudConfig&) {
    return std::make_unique<MockCloudTransport>(&cloud_store);
  };

  AppController controller(std::move(env));
  assert(controller.Initialize().IsOk());
  assert(controller.Accounts().size() == 2);
  assert(controller.Account()->nickname == "UserA");

  // 1. 多账号切换验证（按 L 切换到 UserB 并读取其目录）。
  controller.HandleButton(UiButton::kShoulderL);
  assert(controller.Account()->nickname == "UserB");
  assert(controller.InspectSelectedGame().IsOk());
  assert(controller.ExecuteUploadSelected().IsOk());
  const std::string gid = cloud_store.games.begin()->second.id;
  assert(cloud_store.games.at(gid).files.at("slot01.dat") == "u2-v1");

  // 2. 更新并应用 SaveBridge 转换器。
  controller.HandleButton(UiButton::kConfirm);
  assert(controller.Screen() == UiScreen::kGameDetail);
  controller.HandleButton(UiButton::kTriggerZL);
  assert(controller.Screen() == UiScreen::kConverters);
  controller.HandleButton(UiButton::kActionY);
  assert(controller.ConverterCatalog().has_value());
  assert(controller.ConverterCatalog()->converters.size() == 2);
  controller.HandleButton(UiButton::kDown);
  controller.HandleButton(UiButton::kConfirm);
  assert(controller.Screen() == UiScreen::kGameDetail);
  assert(cloud_store.games.at(gid).converter_id == "WITCH ON THE HOLY NIGHT");

  // 3. 关闭上传前云端备份后再次上传 v2，再开启默认备份上传 v3 生成云端备份（保留 v2）。
  controller.HandleButton(UiButton::kMinus);
  assert(!controller.ShouldBackupOnUpload());
  WriteBinaryFile(save_u2 / "slot01.dat", "u2-v2");
  assert(controller.ExecuteUploadSelected().IsOk());
  assert(cloud_store.games.at(gid).backups.empty());

  controller.HandleButton(UiButton::kMinus);
  assert(controller.ShouldBackupOnUpload());
  WriteBinaryFile(save_u2 / "slot01.dat", "u2-v3");
  assert(controller.ExecuteUploadSelected().IsOk());
  assert(cloud_store.games.at(gid).backups.size() == 1);
  const std::string cloud_bk_id = cloud_store.games.at(gid).backups[0].backup_id;

  // 4. 打开备份列表 -> 查看云端备份清单 -> 下载云端备份覆写 save:/（同时保留写前 SD 卡备份）。
  controller.HandleButton(UiButton::kShoulderR);
  assert(controller.Screen() == UiScreen::kBackups);
  controller.HandleButton(UiButton::kRight);
  assert(controller.IsViewingCloudBackups());
  controller.HandleButton(UiButton::kTriggerZL);
  assert(controller.Screen() == UiScreen::kBackupDetail);
  assert(controller.InspectedBackup().has_value());
  assert(controller.InspectedBackup()->backup_id == cloud_bk_id);
  controller.HandleButton(UiButton::kBack);
  assert(controller.Screen() == UiScreen::kBackups);

  controller.HandleButton(UiButton::kActionX);
  assert(controller.Screen() == UiScreen::kConfirmAction);
  assert(controller.PendingAction() == PendingActionKind::kDownloadCloudBackupToSwitch);
  controller.HandleButton(UiButton::kConfirm);
  assert(ReadBinaryFile(save_u2 / "slot01.dat") == "u2-v2");
  assert(controller.Inspection()->local_backups.size() == 1);

  // 5. 手动创建多次 SD 卡备份验证自动轮换上限生效，并删除本地与云端备份。
  assert(controller.ExecuteManualLocalBackup().IsOk());
  assert(CreateProtectiveBackup(save_u2.string(), backups_root.string(), "0100AABBCCDDEEFF",
                                "20261129_999999")
             .IsOk());
  assert(RotateLocalBackups(backups_root.string(), "0100AABBCCDDEEFF", 2).IsOk());
  assert(controller.InspectSelectedGame().IsOk());
  assert(controller.Inspection()->local_backups.size() == 2);

  assert(controller.ExecuteDeleteCloudBackup(0).IsOk());
  assert(cloud_store.games.at(gid).backups.empty());
  assert(controller.ExecuteDeleteLocalBackup(0).IsOk());
  assert(controller.Inspection()->local_backups.size() == 1);

  // 6. 删除云端游戏（保留本地存档文件）。
  controller.HandleButton(UiButton::kBack);
  controller.HandleButton(UiButton::kBack);
  assert(controller.Screen() == UiScreen::kGameList);
  controller.HandleButton(UiButton::kActionX);
  assert(controller.Screen() == UiScreen::kConfirmAction);
  assert(controller.PendingAction() == PendingActionKind::kDeleteCloudGame);
  controller.HandleButton(UiButton::kConfirm);
  assert(cloud_store.games.empty());
  assert(ReadBinaryFile(save_u2 / "slot01.dat") == "u2-v2");
}

}  // namespace
}  // namespace savedata_sync::sw

int main() {
  savedata_sync::sw::TestBuildMatchedGameList();
  savedata_sync::sw::TestControllerUploadDownloadAndLocalRestore();
  savedata_sync::sw::TestControllerExtendedCloudAndBackupFeatures();
  std::cout << "All Switch C++17 UI controller tests passed." << std::endl;
  return 0;
}
