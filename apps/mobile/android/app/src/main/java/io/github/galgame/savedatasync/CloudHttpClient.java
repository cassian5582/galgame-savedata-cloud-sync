package io.github.galgame.savedatasync;

import static io.github.galgame.savedatasync.TransferJson.bytes;
import static io.github.galgame.savedatasync.TransferJson.list;
import static io.github.galgame.savedatasync.TransferJson.map;
import static io.github.galgame.savedatasync.TransferJson.object;
import static io.github.galgame.savedatasync.TransferJson.parse;

import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.UnsupportedEncodingException;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.security.MessageDigest;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * 自托管云同步服务端的 HTTP REST 客户端。
 *
 * <p>附加 Bearer 鉴权与平台请求头，校验响应协议版本及 SHA-256 摘要，并将大文件直接从流写入磁盘。
 */
final class CloudHttpClient {

  static final int PROTOCOL_VERSION = 1;
  static final int CONNECT_TIMEOUT_MS = 15_000;
  static final int JSON_READ_TIMEOUT_MS = 30_000;
  static final int CONVERSION_READ_TIMEOUT_MS = 180_000;
  static final int FILE_READ_TIMEOUT_MS = 60_000;
  static final int MAX_POSTER_BYTES = 4 * 1024 * 1024;
  static final long MAX_FILE_BYTES = 268_435_456L;
  static final int BUFFER_SIZE = 65_536;

  private static final char[] HEX = "0123456789abcdef".toCharArray();

  /** 进度字节数回调。 */
  interface BytesProgress {
    void onProgress(long bytes) throws Exception;
  }

  /** 下载的单文件检验结果。 */
  static final class DownloadedFile {

    final long sizeBytes;
    final String sha256;
    final Long modifiedAt;

    DownloadedFile(long sizeBytes, String sha256, Long modifiedAt) {
      this.sizeBytes = sizeBytes;
      this.sha256 = sha256;
      this.modifiedAt = modifiedAt;
    }
  }

  /** 读取云服务器健康状态与协议版本，此接口不需要鉴权。 */
  Map<String, Object> health(String baseUrl, ArchiveControl control) throws Exception {
    Object value = sendJson(
      "GET",
      baseUrl,
      "/api/v1/health",
      null,
      null,
      JSON_READ_TIMEOUT_MS,
      control
    );
    return map(value);
  }

  /** 获取服务端可用存档转换工具目录。 */
  Map<String, Object> listConverters(String baseUrl, String token, ArchiveControl control)
    throws Exception {
    Object value = sendJson(
      "GET",
      baseUrl,
      "/api/v1/converters",
      token,
      null,
      JSON_READ_TIMEOUT_MS,
      control
    );
    return map(value);
  }

  /** 触发服务端更新存档转换工具仓库并返回最新目录。 */
  Map<String, Object> updateConverters(String baseUrl, String token, ArchiveControl control)
    throws Exception {
    Object value = sendJson(
      "POST",
      baseUrl,
      "/api/v1/converters/update",
      token,
      object(),
      CONVERSION_READ_TIMEOUT_MS,
      control
    );
    return map(value);
  }

  /** 列出云端游戏摘要。 */
  List<Object> listGames(String baseUrl, String token, ArchiveControl control) throws Exception {
    Object value = sendJson(
      "GET",
      baseUrl,
      "/api/v1/games",
      token,
      null,
      JSON_READ_TIMEOUT_MS,
      control
    );
    return list(value);
  }

  /** 在云端创建新游戏。 */
  Map<String, Object> createGame(String baseUrl, String token, String name, ArchiveControl control)
    throws Exception {
    Object value = sendJson(
      "POST",
      baseUrl,
      "/api/v1/games",
      token,
      object("name", name),
      JSON_READ_TIMEOUT_MS,
      control
    );
    return map(value);
  }

