#include "core/name_rules.hpp"

#include <algorithm>
#include <array>
#include <cctype>
#include <cstdio>

#include "core/json_codec.hpp"

namespace savedata_sync::sw {

namespace {

constexpr std::array<std::string_view, 22> kWindowsReservedNames = {
    "CON",  "PRN",  "AUX",  "NUL",  "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
    "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
};

std::string ToLowerAscii(std::string_view text) {
  std::string out(text);
  for (char& ch : out) {
    const auto uch = static_cast<unsigned char>(ch);
    if (uch >= 'A' && uch <= 'Z') {
      ch = static_cast<char>(uch - 'A' + 'a');
    }
  }
  return out;
}

std::string ToUpperAscii(std::string_view text) {
  std::string out(text);
  for (char& ch : out) {
    const auto uch = static_cast<unsigned char>(ch);
    if (uch >= 'a' && uch <= 'z') {
      ch = static_cast<char>(uch - 'a' + 'A');
    }
  }
  return out;
}

bool IsValidSha256Hex(std::string_view text) {
  if (text.size() != 64) {
    return false;
  }
  for (const unsigned char ch : text) {
    const bool is_hex = (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f');
    if (!is_hex) {
      return false;
    }
  }
  return true;
}

}  // namespace

std::string TrimAscii(std::string_view text) {
  std::size_t begin = 0;
  while (begin < text.size() && std::isspace(static_cast<unsigned char>(text[begin]))) {
    ++begin;
  }
  std::size_t end = text.size();
  while (end > begin && std::isspace(static_cast<unsigned char>(text[end - 1]))) {
    --end;
  }
  return std::string(text.substr(begin, end - begin));
}

std::string NormalizeGameNameKey(std::string_view name) {
  return ToLowerAscii(TrimAscii(name));
}

std::string ResolveCloudGameName(
    std::string_view title_id,
    std::string_view title_name,
    const std::map<std::string, std::string>& title_aliases) {
  const std::string normalized_id = ToLowerAscii(TrimAscii(title_id));
  for (const auto& [alias_id, target_name] : title_aliases) {
    if (ToLowerAscii(TrimAscii(alias_id)) == normalized_id) {
      const std::string trimmed_alias = TrimAscii(target_name);
      if (!trimmed_alias.empty()) {
        return trimmed_alias;
      }
    }
  }
  return TrimAscii(title_name);
}

bool IsPortableSegment(std::string_view segment) {
  if (segment.empty() || segment.size() > kMaxSegmentBytes) {
    return false;
  }
  if (segment == "." || segment == ".." || segment == ".nomedia") {
    return false;
  }
  if (segment.back() == ' ' || segment.back() == '.') {
    return false;
  }
  for (const unsigned char ch : segment) {
    if (ch < 0x20U || ch == 0x7FU) {
      return false;
    }
    switch (ch) {
      case '<':
      case '>':
      case ':':
      case '"':
      case '/':
      case '\\':
      case '|':
      case '?':
      case '*':
        return false;
      default:
        break;
    }
  }
  const std::size_t dot = segment.find('.');
  const std::string stem = ToUpperAscii(dot == std::string_view::npos ? segment : segment.substr(0, dot));
  for (const auto reserved : kWindowsReservedNames) {
    if (stem == reserved) {
      return false;
    }
  }
  return true;
}

bool IsSafeRelativePath(const std::vector<std::string>& segments) {
  if (segments.empty()) {
    return false;
  }
  for (const auto& seg : segments) {
    if (!IsPortableSegment(seg)) {
      return false;
    }
  }
  return true;
}

std::string JoinRelativePath(const std::vector<std::string>& segments) {
  std::string out;
  for (std::size_t i = 0; i < segments.size(); ++i) {
    if (i > 0) {
      out.push_back('/');
    }
    out += segments[i];
  }
  return out;
}

std::string NormalizedPathKey(const std::vector<std::string>& segments) {
  return ToLowerAscii(JoinRelativePath(segments));
}

Result<std::vector<std::string>> SplitRelativePath(std::string_view raw_path) {
  if (raw_path.empty()) {
    return Result<std::vector<std::string>>::Err("invalid-request", "Relative path is empty.");
  }
  std::vector<std::string> segments;
  std::size_t start = 0;
  while (start <= raw_path.size()) {
    const std::size_t slash = raw_path.find('/', start);
    if (slash == std::string_view::npos) {
      segments.emplace_back(raw_path.substr(start));
      break;
    }
    segments.emplace_back(raw_path.substr(start, slash - start));
    start = slash + 1;
  }
  if (!IsSafeRelativePath(segments)) {
    return Result<std::vector<std::string>>::Err("invalid-request", "Relative path is not safe.");
  }
  return Result<std::vector<std::string>>::Ok(std::move(segments));
}

std::string EncodeQueryComponent(std::string_view value) {
  static constexpr char kHex[] = "0123456789ABCDEF";
  std::string encoded;
  encoded.reserve(value.size());
  for (const unsigned char ch : value) {
    const bool unreserved = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') ||
                            (ch >= '0' && ch <= '9') || ch == '-' || ch == '_' || ch == '.' ||
                            ch == '~';
    if (unreserved) {
      encoded.push_back(static_cast<char>(ch));
    } else {
      encoded.push_back('%');
      encoded.push_back(kHex[(ch >> 4U) & 0x0FU]);
      encoded.push_back(kHex[ch & 0x0FU]);
    }
  }
  return encoded;
}

Result<std::string> NormalizeCloudBaseUrl(std::string_view raw_url) {
  std::string trimmed = TrimAscii(raw_url);
  if (trimmed.empty() || trimmed.size() > 512) {
    return Result<std::string>::Err("invalid-request", "Cloud baseUrl length is invalid.");
  }
  for (const unsigned char ch : trimmed) {
    if (ch <= 0x20U || ch == 0x7FU || ch == '?' || ch == '#' || ch == '\\') {
      return Result<std::string>::Err("invalid-request", "Cloud baseUrl contains invalid chars.");
    }
  }

  std::string scheme;
  std::size_t rest_offset = 0;
  if (trimmed.size() > 8 && ToLowerAscii(std::string_view(trimmed).substr(0, 8)) == "https://") {
    scheme = "https://";
    rest_offset = 8;
  } else if (trimmed.size() > 7 && ToLowerAscii(std::string_view(trimmed).substr(0, 7)) == "http://") {
    scheme = "http://";
    rest_offset = 7;
  } else {
    return Result<std::string>::Err("invalid-request", "Cloud baseUrl must use http or https.");
  }

  std::string rest = trimmed.substr(rest_offset);
  while (!rest.empty() && rest.back() == '/') {
    rest.pop_back();
  }
  if (rest.empty()) {
    return Result<std::string>::Err("invalid-request", "Cloud baseUrl host is missing.");
  }
  const std::size_t slash = rest.find('/');
  const std::string authority = slash == std::string::npos ? rest : rest.substr(0, slash);
  if (authority.find('@') != std::string::npos) {
    return Result<std::string>::Err("invalid-request", "Cloud baseUrl must not embed credentials.");
  }
  const std::string path = slash == std::string::npos ? "" : rest.substr(slash);
  return Result<std::string>::Ok(scheme + ToLowerAscii(authority) + path);
}

Result<SwitchCloudConfig> ParseSwitchCloudConfig(std::string_view json_text) {
  auto parsed = ParseJson(json_text);
  if (!parsed.IsOk()) {
    return Result<SwitchCloudConfig>::Err(parsed.Error());
  }
  const JsonValue& root = parsed.Value();
  if (!root.IsObject()) {
    return Result<SwitchCloudConfig>::Err("invalid-request", "Config root must be an object.");
  }

  const JsonValue* raw_url = root.Find("baseUrl");
  const JsonValue* raw_token = root.Find("token");
  if (!raw_url || !raw_url->AsString() || !raw_token || !raw_token->AsString()) {
    return Result<SwitchCloudConfig>::Err("invalid-request", "Config requires baseUrl and token.");
  }

  auto normalized_url = NormalizeCloudBaseUrl(*raw_url->AsString());
  if (!normalized_url.IsOk()) {
    return Result<SwitchCloudConfig>::Err(normalized_url.Error());
  }

  const std::string token = TrimAscii(*raw_token->AsString());
  if (token.empty() || token.size() > kMaxTokenLength) {
    return Result<SwitchCloudConfig>::Err("invalid-request", "Config token length is invalid.");
  }

  SwitchCloudConfig cfg;
  cfg.base_url = std::move(normalized_url).TakeValue();
  cfg.token = token;
  if (const JsonValue* name_node = root.Find("serverName")) {
    if (!name_node->AsString()) {
      return Result<SwitchCloudConfig>::Err("invalid-request", "Config serverName must be string.");
    }
    cfg.server_name = TrimAscii(*name_node->AsString());
  }
  if (cfg.server_name.empty()) {
    cfg.server_name = "Galgame Cloud Sync";
  }
  if (const JsonValue* ca_node = root.Find("caCertPath")) {
    if (!ca_node->AsString()) {
      return Result<SwitchCloudConfig>::Err("invalid-request", "Config caCertPath must be string.");
    }
    cfg.ca_cert_path = TrimAscii(*ca_node->AsString());
  }
  if (const JsonValue* keep_node = root.Find("localBackupKeepCount")) {
    const auto keep_val = keep_node->AsInt64();
    if (!keep_val || *keep_val < static_cast<std::int64_t>(kMinLocalBackupKeepCount) ||
        *keep_val > static_cast<std::int64_t>(kMaxLocalBackupKeepCount)) {
      return Result<SwitchCloudConfig>::Err("invalid-request",
                                            "Config localBackupKeepCount is out of range.");
    }
    cfg.local_backup_keep_count = static_cast<std::size_t>(*keep_val);
  }
  if (const JsonValue* aliases_node = root.Find("titleAliases")) {
    const auto* aliases_obj = aliases_node->AsObject();
    if (!aliases_obj) {
      return Result<SwitchCloudConfig>::Err("invalid-request", "titleAliases must be an object.");
    }
    for (const auto& [title_id, cloud_name_val] : *aliases_obj) {
      const auto cloud_name = cloud_name_val.AsString();
      if (!cloud_name || TrimAscii(*cloud_name).empty() ||
          TrimAscii(*cloud_name).size() > kMaxNameLength) {
        return Result<SwitchCloudConfig>::Err("invalid-request", "Invalid titleAliases entry.");
      }
      cfg.title_aliases.emplace(ToLowerAscii(TrimAscii(title_id)), TrimAscii(*cloud_name));
    }
  }
  return Result<SwitchCloudConfig>::Ok(std::move(cfg));
}

Result<CloudSyncState> ParseSyncState(std::string_view json_text) {
  auto parsed = ParseJson(json_text);
  if (!parsed.IsOk()) {
    return Result<CloudSyncState>::Err(parsed.Error());
  }
  const JsonValue& root = parsed.Value();
  if (!root.IsObject()) {
    return Result<CloudSyncState>::Err("invalid-request", "Sync state root must be an object.");
  }
  CloudSyncState state;
  const JsonValue* games_node = root.Find("games");
  if (!games_node) {
    return Result<CloudSyncState>::Ok(std::move(state));
  }
  const auto* games_obj = games_node->AsObject();
  if (!games_obj) {
    return Result<CloudSyncState>::Err("invalid-request", "Sync state games must be an object.");
  }
  for (const auto& [key, entry_val] : *games_obj) {
    if (!entry_val.IsObject()) {
      return Result<CloudSyncState>::Err("invalid-request", "Sync state game entry invalid.");
    }
    const auto* cloud_id = entry_val.Find("cloudGameId");
    const auto* rev = entry_val.Find("revision");
    const auto* files_node = entry_val.Find("files");
    if (!cloud_id || !cloud_id->AsString() || !rev || !rev->AsInt64() || !files_node ||
        !files_node->AsObject()) {
      return Result<CloudSyncState>::Err("invalid-request", "Missing fields in sync state entry.");
    }
    GameSyncRecord record;
    record.cloud_game_id = std::string(*cloud_id->AsString());
    record.revision = *rev->AsInt64();
    for (const auto& [file_key, file_val] : *files_node->AsObject()) {
      const auto* size_node = file_val.Find("sizeBytes");
      const auto* sha_node = file_val.Find("sha256");
      if (!size_node || !size_node->AsUInt64() || !sha_node || !sha_node->AsString() ||
          !IsValidSha256Hex(*sha_node->AsString())) {
        return Result<CloudSyncState>::Err("invalid-request", "Invalid cached file hash entry.");
      }
      record.files.emplace(file_key, CachedFileRecord{*size_node->AsUInt64(),
                                                      std::string(*sha_node->AsString())});
    }
    state.games.emplace(key, std::move(record));
  }
  return Result<CloudSyncState>::Ok(std::move(state));
}

std::string SerializeSyncState(const CloudSyncState& state) {
  JsonValue::Object games_obj;
  for (const auto& [key, record] : state.games) {
    JsonValue::Object files_obj;
    for (const auto& [path_key, file_rec] : record.files) {
      JsonValue::Object f;
      f.emplace("sizeBytes", JsonValue(static_cast<std::int64_t>(file_rec.size_bytes)));
      f.emplace("sha256", JsonValue(file_rec.sha256));
      files_obj.emplace(path_key, JsonValue(std::move(f)));
    }
    JsonValue::Object rec_obj;
    rec_obj.emplace("cloudGameId", JsonValue(record.cloud_game_id));
    rec_obj.emplace("revision", JsonValue(record.revision));
    rec_obj.emplace("files", JsonValue(std::move(files_obj)));
    games_obj.emplace(key, JsonValue(std::move(rec_obj)));
  }
  JsonValue::Object root;
  root.emplace("schemaVersion", JsonValue(static_cast<std::int64_t>(1)));
  root.emplace("games", JsonValue(std::move(games_obj)));
  return JsonValue(std::move(root)).Dump(true);
}

}  // namespace savedata_sync::sw
