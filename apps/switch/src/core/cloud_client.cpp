#include "core/cloud_client.hpp"

#include <cstdio>

#include "core/json_codec.hpp"
#include "core/name_rules.hpp"
#include "core/sha256.hpp"

namespace savedata_sync::sw {

namespace {

std::optional<std::string> FindHeader(const std::map<std::string, std::string>& headers,
                                      const std::string& lowercase_name) {
  const auto it = headers.find(lowercase_name);
  if (it == headers.end()) {
    return std::nullopt;
  }
  return it->second;
}

Result<void> VerifyProtocolHeader(const HttpResponse& response) {
  const auto raw_ver = FindHeader(response.headers, "x-cloud-protocol-version");
  if (!raw_ver.has_value()) {
    return Result<void>::Ok();
  }
  if (*raw_ver != std::to_string(kCloudProtocolVersion)) {
    return Result<void>::Err("protocol-mismatch",
                             "Cloud server protocol version mismatch: " + *raw_ver);
  }
  return Result<void>::Ok();
}

Result<CloudGameSummary> ParseGameSummary(const JsonValue& node) {
  if (!node.IsObject()) {
    return Result<CloudGameSummary>::Err("invalid-request", "CloudGameSummary must be an object.");
  }
  const auto* id = node.Find("gameId");
  const auto* name = node.Find("name");
  const auto* revision = node.Find("revision");
  const auto* updated_at = node.Find("updatedAt");
  const auto* file_count = node.Find("fileCount");
  const auto* total_bytes = node.Find("totalBytes");
  if (!id || !id->AsString() || !name || !name->AsString() || !revision || !revision->AsInt64() ||
      !updated_at || !updated_at->AsInt64() || !file_count || !file_count->AsInt64() ||
      !total_bytes || !total_bytes->AsInt64()) {
    return Result<CloudGameSummary>::Err("invalid-request", "Missing fields in CloudGameSummary.");
  }
  CloudGameSummary summary;
  summary.game_id = std::string(*id->AsString());
  summary.name = std::string(*name->AsString());
  summary.revision = *revision->AsInt64();
  summary.updated_at = *updated_at->AsInt64();
  summary.file_count = *file_count->AsInt64();
  summary.total_bytes = *total_bytes->AsInt64();
  if (const auto* poster = node.Find("posterHash")) {
    if (const auto hash = poster->AsString()) {
      summary.poster_hash = std::string(*hash);
    }
  }
  if (const auto* conv = node.Find("converterId")) {
    if (const auto cid = conv->AsString()) {
      summary.converter_id = std::string(*cid);
    }
  }
  return Result<CloudGameSummary>::Ok(std::move(summary));
}

std::optional<CloudConversionOutcome> ParseConversionOutcome(const JsonValue& parent) {
  const auto* node = parent.Find("conversion");
  if (!node || !node->IsObject()) {
    return std::nullopt;
  }
  const auto* converter_id = node->Find("converterId");
  const auto* source_platform = node->Find("sourcePlatform");
  const auto* target_platform = node->Find("targetPlatform");
  const auto* status = node->Find("status");
  const auto* converted = node->Find("convertedRecords");
  const auto* failed = node->Find("failedRecords");
  if (!converter_id || !converter_id->AsString() || !source_platform ||
      !source_platform->AsString() || !target_platform || !target_platform->AsString() ||
      !status || !status->AsString() || !converted || !converted->AsInt64() || !failed ||
      !failed->AsInt64()) {
    return std::nullopt;
  }
  CloudConversionOutcome out;
  out.converter_id = std::string(*converter_id->AsString());
  out.source_platform = std::string(*source_platform->AsString());
  out.target_platform = std::string(*target_platform->AsString());
  out.status = std::string(*status->AsString());
  out.converted_records = *converted->AsInt64();
  out.failed_records = *failed->AsInt64();
  if (const auto* msg = node->Find("message")) {
    if (const auto m = msg->AsString()) {
      out.message = std::string(*m);
    }
  }
  return out;
}

std::optional<std::string> ReadOptionalString(const JsonValue& parent, std::string_view key) {
  const auto* node = parent.Find(key);
  if (node == nullptr) {
    return std::nullopt;
  }
  const auto text = node->AsString();
  if (!text) {
    return std::nullopt;
  }
  return std::string(*text);
}

Result<CloudConverterCatalog> ParseConverterCatalog(const JsonValue& node) {
  if (!node.IsObject()) {
    return Result<CloudConverterCatalog>::Err("invalid-request",
                                              "CloudConverterCatalog must be an object.");
  }
  const auto* conv_node = node.Find("converters");
  const auto* conv_arr = conv_node ? conv_node->AsArray() : nullptr;
  const auto* can_update_node = node.Find("canUpdate");
  const auto can_update = can_update_node ? can_update_node->AsBool() : std::nullopt;
  if (!conv_arr || !can_update) {
    return Result<CloudConverterCatalog>::Err("invalid-request",
                                              "Malformed CloudConverterCatalog response.");
  }
  CloudConverterCatalog catalog;
  catalog.can_update = *can_update;
  catalog.repo_url = ReadOptionalString(node, "repoUrl");
  catalog.git_commit = ReadOptionalString(node, "gitCommit");
  if (const auto* updated_node = node.Find("updatedAt")) {
    if (const auto ts = updated_node->AsInt64()) {
      catalog.updated_at = *ts;
    }
  }
  catalog.converters.reserve(conv_arr->size());
  for (const auto& item : *conv_arr) {
    if (!item.IsObject()) {
      return Result<CloudConverterCatalog>::Err("invalid-request",
                                                "CloudConverterInfo must be an object.");
    }
    const auto* id = item.Find("id");
    const auto* name = item.Find("name");
    if (!id || !id->AsString() || !name || !name->AsString()) {
      return Result<CloudConverterCatalog>::Err("invalid-request",
                                                "Malformed CloudConverterInfo item.");
    }
    CloudConverterInfo info;
    info.id = std::string(*id->AsString());
    info.name = std::string(*name->AsString());
    info.version = ReadOptionalString(item, "version");
    info.description = ReadOptionalString(item, "description");
    catalog.converters.push_back(std::move(info));
  }
  return Result<CloudConverterCatalog>::Ok(std::move(catalog));
}

JsonValue::Array ToJsonPathArray(const std::vector<std::string>& path) {
  JsonValue::Array arr;
  arr.reserve(path.size());
  for (const auto& seg : path) {
    arr.emplace_back(seg);
  }
  return arr;
}

std::string JoinLocalPath(const std::string& root, const std::string& rel) {
  if (!root.empty() && root.back() == '/') {
    return root + rel;
  }
  return root + "/" + rel;
}

}  // namespace

CloudClient::CloudClient(SwitchCloudConfig config, HttpTransport& transport)
    : config_(std::move(config)), transport_(transport) {}

std::map<std::string, std::string> CloudClient::AuthHeaders(bool has_json_body) const {
  std::map<std::string, std::string> headers;
  headers.emplace("accept", "application/json");
  headers.emplace("x-cloud-platform", "switch");
  if (!config_.token.empty()) {
    headers.emplace("authorization", "Bearer " + config_.token);
  }
  if (has_json_body) {
    headers.emplace("content-type", "application/json");
  }
  return headers;
}

Result<JsonValue> CloudClient::ExpectJsonEnvelope(const HttpResponse& response) {
  auto proto_ok = VerifyProtocolHeader(response);
  if (!proto_ok.IsOk()) {
    return Result<JsonValue>::Err(proto_ok.Error());
  }
  auto parsed = ParseJson(response.body);
  if (!parsed.IsOk()) {
    if (response.status_code == 401) {
      return Result<JsonValue>::Err("unauthorized", "Cloud server rejected authorization token.");
    }
    return Result<JsonValue>::Err(
        "invalid-request",
        "Invalid JSON response from cloud server (HTTP " + std::to_string(response.status_code) + ").");
  }
  const JsonValue& root = parsed.Value();
  const auto* status_node = root.Find("status");
  if (!status_node || !status_node->AsString()) {
    return Result<JsonValue>::Err("invalid-request", "Malformed cloud JSON envelope.");
  }
  if (*status_node->AsString() == "error") {
    const auto* err = root.Find("error");
    const auto* code = err ? err->Find("code") : nullptr;
    const auto* msg = err ? err->Find("message") : nullptr;
    const auto* retry = err ? err->Find("canRetry") : nullptr;
    return Result<JsonValue>::Err(
        code && code->AsString() ? std::string(*code->AsString()) : "internal-error",
        msg && msg->AsString() ? std::string(*msg->AsString()) : "Cloud server returned error.",
        retry && retry->AsBool() ? *retry->AsBool() : false);
  }
  if (*status_node->AsString() != "success") {
    return Result<JsonValue>::Err("invalid-request", "Unexpected envelope status.");
  }
  const JsonValue* val = root.Find("value");
  if (!val) {
    return Result<JsonValue>::Err("invalid-request", "Envelope value missing.");
  }
  return Result<JsonValue>::Ok(*val);
}

Result<CloudHealthInfo> CloudClient::CheckHealth() {
  std::map<std::string, std::string> headers;
  headers.emplace("accept", "application/json");
  auto resp = transport_.Request("GET", config_.base_url + "/api/v1/health", headers, "");
  if (!resp.IsOk()) {
    return Result<CloudHealthInfo>::Err(resp.Error());
  }
  auto val = ExpectJsonEnvelope(resp.Value());
  if (!val.IsOk()) {
    return Result<CloudHealthInfo>::Err(val.Error());
  }
  const JsonValue& obj = val.Value();
  const auto* ver = obj.Find("cloudProtocolVersion");
  const auto* sid = obj.Find("serverId");
  const auto* sname = obj.Find("serverName");
  const auto* keep = obj.Find("backupKeepCount");
  if (!ver || !ver->AsInt64() || !sid || !sid->AsString() || !sname || !sname->AsString() ||
      !keep || !keep->AsInt64()) {
    return Result<CloudHealthInfo>::Err("invalid-request", "Malformed cloud health response.");
  }
  if (*ver->AsInt64() != kCloudProtocolVersion) {
    return Result<CloudHealthInfo>::Err("protocol-mismatch", "Unsupported cloud protocol version.");
  }
  CloudHealthInfo info;
  info.cloud_protocol_version = static_cast<int>(*ver->AsInt64());
  info.server_id = std::string(*sid->AsString());
  info.server_name = std::string(*sname->AsString());
  info.backup_keep_count = *keep->AsInt64();
  return Result<CloudHealthInfo>::Ok(std::move(info));
}

Result<CloudConverterCatalog> CloudClient::ListConverters() {
  auto resp = transport_.Request("GET", config_.base_url + "/api/v1/converters",
                                 AuthHeaders(false), "");
  if (!resp.IsOk()) {
    return Result<CloudConverterCatalog>::Err(resp.Error());
  }
  auto val = ExpectJsonEnvelope(resp.Value());
  if (!val.IsOk()) {
    return Result<CloudConverterCatalog>::Err(val.Error());
  }
  return ParseConverterCatalog(val.Value());
}

Result<CloudConverterCatalog> CloudClient::UpdateConverters() {
  auto resp = transport_.Request("POST", config_.base_url + "/api/v1/converters/update",
                                 AuthHeaders(true), "{}");
  if (!resp.IsOk()) {
    return Result<CloudConverterCatalog>::Err(resp.Error());
  }
  auto val = ExpectJsonEnvelope(resp.Value());
  if (!val.IsOk()) {
    return Result<CloudConverterCatalog>::Err(val.Error());
  }
  return ParseConverterCatalog(val.Value());
}

Result<std::vector<CloudGameSummary>> CloudClient::ListGames() {
  auto resp =
      transport_.Request("GET", config_.base_url + "/api/v1/games", AuthHeaders(false), "");
  if (!resp.IsOk()) {
    return Result<std::vector<CloudGameSummary>>::Err(resp.Error());
  }
  auto val = ExpectJsonEnvelope(resp.Value());
  if (!val.IsOk()) {
    return Result<std::vector<CloudGameSummary>>::Err(val.Error());
  }
  const auto* arr = val.Value().AsArray();
  if (!arr) {
    return Result<std::vector<CloudGameSummary>>::Err("invalid-request",
                                                      "Games list must be an array.");
  }
  std::vector<CloudGameSummary> list;
  list.reserve(arr->size());
  for (const auto& item : *arr) {
    auto parsed_item = ParseGameSummary(item);
    if (!parsed_item.IsOk()) {
      return Result<std::vector<CloudGameSummary>>::Err(parsed_item.Error());
    }
    list.push_back(std::move(parsed_item).TakeValue());
  }
  return Result<std::vector<CloudGameSummary>>::Ok(std::move(list));
}

Result<CloudGameSummary> CloudClient::CreateGame(const std::string& name) {
  const std::string trimmed = TrimAscii(name);
  if (trimmed.empty() || trimmed.size() > kMaxNameLength) {
    return Result<CloudGameSummary>::Err("invalid-request", "Game name is invalid.");
  }
  JsonValue::Object body;
  body.emplace("name", JsonValue(trimmed));
  auto resp = transport_.Request("POST", config_.base_url + "/api/v1/games", AuthHeaders(true),
                                 JsonValue(std::move(body)).Dump(false));
  if (!resp.IsOk()) {
    return Result<CloudGameSummary>::Err(resp.Error());
  }
  auto val = ExpectJsonEnvelope(resp.Value());
  if (!val.IsOk()) {
    return Result<CloudGameSummary>::Err(val.Error());
  }
  return ParseGameSummary(val.Value());
}

Result<CloudGameSummary> CloudClient::RenameGame(const std::string& game_id,
                                                 const std::string& name) {
  const std::string trimmed = TrimAscii(name);
  if (trimmed.empty() || trimmed.size() > kMaxNameLength) {
    return Result<CloudGameSummary>::Err("invalid-request", "Game name is invalid.");
  }
  JsonValue::Object body;
  body.emplace("name", JsonValue(trimmed));
  const std::string url = config_.base_url + "/api/v1/games/" + EncodeQueryComponent(game_id);
  auto resp =
      transport_.Request("PATCH", url, AuthHeaders(true), JsonValue(std::move(body)).Dump(false));
  if (!resp.IsOk()) {
    return Result<CloudGameSummary>::Err(resp.Error());
  }
  auto val = ExpectJsonEnvelope(resp.Value());
  if (!val.IsOk()) {
    return Result<CloudGameSummary>::Err(val.Error());
  }
  return ParseGameSummary(val.Value());
}

Result<CloudGameSummary> CloudClient::SetGameConverter(
    const std::string& game_id,
    const std::optional<std::string>& converter_id) {
  if (converter_id.has_value() &&
      (converter_id->empty() || converter_id->size() > kMaxNameLength ||
       !IsPortableSegment(*converter_id))) {
    return Result<CloudGameSummary>::Err("invalid-request", "Converter ID is invalid.");
  }
  JsonValue::Object body;
  body.emplace("converterId",
               converter_id.has_value() ? JsonValue(*converter_id) : JsonValue::Null());
  const std::string url = config_.base_url + "/api/v1/games/" + EncodeQueryComponent(game_id);
  auto resp =
      transport_.Request("PATCH", url, AuthHeaders(true), JsonValue(std::move(body)).Dump(false));
  if (!resp.IsOk()) {
    return Result<CloudGameSummary>::Err(resp.Error());
  }
  auto val = ExpectJsonEnvelope(resp.Value());
  if (!val.IsOk()) {
    return Result<CloudGameSummary>::Err(val.Error());
  }
  return ParseGameSummary(val.Value());
}

Result<void> CloudClient::DeleteGame(const std::string& game_id) {
  const std::string url = config_.base_url + "/api/v1/games/" + EncodeQueryComponent(game_id);
  auto resp = transport_.Request("DELETE", url, AuthHeaders(false), "");
  if (!resp.IsOk()) {
    return Result<void>::Err(resp.Error());
  }
  auto val = ExpectJsonEnvelope(resp.Value());
  if (!val.IsOk()) {
    return Result<void>::Err(val.Error());
  }
  return Result<void>::Ok();
}

Result<CloudGameSummary> CloudClient::FindOrCreateGame(const std::string& name) {
  const std::string target_key = NormalizeGameNameKey(name);
  auto list_res = ListGames();
  if (!list_res.IsOk()) {
    return Result<CloudGameSummary>::Err(list_res.Error());
  }
  for (const auto& item : list_res.Value()) {
    if (NormalizeGameNameKey(item.name) == target_key) {
      return Result<CloudGameSummary>::Ok(item);
    }
  }
  auto created = CreateGame(name);
  if (created.IsOk() || created.Error().code != "name-conflict") {
    return created;
  }
  auto retry_list = ListGames();
  if (!retry_list.IsOk()) {
    return Result<CloudGameSummary>::Err(retry_list.Error());
  }
  for (const auto& item : retry_list.Value()) {
    if (NormalizeGameNameKey(item.name) == target_key) {
      return Result<CloudGameSummary>::Ok(item);
    }
  }
  return created;
}

Result<CloudSnapshot> CloudClient::GetSnapshot(const std::string& game_id) {
  auto resp = transport_.Request(
      "GET", config_.base_url + "/api/v1/games/" + EncodeQueryComponent(game_id) + "/snapshot",
      AuthHeaders(false), "");
  if (!resp.IsOk()) {
    return Result<CloudSnapshot>::Err(resp.Error());
  }
  auto val = ExpectJsonEnvelope(resp.Value());
  if (!val.IsOk()) {
    return Result<CloudSnapshot>::Err(val.Error());
  }
  const JsonValue& root = val.Value();
  const auto* gid = root.Find("gameId");
  const auto* rev = root.Find("revision");
  const auto* obs = root.Find("observedAt");
  const auto* snap = root.Find("snapshot");
  if (!gid || !gid->AsString() || !rev || !rev->AsInt64() || !obs || !obs->AsInt64() || !snap) {
    return Result<CloudSnapshot>::Err("invalid-request", "Malformed cloud snapshot response.");
  }
  const auto* entries_node = snap->Find("entries");
  const auto* entries_arr = entries_node ? entries_node->AsArray() : nullptr;
  if (!entries_arr) {
    return Result<CloudSnapshot>::Err("invalid-request", "Snapshot entries must be an array.");
  }
  CloudSnapshot out;
  out.game_id = std::string(*gid->AsString());
  out.revision = *rev->AsInt64();
  out.observed_at = *obs->AsInt64();
  out.entries.reserve(entries_arr->size());

  for (const auto& item : *entries_arr) {
    const auto* path_node = item.Find("path");
    const auto* kind_node = item.Find("kind");
    const auto* path_arr = path_node ? path_node->AsArray() : nullptr;
    if (!path_arr || !kind_node || !kind_node->AsString()) {
      return Result<CloudSnapshot>::Err("invalid-request", "Malformed entry in snapshot.");
    }
    FileEntry entry;
    entry.path.reserve(path_arr->size());
    for (const auto& seg : *path_arr) {
      const auto s = seg.AsString();
      if (!s) {
        return Result<CloudSnapshot>::Err("invalid-request", "Non-string segment in snapshot.");
      }
      entry.path.emplace_back(*s);
    }
    if (!IsSafeRelativePath(entry.path)) {
      return Result<CloudSnapshot>::Err("invalid-request", "Unsafe path returned by server.");
    }
    entry.is_directory = (*kind_node->AsString() == "directory");
    if (!entry.is_directory) {
      const auto* size_node = item.Find("sizeBytes");
      if (!size_node || !size_node->AsUInt64()) {
        return Result<CloudSnapshot>::Err("invalid-request", "Snapshot file missing sizeBytes.");
      }
      entry.size_bytes = *size_node->AsUInt64();
      if (const auto* mod = item.Find("modifiedAt")) {
        if (const auto mv = mod->AsInt64()) {
          entry.modified_at = *mv;
        }
      }
    }
    out.entries.push_back(std::move(entry));
  }
  return Result<CloudSnapshot>::Ok(std::move(out));
}

Result<CloudCommitResult> CloudClient::UploadByPlan(
    const std::string& game_id,
    std::int64_t expected_revision,
    bool should_backup,
    const std::string& local_root_dir,
    const SyncPlan& plan,
    const CloudProgressCallback& on_progress) {
  JsonValue::Array create_dirs;
  for (const auto& dir : plan.create_directories) {
    create_dirs.emplace_back(ToJsonPathArray(dir));
  }
  JsonValue::Array delete_files;
  for (const auto& f : plan.delete_files) {
    delete_files.emplace_back(ToJsonPathArray(f));
  }
  JsonValue::Array delete_dirs;
  for (const auto& d : plan.delete_directories) {
    delete_dirs.emplace_back(ToJsonPathArray(d));
  }
  JsonValue::Array upload_specs;
  for (const auto& up : plan.upload_files) {
    JsonValue::Object obj;
    obj.emplace("path", JsonValue(ToJsonPathArray(up.path)));
    obj.emplace("sizeBytes", JsonValue(static_cast<std::int64_t>(up.size_bytes)));
    obj.emplace("modifiedAt",
                up.modified_at.has_value() ? JsonValue(*up.modified_at) : JsonValue::Null());
    obj.emplace("sha256", JsonValue(up.sha256));
    upload_specs.emplace_back(std::move(obj));
  }

  JsonValue::Object tx_req;
  tx_req.emplace("expectedRevision", JsonValue(expected_revision));
  tx_req.emplace("shouldBackup", JsonValue(should_backup));
  tx_req.emplace("createDirectories", JsonValue(std::move(create_dirs)));
  tx_req.emplace("uploadFiles", JsonValue(std::move(upload_specs)));
  tx_req.emplace("deleteFiles", JsonValue(std::move(delete_files)));
  tx_req.emplace("deleteDirectories", JsonValue(std::move(delete_dirs)));

  const std::string game_base = config_.base_url + "/api/v1/games/" + EncodeQueryComponent(game_id);
  auto tx_resp = transport_.Request("POST", game_base + "/transactions", AuthHeaders(true),
                                    JsonValue(std::move(tx_req)).Dump(false));
  if (!tx_resp.IsOk()) {
    return Result<CloudCommitResult>::Err(tx_resp.Error());
  }
  auto tx_val = ExpectJsonEnvelope(tx_resp.Value());
  if (!tx_val.IsOk()) {
    return Result<CloudCommitResult>::Err(tx_val.Error());
  }
  const auto* tx_id_node = tx_val.Value().Find("transactionId");
  const auto* req_idx_node = tx_val.Value().Find("requiredFileIndexes");
  const auto* req_idx_arr = req_idx_node ? req_idx_node->AsArray() : nullptr;
  if (!tx_id_node || !tx_id_node->AsString() || !req_idx_arr) {
    return Result<CloudCommitResult>::Err("invalid-request", "Malformed transaction created body.");
  }
  const std::string tx_id(*tx_id_node->AsString());
  const std::string tx_url = game_base + "/transactions/" + EncodeQueryComponent(tx_id);

  auto abort_tx = [&]() {
    (void)transport_.Request("DELETE", tx_url, AuthHeaders(false), "");
  };

  std::size_t completed = 0;
  const std::size_t total = req_idx_arr->size();
  for (const auto& idx_node : *req_idx_arr) {
    const auto idx_opt = idx_node.AsUInt64();
    if (!idx_opt || *idx_opt >= plan.upload_files.size()) {
      abort_tx();
      return Result<CloudCommitResult>::Err("invalid-request", "Invalid requiredFileIndexes item.");
    }
    const auto& file_item = plan.upload_files[*idx_opt];
    const std::string rel = JoinRelativePath(file_item.path);
    if (on_progress) {
      on_progress(completed, total, rel);
    }
    std::map<std::string, std::string> put_headers = AuthHeaders(false);
    put_headers["content-type"] = "application/octet-stream";
    auto put_resp = transport_.UploadFile(
        tx_url + "/files/" + std::to_string(*idx_opt), put_headers, JoinLocalPath(local_root_dir, rel));
    if (!put_resp.IsOk()) {
      abort_tx();
      return Result<CloudCommitResult>::Err(put_resp.Error());
    }
    auto put_val = ExpectJsonEnvelope(put_resp.Value());
    if (!put_val.IsOk()) {
      abort_tx();
      return Result<CloudCommitResult>::Err(put_val.Error());
    }
    ++completed;
    if (on_progress) {
      on_progress(completed, total, rel);
    }
  }

  auto commit_resp =
      transport_.Request("POST", tx_url + "/commit", AuthHeaders(true), "{}");
  if (!commit_resp.IsOk()) {
    return Result<CloudCommitResult>::Err(commit_resp.Error());
  }
  auto commit_val = ExpectJsonEnvelope(commit_resp.Value());
  if (!commit_val.IsOk()) {
    return Result<CloudCommitResult>::Err(commit_val.Error());
  }
  const auto* next_rev = commit_val.Value().Find("revision");
  const auto* updated_at = commit_val.Value().Find("updatedAt");
  if (!next_rev || !next_rev->AsInt64() || !updated_at || !updated_at->AsInt64()) {
    return Result<CloudCommitResult>::Err("invalid-request", "Malformed transaction commit result.");
  }
  CloudCommitResult out;
  out.revision = *next_rev->AsInt64();
  out.updated_at = *updated_at->AsInt64();
  if (const auto* bid = commit_val.Value().Find("backupId")) {
    if (const auto s = bid->AsString()) {
      out.backup_id = std::string(*s);
    }
  }
  out.conversion = ParseConversionOutcome(commit_val.Value());
  return Result<CloudCommitResult>::Ok(std::move(out));
}

Result<void> CloudClient::DownloadVerifiedFile(const std::string& url,
                                                const std::string& dest,
                                                const std::string& rel) {
  auto dl_resp = transport_.DownloadFile(url, AuthHeaders(false), dest);
  if (!dl_resp.IsOk()) {
    std::remove(dest.c_str());
    return Result<void>::Err(dl_resp.Error());
  }
  if (dl_resp.Value().status_code != 200) {
    std::remove(dest.c_str());
    auto err_env = ExpectJsonEnvelope(dl_resp.Value());
    if (!err_env.IsOk()) {
      return Result<void>::Err(err_env.Error());
    }
    return Result<void>::Err(
        "internal-error",
        "Unexpected file download status: " + std::to_string(dl_resp.Value().status_code));
  }
  auto proto_ok = VerifyProtocolHeader(dl_resp.Value());
  if (!proto_ok.IsOk()) {
    std::remove(dest.c_str());
    return Result<void>::Err(proto_ok.Error());
  }
  const auto expected_sha = FindHeader(dl_resp.Value().headers, "x-cloud-sha256");
  if (!expected_sha.has_value()) {
    std::remove(dest.c_str());
    return Result<void>::Err("checksum-mismatch", "Missing x-cloud-sha256 response header.");
  }
  auto actual_sha = ComputeFileSha256Hex(dest);
  if (!actual_sha.IsOk()) {
    std::remove(dest.c_str());
    return Result<void>::Err(actual_sha.Error());
  }
  if (actual_sha.Value() != *expected_sha) {
    std::remove(dest.c_str());
    return Result<void>::Err("checksum-mismatch", "Downloaded file SHA-256 mismatch for: " + rel);
  }
  return Result<void>::Ok();
}

Result<std::vector<std::string>> CloudClient::DownloadByPlan(
    const std::string& game_id,
    std::int64_t expected_revision,
    const std::string& staging_dir,
    const SyncPlan& plan,
    const CloudProgressCallback& on_progress) {
  std::vector<std::string> staged_paths;
  staged_paths.reserve(plan.download_files.size());
  const std::string game_base = config_.base_url + "/api/v1/games/" + EncodeQueryComponent(game_id);

  const std::size_t total = plan.download_files.size();
  for (std::size_t i = 0; i < total; ++i) {
    const auto& item = plan.download_files[i];
    const std::string rel = JoinRelativePath(item.path);
    if (on_progress) {
      on_progress(i, total, rel);
    }
    const std::string dest = JoinLocalPath(staging_dir, "dl_" + std::to_string(i) + ".part");
    const std::string url = game_base + "/files?path=" + EncodeQueryComponent(rel) +
                            "&revision=" + std::to_string(expected_revision);
    auto dl_ok = DownloadVerifiedFile(url, dest, rel);
    if (!dl_ok.IsOk()) {
      for (const auto& staged : staged_paths) {
        std::remove(staged.c_str());
      }
      return Result<std::vector<std::string>>::Err(dl_ok.Error());
    }
    staged_paths.push_back(dest);
    if (on_progress) {
      on_progress(i + 1, total, rel);
    }
  }
  return Result<std::vector<std::string>>::Ok(std::move(staged_paths));
}

Result<std::vector<CloudBackupSummary>> CloudClient::ListBackups(const std::string& game_id) {
  auto resp = transport_.Request(
      "GET", config_.base_url + "/api/v1/games/" + EncodeQueryComponent(game_id) + "/backups",
      AuthHeaders(false), "");
  if (!resp.IsOk()) {
    return Result<std::vector<CloudBackupSummary>>::Err(resp.Error());
  }
  auto val = ExpectJsonEnvelope(resp.Value());
  if (!val.IsOk()) {
    return Result<std::vector<CloudBackupSummary>>::Err(val.Error());
  }
  const auto* complete_node = val.Value().Find("complete");
  const auto* arr = complete_node ? complete_node->AsArray() : nullptr;
  if (!arr) {
    return Result<std::vector<CloudBackupSummary>>::Err("invalid-request",
                                                        "Malformed cloud backup list.");
  }
  std::vector<CloudBackupSummary> list;
  list.reserve(arr->size());
  for (const auto& item : *arr) {
    const auto* bid = item.Find("backupId");
    const auto* cat = item.Find("createdAt");
    const auto* reason = item.Find("reason");
    const auto* fc = item.Find("fileCount");
    const auto* tb = item.Find("totalBytes");
    if (!bid || !bid->AsString() || !cat || !cat->AsInt64() || !reason || !reason->AsString() ||
        !fc || !fc->AsInt64() || !tb || !tb->AsInt64()) {
      return Result<std::vector<CloudBackupSummary>>::Err("invalid-request",
                                                          "Malformed CloudBackupSummary.");
    }
    list.push_back(CloudBackupSummary{
        std::string(*bid->AsString()),
        *cat->AsInt64(),
        std::string(*reason->AsString()),
        *fc->AsInt64(),
        *tb->AsInt64(),
    });
  }
  return Result<std::vector<CloudBackupSummary>>::Ok(std::move(list));
}

Result<CloudBackupManifest> CloudClient::GetBackupManifest(const std::string& game_id,
                                                           const std::string& backup_id) {
  const std::string url = config_.base_url + "/api/v1/games/" + EncodeQueryComponent(game_id) +
                          "/backups/" + EncodeQueryComponent(backup_id);
  auto resp = transport_.Request("GET", url, AuthHeaders(false), "");
  if (!resp.IsOk()) {
    return Result<CloudBackupManifest>::Err(resp.Error());
  }
  auto val = ExpectJsonEnvelope(resp.Value());
  if (!val.IsOk()) {
    return Result<CloudBackupManifest>::Err(val.Error());
  }
  const JsonValue& root = val.Value();
  const auto* bid = root.Find("backupId");
  const auto* created_at = root.Find("createdAt");
  const auto* reason = root.Find("reason");
  const auto* files_node = root.Find("files");
  const auto* files_arr = files_node ? files_node->AsArray() : nullptr;
  if (!bid || !bid->AsString() || !created_at || !created_at->AsInt64() || !reason ||
      !reason->AsString() || !files_arr) {
    return Result<CloudBackupManifest>::Err("invalid-request", "Malformed backup manifest.");
  }
  CloudBackupManifest manifest;
  manifest.backup_id = std::string(*bid->AsString());
  manifest.created_at = *created_at->AsInt64();
  manifest.reason = std::string(*reason->AsString());
  manifest.files.reserve(files_arr->size());

  for (const auto& item : *files_arr) {
    const auto* file_id = item.Find("fileId");
    const auto* path_node = item.Find("path");
    const auto* path_arr = path_node ? path_node->AsArray() : nullptr;
    const auto* size_node = item.Find("sizeBytes");
    if (!file_id || !file_id->AsString() || !path_arr || !size_node || !size_node->AsUInt64()) {
      return Result<CloudBackupManifest>::Err("invalid-request", "Malformed backup manifest file.");
    }
    CloudBackupFileEntry entry;
    entry.file_id = std::string(*file_id->AsString());
    entry.size_bytes = *size_node->AsUInt64();
    entry.path.reserve(path_arr->size());
    for (const auto& seg : *path_arr) {
      const auto s = seg.AsString();
      if (!s) {
        return Result<CloudBackupManifest>::Err("invalid-request",
                                                "Non-string path segment in backup manifest.");
      }
      entry.path.emplace_back(*s);
    }
    if (!IsSafeRelativePath(entry.path)) {
      return Result<CloudBackupManifest>::Err("invalid-request",
                                              "Unsafe path returned in backup manifest.");
    }
    if (const auto* mod = item.Find("modifiedAt")) {
      if (const auto mv = mod->AsInt64()) {
        entry.modified_at = *mv;
      }
    }
    manifest.files.push_back(std::move(entry));
  }
  return Result<CloudBackupManifest>::Ok(std::move(manifest));
}

Result<void> CloudClient::DeleteBackup(const std::string& game_id, const std::string& backup_id) {
  const std::string url = config_.base_url + "/api/v1/games/" + EncodeQueryComponent(game_id) +
                          "/backups/" + EncodeQueryComponent(backup_id);
  auto resp = transport_.Request("DELETE", url, AuthHeaders(false), "");
  if (!resp.IsOk()) {
    return Result<void>::Err(resp.Error());
  }
  auto val = ExpectJsonEnvelope(resp.Value());
  if (!val.IsOk()) {
    return Result<void>::Err(val.Error());
  }
  return Result<void>::Ok();
}

Result<std::vector<std::string>> CloudClient::DownloadBackupByManifest(
    const std::string& game_id,
    const std::string& backup_id,
    const std::string& staging_dir,
    const CloudBackupManifest& manifest,
    const CloudProgressCallback& on_progress) {
  std::vector<std::string> staged_paths;
  staged_paths.reserve(manifest.files.size());
  const std::string backup_base = config_.base_url + "/api/v1/games/" +
                                  EncodeQueryComponent(game_id) + "/backups/" +
                                  EncodeQueryComponent(backup_id);
  const std::size_t total = manifest.files.size();
  for (std::size_t i = 0; i < total; ++i) {
    const auto& item = manifest.files[i];
    if (!IsSafeRelativePath(item.path)) {
      for (const auto& staged : staged_paths) {
        std::remove(staged.c_str());
      }
      return Result<std::vector<std::string>>::Err("invalid-request",
                                                   "Unsafe path in backup manifest.");
    }
    const std::string rel = JoinRelativePath(item.path);
    if (on_progress) {
      on_progress(i, total, rel);
    }
    const std::string dest = JoinLocalPath(staging_dir, "bk_" + std::to_string(i) + ".part");
    const std::string url = backup_base + "/files?path=" + EncodeQueryComponent(rel);
    auto dl_ok = DownloadVerifiedFile(url, dest, rel);
    if (!dl_ok.IsOk()) {
      for (const auto& staged : staged_paths) {
        std::remove(staged.c_str());
      }
      return Result<std::vector<std::string>>::Err(dl_ok.Error());
    }
    staged_paths.push_back(dest);
    if (on_progress) {
      on_progress(i + 1, total, rel);
    }
  }
  return Result<std::vector<std::string>>::Ok(std::move(staged_paths));
}

Result<CloudRestoreResult> CloudClient::RestoreBackupOnCloud(const std::string& game_id,
                                                             const std::string& backup_id,
                                                             std::int64_t expected_revision) {
  JsonValue::Object req;
  req.emplace("expectedRevision", JsonValue(expected_revision));
  const std::string url = config_.base_url + "/api/v1/games/" + EncodeQueryComponent(game_id) +
                          "/backups/" + EncodeQueryComponent(backup_id) + "/restore";
  auto resp = transport_.Request("POST", url, AuthHeaders(true),
                                 JsonValue(std::move(req)).Dump(false));
  if (!resp.IsOk()) {
    return Result<CloudRestoreResult>::Err(resp.Error());
  }
  auto val = ExpectJsonEnvelope(resp.Value());
  if (!val.IsOk()) {
    return Result<CloudRestoreResult>::Err(val.Error());
  }
  const auto* rev = val.Value().Find("revision");
  const auto* updated_at = val.Value().Find("updatedAt");
  if (!rev || !rev->AsInt64() || !updated_at || !updated_at->AsInt64()) {
    return Result<CloudRestoreResult>::Err("invalid-request", "Malformed backup restore response.");
  }
  CloudRestoreResult out;
  out.revision = *rev->AsInt64();
  out.updated_at = *updated_at->AsInt64();
  if (const auto* pid = val.Value().Find("protectionBackupId")) {
    if (const auto s = pid->AsString()) {
      out.protection_backup_id = std::string(*s);
    }
  }
  out.conversion = ParseConversionOutcome(val.Value());
  return Result<CloudRestoreResult>::Ok(std::move(out));
}

}  // namespace savedata_sync::sw
