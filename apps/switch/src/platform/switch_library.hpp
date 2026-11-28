#ifndef SAVEDATA_SYNC_SW_PLATFORM_SWITCH_LIBRARY_HPP_
#define SAVEDATA_SYNC_SW_PLATFORM_SWITCH_LIBRARY_HPP_

#include <array>
#include <cstdint>
#include <map>
#include <string>
#include <vector>

#include "core/cloud_models.hpp"

namespace savedata_sync::sw {

/// Switch 本机用户账号摘要。
struct SwitchAccountInfo {
  std::array<std::uint64_t, 2> uid{0, 0};
  std::string uid_hex;
  std::string nickname;
};

/// Switch 本机已安装游戏摘要与解析后的云端匹配名。
struct SwitchTitleInfo {
  std::uint64_t title_id = 0;
  std::string title_id_hex;
  std::string name;
  std::string author;
  std::string cloud_game_name;
};

/** @brief 将 64 位 Title ID 格式化为 16 位大写十六进制字符串。 */
[[nodiscard]] std::string FormatTitleIdHex(std::uint64_t title_id);

/** @brief 将 128 位账号 UID 格式化为 32 位大写十六进制字符串。 */
[[nodiscard]] std::string FormatAccountUidHex(const std::array<std::uint64_t, 2>& uid);

/**
 * @brief 根据 `title_aliases` 映射填充每款游戏的 `cloud_game_name` 并按名称稳定排序。
 *
 * @param titles 原地更新 `cloud_game_name` 并按不区分大小写的目标名称与 Title ID 排序。
 * @param title_aliases Title ID 到云端游戏名称的显式别名表。
 */
void ResolveInstalledTitleCloudNames(std::vector<SwitchTitleInfo>& titles,
                                     const std::map<std::string, std::string>& title_aliases);

/**
 * @brief 枚举 Switch 本机用户账号与已安装游戏列表。
 *
 * 在 Horizon OS 上调用前须已完成 `accountInitialize` 与 `nsInitialize` 初始化；
 * 宿主机非 Switch 编译环境下枚举方法返回 `PLATFORM_UNAVAILABLE` 错误。
 */
class SwitchLibrary {
 public:
  /** @brief 枚举 Switch 本机全部有效账号。 */
  [[nodiscard]] Result<std::vector<SwitchAccountInfo>> ListAccounts() const;

  /** @brief 选择默认账号；未找到任何可用账号时返回 `NO_ACCOUNT` 错误。 */
  [[nodiscard]] Result<SwitchAccountInfo> SelectDefaultAccount() const;

  /**
   * @brief 枚举本机已安装应用并填充别名映射后的 `cloud_game_name`。
   *
   * @param title_aliases Title ID（16 位十六进制）到云端游戏名的别名映射。
   */
  [[nodiscard]] Result<std::vector<SwitchTitleInfo>> ListInstalledTitles(
      const std::map<std::string, std::string>& title_aliases) const;
};

}  // namespace savedata_sync::sw

#endif
