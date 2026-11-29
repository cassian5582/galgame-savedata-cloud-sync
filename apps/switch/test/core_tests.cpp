#include <cassert>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <map>
#include <string>
#include <vector>

#include "core/cloud_client.hpp"
#include "core/json_codec.hpp"
#include "core/name_rules.hpp"
#include "core/sha256.hpp"
#include "core/sync_planner.hpp"

namespace fs = std::filesystem;

using savedata_sync::sw::CachedFileRecord;
using savedata_sync::sw::CloudClient;
using savedata_sync::sw::CloudSnapshot;
using savedata_sync::sw::CloudSyncState;
using savedata_sync::sw::ComputeFileSha256Hex;
using savedata_sync::sw::ComputeSha256Hex;
using savedata_sync::sw::FileEntry;
using savedata_sync::sw::GameSyncRecord;
using savedata_sync::sw::HttpResponse;
using savedata_sync::sw::HttpTransport;
using savedata_sync::sw::JsonValue;
using savedata_sync::sw::NormalizeCloudBaseUrl;
using savedata_sync::sw::NormalizeGameNameKey;
using savedata_sync::sw::ParseJson;
using savedata_sync::sw::ParseSwitchCloudConfig;
using savedata_sync::sw::ParseSyncState;
using savedata_sync::sw::ResolveCloudGameName;
using savedata_sync::sw::Result;
using savedata_sync::sw::SerializeSyncState;
using savedata_sync::sw::SplitRelativePath;
using savedata_sync::sw::SwitchCloudConfig;
using savedata_sync::sw::kMaxFileBytes;
using savedata_sync::sw::kMaxFiles;

namespace {

class StubHttpTransport : public HttpTransport {
 public:
  struct CallRecord {
    std::string method;
    std::string url;
    std::map<std::string, std::string> headers;
    std::string body;
  };

  std::vector<HttpResponse> next_responses;
  std::vector<CallRecord> calls;
  std::map<std::string, std::string> download_payloads;
  std::map<std::string, std::string> download_sha_overrides;

  Result<HttpResponse> Request(const std::string& method,
                               const std::string& url,
                               const std::map<std::string, std::string>& headers,
                               const std::string& body) override {
    calls.push_back(CallRecord{method, url, headers, body});
    if (next_responses.empty()) {
      return Result<HttpResponse>::Err("network-failure", "No stubbed response configured.");
    }
    HttpResponse res = std::move(next_responses.front());
    next_responses.erase(next_responses.begin());
    return Result<HttpResponse>::Ok(std::move(res));
  }

  Result<HttpResponse> UploadFile(const std::string& url,
                                  const std::map<std::string, std::string>& headers,
                                  const std::string& local_file_path) override {
    std::ifstream in(local_file_path, std::ios::binary);
    if (!in.is_open()) {
      return Result<HttpResponse>::Err("io-failure", "Cannot read upload file.");
    }
    const std::string content((std::istreambuf_iterator<char>(in)),
                              std::istreambuf_iterator<char>());
    calls.push_back(CallRecord{"PUT", url, headers, content});
    if (next_responses.empty()) {
      return Result<HttpResponse>::Err("network-failure", "No stubbed upload response.");
    }
    HttpResponse res = std::move(next_responses.front());
    next_responses.erase(next_responses.begin());
    return Result<HttpResponse>::Ok(std::move(res));
  }

