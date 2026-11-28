#include "core/json_codec.hpp"

#include <cctype>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <limits>

namespace savedata_sync::sw {

namespace {

constexpr int kMaxJsonDepth = 64;

void AppendUtf8CodePoint(std::uint32_t cp, std::string& out) {
  if (cp <= 0x7FU) {
    out.push_back(static_cast<char>(cp));
  } else if (cp <= 0x7FFU) {
    out.push_back(static_cast<char>(0xC0U | ((cp >> 6U) & 0x1FU)));
    out.push_back(static_cast<char>(0x80U | (cp & 0x3FU)));
  } else if (cp <= 0xFFFFU) {
    out.push_back(static_cast<char>(0xE0U | ((cp >> 12U) & 0x0FU)));
    out.push_back(static_cast<char>(0x80U | ((cp >> 6U) & 0x3FU)));
    out.push_back(static_cast<char>(0x80U | (cp & 0x3FU)));
  } else {
    out.push_back(static_cast<char>(0xF0U | ((cp >> 18U) & 0x07U)));
    out.push_back(static_cast<char>(0x80U | ((cp >> 12U) & 0x3FU)));
    out.push_back(static_cast<char>(0x80U | ((cp >> 6U) & 0x3FU)));
    out.push_back(static_cast<char>(0x80U | (cp & 0x3FU)));
  }
}

class JsonParser {
 public:
  explicit JsonParser(std::string_view input) : input_(input) {}

  Result<JsonValue> ParseRoot() {
    SkipWhitespace();
    auto value = ParseValue(0);
    if (!value.IsOk()) {
      return value;
    }
    SkipWhitespace();
    if (pos_ != input_.size()) {
      return Result<JsonValue>::Err("invalid-request", "Unexpected trailing characters in JSON.");
    }
    return value;
  }

 private:
  void SkipWhitespace() {
    while (pos_ < input_.size()) {
      const char ch = input_[pos_];
      if (ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r') {
        ++pos_;
      } else {
        break;
      }
    }
  }

  bool Consume(char expected) {
    if (pos_ < input_.size() && input_[pos_] == expected) {
      ++pos_;
      return true;
    }
    return false;
  }

  Result<JsonValue> ParseValue(int depth) {
    if (depth > kMaxJsonDepth) {
      return Result<JsonValue>::Err("invalid-request", "JSON nesting depth exceeded limit.");
    }
    SkipWhitespace();
    if (pos_ >= input_.size()) {
      return Result<JsonValue>::Err("invalid-request", "Unexpected end of JSON input.");
    }
    const char ch = input_[pos_];
    if (ch == 'n') {
      return ParseNull();
    }
    if (ch == 't' || ch == 'f') {
      return ParseBool();
    }
    if (ch == '"') {
      auto str = ParseString();
      if (!str.IsOk()) {
        return Result<JsonValue>::Err(str.Error());
      }
      return Result<JsonValue>::Ok(JsonValue(std::move(str).TakeValue()));
    }
    if (ch == '[') {
      return ParseArray(depth + 1);
    }
    if (ch == '{') {
      return ParseObject(depth + 1);
    }
    if (ch == '-' || (ch >= '0' && ch <= '9')) {
      return ParseNumber();
    }
    return Result<JsonValue>::Err("invalid-request", "Unexpected token in JSON.");
  }

  Result<JsonValue> ParseNull() {
    if (input_.substr(pos_, 4) == "null") {
      pos_ += 4;
      return Result<JsonValue>::Ok(JsonValue::Null());
    }
    return Result<JsonValue>::Err("invalid-request", "Invalid JSON literal.");
  }

  Result<JsonValue> ParseBool() {
    if (input_.substr(pos_, 4) == "true") {
      pos_ += 4;
      return Result<JsonValue>::Ok(JsonValue(true));
    }
    if (input_.substr(pos_, 5) == "false") {
      pos_ += 5;
      return Result<JsonValue>::Ok(JsonValue(false));
    }
    return Result<JsonValue>::Err("invalid-request", "Invalid JSON boolean literal.");
  }

