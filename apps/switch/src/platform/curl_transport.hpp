#ifndef SAVEDATA_SYNC_SW_PLATFORM_CURL_TRANSPORT_HPP_
#define SAVEDATA_SYNC_SW_PLATFORM_CURL_TRANSPORT_HPP_

#include <map>
#include <string>
#include <string_view>

#include "core/cloud_models.hpp"
#include "core/http_transport.hpp"

namespace savedata_sync::sw {

/// `CurlHttpTransport` 的 TLS 证书与超时配置。
struct CurlTransportOptions {
  std::string ca_cert_path;
  long connect_timeout_sec = 15;
  long request_timeout_sec = 60;
  long transfer_timeout_sec = 300;
};

/**
 * @brief 解析单行 HTTP 响应头并将小写 ASCII 键写入 `headers`。
 *
 * 忽略 HTTP 状态行、空行与无冒号分隔的非头行；键值各自去除首尾空格与 `\r\n`。
 */
void ParseHeaderLine(std::string_view line, std::map<std::string, std::string>& headers);

/**
 * @brief 校验 `https://` 请求配置了存在的 CA 根证书文件；`http://` 请求直接放行。
 *
 * 当 `url` 使用 `https://` 且 `ca_cert_path` 对应的常规文件不存在时返回 `TLS_CA_MISSING` 错误。
 */
[[nodiscard]] Result<void> ValidateCaCertForUrl(std::string_view url,
                                                const std::string& ca_cert_path);

/**
 * @brief 基于 `libcurl` + `mbedTLS` 的 HTTPS/HTTP 传输实现。
 *
 * 当编译期未启用 `__SWITCH__` 或 `SAVEDATA_SYNC_ENABLE_CURL` 时，
 * 网络方法返回 `TRANSPORT_UNAVAILABLE` 错误。
 */
class CurlHttpTransport final : public HttpTransport {
 public:
  /** @brief 使用指定证书与超时参数构造传输实例。 */
  explicit CurlHttpTransport(CurlTransportOptions options);

  /** @brief 发送文本或 JSON HTTP 请求并读取完整响应正文。 */
  [[nodiscard]] Result<HttpResponse> Request(
      const std::string& method,
      const std::string& url,
      const std::map<std::string, std::string>& headers,
      const std::string& body) override;

  /** @brief 从本地文件路径流式 PUT 上传二进制文件内容。 */
  [[nodiscard]] Result<HttpResponse> UploadFile(
      const std::string& url,
      const std::map<std::string, std::string>& headers,
      const std::string& local_file_path) override;

  /** @brief 流式下载响应字节到本地目标文件（先写 `.part` 再原子重命名）。 */
  [[nodiscard]] Result<HttpResponse> DownloadFile(
      const std::string& url,
      const std::map<std::string, std::string>& headers,
      const std::string& local_dest_path) override;

 private:
  CurlTransportOptions options_;
};

}  // namespace savedata_sync::sw

#endif
