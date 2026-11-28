#include <cassert>
#include <curl/curl.h>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <memory>
#include <string>
#include <vector>

#include "core/cloud_client.hpp"
#include "core/cloud_models.hpp"
#include "platform/curl_transport.hpp"
#include "platform/switch_library.hpp"
#include "platform/switch_save_fs.hpp"
#include "ui/app_controller.hpp"

namespace savedata_sync::sw {
namespace {

namespace fs = std::filesystem;

void WriteFile(const fs::path& path, const std::string& content) {
  if (path.has_parent_path()) {
    fs::create_directories(path.parent_path());
  }
  std::ofstream ofs(path, std::ios::binary | std::ios::trunc);
  assert(ofs.is_open());
  ofs.write(content.data(), static_cast<std::streamsize>(content.size()));
  assert(ofs.good());
}

std::string ReadFile(const fs::path& path) {
  std::ifstream ifs(path, std::ios::binary);
  assert(ifs.is_open());
  return std::string((std::istreambuf_iterator<char>(ifs)), std::istreambuf_iterator<char>());
}

int RunLiveE2E(const std::string& base_url, const std::string& token, const std::string& work_dir) {
  const fs::path root(work_dir);
  const fs::path save_dir = root / "save";
  const fs::path config_path = root / "config.json";
  const fs::path state_path = root / "state.json";
  const fs::path backups_root = root / "backups";
  const fs::path staging_root = root / "staging";

  WriteFile(save_dir / "slot01.dat", "save-v1");
  WriteFile(save_dir / "sub" / "meta.sav", "meta-v1");
  WriteFile(config_path,
            "{\"serverName\":\"Live E2E\",\"baseUrl\":\"" + base_url + "\",\"token\":\"" +
                token + "\",\"titleAliases\":{\"0100aabbccddeeff\":\"  AIR HD  \"}}");

  // 校验无效 Bearer Token 会被真实服务端以 unauthorized 拒绝。
  {
    SwitchCloudConfig bad_cfg;
    bad_cfg.base_url = base_url;
    bad_cfg.token = "invalid-token-value";
    CurlTransportOptions opts;
    CurlHttpTransport transport(opts);
    CloudClient bad_client(bad_cfg, transport);
    const auto res = bad_client.ListGames();
    assert(!res.IsOk());
    assert(res.Error().code == "unauthorized");
  }

  AppEnvironment env;
  env.config_path = config_path.string();
  env.state_path = state_path.string();
  env.backups_root = backups_root.string();
  env.staging_root = staging_root.string();
  env.select_account = []() {
    SwitchAccountInfo acc;
    acc.uid = {1, 2};
    acc.uid_hex = FormatAccountUidHex(acc.uid);
    acc.nickname = "E2E";
    return Result<SwitchAccountInfo>::Ok(acc);
  };
  env.list_titles = [](const std::map<std::string, std::string>& aliases) {
    std::vector<SwitchTitleInfo> titles;
    titles.push_back(
        SwitchTitleInfo{0x0100AABBCCDDEEFFULL, "0100AABBCCDDEEFF", "AIR", "Key", ""});
    ResolveInstalledTitleCloudNames(titles, aliases);
    return Result<std::vector<SwitchTitleInfo>>::Ok(std::move(titles));
  };
  env.mount_save = [save_dir](std::uint64_t, const std::array<std::uint64_t, 2>&) {
    return SaveMountGuard::FromHostDirectory(save_dir.string());
  };
  env.create_transport = [](const SwitchCloudConfig& cfg) {
    CurlTransportOptions opts;
    opts.ca_cert_path = cfg.ca_cert_path;
    return std::make_unique<CurlHttpTransport>(opts);
  };

  AppController controller(std::move(env));
  const auto init_res = controller.Initialize();
  assert(init_res.IsOk());
  assert(controller.IsCloudConnected());
  assert(controller.Health().has_value());
  assert(controller.Health()->cloud_protocol_version == kCloudProtocolVersion);
  assert(controller.MatchedGames().size() == 1);

  // 第 1 次上传：在真实服务端创建游戏并提交 revision 1。
  assert(controller.InspectSelectedGame().IsOk());
  assert(controller.ExecuteUploadSelected().IsOk());
  assert(controller.MatchedGames()[0].cloud_game.has_value());
  assert(controller.MatchedGames()[0].cloud_game->revision == 1);
  const auto loaded_state_v1 = LoadStateFile(state_path.string());
  assert(loaded_state_v1.IsOk());
  assert(loaded_state_v1.Value().games.at("air hd").revision == 1);

  // 第 2 次上传：更新文件并促使服务端生成 revision 1 的历史备份。
  WriteFile(save_dir / "slot01.dat", "save-v2-updated-content");
  assert(controller.ExecuteUploadSelected().IsOk());
  assert(controller.MatchedGames()[0].cloud_game->revision == 2);
  assert(controller.Inspection().has_value());
  assert(controller.Inspection()->cloud_backups.size() == 1);

  // 本机改坏后从真实服务端下载：校验 x-cloud-sha256 并检查 SD 卡写前保护备份。
  WriteFile(save_dir / "slot01.dat", "corrupted-local-bytes");
  assert(controller.ExecuteDownloadSelected().IsOk());
  assert(ReadFile(save_dir / "slot01.dat") == "save-v2-updated-content");
  assert(ReadFile(save_dir / "sub" / "meta.sav") == "meta-v1");
  assert(!controller.Inspection()->local_backups.empty());
  const fs::path latest_sd_backup(controller.Inspection()->local_backups[0].full_path);
  assert(ReadFile(latest_sd_backup / "slot01.dat") == "corrupted-local-bytes");

  // 云端回滚至上一备份（revision 1）并再次下载，确认回到 save-v1。
  assert(controller.ExecuteRestoreCloudBackup(0).IsOk());
  assert(controller.MatchedGames()[0].cloud_game->revision == 3);
  assert(controller.ExecuteDownloadSelected().IsOk());
  assert(ReadFile(save_dir / "slot01.dat") == "save-v1");
  return 0;
}

}  // namespace
}  // namespace savedata_sync::sw

int main(int argc, char** argv) {
  if (argc < 4) {
    std::cerr << "Usage: cloud_live_e2e <base_url> <token> <work_dir>" << std::endl;
    return 2;
  }
  curl_global_init(CURL_GLOBAL_DEFAULT);
  const int rc = savedata_sync::sw::RunLiveE2E(argv[1], argv[2], argv[3]);
  curl_global_cleanup();
  if (rc == 0) {
    std::cout << "All Switch C++ <-> cloud-server live E2E checks passed." << std::endl;
  }
  return rc;
}
