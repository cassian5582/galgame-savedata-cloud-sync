#include "core/sha256.hpp"

#include <array>
#include <cstdio>
#include <fstream>
#include <vector>

namespace savedata_sync::sw {

namespace {

constexpr std::array<std::uint32_t, 64> kRoundConstants = {
    0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u, 0x923f82a4u,
    0xab1c5ed5u, 0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu,
    0x9bdc06a7u, 0xc19bf174u, 0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu,
    0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau, 0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u,
    0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u, 0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu,
    0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u, 0xa2bfe8a1u, 0xa81a664bu,
    0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u, 0x19a4c116u,
    0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
    0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u, 0x90befffau, 0xa4506cebu, 0xbef9a3f7u,
    0xc67178f2u,
};

inline std::uint32_t RotateRight(std::uint32_t value, std::uint32_t bits) {
  return (value >> bits) | (value << (32U - bits));
}

}  // namespace

Sha256Hasher::Sha256Hasher()
    : state_{0x6a09e667u, 0xbb67ae85u, 0x3c6ef372u, 0xa54ff53au,
             0x510e527fu, 0x9b05688cu, 0x1f83d9abu, 0x5be0cd19u} {}

void Sha256Hasher::Transform(const std::uint8_t block[64]) {
  std::uint32_t w[64]{};
  for (std::size_t i = 0; i < 16; ++i) {
    const std::size_t offset = i * 4;
    w[i] = (static_cast<std::uint32_t>(block[offset]) << 24U) |
           (static_cast<std::uint32_t>(block[offset + 1]) << 16U) |
           (static_cast<std::uint32_t>(block[offset + 2]) << 8U) |
           static_cast<std::uint32_t>(block[offset + 3]);
  }
  for (std::size_t i = 16; i < 64; ++i) {
    const std::uint32_t s0 = RotateRight(w[i - 15], 7) ^ RotateRight(w[i - 15], 18) ^ (w[i - 15] >> 3);
    const std::uint32_t s1 = RotateRight(w[i - 2], 17) ^ RotateRight(w[i - 2], 19) ^ (w[i - 2] >> 10);
    w[i] = w[i - 16] + s0 + w[i - 7] + s1;
  }

  std::uint32_t a = state_[0];
  std::uint32_t b = state_[1];
  std::uint32_t c = state_[2];
  std::uint32_t d = state_[3];
  std::uint32_t e = state_[4];
  std::uint32_t f = state_[5];
  std::uint32_t g = state_[6];
  std::uint32_t h = state_[7];

  for (std::size_t i = 0; i < 64; ++i) {
    const std::uint32_t s1 = RotateRight(e, 6) ^ RotateRight(e, 11) ^ RotateRight(e, 25);
    const std::uint32_t ch = (e & f) ^ ((~e) & g);
    const std::uint32_t temp1 = h + s1 + ch + kRoundConstants[i] + w[i];
    const std::uint32_t s0 = RotateRight(a, 2) ^ RotateRight(a, 13) ^ RotateRight(a, 22);
    const std::uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
    const std::uint32_t temp2 = s0 + maj;

    h = g;
    g = f;
    f = e;
    e = d + temp1;
    d = c;
    c = b;
    b = a;
    a = temp1 + temp2;
  }

  state_[0] += a;
  state_[1] += b;
  state_[2] += c;
  state_[3] += d;
  state_[4] += e;
  state_[5] += f;
  state_[6] += g;
  state_[7] += h;
}

void Sha256Hasher::Update(const void* data, std::size_t length) {
  if (length == 0 || data == nullptr) {
    return;
  }
  const auto* bytes = static_cast<const std::uint8_t*>(data);
  total_bits_ += static_cast<std::uint64_t>(length) * 8ULL;

  std::size_t index = 0;
  if (buffer_len_ > 0) {
    const std::size_t needed = 64 - buffer_len_;
    const std::size_t chunk = length < needed ? length : needed;
    for (std::size_t i = 0; i < chunk; ++i) {
      buffer_[buffer_len_ + i] = bytes[i];
    }
    buffer_len_ += chunk;
    index += chunk;
    if (buffer_len_ == 64) {
      Transform(buffer_.data());
      buffer_len_ = 0;
    }
  }

  while (index + 64 <= length) {
    Transform(bytes + index);
    index += 64;
  }

  while (index < length) {
    buffer_[buffer_len_++] = bytes[index++];
  }
}

std::string Sha256Hasher::FinalizeHex() {
  buffer_[buffer_len_++] = 0x80u;
  if (buffer_len_ > 56) {
    while (buffer_len_ < 64) {
      buffer_[buffer_len_++] = 0x00u;
    }
    Transform(buffer_.data());
    buffer_len_ = 0;
  }
  while (buffer_len_ < 56) {
    buffer_[buffer_len_++] = 0x00u;
  }
  for (int i = 7; i >= 0; --i) {
    buffer_[buffer_len_++] = static_cast<std::uint8_t>((total_bits_ >> (i * 8)) & 0xffU);
  }
  Transform(buffer_.data());

  static constexpr char kHexDigits[] = "0123456789abcdef";
  std::string hex(64, '0');
  for (std::size_t i = 0; i < 8; ++i) {
    const std::uint32_t word = state_[i];
    for (int shift = 7; shift >= 0; --shift) {
      hex[i * 8 + static_cast<std::size_t>(7 - shift)] =
          kHexDigits[(word >> (shift * 4)) & 0x0fU];
    }
  }
  return hex;
}

std::string ComputeSha256Hex(std::string_view data) {
  Sha256Hasher hasher;
  hasher.Update(data.data(), data.size());
  return hasher.FinalizeHex();
}

Result<std::string> ComputeFileSha256Hex(const std::string& file_path) {
  std::ifstream input(file_path, std::ios::binary);
  if (!input.is_open()) {
    return Result<std::string>::Err("io-failure", "Failed to open file for SHA-256 hashing.");
  }
  Sha256Hasher hasher;
  std::vector<char> chunk(65536);
  while (input.good()) {
    input.read(chunk.data(), static_cast<std::streamsize>(chunk.size()));
    const std::streamsize count = input.gcount();
    if (count > 0) {
      hasher.Update(chunk.data(), static_cast<std::size_t>(count));
    }
  }
  if (!input.eof() && input.fail()) {
    return Result<std::string>::Err("io-failure", "Failed while reading file for SHA-256 hashing.");
  }
  return Result<std::string>::Ok(hasher.FinalizeHex());
}

}  // namespace savedata_sync::sw