  /** 重命名云端游戏。 */
  Map<String, Object> renameGame(
    String baseUrl,
    String token,
    String gameId,
    String name,
    ArchiveControl control
  ) throws Exception {
    Object value = sendJson(
      "PATCH",
      baseUrl,
      "/api/v1/games/" + encodeSegment(gameId),
      token,
      object("name", name),
      JSON_READ_TIMEOUT_MS,
      control
    );
    return map(value);
  }

  /** 为云端游戏启用或关闭存档转换工具。 */
  Map<String, Object> updateGameConverter(
    String baseUrl,
    String token,
    String gameId,
    String converterId,
    ArchiveControl control
  ) throws Exception {
    Object value = sendJson(
      "PATCH",
      baseUrl,
      "/api/v1/games/" + encodeSegment(gameId),
      token,
      object("converterId", converterId),
      JSON_READ_TIMEOUT_MS,
      control
    );
    return map(value);
  }

  /** 删除云端游戏及其历史备份和封面。 */
  void deleteGame(String baseUrl, String token, String gameId, ArchiveControl control)
    throws Exception {
    sendJson(
      "DELETE",
      baseUrl,
      "/api/v1/games/" + encodeSegment(gameId),
      token,
      null,
      JSON_READ_TIMEOUT_MS,
      control
    );
  }

  /** 上传或替换云端游戏封面，返回服务端保存的封面哈希。 */
  Map<String, Object> putPoster(
    String baseUrl,
    String token,
    String gameId,
    byte[] data,
    String contentType,
    ArchiveControl control
  ) throws Exception {
    Object value = sendBinaryForJson(
      "PUT",
      baseUrl,
      "/api/v1/games/" + encodeSegment(gameId) + "/poster",
      token,
      data,
      contentType,
      JSON_READ_TIMEOUT_MS,
      control
    );
    return map(value);
  }

  /** 下载云端游戏封面原始字节。 */
  byte[] getPoster(String baseUrl, String token, String gameId, ArchiveControl control)
    throws Exception {
    String url = buildUrl(baseUrl, "/api/v1/games/" + encodeSegment(gameId) + "/poster", null);
    HttpURLConnection connection = openConnection(
      url,
      "GET",
      token,
      null,
      JSON_READ_TIMEOUT_MS,
      control
    );
    Closeable tracker = control == null ? null : control.track(connection::disconnect);
    try {
      int status = connection.getResponseCode();
      checkHeaders(connection);
      if (status < 200 || status >= 300) {
        byte[] errorBody = readAllBytes(errorOrInputStream(connection), 8_388_608, control);
        throw mapHttpError(status, errorBody);
      }
      long contentLength = connection.getContentLengthLong();
      if (contentLength > MAX_POSTER_BYTES) {
        throw new ArchiveFailure("resource-limit", "The cloud poster is too large.");
      }
      try (InputStream input = connection.getInputStream()) {
        return readAllBytes(input, MAX_POSTER_BYTES, control);
      }
    } catch (IOException failure) {
      throw mapIoFailure(failure, control);
    } finally {
      if (tracker != null) {
        control.untrack(tracker);
      }
      connection.disconnect();
    }
  }

  /** 读取云端游戏当前快照与版本号。 */
  Map<String, Object> getSnapshot(
    String baseUrl,
    String token,
    String gameId,
    ArchiveControl control
  ) throws Exception {
    Object value = sendJson(
      "GET",
      baseUrl,
      "/api/v1/games/" + encodeSegment(gameId) + "/snapshot",
      token,
      null,
      JSON_READ_TIMEOUT_MS,
      control
    );
    return map(value);
  }

  /** 发起上传事务。 */
  Map<String, Object> createTransaction(
    String baseUrl,
    String token,
    String gameId,
    Map<String, Object> requestBody,
    ArchiveControl control
  ) throws Exception {
    Object value = sendJson(
      "POST",
      baseUrl,
      "/api/v1/games/" + encodeSegment(gameId) + "/transactions",
      token,
      requestBody,
      JSON_READ_TIMEOUT_MS,
      control
    );
    return map(value);
  }