  Result<HttpResponse> DownloadFile(const std::string& url,
                                    const std::map<std::string, std::string>& headers,
                                    const std::string& local_dest_path) override {
    calls.push_back(CallRecord{"GET", url, headers, ""});
    const auto it = download_payloads.find(url);
    if (it == download_payloads.end()) {
      return Result<HttpResponse>::Ok(HttpResponse{
          404,
          {},
          R"({"status":"error","error":{"code":"not-found","message":"Missing","canRetry":false}})",
      });
    }
    std::ofstream out(local_dest_path, std::ios::binary);
    out.write(it->second.data(), static_cast<std::streamsize>(it->second.size()));
    out.close();

    std::string sha = ComputeSha256Hex(it->second);
    if (const auto ov = download_sha_overrides.find(url); ov != download_sha_overrides.end()) {
      sha = ov->second;
    }
    return Result<HttpResponse>::Ok(HttpResponse{
        200,
        {{"x-cloud-sha256", sha}, {"x-cloud-protocol-version", "1"}},
        "",
    });
  }
};

void WriteTempFile(const fs::path& path, const std::string& bytes) {
  fs::create_directories(path.parent_path());
  std::ofstream out(path, std::ios::binary);
  out.write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
}

void TestSha256() {
  assert(ComputeSha256Hex("") ==
         "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert(ComputeSha256Hex("abc") ==
         "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");

  const fs::path tmp = fs::temp_directory_path() / "savedata_sw_sha_test.bin";
  WriteTempFile(tmp, "abc");
  auto file_hash = ComputeFileSha256Hex(tmp.string());
  fs::remove(tmp);
  assert(file_hash.IsOk());
  assert(file_hash.Value() ==
         "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
}

void TestJsonAndConfig() {
  auto valid = ParseJson(R"({"a":1,"b":[true,null,"hi\u0021"],"nest":{"k":"v"}})");
  assert(valid.IsOk());
  assert(*valid.Value().Find("a")->AsInt64() == 1);
  assert(*(*valid.Value().Find("b")->AsArray())[2].AsString() == "hi!");

  assert(!ParseJson(R"({"a":1,"a":2})").IsOk());
  assert(!ParseJson(R"({"a":1} trailing)").IsOk());
  assert(!ParseJson(R"({"bad":"\uD800"})").IsOk());

  assert(NormalizeGameNameKey("  Summer Pockets  ") == "summer pockets");
  auto url_res = NormalizeCloudBaseUrl("HTTPS://198.51.100.1:8443///");
  assert(url_res.IsOk());
  assert(url_res.Value() == "https://198.51.100.1:8443");
  assert(!NormalizeCloudBaseUrl("ftp://example.com").IsOk());
  assert(!NormalizeCloudBaseUrl("https://user:pass@example.com").IsOk());

  assert(SplitRelativePath("slot1/save01.dat").IsOk());
  assert(!SplitRelativePath("../secret.txt").IsOk());
  assert(!SplitRelativePath("dir/CON.dat").IsOk());
  assert(!SplitRelativePath(".nomedia").IsOk());

  auto cfg = ParseSwitchCloudConfig(R"({
    "serverName": "My Switch Cloud",
    "baseUrl": "https://198.51.100.10:8443/",
    "token": "secret-token-value",
    "caCertPath": "sdmc:/switch/galgame-cloud-sync/cacert.pem",
    "localBackupKeepCount": 12,
    "titleAliases": { "0100AABBCCDDEEFF": "Summer Pockets" }
  })");
  assert(cfg.IsOk());
  assert(cfg.Value().local_backup_keep_count == 12);
  assert(!ParseSwitchCloudConfig(
              "{\"baseUrl\":\"https://198.51.100.10:8443\",\"token\":\"t\",\"localBackupKeepCount\":" +
              std::to_string(savedata_sync::sw::kMaxLocalBackupKeepCount + 1) + "}")
              .IsOk());
  assert(!ParseSwitchCloudConfig(
              "{\"baseUrl\":\"https://198.51.100.10:8443\",\"token\":\"t\",\"localBackupKeepCount\":" +
              std::to_string(savedata_sync::sw::kMinLocalBackupKeepCount - 1) + "}")
              .IsOk());
  assert(ResolveCloudGameName("0100aabbccddeeff", "サマポケ", cfg.Value().title_aliases) ==
         "Summer Pockets");
  assert(ResolveCloudGameName("0100111122223333", "  Clannad  ", cfg.Value().title_aliases) ==
         "Clannad");

  CloudSyncState state;
  GameSyncRecord rec;
  rec.cloud_game_id = "game-1";
  rec.revision = 3;
  rec.files.emplace("slot1/a.dat", CachedFileRecord{12, ComputeSha256Hex("hello-save!")});
  state.games.emplace("summer pockets", rec);
  const std::string dumped = SerializeSyncState(state);
  auto reloaded = ParseSyncState(dumped);
  assert(reloaded.IsOk());
  assert(reloaded.Value().games.at("summer pockets").revision == 3);
}

void TestSyncPlannerShaAndLimits() {
  const std::string hash_same = ComputeSha256Hex("same-data");
  const std::string hash_new = ComputeSha256Hex("new-data!");

  CloudSnapshot remote;
  remote.game_id = "g1";
  remote.revision = 4;
  remote.entries = {
      FileEntry{{"slot1"}, true, 0, std::nullopt, ""},
      FileEntry{{"slot1", "same.dat"}, false, 9, std::nullopt, ""},
      FileEntry{{"diff.dat"}, false, 9, std::nullopt, ""},
      FileEntry{{"old.dat"}, false, 4, std::nullopt, ""},
  };

  std::vector<FileEntry> local = {
      FileEntry{{"slot1"}, true, 0, std::nullopt, ""},
      FileEntry{{"slot2"}, true, 0, std::nullopt, ""},
      // same.dat 大小和缓存 sha256 与 revision=4 一致 -> 跳过上传。
      FileEntry{{"slot1", "same.dat"}, false, 9, std::nullopt, hash_same},
      // diff.dat 虽然大小同为 9 字节，但 SHA-256 不同 -> 必须上传！
      FileEntry{{"diff.dat"}, false, 9, std::nullopt, hash_new},
  };

  GameSyncRecord cached;
  cached.cloud_game_id = "g1";
  cached.revision = 4;
  cached.files.emplace("slot1/same.dat", CachedFileRecord{9, hash_same});
  cached.files.emplace("diff.dat", CachedFileRecord{9, hash_same});

  auto up_plan = BuildUploadPlan(local, remote, cached, true);
  assert(up_plan.IsOk());
  assert(up_plan.Value().skipped_count == 1);
  assert(up_plan.Value().upload_files.size() == 1);
  assert(up_plan.Value().upload_files[0].path == std::vector<std::string>({"diff.dat"}));
  assert(up_plan.Value().create_directories == std::vector<std::vector<std::string>>({{"slot2"}}));
  assert(up_plan.Value().delete_files == std::vector<std::vector<std::string>>({{"old.dat"}}));

  // 单文件超限与文件数超限检查。
  auto too_big = BuildUploadPlan(
      {FileEntry{{"huge.bin"}, false, kMaxFileBytes + 1, std::nullopt, hash_new}}, remote,
      std::nullopt, false);
  assert(!too_big.IsOk());
  assert(too_big.Error().code == "resource-limit");

  std::vector<FileEntry> too_many;
  too_many.reserve(kMaxFiles + 1);
  for (std::size_t i = 0; i < kMaxFiles + 1; ++i) {
    too_many.push_back(FileEntry{{"f" + std::to_string(i) + ".sav"}, false, 1, std::nullopt, hash_same});
  }
  auto too_many_res = BuildUploadPlan(too_many, remote, std::nullopt, false);
  assert(!too_many_res.IsOk());
  assert(too_many_res.Error().code == "resource-limit");
}

void TestCloudClientFlows() {
  const fs::path work = fs::temp_directory_path() / "savedata_sw_client_test";
  fs::remove_all(work);
  fs::create_directories(work / "local");
  fs::create_directories(work / "staging");
  const std::string payload = "save-bytes-content";
  WriteTempFile(work / "local" / "save01.dat", payload);

  SwitchCloudConfig cfg;
  cfg.base_url = "https://198.51.100.1:8443";
  cfg.token = "tok";
  StubHttpTransport transport;
  CloudClient client(cfg, transport);

  // 1. FindOrCreateGame 命中规范化同名已有游戏，并附带 switch 平台标识与 converterId。
  transport.next_responses.push_back(HttpResponse{
      200,
      {{"x-cloud-protocol-version", "1"}},
      R"({"status":"success","value":[{"gameId":"cg-1","name":"Summer Pockets","revision":2,"updatedAt":1000,"fileCount":1,"totalBytes":18,"posterHash":null,"converterId":"WITCH ON THE HOLY NIGHT"}]})",
  });
  auto found = client.FindOrCreateGame("  summer pockets ");
  assert(found.IsOk());
  assert(found.Value().game_id == "cg-1");
  assert(found.Value().revision == 2);
  assert(found.Value().converter_id.has_value());
  assert(*found.Value().converter_id == "WITCH ON THE HOLY NIGHT");
  assert(!transport.calls.empty());
  assert(transport.calls.back().headers.at("x-cloud-platform") == "switch");

  // 2. UploadByPlan 完整事务流（创建事务 -> 上传文件 -> 提交）。
  CloudSnapshot empty_snap{"cg-1", 2, 1000, {}};
  auto plan = BuildUploadPlan(
      {FileEntry{{"save01.dat"}, false, payload.size(), std::nullopt, ComputeSha256Hex(payload)}},
      empty_snap, std::nullopt, false);
  assert(plan.IsOk());

  transport.next_responses.push_back(HttpResponse{
      201,
      {{"x-cloud-protocol-version", "1"}},
      R"({"status":"success","value":{"transactionId":"tx-9","expectedRevision":2,"expiresAt":999999,"requiredFileIndexes":[0]}})",
  });
  transport.next_responses.push_back(HttpResponse{
      200,
      {{"x-cloud-protocol-version", "1"}},
      R"({"status":"success","value":{"fileIndex":0,"sizeBytes":18,"sha256":"ignored"}})",
  });
  transport.next_responses.push_back(HttpResponse{
      200,
      {{"x-cloud-protocol-version", "1"}},
      R"({"status":"success","value":{"revision":3,"backupId":"bk-1","backupFileCount":1,"updatedAt":2000,"conversion":{"converterId":"WITCH ON THE HOLY NIGHT","sourcePlatform":"switch","targetPlatform":"windows","status":"succeeded","convertedRecords":1,"failedRecords":0,"message":null}}})",
  });
  auto commit = client.UploadByPlan("cg-1", 2, true, (work / "local").string(), plan.Value());
  assert(commit.IsOk());
  assert(commit.Value().revision == 3);
  assert(commit.Value().backup_id == "bk-1");
  assert(commit.Value().conversion.has_value());
  assert(commit.Value().conversion->target_platform == "windows");
  assert(commit.Value().conversion->status == "succeeded");

  // 3. DownloadByPlan 成功核对 SHA-256；校验和不匹配时必须拒绝。
  CloudSnapshot remote_dl{"cg-1", 3, 2000, {FileEntry{{"save01.dat"}, false, payload.size(), std::nullopt, ""}}};
  auto dl_plan = BuildDownloadPlan(remote_dl, {}, std::nullopt, false);
  assert(dl_plan.IsOk());
  const std::string dl_url =
      "https://198.51.100.1:8443/api/v1/games/cg-1/files?path=save01.dat&revision=3";
  transport.download_payloads[dl_url] = payload;
  auto dl_ok = client.DownloadByPlan("cg-1", 3, (work / "staging").string(), dl_plan.Value());
  assert(dl_ok.IsOk());
  assert(dl_ok.Value().size() == 1);
  assert(fs::exists(dl_ok.Value()[0]));

  transport.download_sha_overrides[dl_url] =
      "0000000000000000000000000000000000000000000000000000000000000000";
  auto dl_bad = client.DownloadByPlan("cg-1", 3, (work / "staging").string(), dl_plan.Value());
  assert(!dl_bad.IsOk());
  assert(dl_bad.Error().code == "checksum-mismatch");

  // 4. 409 revision-conflict 透传。
  transport.next_responses.push_back(HttpResponse{
      409,
      {{"x-cloud-protocol-version", "1"}},
      R"({"status":"error","error":{"code":"revision-conflict","message":"Version mismatch","canRetry":false}})",
  });
  auto conflict = client.UploadByPlan("cg-1", 1, true, (work / "local").string(), plan.Value());
  assert(!conflict.IsOk());
  assert(conflict.Error().code == "revision-conflict");

  // 5. 转换器目录、在线更新、绑定切换、游戏重命名与删除。
  transport.next_responses.push_back(HttpResponse{
      200,
      {{"x-cloud-protocol-version", "1"}},
      R"({"status":"success","value":{"converters":[{"id":"WITCH ON THE HOLY NIGHT","name":"魔法使之夜","version":"0.3.0","description":"PC/Switch"}],"repoUrl":"https://example.com/repo.git","gitCommit":"abc1234","updatedAt":2000,"canUpdate":true}})",
  });
  auto conv_list = client.ListConverters();
  assert(conv_list.IsOk());
  assert(conv_list.Value().converters.size() == 1);
  assert(conv_list.Value().converters[0].id == "WITCH ON THE HOLY NIGHT");
  assert(conv_list.Value().can_update);

  transport.next_responses.push_back(HttpResponse{
      200,
      {{"x-cloud-protocol-version", "1"}},
      R"({"status":"success","value":{"converters":[{"id":"WITCH ON THE HOLY NIGHT","name":"魔法使之夜","version":"0.4.0","description":null}],"repoUrl":null,"gitCommit":"def5678","updatedAt":3000,"canUpdate":true}})",
  });
  auto conv_upd = client.UpdateConverters();
  assert(conv_upd.IsOk());
  assert(conv_upd.Value().converters[0].version == "0.4.0");

  transport.next_responses.push_back(HttpResponse{
      200,
      {{"x-cloud-protocol-version", "1"}},
      R"({"status":"success","value":{"gameId":"cg-1","name":"Renamed Game","revision":3,"updatedAt":3001,"fileCount":1,"totalBytes":18,"posterHash":null,"converterId":"WITCH ON THE HOLY NIGHT"}})",
  });
  auto set_conv = client.SetGameConverter("cg-1", std::string("WITCH ON THE HOLY NIGHT"));
  assert(set_conv.IsOk());
  assert(set_conv.Value().converter_id == "WITCH ON THE HOLY NIGHT");

  transport.next_responses.push_back(HttpResponse{
      200,
      {{"x-cloud-protocol-version", "1"}},
      R"({"status":"success","value":{"gameId":"cg-1","name":"Renamed Game","revision":3,"updatedAt":3002,"fileCount":1,"totalBytes":18,"posterHash":null,"converterId":null}})",
  });
  auto renamed = client.RenameGame("cg-1", "  Renamed Game ");
  assert(renamed.IsOk());
  assert(renamed.Value().name == "Renamed Game");

  // 6. 云端备份清单、逐文件校验下载与删除。
  transport.next_responses.push_back(HttpResponse{
      200,
      {{"x-cloud-protocol-version", "1"}},
      R"({"status":"success","value":{"schemaVersion":1,"backupId":"bk-1","projectId":"cg-1","deviceId":"cloud","rootId":"current","createdAt":2000,"reason":"copy","files":[{"fileId":"f-1","path":["save01.dat"],"sizeBytes":18,"modifiedAt":2000}]}})",
  });
  auto manifest = client.GetBackupManifest("cg-1", "bk-1");
  assert(manifest.IsOk());
  assert(manifest.Value().files.size() == 1);

  const std::string bk_url =
      "https://198.51.100.1:8443/api/v1/games/cg-1/backups/bk-1/files?path=save01.dat";
  transport.download_payloads[bk_url] = payload;
  auto bk_dl =
      client.DownloadBackupByManifest("cg-1", "bk-1", (work / "staging").string(), manifest.Value());
  assert(bk_dl.IsOk());
  assert(bk_dl.Value().size() == 1);
  assert(fs::exists(bk_dl.Value()[0]));

  transport.download_sha_overrides[bk_url] =
      "0000000000000000000000000000000000000000000000000000000000000000";
  auto bk_bad =
      client.DownloadBackupByManifest("cg-1", "bk-1", (work / "staging").string(), manifest.Value());
  assert(!bk_bad.IsOk());
  assert(bk_bad.Error().code == "checksum-mismatch");

  transport.next_responses.push_back(HttpResponse{
      200,
      {{"x-cloud-protocol-version", "1"}},
      R"({"status":"success","value":null})",
  });
  assert(client.DeleteBackup("cg-1", "bk-1").IsOk());

  transport.next_responses.push_back(HttpResponse{
      200,
      {{"x-cloud-protocol-version", "1"}},
      R"({"status":"success","value":null})",
  });
  assert(client.DeleteGame("cg-1").IsOk());

  fs::remove_all(work);
}

}  // namespace

int main() {
  TestSha256();
  TestJsonAndConfig();
  TestSyncPlannerShaAndLimits();
  TestCloudClientFlows();
  std::cout << "All Switch C++17 core tests passed.\n";
  return 0;
}
