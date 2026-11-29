#include <cassert>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <map>
#include <string>
#include <vector>

#include "core/name_rules.hpp"
#include "core/sha256.hpp"
#include "core/sync_planner.hpp"
#include "platform/curl_transport.hpp"
#include "platform/switch_library.hpp"
#include "platform/switch_save_fs.hpp"

namespace savedata_sync::sw {
namespace {

namespace fs = std::filesystem;

class TempDirGuard {
 public:
  explicit TempDirGuard(const std::string& label) {
    const auto ticks = std::chrono::steady_clock::now().time_since_epoch().count();
    path_ = fs::temp_directory_path() / ("savedata_sync_sw_test_" + label + "_" + std::to_string(ticks));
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

void TestSaveScanAndLimits() {
  TempDirGuard temp("scan");
  const fs::path save_dir = temp.Path() / "save";
  fs::create_directories(save_dir);

  WriteBinaryFile(save_dir / "slot01.dat", "alpha-save");
  WriteBinaryFile(save_dir / "sub" / "meta.sav", "beta-meta");
  WriteBinaryFile(save_dir / ".nomedia", "ignored");
  WriteBinaryFile(save_dir / "CON", "reserved-ignored");

  const auto scan_res = ScanSaveDirectory(save_dir.string());
  assert(scan_res.IsOk());
  const auto& entries = scan_res.Value();
  // `slot01.dat`, `sub`, `sub/meta.sav` 三个有效条目；`.nomedia` 与保留名 `CON` 均应跳过。
  assert(entries.size() == 3);
  bool found_slot01 = false;
  bool found_sub_dir = false;
  bool found_meta = false;
  for (const auto& e : entries) {
    const std::string joined = JoinRelativePath(e.path);
    if (joined == "slot01.dat") {
      found_slot01 = true;
      assert(!e.is_directory);
      assert(e.size_bytes == 10);
      assert(e.sha256 == ComputeSha256Hex("alpha-save"));
    } else if (joined == "sub") {
      found_sub_dir = true;
      assert(e.is_directory);
    } else if (joined == "sub/meta.sav") {
      found_meta = true;
      assert(!e.is_directory);
      assert(e.sha256 == ComputeSha256Hex("beta-meta"));
    }
  }
  assert(found_slot01 && found_sub_dir && found_meta);

  // 验证超过 `kMaxFiles` 时立即触发 `LIMIT_EXCEEDED`。
  const fs::path overflow_dir = temp.Path() / "overflow";
  fs::create_directories(overflow_dir);
  for (std::size_t i = 0; i <= kMaxFiles; ++i) {
    WriteBinaryFile(overflow_dir / ("f_" + std::to_string(i) + ".bin"), "x");
  }
  const auto limit_res = ScanSaveDirectory(overflow_dir.string());
  assert(!limit_res.IsOk());
  assert(limit_res.Error().code == "LIMIT_EXCEEDED");
}

void TestSaveScanAndBackupWithTrailingSlash() {
  TempDirGuard temp("scan_backup_paths");
  const fs::path save_dir = temp.Path() / "save";
  const fs::path backups_dir = temp.Path() / "backups";
  const std::string title_id_hex = "0100AABBCCDDEEFF";
  WriteBinaryFile(save_dir / "savedata000", "save-body");
  WriteBinaryFile(save_dir / "sub" / "savedata001", "nested-body");
  WriteBinaryFile(save_dir / "sub" / "deep" / "savedata002", "deep-body");
  WriteBinaryFile(save_dir / "other" / "savedata003", "sibling-body");

  const std::string root = save_dir.generic_string() + "/";
  const auto scan = ScanSaveDirectory(root);
  assert(scan.IsOk());
  assert(scan.Value().size() == 7);
  std::map<std::string, std::string> hashes;
  for (const auto& entry : scan.Value()) {
    if (!entry.is_directory) {
      hashes.emplace(JoinRelativePath(entry.path), entry.sha256);
    }
  }
  assert(hashes.at("savedata000") == ComputeSha256Hex("save-body"));
  assert(hashes.at("sub/savedata001") == ComputeSha256Hex("nested-body"));
  assert(hashes.at("sub/deep/savedata002") == ComputeSha256Hex("deep-body"));
  assert(hashes.at("other/savedata003") == ComputeSha256Hex("sibling-body"));

  const auto backup =
      CreateProtectiveBackup(root, backups_dir.string(), title_id_hex, "20261129_020001");
  assert(backup.IsOk());
  assert(backup.Value().file_count == 4);
  const fs::path backup_dir(backup.Value().full_path);
  assert(ReadBinaryFile(backup_dir / "savedata000") == "save-body");
  assert(ReadBinaryFile(backup_dir / "sub" / "savedata001") == "nested-body");
  assert(ReadBinaryFile(backup_dir / "sub" / "deep" / "savedata002") == "deep-body");
  assert(ReadBinaryFile(backup_dir / "other" / "savedata003") == "sibling-body");
  assert(ReadBinaryFile(save_dir / "savedata000") == "save-body");
}

void TestApplyStagedDownloadSafetyAndBackup() {
  TempDirGuard temp("apply");
  const fs::path save_dir = temp.Path() / "save";
  const fs::path staging_dir = temp.Path() / "staging";
  const fs::path backups_dir = temp.Path() / "backups";
  const std::string title_id_hex = "0100AABBCCDDEEFF";

  WriteBinaryFile(save_dir / "slot01.dat", "old-save-content");
  WriteBinaryFile(save_dir / "extra.tmp", "stale-file");

  SyncPlan bad_plan;
  bad_plan.direction = SyncDirection::kCloudToLocal;
  bad_plan.download_files.push_back(DownloadFilePlanItem{{"slot01.dat"}, 12, std::nullopt});

  int commit_calls = 0;
  const auto commit_fn = [&commit_calls]() {
    ++commit_calls;
    return Result<void>::Ok();
  };

  // 暂存文件缺失时应先中止，不得创建保护备份、不得修改 save 目录、不得调用 commit_save_fn。
  const auto fail_res =
      ApplyStagedDownloadToSaveDir(save_dir.string(), staging_dir.string(), bad_plan,
                                   backups_dir.string(), title_id_hex, "20261128_000001", commit_fn);
  assert(!fail_res.IsOk());
  assert(fail_res.Error().code == "STAGED_FILE_MISSING");
  assert(commit_calls == 0);
  assert(!fs::exists(backups_dir / title_id_hex / "20261128_000001"));
  assert(ReadBinaryFile(save_dir / "slot01.dat") == "old-save-content");

  // 就绪后应生成保护备份、覆盖目标文件、删除多余项，并恰好提交一次。
  const std::string new_slot = "new-cloud-save-v2";
  const std::string nested_cfg = "cfg-body";
  WriteBinaryFile(staging_dir / "slot01.dat", new_slot);
  WriteBinaryFile(staging_dir / "system" / "global.cfg", nested_cfg);

  SyncPlan good_plan;
  good_plan.direction = SyncDirection::kCloudToLocal;
  good_plan.should_delete_extras = true;
  good_plan.create_directories.push_back({"system"});
  good_plan.download_files.push_back(
      DownloadFilePlanItem{{"slot01.dat"}, new_slot.size(), std::nullopt});
  good_plan.download_files.push_back(
      DownloadFilePlanItem{{"system", "global.cfg"}, nested_cfg.size(), std::nullopt});
  good_plan.delete_files.push_back({"extra.tmp"});

  const auto ok_res =
      ApplyStagedDownloadToSaveDir(save_dir.string(), staging_dir.string(), good_plan,
                                   backups_dir.string(), title_id_hex, "20261128_000002", commit_fn);
  assert(ok_res.IsOk());
  assert(commit_calls == 1);
  assert(ReadBinaryFile(save_dir / "slot01.dat") == new_slot);
  assert(ReadBinaryFile(save_dir / "system" / "global.cfg") == nested_cfg);
  assert(!fs::exists(save_dir / "extra.tmp"));

  const fs::path backup_path = backups_dir / title_id_hex / "20261128_000002";
  assert(ReadBinaryFile(backup_path / "slot01.dat") == "old-save-content");
  assert(ReadBinaryFile(backup_path / "extra.tmp") == "stale-file");
}

void TestRestoreLocalBackup() {
  TempDirGuard temp("restore");
  const fs::path save_dir = temp.Path() / "save";
  const fs::path backups_dir = temp.Path() / "backups";
  const std::string title_id_hex = "0100112233445566";
  const fs::path old_backup = backups_dir / title_id_hex / "20261127_120000";

  WriteBinaryFile(old_backup / "save.dat", "backup-v1");
  WriteBinaryFile(save_dir / "save.dat", "broken-v2");
  WriteBinaryFile(save_dir / "only_v2.dat", "temp");

  int commit_calls = 0;
  const auto restore_res = RestoreLocalBackupToSaveDir(
      save_dir.string(), old_backup.string(), backups_dir.string(), title_id_hex,
      "20261128_120500", [&commit_calls]() {
        ++commit_calls;
        return Result<void>::Ok();
      });
  assert(restore_res.IsOk());
  assert(commit_calls == 1);
  assert(ReadBinaryFile(save_dir / "save.dat") == "backup-v1");
  assert(!fs::exists(save_dir / "only_v2.dat"));
  assert(ReadBinaryFile(backups_dir / title_id_hex / "20261128_120500" / "save.dat") == "broken-v2");

  const auto list_res = ListLocalBackups(backups_dir.string(), title_id_hex);
  assert(list_res.IsOk());
  assert(list_res.Value().size() == 2);
  assert(list_res.Value()[0].backup_id == "20261128_120500");
  assert(list_res.Value()[1].backup_id == "20261127_120000");
}

void TestConfigAndStatePersistence() {
  TempDirGuard temp("cfg_state");
  const fs::path config_path = temp.Path() / "config.json";
  const fs::path state_path = temp.Path() / "nested" / "state.json";

  WriteBinaryFile(config_path,
                  R"({"serverName":"Home NAS","baseUrl":"https://nas.local:8443/","token":"tok_123","titleAliases":{"0100123456789abc":"Custom Game"}})");
  const auto cfg_res = LoadConfigFile(config_path.string());
  assert(cfg_res.IsOk());
  assert(cfg_res.Value().base_url == "https://nas.local:8443");
  assert(cfg_res.Value().ca_cert_path == kDefaultCaCertPath);

  const auto missing_state = LoadStateFile(state_path.string());
  assert(missing_state.IsOk());
  assert(missing_state.Value().games.empty());

  const std::string expected_sha = ComputeSha256Hex("slot01-body");
  CloudSyncState state;
  GameSyncRecord record;
  record.cloud_game_id = "game-01";
  record.revision = 5;
  record.files["slot01.dat"] = CachedFileRecord{42, expected_sha};
  state.games["custom game"] = record;

  assert(SaveStateFile(state_path.string(), state).IsOk());
  const auto loaded_state = LoadStateFile(state_path.string());
  assert(loaded_state.IsOk());
  assert(loaded_state.Value().games.size() == 1);
  assert(loaded_state.Value().games.at("custom game").revision == 5);
  assert(loaded_state.Value().games.at("custom game").files.at("slot01.dat").sha256 ==
         expected_sha);

  const std::string backup_id = MakeTimestampBackupId();
  assert(backup_id.size() == 15 && backup_id[8] == '_');
}

void TestTitleAndCurlHelpers() {
  assert(FormatTitleIdHex(0x0100AABBCCDDEEFFULL) == "0100AABBCCDDEEFF");
  assert(FormatAccountUidHex({0x0123456789ABCDEFULL, 0xFEDCBA9876543210ULL}) ==
         "0123456789ABCDEFFEDCBA9876543210");

  std::vector<SwitchTitleInfo> titles;
  titles.push_back(SwitchTitleInfo{0x0100000000000002ULL, "", "Zeta Title", "Dev", ""});
  titles.push_back(SwitchTitleInfo{0x0100000000000001ULL, "", "Original Name", "Dev", ""});

  std::map<std::string, std::string> aliases;
  aliases["0100000000000001"] = "Alpha Alias";
  ResolveInstalledTitleCloudNames(titles, aliases);
  assert(titles[0].cloud_game_name == "Alpha Alias");
  assert(titles[1].cloud_game_name == "Zeta Title");

  std::map<std::string, std::string> headers;
  ParseHeaderLine("HTTP/1.1 200 OK\r\n", headers);
  ParseHeaderLine("X-Cloud-Sha256:  deadbeef  \r\n", headers);
  ParseHeaderLine("X-Cloud-Protocol-Version: 1\r\n", headers);
  assert(headers["x-cloud-sha256"] == "deadbeef");
  assert(headers["x-cloud-protocol-version"] == "1");

  TempDirGuard temp("curl");
  const fs::path missing_ca = temp.Path() / "missing.pem";
  const fs::path present_ca = temp.Path() / "cacert.pem";
  WriteBinaryFile(present_ca, "PEM");

  assert(ValidateCaCertForUrl("http://192.168.1.10:8080/api/v1/health", missing_ca.string()).IsOk());
  const auto https_missing =
      ValidateCaCertForUrl("https://cloud.example.com/api/v1/health", missing_ca.string());
  assert(!https_missing.IsOk());
  assert(https_missing.Error().code == "TLS_CA_MISSING");
  assert(ValidateCaCertForUrl("https://cloud.example.com/api/v1/health", present_ca.string()).IsOk());
}

void TestDeleteAndRotateLocalBackups() {
  TempDirGuard temp("rotate");
  const fs::path save_dir = temp.Path() / "save";
  const fs::path backups_dir = temp.Path() / "backups";
  const std::string title_id_hex = "0100AABBCCDDEEFF";

  WriteBinaryFile(save_dir / "slot.dat", "v1");
  assert(CreateProtectiveBackup(save_dir.string(), backups_dir.string(), title_id_hex,
                                "20261129_010001")
             .IsOk());
  assert(CreateProtectiveBackup(save_dir.string(), backups_dir.string(), title_id_hex,
                                "20261129_010002")
             .IsOk());
  assert(CreateProtectiveBackup(save_dir.string(), backups_dir.string(), title_id_hex,
                                "20261129_010003")
             .IsOk());
  assert(CreateProtectiveBackup(save_dir.string(), backups_dir.string(), title_id_hex,
                                "20261129_010004")
             .IsOk());

  // 越界路径段与超出允许上限的保留份数应被拒绝。
  assert(DeleteLocalBackup(backups_dir.string(), title_id_hex, "../escape").Error().code ==
         "INVALID_PATH");
  assert(RotateLocalBackups(backups_dir.string(), title_id_hex, 0).Error().code ==
         "INVALID_ARGUMENT");

  const auto rot_res = RotateLocalBackups(backups_dir.string(), title_id_hex, 2);
  assert(rot_res.IsOk());
  assert(rot_res.Value() == 2);

  const auto remaining = ListLocalBackups(backups_dir.string(), title_id_hex);
  assert(remaining.IsOk());
  assert(remaining.Value().size() == 2);
  assert(remaining.Value()[0].backup_id == "20261129_010004");
  assert(remaining.Value()[1].backup_id == "20261129_010003");

  assert(DeleteLocalBackup(backups_dir.string(), title_id_hex, "20261129_010003").IsOk());
  const auto after_delete = ListLocalBackups(backups_dir.string(), title_id_hex);
  assert(after_delete.IsOk());
  assert(after_delete.Value().size() == 1);
  assert(after_delete.Value()[0].backup_id == "20261129_010004");
}

}  // namespace
}  // namespace savedata_sync::sw

int main() {
  savedata_sync::sw::TestSaveScanAndLimits();
  savedata_sync::sw::TestSaveScanAndBackupWithTrailingSlash();
  savedata_sync::sw::TestApplyStagedDownloadSafetyAndBackup();
  savedata_sync::sw::TestRestoreLocalBackup();
  savedata_sync::sw::TestConfigAndStatePersistence();
  savedata_sync::sw::TestTitleAndCurlHelpers();
  savedata_sync::sw::TestDeleteAndRotateLocalBackups();
  std::cout << "All Switch C++17 platform tests passed." << std::endl;
  return 0;
}
