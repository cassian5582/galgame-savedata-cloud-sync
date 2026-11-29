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
  struct GameRecord {
    std::string id;
    std::string name;
    std::int64_t revision = 0;
    std::map<std::string, std::string> files;
  };
  std::map<std::string, GameRecord> games;
  std::string active_tx_game_id;
  std::vector<std::string> active_tx_upload_paths;
  std::map<std::string, std::string> active_tx_files;
  int next_id = 1;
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

    if (method == "GET" && path == "/api/v1/games") {
      JsonValue::Array arr;
      for (const auto& [id, g] : store_->games) {
        JsonValue::Object obj;
        obj.emplace("gameId", JsonValue(id));
        obj.emplace("name", JsonValue(g.name));
        obj.emplace("revision", JsonValue(g.revision));
        obj.emplace("updatedAt", JsonValue(static_cast<std::int64_t>(1000)));
        obj.emplace("fileCount", JsonValue(static_cast<std::int64_t>(g.files.size())));
        obj.emplace("totalBytes", JsonValue(static_cast<std::int64_t>(0)));
        arr.emplace_back(std::move(obj));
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
      MockCloudStore::GameRecord rec{id, name, 0, {}};
      store_->games[id] = rec;
      JsonValue::Object obj;
      obj.emplace("gameId", JsonValue(id));
      obj.emplace("name", JsonValue(name));
      obj.emplace("revision", JsonValue(static_cast<std::int64_t>(0)));
      obj.emplace("updatedAt", JsonValue(static_cast<std::int64_t>(1000)));
      obj.emplace("fileCount", JsonValue(static_cast<std::int64_t>(0)));
      obj.emplace("totalBytes", JsonValue(static_cast<std::int64_t>(0)));
      resp.status_code = 201;
      resp.body = EnvelopeOk(JsonValue(std::move(obj)));
      return Result<HttpResponse>::Ok(resp);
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

    if (method == "GET" && path.find("/backups") != std::string::npos) {
      JsonValue::Object out;
      out.emplace("complete", JsonValue(JsonValue::Array{}));
      resp.status_code = 200;
      resp.body = EnvelopeOk(JsonValue(std::move(out)));
      return Result<HttpResponse>::Ok(resp);
    }

    if (method == "POST" && path.find("/transactions") != std::string::npos &&
        path.find("/commit") == std::string::npos) {
      const std::string gid = ExtractGameId(path);
      auto parsed = ParseJson(body);
      assert(parsed.IsOk());
      const auto* up_arr = parsed.Value().Find("uploadFiles")->AsArray();
      store_->active_tx_game_id = gid;
      store_->active_tx_files = store_->games.at(gid).files;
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
      g.files = store_->active_tx_files;
      ++g.revision;
      JsonValue::Object out;
      out.emplace("revision", JsonValue(g.revision));
      out.emplace("updatedAt", JsonValue(static_cast<std::int64_t>(3000)));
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
    const std::string& data = store_->games.at(gid).files.at(rel);
    WriteBinaryFile(local_dest_path, data);

    HttpResponse resp;
    resp.status_code = 200;
    resp.headers["x-cloud-protocol-version"] = std::to_string(kCloudProtocolVersion);
    resp.headers["x-cloud-sha256"] = ComputeSha256Hex(data);
    return Result<HttpResponse>::Ok(resp);
  }

 private:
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

}  // namespace
}  // namespace savedata_sync::sw

int main() {
  savedata_sync::sw::TestBuildMatchedGameList();
  savedata_sync::sw::TestControllerUploadDownloadAndLocalRestore();
  std::cout << "All Switch C++17 UI controller tests passed." << std::endl;
  return 0;
}
