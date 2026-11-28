#ifndef SAVEDATA_SYNC_SW_CORE_SHA256_HPP_
#define SAVEDATA_SYNC_SW_CORE_SHA256_HPP_

#include <array>
#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

#include "core/cloud_models.hpp"

namespace savedata_sync::sw {

/// 纯 C++17 流式 SHA-256 计算器，不依赖外部加密库。
class Sha256Hasher {
 public:
  Sha256Hasher();

  /** @brief 输入一段原始字节。 */
  void Update(const void* data, std::size_t length);

  /** @brief 结束计算并返回 64 位小写十六进制摘要；同一实例不可重复调用。 */
  [[nodiscard]] std::string FinalizeHex();

 private:
  void Transform(const std::uint8_t block[64]);

  std::array<std::uint32_t, 8> state_{};
  std::array<std::uint8_t, 64> buffer_{};
  std::size_t buffer_len_ = 0;
  std::uint64_t total_bits_ = 0;
};

/** @brief 计算内存字符串视图的 SHA-256 小写十六进制摘要。 */
[[nodiscard]] std::string ComputeSha256Hex(std::string_view data);

/** @brief 流式读取文件内容并计算 SHA-256 小写十六进制摘要；读取失败时返回 `io-failure`。 */
[[nodiscard]] Result<std::string> ComputeFileSha256Hex(const std::string& file_path);

}  // namespace savedata_sync::sw

#endif