  Result<std::uint16_t> ParseHex4() {
    if (pos_ + 4 > input_.size()) {
      return Result<std::uint16_t>::Err("invalid-request", "Truncated \\u escape in JSON.");
    }
    std::uint16_t val = 0;
    for (int i = 0; i < 4; ++i) {
      const char ch = input_[pos_++];
      val <<= 4U;
      if (ch >= '0' && ch <= '9') {
        val |= static_cast<std::uint16_t>(ch - '0');
      } else if (ch >= 'a' && ch <= 'f') {
        val |= static_cast<std::uint16_t>(10 + ch - 'a');
      } else if (ch >= 'A' && ch <= 'F') {
        val |= static_cast<std::uint16_t>(10 + ch - 'A');
      } else {
        return Result<std::uint16_t>::Err("invalid-request", "Invalid hex escape in JSON.");
      }
    }
    return Result<std::uint16_t>::Ok(val);
  }

  Result<std::string> ParseString() {
    if (!Consume('"')) {
      return Result<std::string>::Err("invalid-request", "Expected '\"' to start JSON string.");
    }
    std::string out;
    while (pos_ < input_.size()) {
      const unsigned char uch = static_cast<unsigned char>(input_[pos_++]);
      if (uch == '"') {
        return Result<std::string>::Ok(std::move(out));
      }
      if (uch < 0x20U) {
        return Result<std::string>::Err("invalid-request", "Unescaped control char in JSON string.");
      }
      if (uch != '\\') {
        out.push_back(static_cast<char>(uch));
        continue;
      }
      if (pos_ >= input_.size()) {
        return Result<std::string>::Err("invalid-request", "Unterminated escape sequence in JSON.");
      }
      const char esc = input_[pos_++];
      switch (esc) {
        case '"':
          out.push_back('"');
          break;
        case '\\':
          out.push_back('\\');
          break;
        case '/':
          out.push_back('/');
          break;
        case 'b':
          out.push_back('\b');
          break;
        case 'f':
          out.push_back('\f');
          break;
        case 'n':
          out.push_back('\n');
          break;
        case 'r':
          out.push_back('\r');
          break;
        case 't':
          out.push_back('\t');
          break;
        case 'u': {
          auto high = ParseHex4();
          if (!high.IsOk()) {
            return Result<std::string>::Err(high.Error());
          }
          std::uint32_t cp = high.Value();
          if (cp >= 0xD800U && cp <= 0xDBFFU) {
            if (pos_ + 2 > input_.size() || input_[pos_] != '\\' || input_[pos_ + 1] != 'u') {
              return Result<std::string>::Err("invalid-request", "Unpaired surrogate in JSON.");
            }
            pos_ += 2;
            auto low = ParseHex4();
            if (!low.IsOk()) {
              return Result<std::string>::Err(low.Error());
            }
            if (low.Value() < 0xDC00U || low.Value() > 0xDFFFU) {
              return Result<std::string>::Err("invalid-request", "Invalid low surrogate in JSON.");
            }
            cp = 0x10000U + (((cp - 0xD800U) << 10U) | (static_cast<std::uint32_t>(low.Value()) - 0xDC00U));
          } else if (cp >= 0xDC00U && cp <= 0xDFFFU) {
            return Result<std::string>::Err("invalid-request", "Unexpected low surrogate in JSON.");
          }
          AppendUtf8CodePoint(cp, out);
          break;
        }
        default:
          return Result<std::string>::Err("invalid-request", "Unknown JSON escape sequence.");
      }
    }
    return Result<std::string>::Err("invalid-request", "Unterminated JSON string.");
  }

