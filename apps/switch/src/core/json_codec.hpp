#ifndef SAVEDATA_SYNC_SW_CORE_JSON_CODEC_HPP_
#define SAVEDATA_SYNC_SW_CORE_JSON_CODEC_HPP_

#include <cstdint>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "core/cloud_models.hpp"

namespace savedata_sync::sw {

/// JSON 值类型枚举。
enum class JsonType {
  kNull,
  kBool,
  kNumber,
  kString,
  kArray,
  kObject,
};

/** @brief 轻量级不可变/可构造 JSON 值容器，用于 REST 请求与配置文件解析。 */
class JsonValue {
 public:
  using Array = std::vector<JsonValue>;
  using Object = std::map<std::string, JsonValue>;

  JsonValue() = default;
  explicit JsonValue(std::nullptr_t) : type_(JsonType::kNull) {}
  explicit JsonValue(bool value) : type_(JsonType::kBool), bool_value_(value) {}
  explicit JsonValue(std::int64_t value) : type_(JsonType::kNumber), int_value_(value), is_int_(true) {}
  explicit JsonValue(double value) : type_(JsonType::kNumber), double_value_(value), is_int_(false) {}
  explicit JsonValue(std::string value) : type_(JsonType::kString), string_value_(std::move(value)) {}
  explicit JsonValue(const char* value)
      : type_(JsonType::kString), string_value_(value ? value : "") {}
  explicit JsonValue(Array value) : type_(JsonType::kArray), array_value_(std::move(value)) {}
  explicit JsonValue(Object value) : type_(JsonType::kObject), object_value_(std::move(value)) {}

  /** @brief 构造 JSON null。 */
  [[nodiscard]] static JsonValue Null() { return JsonValue(nullptr); }

  /** @brief 返回当前节点类型。 */
  [[nodiscard]] JsonType Type() const { return type_; }
  /** @brief 是否为 null。 */
  [[nodiscard]] bool IsNull() const { return type_ == JsonType::kNull; }
  /** @brief 是否为布尔值。 */
  [[nodiscard]] bool IsBool() const { return type_ == JsonType::kBool; }
  /** @brief 是否为数字。 */
  [[nodiscard]] bool IsNumber() const { return type_ == JsonType::kNumber; }
  /** @brief 是否为字符串。 */
  [[nodiscard]] bool IsString() const { return type_ == JsonType::kString; }
  /** @brief 是否为数组。 */
  [[nodiscard]] bool IsArray() const { return type_ == JsonType::kArray; }
  /** @brief 是否为对象。 */
  [[nodiscard]] bool IsObject() const { return type_ == JsonType::kObject; }

  /** @brief 读取布尔值。 */
  [[nodiscard]] std::optional<bool> AsBool() const;
  /** @brief 读取精确 64 位整数（非整型数值返回 std::nullopt）。 */
  [[nodiscard]] std::optional<std::int64_t> AsInt64() const;
  /** @brief 读取非负无符号整数。 */
  [[nodiscard]] std::optional<std::uint64_t> AsUInt64() const;
  /** @brief 读取字符串视图；调用方不可在节点销毁后继续持有。 */
  [[nodiscard]] std::optional<std::string_view> AsString() const;
  /** @brief 读取数组只读引用。 */
  [[nodiscard]] const Array* AsArray() const;
  /** @brief 读取对象只读引用。 */
  [[nodiscard]] const Object* AsObject() const;

  /** @brief 查找对象键，不存在时返回 nullptr。 */
  [[nodiscard]] const JsonValue* Find(std::string_view key) const;

  /** @brief 序列化为紧凑或带缩进的 JSON 文本。 */
  [[nodiscard]] std::string Dump(bool pretty = false) const;

 private:
  JsonType type_ = JsonType::kNull;
  bool bool_value_ = false;
  std::int64_t int_value_ = 0;
  double double_value_ = 0.0;
  bool is_int_ = true;
  std::string string_value_;
  Array array_value_;
  Object object_value_;
};

/** @brief 严格解析 UTF-8 JSON 文本；拒绝重复对象键、语法错误或尾随非空白字符。 */
[[nodiscard]] Result<JsonValue> ParseJson(std::string_view text);

}  // namespace savedata_sync::sw

#endif
