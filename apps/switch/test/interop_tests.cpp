#include <algorithm>
#include <cassert>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

#include "core/cloud_models.hpp"
#include "core/json_codec.hpp"
#include "core/name_rules.hpp"
#include "core/sync_planner.hpp"

namespace savedata_sync::sw {
namespace {

std::string ReadFixtureText(const std::string& path) {
  std::ifstream ifs(path, std::ios::binary);
  assert(ifs.is_open());
  std::ostringstream oss;
  oss << ifs.rdbuf();
  return oss.str();
}

std::vector<FileEntry> ParseFileEntries(const JsonValue& arr_node) {
  const auto* arr = arr_node.AsArray();
  assert(arr != nullptr);
  std::vector<FileEntry> out;
  for (const auto& item : *arr) {
    FileEntry entry;
    const auto* path_arr = item.Find("path")->AsArray();
    assert(path_arr != nullptr);
    for (const auto& seg : *path_arr) {
      entry.path.emplace_back(*seg.AsString());
    }
    entry.is_directory = *item.Find("isDirectory")->AsBool();
    if (!entry.is_directory) {
      entry.size_bytes = *item.Find("sizeBytes")->AsUInt64();
    }
    if (const auto* mod = item.Find("modifiedAt")) {
      if (const auto mv = mod->AsInt64()) {
        entry.modified_at = *mv;
      }
    }
    if (const auto* sha = item.Find("sha256")) {
      if (const auto sv = sha->AsString()) {
        entry.sha256 = std::string(*sv);
      }
    }
    out.push_back(std::move(entry));
  }
  return out;
}

std::vector<std::string> ToSortedStrings(const std::vector<std::vector<std::string>>& paths) {
  std::vector<std::string> out;
  for (const auto& p : paths) {
    out.push_back(JoinRelativePath(p));
  }
  std::sort(out.begin(), out.end());
  return out;
}

std::vector<std::string> ReadExpectedStringArray(const JsonValue* node) {
  const auto* arr = node->AsArray();
  assert(arr != nullptr);
  std::vector<std::string> out;
  for (const auto& item : *arr) {
    out.emplace_back(*item.AsString());
  }
  std::sort(out.begin(), out.end());
  return out;
}

void RunInteropVectors(const std::string& fixture_path) {
  const auto parsed = ParseJson(ReadFixtureText(fixture_path));
  assert(parsed.IsOk());
  const JsonValue& root = parsed.Value();

  const JsonValue* constants = root.Find("constants");
  assert(constants != nullptr);
  assert(*constants->Find("cloudProtocolVersion")->AsInt64() == kCloudProtocolVersion);
  assert(*constants->Find("maxFiles")->AsUInt64() == kMaxFiles);
  assert(*constants->Find("maxFileBytes")->AsUInt64() == kMaxFileBytes);
  assert(*constants->Find("maxTotalFileBytes")->AsUInt64() == kMaxTotalFileBytes);
  assert(*constants->Find("maxNameLength")->AsUInt64() == kMaxNameLength);
  assert(*constants->Find("maxTokenLength")->AsUInt64() == kMaxTokenLength);

  const auto* names = root.Find("gameNames")->AsArray();
  assert(names != nullptr);
  for (const auto& item : *names) {
    const std::string input(*item.Find("input")->AsString());
    const std::string expected(*item.Find("expectedKey")->AsString());
    assert(NormalizeGameNameKey(input) == expected);
  }

  const auto* paths = root.Find("paths")->AsArray();
  assert(paths != nullptr);
  for (const auto& item : *paths) {
    std::vector<std::string> segments;
    for (const auto& seg : *item.Find("segments")->AsArray()) {
      segments.emplace_back(*seg.AsString());
    }
    const bool expected_allowed = *item.Find("isAllowed")->AsBool();
    assert(IsSafeRelativePath(segments) == expected_allowed);
  }

  const auto* sync_plans = root.Find("syncPlans")->AsArray();
  assert(sync_plans != nullptr);
  for (const auto& scenario : *sync_plans) {
    const std::string direction(*scenario.Find("direction")->AsString());
    const bool should_delete_extras = *scenario.Find("shouldDeleteExtras")->AsBool();
    const std::int64_t remote_rev = *scenario.Find("remoteRevision")->AsInt64();

    GameSyncRecord cached;
    cached.cloud_game_id = "interop-game";
    cached.revision = remote_rev;
    for (const auto& cf : *scenario.Find("cachedFiles")->AsArray()) {
      cached.files.emplace(
          std::string(*cf.Find("pathKey")->AsString()),
          CachedFileRecord{*cf.Find("sizeBytes")->AsUInt64(),
                           std::string(*cf.Find("sha256")->AsString())});
    }

    const std::vector<FileEntry> local_entries = ParseFileEntries(*scenario.Find("localEntries"));
    CloudSnapshot remote_snapshot;
    remote_snapshot.game_id = "interop-game";
    remote_snapshot.revision = remote_rev;
    remote_snapshot.entries = ParseFileEntries(*scenario.Find("remoteEntries"));

    SyncPlan plan;
    if (direction == "upload") {
      auto res = BuildUploadPlan(local_entries, remote_snapshot, cached, should_delete_extras);
      assert(res.IsOk());
      plan = std::move(res).TakeValue();
    } else {
      auto res = BuildDownloadPlan(remote_snapshot, local_entries, cached, should_delete_extras);
      assert(res.IsOk());
      plan = std::move(res).TakeValue();
    }

    const JsonValue* expected = scenario.Find("expected");
    assert(ToSortedStrings(plan.create_directories) ==
           ReadExpectedStringArray(expected->Find("createDirectories")));
    assert(ToSortedStrings(plan.delete_files) ==
           ReadExpectedStringArray(expected->Find("deleteFiles")));

    std::vector<std::string> actual_transfers;
    if (direction == "upload") {
      for (const auto& item : plan.upload_files) {
        actual_transfers.push_back(JoinRelativePath(item.path));
      }
    } else {
      for (const auto& item : plan.download_files) {
        actual_transfers.push_back(JoinRelativePath(item.path));
      }
    }
    std::sort(actual_transfers.begin(), actual_transfers.end());
    assert(actual_transfers == ReadExpectedStringArray(expected->Find("transferFiles")));
  }
}

}  // namespace
}  // namespace savedata_sync::sw

int main(int argc, char** argv) {
  const std::string fixture_path =
      (argc > 1) ? argv[1] : "../shared/test/fixtures/cloud-interop-vectors.json";
  savedata_sync::sw::RunInteropVectors(fixture_path);
  std::cout << "All Switch C++17 <-> TS interop vector tests passed." << std::endl;
  return 0;
}
