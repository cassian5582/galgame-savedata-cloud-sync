#ifndef SAVEDATA_SYNC_SW_CORE_NAME_RULES_HPP_
#define SAVEDATA_SYNC_SW_CORE_NAME_RULES_HPP_

#include <map>
#include <string>
#include <string_view>
#include <vector>

#include "core/cloud_models.hpp"

namespace savedata_sync::sw {

/** @brief 去除字符串首尾 ASCII 空白。 */
[[nodiscard]] std::string TrimAscii(std::string_view text);

/** @brief 将游戏名称规范化为判重键（去首尾空白并转 ASCII 小写）。 */
[[nodiscard]] std::string NormalizeGameNameKey(std::string_view name);

/** @brief 根据可选别名映射解析对应的云端游戏名称；命中别名时返回别名，否则返回清理后的原标题。 */
[[nodiscard]] std::string ResolveCloudGameName(
    std::string_view title_id,
    std::string_view title_name,
    const std::map<std::string, std::string>& title_aliases);

/** @brief 判断单个路径段是否符合跨平台可移植名称规则（拒绝特殊名、控制字符与 `.nomedia`）。 */
[[nodiscard]] bool IsPortableSegment(std::string_view segment);

/** @brief 判断相对路径段列表是否安全非空。 */
[[nodiscard]] bool IsSafeRelativePath(const std::vector<std::string>& segments);

/** @brief 使用 `/` 拼接相对路径段；调用方应先用 IsSafeRelativePath 校验。 */
[[nodiscard]] std::string JoinRelativePath(const std::vector<std::string>& segments);

/** @brief 将相对路径段转换为不区分 ASCII 大小写的唯一键。 */
[[nodiscard]] std::string NormalizedPathKey(const std::vector<std::string>& segments);

/** @brief 按 `/` 拆解相对路径文本并校验全部路径段合法性。 */
[[nodiscard]] Result<std::vector<std::string>> SplitRelativePath(std::string_view raw_path);

/** @brief 对查询参数值做 RFC 3986 百分号编码。 */
[[nodiscard]] std::string EncodeQueryComponent(std::string_view value);

/** @brief 校验并规范化云服务器地址（只允许 `http://` 或 `https://`，去除末尾 `/`）。 */
[[nodiscard]] Result<std::string> NormalizeCloudBaseUrl(std::string_view raw_url);

/** @brief 从 JSON 文本解析 Switch 云同步配置文件 `config.json`。 */
[[nodiscard]] Result<SwitchCloudConfig> ParseSwitchCloudConfig(std::string_view json_text);

/** @brief 从 JSON 文本解析 SD 卡同步状态 `state.json`。 */
[[nodiscard]] Result<CloudSyncState> ParseSyncState(std::string_view json_text);

/** @brief 将同步状态序列化为格式化的 JSON 文本。 */
[[nodiscard]] std::string SerializeSyncState(const CloudSyncState& state);

}  // namespace savedata_sync::sw

#endif
