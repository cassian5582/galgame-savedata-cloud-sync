#ifndef SAVEDATA_SYNC_SW_CORE_HTTP_TRANSPORT_HPP_
#define SAVEDATA_SYNC_SW_CORE_HTTP_TRANSPORT_HPP_

#include <map>
#include <string>

#include "core/cloud_models.hpp"

namespace savedata_sync::sw {

/// 抽象 HTTP/HTTPS 响应结构，headers 键统一为小写 ASCII。
struct HttpResponse {
  int status_code = 0;
  std::map<std::string, std::string> headers;
  std::string body;
};

/**
 * @brief HTTP/HTTPS 传输抽象接口；由 `libcurl` 平台层或单测内存桩实现。
 */
class HttpTransport {
 public:
  virtual ~HttpTransport() = default;

  /**
   * @brief 发送 JSON 或无请求体的 HTTP 请求并读取响应正文。
   *
   * @param headers 请求头键值对。
   * @param body 请求体（GET / DELETE 等方法可为空）。
   */
  [[nodiscard]] virtual Result<HttpResponse> Request(
      const std::string& method,
      const std::string& url,
      const std::map<std::string, std::string>& headers,
      const std::string& body) = 0;

  /** @brief 从本地文件路径流式 PUT 上传二进制文件内容。 */
  [[nodiscard]] virtual Result<HttpResponse> UploadFile(
      const std::string& url,
      const std::map<std::string, std::string>& headers,
      const std::string& local_file_path) = 0;

  /** @brief 流式下载响应字节到本地目标文件路径，返回状态码与响应头。 */
  [[nodiscard]] virtual Result<HttpResponse> DownloadFile(
      const std::string& url,
      const std::map<std::string, std::string>& headers,
      const std::string& local_dest_path) = 0;
};

}  // namespace savedata_sync::sw

#endif