  /** 流式上传事务中的单个差异文件。 */
  Map<String, Object> uploadTransactionFile(
    String baseUrl,
    String token,
    String gameId,
    String txId,
    int fileIndex,
    InputStream source,
    long expectedSizeBytes,
    ArchiveControl control,
    BytesProgress progress
  ) throws Exception {
    String path =
      "/api/v1/games/" +
      encodeSegment(gameId) +
      "/transactions/" +
      encodeSegment(txId) +
      "/files/" +
      fileIndex;
    String url = buildUrl(baseUrl, path, null);
    HttpURLConnection connection = openConnection(
      url,
      "PUT",
      token,
      "application/octet-stream",
      FILE_READ_TIMEOUT_MS,
      control
    );
    Closeable tracker = control == null ? null : control.track(connection::disconnect);
    try {
      connection.setDoOutput(true);
      connection.setFixedLengthStreamingMode(expectedSizeBytes);
      byte[] buffer = new byte[BUFFER_SIZE];
      long totalWritten = 0;
      try (OutputStream output = connection.getOutputStream()) {
        int count;
        while ((count = source.read(buffer)) != -1) {
          if (control != null) {
            control.check();
          }
          if (count == 0) {
            continue;
          }
          totalWritten += count;
          if (totalWritten > expectedSizeBytes) {
            throw new ArchiveFailure("source-changed", "The local save file grew during upload.");
          }
          output.write(buffer, 0, count);
          if (progress != null) {
            progress.onProgress(totalWritten);
          }
        }
        output.flush();
      }
      if (totalWritten != expectedSizeBytes) {
        throw new ArchiveFailure("source-changed", "The local save file shrank during upload.");
      }
      int status = connection.getResponseCode();
      checkHeaders(connection);
      byte[] responseBytes = readAllBytes(responseStream(connection, status), 8_388_608, control);
      return map(unwrapJsonEnvelope(status, responseBytes));
    } catch (IOException failure) {
      throw mapIoFailure(failure, control);
    } finally {
      if (tracker != null) {
        control.untrack(tracker);
      }
      connection.disconnect();
    }
  }

  /** 提交上传事务。 */
  Map<String, Object> commitTransaction(
    String baseUrl,
    String token,
    String gameId,
    String txId,
    ArchiveControl control
  ) throws Exception {
    Object value = sendJson(
      "POST",
      baseUrl,
      "/api/v1/games/" + encodeSegment(gameId) + "/transactions/" + encodeSegment(txId) + "/commit",
      token,
      object(),
      CONVERSION_READ_TIMEOUT_MS,
      control
    );
    return map(value);
  }

  /** 取消未提交的上传事务。 */
  void cancelTransaction(
    String baseUrl,
    String token,
    String gameId,
    String txId,
    ArchiveControl control
  ) throws Exception {
    sendJson(
      "DELETE",
      baseUrl,
      "/api/v1/games/" + encodeSegment(gameId) + "/transactions/" + encodeSegment(txId),
      token,
      null,
      JSON_READ_TIMEOUT_MS,
      control
    );
  }

  /** 流式下载当前云端存档文件到本地临时路径，并校验长度与 SHA-256。 */
  DownloadedFile downloadCurrentFile(
    String baseUrl,
    String token,
    String gameId,
    List<String> relativePath,
    long revision,
    Path destPath,
    ArchiveControl control,
    BytesProgress progress
  ) throws Exception {
    String url = buildUrl(
      baseUrl,
      "/api/v1/games/" + encodeSegment(gameId) + "/files",
      Map.of("path", encodeRelativePath(relativePath), "revision", String.valueOf(revision))
    );
    return downloadToFile(url, token, destPath, control, progress);
  }

