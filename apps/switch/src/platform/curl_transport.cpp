#include "platform/curl_transport.hpp"

#include <cctype>
#include <cstdio>
#include <filesystem>

#if defined(__SWITCH__) || defined(SAVEDATA_SYNC_ENABLE_CURL)
#include <curl/curl.h>
#endif

namespace savedata_sync::sw {

namespace {

std::string ToLowerAscii(std::string_view text) {
  std::string out;
  out.reserve(text.size());
  for (const unsigned char ch : text) {
    out.push_back(static_cast<char>(std::tolower(ch)));
  }
  return out;
}

std::string_view TrimHttpOws(std::string_view text) {
  while (!text.empty() &&
         (text.front() == ' ' || text.front() == '\t' || text.front() == '\r' ||
          text.front() == '\n')) {
    text.remove_prefix(1);
  }
  while (!text.empty() &&
         (text.back() == ' ' || text.back() == '\t' || text.back() == '\r' ||
          text.back() == '\n')) {
    text.remove_suffix(1);
  }
  return text;
}

}  // namespace

void ParseHeaderLine(std::string_view line, std::map<std::string, std::string>& headers) {
  const std::string_view trimmed = TrimHttpOws(line);
  if (trimmed.empty()) {
    return;
  }
  if (trimmed.rfind("HTTP/", 0) == 0) {
    // 跟随重定向或新响应时丢弃上一跳响应头。
    headers.clear();
    return;
  }
  const std::size_t colon = trimmed.find(':');
  if (colon == std::string_view::npos || colon == 0) {
    return;
  }
  const std::string key = ToLowerAscii(TrimHttpOws(trimmed.substr(0, colon)));
  const std::string value(TrimHttpOws(trimmed.substr(colon + 1)));
  if (!key.empty()) {
    headers[key] = value;
  }
}

Result<void> ValidateCaCertForUrl(std::string_view url, const std::string& ca_cert_path) {
  const std::string lower_url = ToLowerAscii(url.substr(0, 8));
  if (lower_url.rfind("https://", 0) != 0) {
    return Result<void>::Ok();
  }
  if (ca_cert_path.empty()) {
    return Result<void>::Err("TLS_CA_MISSING", "HTTPS 请求缺少 CA 根证书路径配置");
  }
  std::error_code ec;
  const std::filesystem::path cert_path(ca_cert_path);
  const auto status = std::filesystem::status(cert_path, ec);
  if (ec || !std::filesystem::is_regular_file(status)) {
    return Result<void>::Err("TLS_CA_MISSING",
                             "未找到 HTTPS 所需 CA 根证书文件: " + ca_cert_path);
  }
  return Result<void>::Ok();
}

CurlHttpTransport::CurlHttpTransport(CurlTransportOptions options)
    : options_(std::move(options)) {}

#if defined(__SWITCH__) || defined(SAVEDATA_SYNC_ENABLE_CURL)

namespace {

class CurlEasyGuard {
 public:
  CurlEasyGuard() : handle_(curl_easy_init()) {}
  ~CurlEasyGuard() {
    if (handle_ != nullptr) {
      curl_easy_cleanup(handle_);
    }
  }
  CurlEasyGuard(const CurlEasyGuard&) = delete;
  CurlEasyGuard& operator=(const CurlEasyGuard&) = delete;

  [[nodiscard]] CURL* Get() const { return handle_; }

 private:
  CURL* handle_ = nullptr;
};

class CurlSlistGuard {
 public:
  CurlSlistGuard() = default;
  ~CurlSlistGuard() {
    if (list_ != nullptr) {
      curl_slist_free_all(list_);
    }
  }
  CurlSlistGuard(const CurlSlistGuard&) = delete;
  CurlSlistGuard& operator=(const CurlSlistGuard&) = delete;

  void Append(const std::string& line) {
    list_ = curl_slist_append(list_, line.c_str());
  }

  [[nodiscard]] curl_slist* Get() const { return list_; }

 private:
  curl_slist* list_ = nullptr;
};

class ScopedFile {
 public:
  explicit ScopedFile(std::FILE* file) : file_(file) {}
  ~ScopedFile() { Close(); }
  ScopedFile(const ScopedFile&) = delete;
  ScopedFile& operator=(const ScopedFile&) = delete;