  Result<JsonValue> ParseNumber() {
    const std::size_t start = pos_;
    if (input_[pos_] == '-') {
      ++pos_;
    }
    if (pos_ >= input_.size() || !std::isdigit(static_cast<unsigned char>(input_[pos_]))) {
      return Result<JsonValue>::Err("invalid-request", "Invalid JSON number.");
    }
    if (input_[pos_] == '0') {
      ++pos_;
      if (pos_ < input_.size() && std::isdigit(static_cast<unsigned char>(input_[pos_]))) {
        return Result<JsonValue>::Err("invalid-request", "Leading zero in JSON number.");
      }
    } else {
      while (pos_ < input_.size() && std::isdigit(static_cast<unsigned char>(input_[pos_]))) {
        ++pos_;
      }
    }

    bool is_float = false;
    if (pos_ < input_.size() && input_[pos_] == '.') {
      is_float = true;
      ++pos_;
      if (pos_ >= input_.size() || !std::isdigit(static_cast<unsigned char>(input_[pos_]))) {
        return Result<JsonValue>::Err("invalid-request", "Invalid fraction in JSON number.");
      }
      while (pos_ < input_.size() && std::isdigit(static_cast<unsigned char>(input_[pos_]))) {
        ++pos_;
      }
    }
    if (pos_ < input_.size() && (input_[pos_] == 'e' || input_[pos_] == 'E')) {
      is_float = true;
      ++pos_;
      if (pos_ < input_.size() && (input_[pos_] == '+' || input_[pos_] == '-')) {
        ++pos_;
      }
      if (pos_ >= input_.size() || !std::isdigit(static_cast<unsigned char>(input_[pos_]))) {
        return Result<JsonValue>::Err("invalid-request", "Invalid exponent in JSON number.");
      }
      while (pos_ < input_.size() && std::isdigit(static_cast<unsigned char>(input_[pos_]))) {
        ++pos_;
      }
    }

    const std::string slice(input_.substr(start, pos_ - start));
    if (!is_float) {
      char* endptr = nullptr;
      errno = 0;
      const long long parsed = std::strtoll(slice.c_str(), &endptr, 10);
      if (errno == 0 && endptr == slice.c_str() + slice.size()) {
        return Result<JsonValue>::Ok(JsonValue(static_cast<std::int64_t>(parsed)));
      }
    }
    char* endptr = nullptr;
    errno = 0;
    const double parsed_double = std::strtod(slice.c_str(), &endptr);
    if (errno != 0 || endptr != slice.c_str() + slice.size() || !std::isfinite(parsed_double)) {
      return Result<JsonValue>::Err("invalid-request", "JSON number out of range.");
    }
    return Result<JsonValue>::Ok(JsonValue(parsed_double));
  }

  Result<JsonValue> ParseArray(int depth) {
    Consume('[');
    SkipWhitespace();
    JsonValue::Array arr;
    if (Consume(']')) {
      return Result<JsonValue>::Ok(JsonValue(std::move(arr)));
    }
    while (true) {
      auto elem = ParseValue(depth);
      if (!elem.IsOk()) {
        return elem;
      }
      arr.push_back(std::move(elem).TakeValue());
      SkipWhitespace();
      if (Consume(']')) {
        break;
      }
      if (!Consume(',')) {
        return Result<JsonValue>::Err("invalid-request", "Expected ',' or ']' in JSON array.");
      }
    }
    return Result<JsonValue>::Ok(JsonValue(std::move(arr)));
  }

  Result<JsonValue> ParseObject(int depth) {
    Consume('{');
    SkipWhitespace();
    JsonValue::Object obj;
    if (Consume('}')) {
      return Result<JsonValue>::Ok(JsonValue(std::move(obj)));
    }
    while (true) {
      SkipWhitespace();
      auto key = ParseString();
      if (!key.IsOk()) {
        return Result<JsonValue>::Err(key.Error());
      }
      SkipWhitespace();
      if (!Consume(':')) {
        return Result<JsonValue>::Err("invalid-request", "Expected ':' after JSON object key.");
      }
      auto val = ParseValue(depth);
      if (!val.IsOk()) {
        return val;
      }
      const auto [it, inserted] = obj.emplace(std::move(key).TakeValue(), std::move(val).TakeValue());
      if (!inserted) {
        return Result<JsonValue>::Err("invalid-request", "Duplicate key in JSON object.");
      }
      SkipWhitespace();
      if (Consume('}')) {
        break;
      }
      if (!Consume(',')) {
        return Result<JsonValue>::Err("invalid-request", "Expected ',' or '}' in JSON object.");
      }
    }
    return Result<JsonValue>::Ok(JsonValue(std::move(obj)));
  }

