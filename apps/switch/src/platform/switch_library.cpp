#include "platform/switch_library.hpp"

#include <algorithm>
#include <cstdio>
#include <memory>

#include "core/name_rules.hpp"

#ifdef __SWITCH__
#include <switch.h>
#endif

namespace savedata_sync::sw {

std::string FormatTitleIdHex(std::uint64_t title_id) {
  char buf[17] = {};
  std::snprintf(buf, sizeof(buf), "%016llX", static_cast<unsigned long long>(title_id));
  return std::string(buf);
}

std::string FormatAccountUidHex(const std::array<std::uint64_t, 2>& uid) {
  char buf[33] = {};
  std::snprintf(buf, sizeof(buf), "%016llX%016llX", static_cast<unsigned long long>(uid[0]),
                static_cast<unsigned long long>(uid[1]));
  return std::string(buf);
}

void ResolveInstalledTitleCloudNames(std::vector<SwitchTitleInfo>& titles,
                                     const std::map<std::string, std::string>& title_aliases) {
  for (auto& title : titles) {
    if (title.title_id_hex.empty()) {
      title.title_id_hex = FormatTitleIdHex(title.title_id);
    }
    title.cloud_game_name = ResolveCloudGameName(title.title_id_hex, title.name, title_aliases);
  }

  std::stable_sort(titles.begin(), titles.end(),
                   [](const SwitchTitleInfo& lhs, const SwitchTitleInfo& rhs) {
                     const std::string lhs_key = NormalizeGameNameKey(lhs.cloud_game_name);
                     const std::string rhs_key = NormalizeGameNameKey(rhs.cloud_game_name);
                     if (lhs_key != rhs_key) {
                       return lhs_key < rhs_key;
                     }
                     return lhs.title_id_hex < rhs.title_id_hex;
                   });
}

#ifdef __SWITCH__

namespace {

Result<SwitchAccountInfo> ReadAccountProfile(const ::AccountUid& nx_uid) {
  ::AccountProfile profile{};
  ::Result rc = ::accountGetProfile(&profile, nx_uid);
  if (R_FAILED(rc)) {
    return Result<SwitchAccountInfo>::Err("ACCOUNT_ERROR", "读取 Switch 账号资料失败");
  }

  ::AccountProfileBase profile_base{};
  ::AccountUserData user_data{};
  rc = ::accountProfileGet(&profile, &user_data, &profile_base);
  ::accountProfileClose(&profile);
  if (R_FAILED(rc)) {
    return Result<SwitchAccountInfo>::Err("ACCOUNT_ERROR", "解析 Switch 账号昵称失败");
  }

  SwitchAccountInfo info;
  info.uid = {nx_uid.uid[0], nx_uid.uid[1]};
  info.uid_hex = FormatAccountUidHex(info.uid);
  info.nickname = TrimAscii(std::string(profile_base.nickname));
  if (info.nickname.empty()) {
    info.nickname = "Switch User";
  }
  return Result<SwitchAccountInfo>::Ok(std::move(info));
}

}  // namespace

Result<std::vector<SwitchAccountInfo>> SwitchLibrary::ListAccounts() const {
  ::AccountUid uids[ACC_USER_LIST_SIZE] = {};
  s32 actual_count = 0;
  const ::Result rc = ::accountListAllUsers(uids, ACC_USER_LIST_SIZE, &actual_count);
  if (R_FAILED(rc)) {
    char code[11] = {};
    std::snprintf(code, sizeof(code), "0x%08X", static_cast<unsigned int>(rc));
    return Result<std::vector<SwitchAccountInfo>>::Err(
        "ACCOUNT_ERROR", std::string("枚举 Switch 用户列表失败，Result=") + code);
  }

  std::vector<SwitchAccountInfo> result;
  for (s32 i = 0; i < actual_count; ++i) {
    if (!::accountUidIsValid(&uids[i])) {
      continue;
    }
    auto profile_res = ReadAccountProfile(uids[i]);
    if (profile_res.IsOk()) {
      result.push_back(std::move(profile_res).TakeValue());
    }
  }
  return Result<std::vector<SwitchAccountInfo>>::Ok(std::move(result));
}

Result<SwitchAccountInfo> SwitchLibrary::SelectDefaultAccount() const {
  ::AccountUid uid{};
  if (R_SUCCEEDED(::accountGetPreselectedUser(&uid)) && ::accountUidIsValid(&uid)) {
    auto res = ReadAccountProfile(uid);
    if (res.IsOk()) {
      return res;
    }
  }
  if (R_SUCCEEDED(::accountGetLastOpenedUser(&uid)) && ::accountUidIsValid(&uid)) {
    auto res = ReadAccountProfile(uid);
    if (res.IsOk()) {
      return res;
    }
  }

  auto accounts_res = ListAccounts();
  if (!accounts_res.IsOk()) {
    return Result<SwitchAccountInfo>::Err(accounts_res.Error());
  }
  if (accounts_res.Value().empty()) {
    return Result<SwitchAccountInfo>::Err("NO_ACCOUNT", "未在 Switch 本机找到可用账号");
  }
  return Result<SwitchAccountInfo>::Ok(accounts_res.Value().front());
}

Result<std::vector<SwitchTitleInfo>> SwitchLibrary::ListInstalledTitles(
    const std::map<std::string, std::string>& title_aliases) const {
  std::vector<SwitchTitleInfo> titles;
  auto control_data = std::make_unique<::NsApplicationControlData>();
  std::array<::NsApplicationRecord, 32> records{};
  s32 offset = 0;

  while (true) {
    s32 read_count = 0;
    const ::Result list_rc =
        ::nsListApplicationRecord(records.data(), static_cast<s32>(records.size()), offset,
                                  &read_count);
    if (R_FAILED(list_rc)) {
      return Result<std::vector<SwitchTitleInfo>>::Err("NS_ERROR", "枚举 Switch 已安装游戏列表失败");
    }
    if (read_count <= 0) {
      break;
    }

    for (s32 i = 0; i < read_count; ++i) {
      const std::uint64_t app_id = records[static_cast<std::size_t>(i)].application_id;
      if (app_id == 0) {
        continue;
      }

      std::size_t actual_size = 0;
      const ::Result ctrl_rc = ::nsGetApplicationControlData(
          NsApplicationControlSource_Storage, app_id, control_data.get(),
          sizeof(::NsApplicationControlData), &actual_size);
      if (R_FAILED(ctrl_rc)) {
        continue;
      }

      ::NacpLanguageEntry* lang_entry = nullptr;
      if (R_FAILED(::nacpGetLanguageEntry(&control_data->nacp, &lang_entry)) ||
          lang_entry == nullptr) {
        continue;
      }

      const std::string title_name = TrimAscii(std::string(lang_entry->name));
      if (title_name.empty()) {
        continue;
      }

      SwitchTitleInfo info;
      info.title_id = app_id;
      info.title_id_hex = FormatTitleIdHex(app_id);
      info.name = title_name;
      info.author = TrimAscii(std::string(lang_entry->author));
      titles.push_back(std::move(info));
    }

    offset += read_count;
    if (static_cast<std::size_t>(read_count) < records.size()) {
      break;
    }
  }

  ResolveInstalledTitleCloudNames(titles, title_aliases);
  return Result<std::vector<SwitchTitleInfo>>::Ok(std::move(titles));
}

#else

Result<std::vector<SwitchAccountInfo>> SwitchLibrary::ListAccounts() const {
  return Result<std::vector<SwitchAccountInfo>>::Err(
      "PLATFORM_UNAVAILABLE", "Switch 账号与游戏列表仅在 Horizon OS 上可用");
}

Result<SwitchAccountInfo> SwitchLibrary::SelectDefaultAccount() const {
  return Result<SwitchAccountInfo>::Err(
      "PLATFORM_UNAVAILABLE", "Switch 账号与游戏列表仅在 Horizon OS 上可用");
}

Result<std::vector<SwitchTitleInfo>> SwitchLibrary::ListInstalledTitles(
    const std::map<std::string, std::string>&) const {
  return Result<std::vector<SwitchTitleInfo>>::Err(
      "PLATFORM_UNAVAILABLE", "Switch 账号与游戏列表仅在 Horizon OS 上可用");
}

#endif

}  // namespace savedata_sync::sw