  /** 流式下载指定云端备份中的文件到本地临时路径，并校验长度与 SHA-256。 */
  DownloadedFile downloadBackupFile(
    String baseUrl,
    String token,
    String gameId,
    String backupId,
    List<String> relativePath,
    Path destPath,
    ArchiveControl control,
    BytesProgress progress
  ) throws Exception {
    String url = buildUrl(
      baseUrl,
      "/api/v1/games/" + encodeSegment(gameId) + "/backups/" + encodeSegment(backupId) + "/files",
      Map.of("path", encodeRelativePath(relativePath))
    );
    return downloadToFile(url, token, destPath, control, progress);
  }

  /** 列出云端游戏的备份列表。 */
  Map<String, Object> listBackups(
    String baseUrl,
    String token,
    String gameId,
    ArchiveControl control
  ) throws Exception {
    Object value = sendJson(
      "GET",
      baseUrl,
      "/api/v1/games/" + encodeSegment(gameId) + "/backups",
      token,
      null,
      JSON_READ_TIMEOUT_MS,
      control
    );
    return map(value);
  }

  /** 读取单轮云端备份清单。 */
  Map<String, Object> getBackupManifest(
    String baseUrl,
    String token,
    String gameId,
    String backupId,
    ArchiveControl control
  ) throws Exception {
    Object value = sendJson(
      "GET",
      baseUrl,
      "/api/v1/games/" + encodeSegment(gameId) + "/backups/" + encodeSegment(backupId),
      token,
      null,
      JSON_READ_TIMEOUT_MS,
      control
    );
    return map(value);
  }

  /** 删除云端指定历史备份轮次。 */
  void deleteBackup(
    String baseUrl,
    String token,
    String gameId,
    String backupId,
    ArchiveControl control
  ) throws Exception {
    sendJson(
      "DELETE",
      baseUrl,
      "/api/v1/games/" + encodeSegment(gameId) + "/backups/" + encodeSegment(backupId),
      token,
      null,
      JSON_READ_TIMEOUT_MS,
      control
    );
  }

  /** 在云端将当前存档直接回滚到指定历史备份。 */
  Map<String, Object> restoreBackupOnCloud(
    String baseUrl,
    String token,
    String gameId,
    String backupId,
    long expectedRevision,
    ArchiveControl control
  ) throws Exception {
    Object value = sendJson(
      "POST",
      baseUrl,
      "/api/v1/games/" + encodeSegment(gameId) + "/backups/" + encodeSegment(backupId) + "/restore",
      token,
      object("expectedRevision", expectedRevision),
      CONVERSION_READ_TIMEOUT_MS,
      control
    );
    return map(value);
  }

  /** 计算字节数组的小写十六进制 SHA-256。 */
  static String toHex(byte[] digest) {
    char[] chars = new char[digest.length * 2];
    for (int i = 0; i < digest.length; i++) {
      chars[i * 2] = HEX[(digest[i] >> 4) & 0xf];
      chars[i * 2 + 1] = HEX[digest[i] & 0xf];
    }
    return new String(chars);
  }

  private Object sendJson(
    String method,
    String baseUrl,
    String routePath,
    String token,
    Object body,
    int readTimeoutMs,
    ArchiveControl control
  ) throws Exception {
    byte[] payload = body == null ? null : bytes(body);
    return sendBinaryForJson(
      method,
      baseUrl,
      routePath,
      token,
      payload,
      payload == null ? null : "application/json; charset=utf-8",
      readTimeoutMs,
      control
    );
  }

  private Object sendBinaryForJson(
    String method,
    String baseUrl,
    String routePath,
    String token,
    byte[] payload,
    String contentType,
    int readTimeoutMs,
    ArchiveControl control
  ) throws Exception {
    String url = buildUrl(baseUrl, routePath, null);
    HttpURLConnection connection = openConnection(
      url,
      method,
      token,
      contentType,
      readTimeoutMs,
      control
    );
    Closeable tracker = control == null ? null : control.track(connection::disconnect);
    try {
      if (payload != null) {
        connection.setDoOutput(true);
        connection.setFixedLengthStreamingMode(payload.length);
        try (OutputStream output = connection.getOutputStream()) {
          output.write(payload);
          output.flush();
        }
      }
      int status = connection.getResponseCode();
      checkHeaders(connection);
      byte[] responseBytes = readAllBytes(responseStream(connection, status), 8_388_608, control);
      return unwrapJsonEnvelope(status, responseBytes);
    } catch (IOException failure) {
      throw mapIoFailure(failure, control);
    } finally {
      if (tracker != null) {
        control.untrack(tracker);
      }
      connection.disconnect();
    }
  }