  std::string_view input_;
  std::size_t pos_ = 0;
};

void AppendEscapedString(std::string_view text, std::string& out) {
  out.push_back('"');
  for (const unsigned char uch : text) {
    switch (uch) {
      case '"':
        out += "\\\"";
        break;
      case '\\':
        out += "\\\\";
        break;
      case '\b':
        out += "\\b";
        break;
      case '\f':
        out += "\\f";
        break;
      case '\n':
        out += "\\n";
        break;
      case '\r':
        out += "\\r";
        break;
      case '\t':
        out += "\\t";
        break;
      default:
        if (uch < 0x20U) {
          char buf[8]{};
          std::snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned int>(uch));
          out += buf;
        } else {
          out.push_back(static_cast<char>(uch));
        }
        break;
    }
  }
  out.push_back('"');
}

void DumpNode(const JsonValue& node, bool pretty, int indent, std::string& out) {
  switch (node.Type()) {
    case JsonType::kNull:
      out += "null";
      break;
    case JsonType::kBool:
      out += (*node.AsBool() ? "true" : "false");
      break;
    case JsonType::kNumber:
      if (const auto iv = node.AsInt64()) {
        out += std::to_string(*iv);
      } else {
        // 这里不可能出现 nullptr，AsNumber 只剩下 double 路径。
        out += node.Dump(false);
      }
      break;
    case JsonType::kString:
      AppendEscapedString(*node.AsString(), out);
      break;
    case JsonType::kArray: {
      const auto* arr = node.AsArray();
      if (arr->empty()) {
        out += "[]";
        break;
      }
      out.push_back('[');
      for (std::size_t i = 0; i < arr->size(); ++i) {
        if (i > 0) {
          out.push_back(',');
        }
        if (pretty) {
          out.push_back('\n');
          out.append(static_cast<std::size_t>(indent + 2), ' ');
        }
        DumpNode((*arr)[i], pretty, indent + 2, out);
      }
      if (pretty) {
        out.push_back('\n');
        out.append(static_cast<std::size_t>(indent), ' ');
      }
      out.push_back(']');
      break;
    }
    case JsonType::kObject: {
      const auto* obj = node.AsObject();
      if (obj->empty()) {
        out += "{}";
        break;
      }
      out.push_back('{');
      bool first = true;
      for (const auto& [k, v] : *obj) {
        if (!first) {
          out.push_back(',');
        }
        first = false;
        if (pretty) {
          out.push_back('\n');
          out.append(static_cast<std::size_t>(indent + 2), ' ');
        }
        AppendEscapedString(k, out);
        out += (pretty ? ": " : ":");
        DumpNode(v, pretty, indent + 2, out);
      }
      if (pretty) {
        out.push_back('\n');
        out.append(static_cast<std::size_t>(indent), ' ');
      }
      out.push_back('}');
      break;
    }
  }
}

}  // namespace

std::optional<bool> JsonValue::AsBool() const {
  if (type_ != JsonType::kBool) {
    return std::nullopt;
  }
  return bool_value_;
}

std::optional<std::int64_t> JsonValue::AsInt64() const {
  if (type_ != JsonType::kNumber || !is_int_) {
    return std::nullopt;
  }
  return int_value_;
}

std::optional<std::uint64_t> JsonValue::AsUInt64() const {
  if (type_ != JsonType::kNumber || !is_int_ || int_value_ < 0) {
    return std::nullopt;
  }
  return static_cast<std::uint64_t>(int_value_);
}

std::optional<std::string_view> JsonValue::AsString() const {
  if (type_ != JsonType::kString) {
    return std::nullopt;
  }
  return std::string_view(string_value_);
}

const JsonValue::Array* JsonValue::AsArray() const {
  return type_ == JsonType::kArray ? &array_value_ : nullptr;
}

const JsonValue::Object* JsonValue::AsObject() const {
  return type_ == JsonType::kObject ? &object_value_ : nullptr;
}

const JsonValue* JsonValue::Find(std::string_view key) const {
  if (type_ != JsonType::kObject) {
    return nullptr;
  }
  const auto it = object_value_.find(std::string(key));
  return it == object_value_.end() ? nullptr : &it->second;
}

std::string JsonValue::Dump(bool pretty) const {
  if (type_ == JsonType::kNumber && !is_int_) {
    char buf[64]{};
    std::snprintf(buf, sizeof(buf), "%.17g", double_value_);
    return std::string(buf);
  }
  std::string out;
  DumpNode(*this, pretty, 0, out);
  return out;
}

Result<JsonValue> ParseJson(std::string_view text) {
  JsonParser parser(text);
  return parser.ParseRoot();
}

}  // namespace savedata_sync::sw