  [[nodiscard]] std::FILE* Get() const { return file_; }

  bool Close() {
    if (file_ == nullptr) {
      return true;
    }
    const int rc = std::fclose(file_);
    file_ = nullptr;
    return rc == 0;
  }

 private:
  std::FILE* file_ = nullptr;
};

struct FileReadContext {
  std::FILE* file = nullptr;
  bool read_failed = false;
};

struct FileWriteContext {
  std::FILE* file = nullptr;
  bool write_failed = false;
};

std::size_t WriteStringCallback(char* ptr, std::size_t size, std::size_t nmemb, void* userdata) {
  auto* out = static_cast<std::string*>(userdata);
  const std::size_t total = size * nmemb;
  out->append(ptr, total);
  return total;
}

std::size_t WriteHeaderCallback(char* buffer, std::size_t size, std::size_t nitems, void* userdata) {
  auto* headers = static_cast<std::map<std::string, std::string>*>(userdata);
  const std::size_t total = size * nitems;
  ParseHeaderLine(std::string_view(buffer, total), *headers);
  return total;
}

std::size_t ReadFileCallback(char* ptr, std::size_t size, std::size_t nmemb, void* userdata) {
  auto* ctx = static_cast<FileReadContext*>(userdata);
  const std::size_t total = size * nmemb;
  const std::size_t n = std::fread(ptr, 1, total, ctx->file);
  if (n == 0 && std::ferror(ctx->file) != 0) {
    ctx->read_failed = true;
    return CURL_READFUNC_ABORT;
  }
  return n;
}

std::size_t WriteFileCallback(char* ptr, std::size_t size, std::size_t nmemb, void* userdata) {
  auto* ctx = static_cast<FileWriteContext*>(userdata);
  const std::size_t total = size * nmemb;
  const std::size_t n = std::fwrite(ptr, 1, total, ctx->file);
  if (n != total) {
    ctx->write_failed = true;
  }
  return n;
}

void ConfigureCommonCurlOptions(CURL* curl,
                                const CurlTransportOptions& options,
                                const std::string& url,
                                const std::map<std::string, std::string>& headers,
                                CurlSlistGuard& slist,
                                long timeout_sec,
                                std::map<std::string, std::string>& response_headers) {
  curl_easy_setopt(curl, CURLOPT_URL, url.c_str());
  curl_easy_setopt(curl, CURLOPT_NOSIGNAL, 1L);
  curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT, options.connect_timeout_sec);
  curl_easy_setopt(curl, CURLOPT_TIMEOUT, timeout_sec);
  curl_easy_setopt(curl, CURLOPT_SSL_VERIFYPEER, 1L);
  curl_easy_setopt(curl, CURLOPT_SSL_VERIFYHOST, 2L);
  if (!options.ca_cert_path.empty()) {
    curl_easy_setopt(curl, CURLOPT_CAINFO, options.ca_cert_path.c_str());
  }
  curl_easy_setopt(curl, CURLOPT_HEADERFUNCTION, &WriteHeaderCallback);
  curl_easy_setopt(curl, CURLOPT_HEADERDATA, &response_headers);

  for (const auto& [k, v] : headers) {
    slist.Append(k + ": " + v);
  }
  if (slist.Get() != nullptr) {
    curl_easy_setopt(curl, CURLOPT_HTTPHEADER, slist.Get());
  }
}

Result<HttpResponse> MapCurlError(CURLcode code) {
  return Result<HttpResponse>::Err(
      "NETWORK_ERROR", std::string("HTTP 请求失败: ") + curl_easy_strerror(code), true);
}

}  // namespace