  private DownloadedFile downloadToFile(
    String url,
    String token,
    Path destPath,
    ArchiveControl control,
    BytesProgress progress
  ) throws Exception {
    HttpURLConnection connection = openConnection(
      url,
      "GET",
      token,
      null,
      FILE_READ_TIMEOUT_MS,
      control
    );
    Closeable tracker = control == null ? null : control.track(connection::disconnect);
    Path parent = destPath.getParent();
    if (parent != null) {
      Files.createDirectories(parent);
    }
    Path tempPath = destPath.resolveSibling(
      destPath.getFileName().toString() + "." + UUID.randomUUID() + ".tmp"
    );
    try {
      int status = connection.getResponseCode();
      checkHeaders(connection);
      if (status < 200 || status >= 300) {
        byte[] errorBody = readAllBytes(errorOrInputStream(connection), 8_388_608, control);
        throw mapHttpError(status, errorBody);
      }
      long contentLength = connection.getContentLengthLong();
      if (contentLength > MAX_FILE_BYTES) {
        throw new ArchiveFailure("resource-limit", "The cloud file exceeds size limits.");
      }
      final String expectedSha256 = connection.getHeaderField("x-cloud-sha256");
      String modifiedHeader = connection.getHeaderField("x-cloud-modified-at");
      Long modifiedAt = null;
      if (modifiedHeader != null && !modifiedHeader.isEmpty()) {
        try {
          long parsed = Long.parseLong(modifiedHeader.trim());
          if (Math.abs(parsed) <= CloudStore.MAX_TIMESTAMP) {
            modifiedAt = parsed;
          }
        } catch (NumberFormatException ignored) {
          /* 非法时间戳头由目标系统使用当前时间。 */
        }
      }
      MessageDigest digest = MessageDigest.getInstance("SHA-256");
      byte[] buffer = new byte[BUFFER_SIZE];
      long total = 0;
      try (
        InputStream input = connection.getInputStream();
        OutputStream output = Files.newOutputStream(tempPath, StandardOpenOption.CREATE_NEW)
      ) {
        int count;
        while ((count = input.read(buffer)) != -1) {
          if (control != null) {
            control.check();
          }
          if (count == 0) {
            continue;
          }
          total += count;
          if (total > MAX_FILE_BYTES) {
            throw new ArchiveFailure("resource-limit", "The cloud file exceeds size limits.");
          }
          digest.update(buffer, 0, count);
          output.write(buffer, 0, count);
          if (progress != null) {
            progress.onProgress(total);
          }
        }
        output.flush();
      }
      if (contentLength >= 0 && total != contentLength) {
        throw new ArchiveFailure("checksum-mismatch", "The downloaded cloud file was truncated.");
      }
      String actualSha256 = toHex(digest.digest());
      if (
        expectedSha256 != null &&
        !expectedSha256.isEmpty() &&
        !expectedSha256.equalsIgnoreCase(actualSha256)
      ) {
        throw new ArchiveFailure("checksum-mismatch", "Downloaded cloud file checksum mismatch.");
      }
      Files.move(
        tempPath,
        destPath,
        StandardCopyOption.REPLACE_EXISTING,
        StandardCopyOption.ATOMIC_MOVE
      );
      return new DownloadedFile(total, actualSha256, modifiedAt);
    } catch (IOException failure) {
      throw mapIoFailure(failure, control);
    } finally {
      try {
        Files.deleteIfExists(tempPath);
      } catch (IOException ignored) {
        /* 缓存临时文件清理失败不影响结果返回。 */
      }
      if (tracker != null) {
        control.untrack(tracker);
      }
      connection.disconnect();
    }
  }

  private static HttpURLConnection openConnection(
    String rawUrl,
    String method,
    String token,
    String contentType,
    int readTimeoutMs,
    ArchiveControl control
  ) throws Exception {
    if (control != null) {
      control.check();
    }
    HttpURLConnection connection = (HttpURLConnection) URI.create(rawUrl).toURL().openConnection();
    connection.setRequestMethod(method);
    connection.setInstanceFollowRedirects(false);
    connection.setUseCaches(false);
    connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
    connection.setReadTimeout(readTimeoutMs);
    connection.setRequestProperty("Accept", "application/json");
    connection.setRequestProperty("Accept-Encoding", "identity");
    if (token != null) {
      connection.setRequestProperty("Authorization", "Bearer " + token);
      connection.setRequestProperty("X-Cloud-Platform", "windows");
    }
    if (contentType != null) {
      connection.setRequestProperty("Content-Type", contentType);
    }
    return connection;
  }

  private static void checkHeaders(HttpURLConnection connection) throws ArchiveFailure {
    String versionHeader = connection.getHeaderField("x-cloud-protocol-version");
    if (versionHeader != null && !versionHeader.isEmpty()) {
      try {
        if (Integer.parseInt(versionHeader.trim()) != PROTOCOL_VERSION) {
          throw new ArchiveFailure(
            "protocol-mismatch",
            "Unsupported cloud protocol version: " + versionHeader
          );
        }
      } catch (NumberFormatException invalid) {
        throw new ArchiveFailure(
          "protocol-mismatch",
          "Unsupported cloud protocol version: " + versionHeader,
          false,
          invalid
        );
      }
    }
    String encoding = connection.getHeaderField("content-encoding");
    if (encoding != null && !encoding.isEmpty() && !"identity".equalsIgnoreCase(encoding.trim())) {
      throw new ArchiveFailure(
        "protocol-mismatch",
        "Unsupported cloud content encoding: " + encoding
      );
    }
  }

  private static Object unwrapJsonEnvelope(int status, byte[] responseBytes) throws Exception {
    Object parsed;
    try {
      parsed = parse(responseBytes);
    } catch (Exception invalidJson) {
      if (status >= 400) {
        throw mapHttpError(status, responseBytes);
      }
      throw new ArchiveFailure(
        "protocol-mismatch",
        "The cloud server response is not JSON.",
        false,
        invalidJson
      );
    }
    if (!(parsed instanceof Map)) {
      throw mapHttpError(status, responseBytes);
    }
    Map<String, Object> envelope = map(parsed);
    Object envelopeStatus = envelope.get("status");
    if ("error".equals(envelopeStatus) && envelope.get("error") instanceof Map) {
      Map<String, Object> err = map(envelope.get("error"));
      String code =
        err.get("code") instanceof String ? (String) err.get("code") : "network-failure";
      String message =
        err.get("message") instanceof String
          ? (String) err.get("message")
          : "Cloud server returned an error.";
      throw new ArchiveFailure(code, message);
    }
    if (!"success".equals(envelopeStatus) || !envelope.containsKey("value")) {
      throw mapHttpError(status, responseBytes);
    }
    if (status < 200 || status >= 300) {
      throw new ArchiveFailure("protocol-mismatch", "Unexpected HTTP status " + status + ".");
    }
    return envelope.get("value");
  }