Result<HttpResponse> CurlHttpTransport::Request(
    const std::string& method,
    const std::string& url,
    const std::map<std::string, std::string>& headers,
    const std::string& body) {
  const auto ca_check = ValidateCaCertForUrl(url, options_.ca_cert_path);
  if (!ca_check.IsOk()) {
    return Result<HttpResponse>::Err(ca_check.Error());
  }

  CurlEasyGuard curl;
  if (curl.Get() == nullptr) {
    return Result<HttpResponse>::Err("NETWORK_ERROR", "初始化 libcurl 句柄失败", true);
  }

  HttpResponse response;
  CurlSlistGuard slist;
  ConfigureCommonCurlOptions(curl.Get(), options_, url, headers, slist,
                             options_.request_timeout_sec, response.headers);

  if (method == "POST") {
    curl_easy_setopt(curl.Get(), CURLOPT_POST, 1L);
    curl_easy_setopt(curl.Get(), CURLOPT_POSTFIELDS, body.data());
    curl_easy_setopt(curl.Get(), CURLOPT_POSTFIELDSIZE_LARGE,
                     static_cast<curl_off_t>(body.size()));
  } else if (method != "GET") {
    curl_easy_setopt(curl.Get(), CURLOPT_CUSTOMREQUEST, method.c_str());
    if (!body.empty()) {
      curl_easy_setopt(curl.Get(), CURLOPT_POSTFIELDS, body.data());
      curl_easy_setopt(curl.Get(), CURLOPT_POSTFIELDSIZE_LARGE,
                       static_cast<curl_off_t>(body.size()));
    }
  }

  curl_easy_setopt(curl.Get(), CURLOPT_WRITEFUNCTION, &WriteStringCallback);
  curl_easy_setopt(curl.Get(), CURLOPT_WRITEDATA, &response.body);

  const CURLcode rc = curl_easy_perform(curl.Get());
  if (rc != CURLE_OK) {
    return MapCurlError(rc);
  }

  long http_code = 0;
  curl_easy_getinfo(curl.Get(), CURLINFO_RESPONSE_CODE, &http_code);
  response.status_code = static_cast<int>(http_code);
  return Result<HttpResponse>::Ok(std::move(response));
}

Result<HttpResponse> CurlHttpTransport::UploadFile(
    const std::string& url,
    const std::map<std::string, std::string>& headers,
    const std::string& local_file_path) {
  const auto ca_check = ValidateCaCertForUrl(url, options_.ca_cert_path);
  if (!ca_check.IsOk()) {
    return Result<HttpResponse>::Err(ca_check.Error());
  }

  std::error_code ec;
  const auto file_size = std::filesystem::file_size(local_file_path, ec);
  if (ec) {
    return Result<HttpResponse>::Err("IO_ERROR", "无法读取待上传文件大小: " + local_file_path);
  }

  ScopedFile file(std::fopen(local_file_path.c_str(), "rb"));
  if (file.Get() == nullptr) {
    return Result<HttpResponse>::Err("IO_ERROR", "无法打开待上传文件: " + local_file_path);
  }

  CurlEasyGuard curl;
  if (curl.Get() == nullptr) {
    return Result<HttpResponse>::Err("NETWORK_ERROR", "初始化 libcurl 句柄失败", true);
  }

  HttpResponse response;
  CurlSlistGuard slist;
  ConfigureCommonCurlOptions(curl.Get(), options_, url, headers, slist,
                             options_.transfer_timeout_sec, response.headers);

  FileReadContext read_ctx{file.Get(), false};
  curl_easy_setopt(curl.Get(), CURLOPT_UPLOAD, 1L);
  curl_easy_setopt(curl.Get(), CURLOPT_INFILESIZE_LARGE, static_cast<curl_off_t>(file_size));
  curl_easy_setopt(curl.Get(), CURLOPT_READFUNCTION, &ReadFileCallback);
  curl_easy_setopt(curl.Get(), CURLOPT_READDATA, &read_ctx);
  curl_easy_setopt(curl.Get(), CURLOPT_WRITEFUNCTION, &WriteStringCallback);
  curl_easy_setopt(curl.Get(), CURLOPT_WRITEDATA, &response.body);

  const CURLcode rc = curl_easy_perform(curl.Get());
  if (read_ctx.read_failed) {
    return Result<HttpResponse>::Err("IO_ERROR", "读取上传文件流失败: " + local_file_path);
  }
  if (rc != CURLE_OK) {
    return MapCurlError(rc);
  }

  long http_code = 0;
  curl_easy_getinfo(curl.Get(), CURLINFO_RESPONSE_CODE, &http_code);
  response.status_code = static_cast<int>(http_code);
  return Result<HttpResponse>::Ok(std::move(response));
}