  private static ArchiveFailure mapHttpError(int status, byte[] responseBytes) {
    if (responseBytes != null && responseBytes.length > 0 && responseBytes.length <= 8_388_608) {
      try {
        Object parsed = parse(responseBytes);
        if (parsed instanceof Map) {
          Map<String, Object> envelope = map(parsed);
          if ("error".equals(envelope.get("status")) && envelope.get("error") instanceof Map) {
            Map<String, Object> err = map(envelope.get("error"));
            String code =
              err.get("code") instanceof String ? (String) err.get("code") : "network-failure";
            String message =
              err.get("message") instanceof String
                ? (String) err.get("message")
                : "Cloud server returned HTTP " + status + ".";
            return new ArchiveFailure(code, message);
          }
        }
      } catch (Exception ignored) {
        /* 非 JSON 错误体按 HTTP 状态码映射。 */
      }
    }
    switch (status) {
      case 401:
        return new ArchiveFailure("unauthorized", "The cloud API token is invalid.");
      case 404:
        return new ArchiveFailure("not-found", "The requested cloud resource does not exist.");
      case 409:
        return new ArchiveFailure(
          "revision-conflict",
          "The cloud game changed. Refresh and retry."
        );
      case 413:
        return new ArchiveFailure("resource-limit", "The cloud payload exceeds server limits.");
      case 422:
        return new ArchiveFailure("checksum-mismatch", "Cloud file validation failed.");
      case 429:
        return new ArchiveFailure("busy", "Too many requests to the cloud server.");
      default:
        return new ArchiveFailure("network-failure", "Cloud server returned HTTP " + status + ".");
    }
  }

  private static ArchiveFailure mapIoFailure(IOException failure, ArchiveControl control) {
    if (failure instanceof ArchiveFailure) {
      return (ArchiveFailure) failure;
    }
    if (control != null) {
      try {
        control.check();
      } catch (ArchiveFailure cancelled) {
        return cancelled;
      }
    }
    if (failure instanceof SocketTimeoutException) {
      return new ArchiveFailure("timeout", "The cloud server request timed out.", false, failure);
    }
    return new ArchiveFailure(
      "network-failure",
      "Could not reach the cloud server.",
      false,
      failure
    );
  }

  private static InputStream responseStream(HttpURLConnection connection, int status)
    throws IOException {
    return status >= 400 ? errorOrInputStream(connection) : connection.getInputStream();
  }

  private static InputStream errorOrInputStream(HttpURLConnection connection) throws IOException {
    InputStream error = connection.getErrorStream();
    if (error != null) {
      return error;
    }
    return connection.getInputStream();
  }

  private static byte[] readAllBytes(InputStream input, int maxBytes, ArchiveControl control)
    throws Exception {
    if (input == null) {
      return new byte[0];
    }
    try (InputStream stream = input) {
      ByteArrayOutputStream output = new ByteArrayOutputStream();
      byte[] buffer = new byte[BUFFER_SIZE];
      int count;
      while ((count = stream.read(buffer)) != -1) {
        if (control != null) {
          control.check();
        }
        if (output.size() + count > maxBytes) {
          throw new ArchiveFailure("resource-limit", "The cloud response body is too large.");
        }
        output.write(buffer, 0, count);
      }
      return output.toByteArray();
    }
  }

  private static String buildUrl(String baseUrl, String routePath, Map<String, String> query)
    throws IOException {
    StringBuilder builder = new StringBuilder(baseUrl);
    if (baseUrl.endsWith("/") && routePath.startsWith("/")) {
      builder.deleteCharAt(builder.length() - 1);
    }
    builder.append(routePath);
    if (query != null && !query.isEmpty()) {
      boolean isFirst = true;
      for (Map.Entry<String, String> entry : query.entrySet()) {
        builder.append(isFirst ? '?' : '&');
        isFirst = false;
        builder.append(encodeSegment(entry.getKey()));
        builder.append('=');
        builder.append(encodeSegment(entry.getValue()));
      }
    }
    return builder.toString();
  }

  private static String encodeRelativePath(List<String> relativePath) {
    return String.join("/", relativePath);
  }

  private static String encodeSegment(String segment) {
    try {
      return URLEncoder.encode(segment, StandardCharsets.UTF_8.name()).replace("+", "%20");
    } catch (UnsupportedEncodingException error) {
      throw new IllegalStateException("UTF-8 encoding is unavailable", error);
    }
  }
}