Result<HttpResponse> CurlHttpTransport::DownloadFile(
    const std::string& url,
    const std::map<std::string, std::string>& headers,
    const std::string& local_dest_path) {
  const auto ca_check = ValidateCaCertForUrl(url, options_.ca_cert_path);
  if (!ca_check.IsOk()) {
    return Result<HttpResponse>::Err(ca_check.Error());
  }

  const std::filesystem::path dest_path(local_dest_path);
  std::error_code ec;
  if (dest_path.has_parent_path()) {
    std::filesystem::create_directories(dest_path.parent_path(), ec);
    if (ec) {
      return Result<HttpResponse>::Err("IO_ERROR",
                                       "创建下载暂存父目录失败: " + dest_path.parent_path().string());
    }
  }

  const std::filesystem::path part_path(local_dest_path + ".part");
  std::filesystem::remove(part_path, ec);
  ScopedFile file(std::fopen(part_path.string().c_str(), "wb"));
  if (file.Get() == nullptr) {
    return Result<HttpResponse>::Err("IO_ERROR", "无法创建下载暂存文件: " + part_path.string());
  }

  CurlEasyGuard curl;
  if (curl.Get() == nullptr) {
    (void)file.Close();
    std::filesystem::remove(part_path, ec);
    return Result<HttpResponse>::Err("NETWORK_ERROR", "初始化 libcurl 句柄失败", true);
  }

  HttpResponse response;
  CurlSlistGuard slist;
  ConfigureCommonCurlOptions(curl.Get(), options_, url, headers, slist,
                             options_.transfer_timeout_sec, response.headers);

  FileWriteContext write_ctx{file.Get(), false};
  curl_easy_setopt(curl.Get(), CURLOPT_WRITEFUNCTION, &WriteFileCallback);
  curl_easy_setopt(curl.Get(), CURLOPT_WRITEDATA, &write_ctx);

  const CURLcode rc = curl_easy_perform(curl.Get());
  const bool closed = file.Close();
  if (write_ctx.write_failed || !closed) {
    std::filesystem::remove(part_path, ec);
    return Result<HttpResponse>::Err("IO_ERROR", "写入下载暂存文件失败: " + local_dest_path);
  }
  if (rc != CURLE_OK) {
    std::filesystem::remove(part_path, ec);
    return MapCurlError(rc);
  }

  long http_code = 0;
  curl_easy_getinfo(curl.Get(), CURLINFO_RESPONSE_CODE, &http_code);
  response.status_code = static_cast<int>(http_code);

  if (response.status_code < 200 || response.status_code >= 300) {
    // 非 2xx 时尽量读取有限错误提示文本并清理半截暂存文件。
    std::FILE* err_fp = std::fopen(part_path.string().c_str(), "rb");
    if (err_fp != nullptr) {
      char buf[4096];
      const std::size_t n = std::fread(buf, 1, sizeof(buf), err_fp);
      response.body.assign(buf, n);
      std::fclose(err_fp);
    }
    std::filesystem::remove(part_path, ec);
    return Result<HttpResponse>::Ok(std::move(response));
  }

  std::filesystem::rename(part_path, dest_path, ec);
  if (ec) {
    std::filesystem::remove(part_path, ec);
    return Result<HttpResponse>::Err("IO_ERROR", "提交下载暂存文件失败: " + local_dest_path);
  }
  return Result<HttpResponse>::Ok(std::move(response));
}

#else

Result<HttpResponse> CurlHttpTransport::Request(const std::string&,
                                                const std::string&,
                                                const std::map<std::string, std::string>&,
                                                const std::string&) {
  return Result<HttpResponse>::Err("TRANSPORT_UNAVAILABLE", "当前宿主机测试构建未启用 libcurl");
}

Result<HttpResponse> CurlHttpTransport::UploadFile(const std::string&,
                                                   const std::map<std::string, std::string>&,
                                                   const std::string&) {
  return Result<HttpResponse>::Err("TRANSPORT_UNAVAILABLE", "当前宿主机测试构建未启用 libcurl");
}

Result<HttpResponse> CurlHttpTransport::DownloadFile(const std::string&,
                                                     const std::map<std::string, std::string>&,
                                                     const std::string&) {
  return Result<HttpResponse>::Err("TRANSPORT_UNAVAILABLE", "当前宿主机测试构建未启用 libcurl");
}

#endif

}  // namespace savedata_sync::sw
