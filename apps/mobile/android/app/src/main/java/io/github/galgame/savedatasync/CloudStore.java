package io.github.galgame.savedatasync;

import static io.github.galgame.savedatasync.TransferJson.bytes;
import static io.github.galgame.savedatasync.TransferJson.list;
import static io.github.galgame.savedatasync.TransferJson.map;
import static io.github.galgame.savedatasync.TransferJson.object;
import static io.github.galgame.savedatasync.TransferJson.parse;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 云服务器配置、游戏云端关联与访问令牌的持久化存储。
 *
 * <p>服务器清单存在 {@link #SERVERS_FILE}，访问令牌单独存在 {@link #SECRETS_FILE}；对外快照仅返回 {@code
 * hasToken} 布尔标志，不暴露令牌原文。
 */
final class CloudStore {

  static final String SERVERS_FILE = "cloud-servers.json";
  static final String SECRETS_FILE = "cloud-secrets.json";
  static final int SERVERS_VERSION = 1;
  static final int SECRETS_VERSION = 1;
  static final int SERVERS_MAX_BYTES = 1024 * 1024;
  static final int SECRETS_MAX_BYTES = 256 * 1024;
  static final int MAX_SERVERS = 32;
  static final int MAX_NAME_LENGTH = 128;
  static final int MAX_URL_LENGTH = 512;
  static final int MAX_TOKEN_LENGTH = 512;
  static final long MAX_TIMESTAMP = 8_640_000_000_000_000L;
  static final long MAX_SAFE_INTEGER = 9_007_199_254_740_991L;

  static final DataMigration.Chain SERVERS_MIGRATIONS = new DataMigration.Chain(
    SERVERS_VERSION,
    SERVERS_VERSION,
    Map.of()
  );
  static final DataMigration.Chain SECRETS_MIGRATIONS = new DataMigration.Chain(
    SECRETS_VERSION,
    SECRETS_VERSION,
    Map.of()
  );

  private static final Pattern CLOUD_URL_SCHEME = Pattern.compile(
    "^(https?)://(.*)$",
    Pattern.CASE_INSENSITIVE
  );
  private static final Pattern IPV4_PATTERN = Pattern.compile(
    "^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$"
  );
  private static final Pattern VALID_HOSTNAME = Pattern.compile(
    "^[a-z0-9.-]+$",
    Pattern.CASE_INSENSITIVE
  );
  private static final Pattern VALID_IPV6_INNER = Pattern.compile(
    "^[a-f0-9:]+(?:\\.\\d{1,3}){0,3}$",
    Pattern.CASE_INSENSITIVE
  );
  private static final Pattern MAPPED_IPV4_HEX = Pattern.compile(
    "^([0-9a-f]{1,4}):([0-9a-f]{1,4})$"
  );
  private static final Pattern POSITIVE_PORT = Pattern.compile("^[1-9]\\d{0,4}$");

  private interface Validator {
    Map<String, Object> validate(Object raw) throws Exception;
  }

  /** 仅在原生层内部传递的云服务器凭据。 */
  static final class Credentials {

    final String id;
    final String name;
    final String baseUrl;
    final String token;

    Credentials(String id, String name, String baseUrl, String token) {
      this.id = id;
      this.name = name;
      this.baseUrl = baseUrl;
      this.token = token;
    }
  }

  private static final class ParsedUrl {

    final String protocol;
    final String hostname;
    final String port;
    final String pathname;

    ParsedUrl(String protocol, String hostname, String port, String pathname) {
      this.protocol = protocol;
      this.hostname = hostname;
      this.port = port;
      this.pathname = pathname;
    }
  }

  private final Path dataDirectory;
  private Map<String, Object> serversConfig;
  private Map<String, Object> secretsConfig;

  CloudStore(Path dataDirectory) {
    this.dataDirectory = dataDirectory;
  }

  /**
   * 规范化云服务器基础地址，仅允许 http 与 https 并去掉末尾斜杠。
   *
   * @throws ArchiveFailure 地址格式不合法或超出长度上限时抛出 invalid-request。
   */
  static String normalizeBaseUrl(String rawUrl) throws ArchiveFailure {
    ParsedUrl parsed = parseCloudUrl(rawUrl);
    if (parsed == null) {
      throw new ArchiveFailure("invalid-request", "Enter a valid http:// or https:// server URL.");
    }
    String normalized = parsed.protocol + "//" + parsed.hostname + parsed.port + parsed.pathname;
    if (normalized.length() > MAX_URL_LENGTH) {
      throw new ArchiveFailure("invalid-request", "The server URL exceeds the length limit.");
    }
    return normalized;
  }

  /** 判断云服务器地址是否以明文 HTTP 暴露在非本机、非内网网络中。 */
  static boolean isInsecureHttpUrl(String normalizedUrl) {
    ParsedUrl parsed = parseCloudUrl(normalizedUrl);
    if (parsed == null) {
      return false;
    }
    if ("https:".equals(parsed.protocol)) {
      return false;
    }
    return !isLocalOrPrivateHost(parsed.hostname);
  }

  /** 校验云服务器列表与游戏关联配置。 */
  static Map<String, Object> validateServersConfig(Object raw) throws Exception {
    Map<String, Object> root = map(raw);
    if (root.size() != 3 || !root.containsKey("schemaVersion")) {
      throw TransferJson.fail("invalid-request");
    }
    if (
      !Long.valueOf(SERVERS_VERSION).equals(asSafeLong(root.get("schemaVersion"))) ||
      !root.containsKey("servers") ||
      !root.containsKey("bindings")
    ) {
      throw TransferJson.fail("invalid-request");
    }
    List<Object> servers = list(root.get("servers"));
    List<Object> bindings = list(root.get("bindings"));
    if (servers.size() > MAX_SERVERS) {
      throw TransferJson.fail("invalid-request");
    }
    Set<String> serverIds = new HashSet<>();
    for (Object item : servers) {
      Map<String, Object> server = TransferSchema.shape(
        item,
        "id",
        "name",
        "baseUrl",
        "serverId",
        "createdAt"
      );
      final String id = requireOpaqueId(server.get("id"));
      requireName(server.get("name"));
      requireNormalizedUrl(server.get("baseUrl"));
      if (server.get("serverId") != null) {
        requireOpaqueId(server.get("serverId"));
      }
      requireTimestamp(server.get("createdAt"));
      if (!serverIds.add(id)) {
        throw TransferJson.fail("invalid-request");
      }
    }
    Set<String> bindingKeys = new HashSet<>();
    for (Object item : bindings) {
      Map<String, Object> binding = TransferSchema.shape(
        item,
        "localGameId",
        "serverConfigId",
        "cloudGameId",
        "lastSyncedRevision",
        "lastSyncedAt"
      );
      final String localGameId = requireOpaqueId(binding.get("localGameId"));
      final String serverConfigId = requireOpaqueId(binding.get("serverConfigId"));
      requireOpaqueId(binding.get("cloudGameId"));
      if (binding.get("lastSyncedRevision") != null) {
        requireRevision(binding.get("lastSyncedRevision"));
      }
      if (binding.get("lastSyncedAt") != null) {
        requireTimestamp(binding.get("lastSyncedAt"));
      }
      if (
        !serverIds.contains(serverConfigId) || !bindingKeys.add(localGameId + ":" + serverConfigId)
      ) {
        throw TransferJson.fail("invalid-request");
      }
    }
    return root;
  }

  /** 校验云服务器访问令牌配置。 */
  static Map<String, Object> validateSecretsConfig(Object raw) throws Exception {
    Map<String, Object> root = map(raw);
    if (
      root.size() != 2 ||
      !Long.valueOf(SECRETS_VERSION).equals(asSafeLong(root.get("schemaVersion"))) ||
      !root.containsKey("tokens")
    ) {
      throw TransferJson.fail("invalid-request");
    }
    Map<String, Object> tokens = map(root.get("tokens"));
    if (tokens.size() > MAX_SERVERS) {
      throw TransferJson.fail("invalid-request");
    }
    for (Map.Entry<String, Object> entry : tokens.entrySet()) {
      requireOpaqueId(entry.getKey());
      if (!(entry.getValue() instanceof String)) {
        throw TransferJson.fail("invalid-request");
      }
      String token = (String) entry.getValue();
      if (token.isEmpty() || token.length() > MAX_TOKEN_LENGTH || !token.equals(token.trim())) {
        throw TransferJson.fail("invalid-request");
      }
    }
    return root;
  }

  synchronized Map<String, Object> read() throws Exception {
    ensureLoaded();
    return snapshot();
  }

  synchronized Map<String, Object> addServer(
    String name,
    String rawBaseUrl,
    String rawToken,
    String serverId
  ) throws Exception {
    ensureLoaded();
    String cleanName = assertName(name);
    String baseUrl = normalizeBaseUrl(rawBaseUrl);
    final String cleanToken = assertToken(rawToken);
    if (serverId != null) {
      requireOpaqueId(serverId);
    }
    List<Object> servers = list(serversConfig.get("servers"));
    if (servers.size() >= MAX_SERVERS) {
      throw new ArchiveFailure("resource-limit", "Too many cloud servers saved.");
    }
    String id = UUID.randomUUID().toString();
    long createdAt = System.currentTimeMillis();
    Map<String, Object> server = object(
      "id",
      id,
      "name",
      cleanName,
      "baseUrl",
      baseUrl,
      "serverId",
      serverId,
      "createdAt",
      createdAt
    );
    servers.add(server);
    map(secretsConfig.get("tokens")).put(id, cleanToken);
    persistAll();
    return toServerView(server);
  }

  synchronized Map<String, Object> updateServer(
    String serverConfigId,
    String name,
    String rawBaseUrl,
    String token,
    boolean hasTokenUpdate,
    String serverId,
    boolean hasServerIdUpdate
  ) throws Exception {
    ensureLoaded();
    requireOpaqueId(serverConfigId);
    Map<String, Object> existing = findServer(serverConfigId);
    if (existing == null) {
      throw new ArchiveFailure("not-found", "The cloud server configuration does not exist.");
    }
    if (name != null) {
      existing.put("name", assertName(name));
    }
    if (rawBaseUrl != null) {
      existing.put("baseUrl", normalizeBaseUrl(rawBaseUrl));
    }
    if (hasServerIdUpdate) {
      if (serverId != null) {
        requireOpaqueId(serverId);
      }
      existing.put("serverId", serverId);
    }
    if (hasTokenUpdate) {
      Map<String, Object> tokens = map(secretsConfig.get("tokens"));
      if (token == null) {
        tokens.remove(serverConfigId);
      } else {
        tokens.put(serverConfigId, assertToken(token));
      }
    }
    persistAll();
    return toServerView(existing);
  }

  synchronized Map<String, Object> removeServer(String serverConfigId) throws Exception {
    ensureLoaded();
    requireOpaqueId(serverConfigId);
    List<Object> servers = list(serversConfig.get("servers"));
    boolean hasRemoved = servers.removeIf(item -> serverConfigId.equals(rawMapId(item)));
    if (!hasRemoved) {
      throw new ArchiveFailure("not-found", "The cloud server configuration does not exist.");
    }
    List<Object> bindings = list(serversConfig.get("bindings"));
    bindings.removeIf(item -> serverConfigId.equals(rawMapField(item, "serverConfigId")));
    map(secretsConfig.get("tokens")).remove(serverConfigId);
    persistAll();
    return snapshot();
  }

  synchronized void updateServerIdentity(String serverConfigId, String serverId) throws Exception {
    ensureLoaded();
    requireOpaqueId(serverConfigId);
    requireOpaqueId(serverId);
    Map<String, Object> server = findServer(serverConfigId);
    if (server == null || serverId.equals(server.get("serverId"))) {
      return;
    }
    server.put("serverId", serverId);
    persistServers();
  }

  synchronized Map<String, Object> bindGame(
    String localGameId,
    String serverConfigId,
    String cloudGameId
  ) throws Exception {
    ensureLoaded();
    requireOpaqueId(localGameId);
    requireOpaqueId(serverConfigId);
    requireOpaqueId(cloudGameId);
    if (findServer(serverConfigId) == null) {
      throw new ArchiveFailure("not-found", "The cloud server configuration does not exist.");
    }
    List<Object> bindings = list(serversConfig.get("bindings"));
    bindings.removeIf(
      item ->
        localGameId.equals(rawMapField(item, "localGameId")) &&
        serverConfigId.equals(rawMapField(item, "serverConfigId"))
    );
    bindings.add(
      object(
        "localGameId",
        localGameId,
        "serverConfigId",
        serverConfigId,
        "cloudGameId",
        cloudGameId,
        "lastSyncedRevision",
        null,
        "lastSyncedAt",
        null
      )
    );
    persistServers();
    return snapshot();
  }

  synchronized Map<String, Object> unbindGame(String localGameId, String serverConfigId)
    throws Exception {
    ensureLoaded();
    requireOpaqueId(localGameId);
    requireOpaqueId(serverConfigId);
    list(serversConfig.get("bindings")).removeIf(
      item ->
        localGameId.equals(rawMapField(item, "localGameId")) &&
        serverConfigId.equals(rawMapField(item, "serverConfigId"))
    );
    persistServers();
    return snapshot();
  }

  synchronized Map<String, Object> getBinding(String localGameId, String serverConfigId)
    throws Exception {
    ensureLoaded();
    for (Object item : list(serversConfig.get("bindings"))) {
      Map<String, Object> binding = map(item);
      if (
        localGameId.equals(binding.get("localGameId")) &&
        serverConfigId.equals(binding.get("serverConfigId"))
      ) {
        return new LinkedHashMap<>(binding);
      }
    }
    return null;
  }

  synchronized void recordSyncSuccess(
    String localGameId,
    String serverConfigId,
    String cloudGameId,
    long revision,
    long syncedAt
  ) throws Exception {
    ensureLoaded();
    List<Object> bindings = list(serversConfig.get("bindings"));
    for (Object item : bindings) {
      Map<String, Object> binding = map(item);
      if (
        localGameId.equals(binding.get("localGameId")) &&
        serverConfigId.equals(binding.get("serverConfigId"))
      ) {
        binding.put("cloudGameId", cloudGameId);
        binding.put("lastSyncedRevision", revision);
        binding.put("lastSyncedAt", syncedAt);
        persistServers();
        return;
      }
    }
  }

  synchronized Map<String, Object> pruneRemovedGames(Set<String> validGameIds) throws Exception {
    ensureLoaded();
    List<Object> bindings = list(serversConfig.get("bindings"));
    boolean hasChanged = bindings.removeIf(
      item -> !validGameIds.contains(rawMapField(item, "localGameId"))
    );
    if (hasChanged) {
      persistServers();
    }
    return snapshot();
  }

  synchronized Credentials getCredentials(String serverConfigId) throws Exception {
    ensureLoaded();
    requireOpaqueId(serverConfigId);
    Map<String, Object> server = findServer(serverConfigId);
    if (server == null) {
      throw new ArchiveFailure("not-found", "The cloud server configuration does not exist.");
    }
    Object token = map(secretsConfig.get("tokens")).get(serverConfigId);
    if (!(token instanceof String) || ((String) token).isEmpty()) {
      throw new ArchiveFailure("unauthorized", "No API token is configured for this cloud server.");
    }
    return new Credentials(
      (String) server.get("id"),
      (String) server.get("name"),
      (String) server.get("baseUrl"),
      (String) token
    );
  }

  private void ensureLoaded() throws Exception {
    if (serversConfig == null) {
      Path serversPath = dataDirectory.resolve(SERVERS_FILE);
      Map<String, Object> loadedServers = readValidatedFile(
        serversPath,
        SERVERS_MAX_BYTES,
        CloudStore::validateServersConfig
      );
      if (loadedServers == null) {
        serversConfig = object(
          "schemaVersion",
          SERVERS_VERSION,
          "servers",
          new ArrayList<>(),
          "bindings",
          new ArrayList<>()
        );
      } else {
        serversConfig = loadedServers;
      }
    }
    if (secretsConfig == null) {
      Path secretsPath = dataDirectory.resolve(SECRETS_FILE);
      Map<String, Object> loadedSecrets = readValidatedFile(
        secretsPath,
        SECRETS_MAX_BYTES,
        CloudStore::validateSecretsConfig
      );
      if (loadedSecrets == null) {
        secretsConfig = object("schemaVersion", SECRETS_VERSION, "tokens", new LinkedHashMap<>());
      } else {
        secretsConfig = loadedSecrets;
      }
    }
  }

  private static Map<String, Object> readValidatedFile(
    Path filePath,
    int maxBytes,
    Validator validator
  ) throws Exception {
    if (!Files.exists(filePath, LinkOption.NOFOLLOW_LINKS)) {
      return null;
    }
    if (
      !Files.isRegularFile(filePath, LinkOption.NOFOLLOW_LINKS) || Files.size(filePath) > maxBytes
    ) {
      throw new ArchiveFailure("invalid-request", "The cloud configuration file is invalid.");
    }
    byte[] raw = Files.readAllBytes(filePath);
    return validator.validate(parse(raw));
  }

  private void persistAll() throws Exception {
    persistServers();
    persistSecrets();
  }

  private void persistServers() throws Exception {
    writeAtomic(dataDirectory.resolve(SERVERS_FILE), bytes(serversConfig));
  }

  private void persistSecrets() throws Exception {
    writeAtomic(dataDirectory.resolve(SECRETS_FILE), bytes(secretsConfig));
  }

  private static void writeAtomic(Path target, byte[] content) throws Exception {
    Path parent = target.getParent();
    if (parent != null) {
      Files.createDirectories(parent);
    }
    Path temporary = target.resolveSibling(".tmp-" + UUID.randomUUID() + ".json");
    try {
      Files.write(temporary, content, StandardOpenOption.CREATE_NEW);
      Files.move(
        temporary,
        target,
        StandardCopyOption.REPLACE_EXISTING,
        StandardCopyOption.ATOMIC_MOVE
      );
    } catch (IOException failure) {
      try {
        Files.deleteIfExists(temporary);
      } catch (IOException ignored) {
        /* 清理临时文件失败不影响外层写入异常。 */
      }
      throw new ArchiveFailure("io-failure", "Failed to save cloud configuration.", false, failure);
    }
  }

  private Map<String, Object> snapshot() throws Exception {
    List<Object> views = new ArrayList<>();
    for (Object item : list(serversConfig.get("servers"))) {
      views.add(toServerView(map(item)));
    }
    List<Object> bindings = new ArrayList<>();
    for (Object item : list(serversConfig.get("bindings"))) {
      bindings.add(new LinkedHashMap<>(map(item)));
    }
    return object("servers", views, "bindings", bindings);
  }

  private Map<String, Object> toServerView(Map<String, Object> server) throws Exception {
    String id = (String) server.get("id");
    String baseUrl = (String) server.get("baseUrl");
    Object token = map(secretsConfig.get("tokens")).get(id);
    boolean hasToken = token instanceof String && !((String) token).isEmpty();
    return object(
      "id",
      id,
      "name",
      server.get("name"),
      "baseUrl",
      baseUrl,
      "serverId",
      server.get("serverId"),
      "createdAt",
      server.get("createdAt"),
      "hasToken",
      hasToken,
      "isInsecureHttp",
      isInsecureHttpUrl(baseUrl)
    );
  }

  private Map<String, Object> findServer(String serverConfigId) throws Exception {
    for (Object item : list(serversConfig.get("servers"))) {
      Map<String, Object> server = map(item);
      if (serverConfigId.equals(server.get("id"))) {
        return server;
      }
    }
    return null;
  }

  private static String rawMapId(Object item) {
    return rawMapField(item, "id");
  }

  private static String rawMapField(Object item, String field) {
    if (item instanceof Map) {
      Object value = ((Map<?, ?>) item).get(field);
      return value instanceof String ? (String) value : null;
    }
    return null;
  }

  private static String assertName(String name) throws ArchiveFailure {
    if (name == null || name.trim().isEmpty() || name.length() > MAX_NAME_LENGTH) {
      throw new ArchiveFailure("invalid-request", "Enter a valid cloud server name.");
    }
    for (int i = 0; i < name.length(); i++) {
      char ch = name.charAt(i);
      if (Character.isHighSurrogate(ch)) {
        if (++i == name.length() || !Character.isLowSurrogate(name.charAt(i))) {
          throw new ArchiveFailure("invalid-request", "Enter a valid cloud server name.");
        }
      } else if (Character.isLowSurrogate(ch)) {
        throw new ArchiveFailure("invalid-request", "Enter a valid cloud server name.");
      }
    }
    return name.trim();
  }

  private static String assertToken(String token) throws ArchiveFailure {
    if (token == null || token.trim().isEmpty() || token.trim().length() > MAX_TOKEN_LENGTH) {
      throw new ArchiveFailure("invalid-request", "Enter a valid cloud API token.");
    }
    return token.trim();
  }

  private static String requireOpaqueId(Object value) throws ArchiveFailure {
    if (!(value instanceof String) || !PosterRules.isOpaqueId((String) value)) {
      throw new ArchiveFailure("invalid-request", "The cloud reference identifier is invalid.");
    }
    return (String) value;
  }

  private static String requireName(Object value) throws ArchiveFailure {
    if (!(value instanceof String) || !ArchiveModel.text((String) value)) {
      throw new ArchiveFailure("invalid-request", "The cloud server name is invalid.");
    }
    String text = (String) value;
    if (text.length() > MAX_NAME_LENGTH) {
      throw new ArchiveFailure("invalid-request", "The cloud server name is invalid.");
    }
    return text;
  }

  private static String requireNormalizedUrl(Object value) throws ArchiveFailure {
    if (!(value instanceof String)) {
      throw new ArchiveFailure("invalid-request", "The cloud server URL is invalid.");
    }
    String normalized = normalizeBaseUrl((String) value);
    if (!normalized.equals(value)) {
      throw new ArchiveFailure("invalid-request", "The cloud server URL is not normalized.");
    }
    return normalized;
  }

  private static Long asSafeLong(Object value) {
    if (!(value instanceof Number)) {
      return null;
    }
    Number number = (Number) value;
    long parsed = number.longValue();
    return number.doubleValue() == parsed ? parsed : null;
  }

  private static long requireTimestamp(Object value) throws ArchiveFailure {
    Long parsed = asSafeLong(value);
    if (parsed == null || Math.abs(parsed) > MAX_TIMESTAMP) {
      throw new ArchiveFailure("invalid-request", "The timestamp value is invalid.");
    }
    return parsed;
  }

  private static long requireRevision(Object value) throws ArchiveFailure {
    Long parsed = asSafeLong(value);
    if (parsed == null || parsed < 0 || parsed > MAX_SAFE_INTEGER) {
      throw new ArchiveFailure("invalid-request", "The cloud revision value is invalid.");
    }
    return parsed;
  }

  private static ParsedUrl parseCloudUrl(String raw) {
    if (raw == null) {
      return null;
    }
    String trimmed = raw.trim();
    if (trimmed.isEmpty() || trimmed.length() > MAX_URL_LENGTH) {
      return null;
    }
    for (int i = 0; i < trimmed.length(); i++) {
      char ch = trimmed.charAt(i);
      if (
        ch < 32 || ch == 127 || Character.isWhitespace(ch) || ch == '?' || ch == '#' || ch == '\\'
      ) {
        return null;
      }
    }
    Matcher schemeMatcher = CLOUD_URL_SCHEME.matcher(trimmed);
    if (!schemeMatcher.matches()) {
      return null;
    }
    final String protocol = "https".equalsIgnoreCase(schemeMatcher.group(1)) ? "https:" : "http:";
    String rest = schemeMatcher.group(2);
    int slashIndex = rest.indexOf('/');
    String authority = slashIndex == -1 ? rest : rest.substring(0, slashIndex);
    final String rawPathname = slashIndex == -1 ? "" : rest.substring(slashIndex);
    if (authority.isEmpty() || authority.indexOf('@') >= 0) {
      return null;
    }

    String hostname;
    String portPart = "";
    if (authority.startsWith("[")) {
      int closeBracket = authority.indexOf(']');
      if (closeBracket == -1) {
        return null;
      }
      hostname = authority.substring(0, closeBracket + 1).toLowerCase(Locale.ROOT);
      String afterBracket = authority.substring(closeBracket + 1);
      if (!afterBracket.isEmpty()) {
        if (!afterBracket.startsWith(":")) {
          return null;
        }
        portPart = afterBracket.substring(1);
      }
    } else {
      int colonIndex = authority.indexOf(':');
      if (colonIndex == -1) {
        hostname = authority.toLowerCase(Locale.ROOT);
      } else {
        if (authority.indexOf(':', colonIndex + 1) != -1) {
          return null;
        }
        hostname = authority.substring(0, colonIndex).toLowerCase(Locale.ROOT);
        portPart = authority.substring(colonIndex + 1);
      }
    }

    if (!isValidHost(hostname)) {
      return null;
    }

    String normalizedPort = "";
    if (!portPart.isEmpty()) {
      if (!POSITIVE_PORT.matcher(portPart).matches()) {
        return null;
      }
      int portNumber = Integer.parseInt(portPart);
      if (portNumber < 1 || portNumber > 65535) {
        return null;
      }
      int defaultPort = "https:".equals(protocol) ? 443 : 80;
      if (portNumber != defaultPort) {
        normalizedPort = ":" + portNumber;
      }
    }

    String pathname = rawPathname.replaceAll("/+$", "");
    if (!pathname.isEmpty()) {
      String[] segments = pathname.substring(1).split("/", -1);
      for (String segment : segments) {
        if (segment.isEmpty() || ".".equals(segment) || "..".equals(segment)) {
          return null;
        }
      }
    }

    return new ParsedUrl(protocol, hostname, normalizedPort, pathname);
  }

  private static boolean isValidHost(String hostname) {
    if (hostname.startsWith("[") && hostname.endsWith("]")) {
      String inner = hostname.substring(1, hostname.length() - 1);
      return !inner.isEmpty() && VALID_IPV6_INNER.matcher(inner).matches() && inner.contains(":");
    }
    boolean isDigitsAndDots = true;
    for (int i = 0; i < hostname.length(); i++) {
      char ch = hostname.charAt(i);
      if (!Character.isDigit(ch) && ch != '.') {
        isDigitsAndDots = false;
        break;
      }
    }
    if (isDigitsAndDots) {
      return parseIpv4Octets(hostname) != null;
    }
    return (
      !hostname.isEmpty() &&
      hostname.length() <= 253 &&
      !hostname.startsWith(".") &&
      !hostname.endsWith(".") &&
      !hostname.contains("..") &&
      VALID_HOSTNAME.matcher(hostname).matches()
    );
  }

  private static int[] parseIpv4Octets(String hostname) {
    Matcher matcher = IPV4_PATTERN.matcher(hostname);
    if (!matcher.matches()) {
      return null;
    }
    int[] octets = new int[4];
    for (int i = 0; i < 4; i++) {
      int part = Integer.parseInt(matcher.group(i + 1));
      if (part < 0 || part > 255) {
        return null;
      }
      octets[i] = part;
    }
    return octets;
  }

  private static boolean isPrivateIpv4(int[] octets) {
    int a = octets[0];
    int b = octets[1];
    return (
      a == 127 ||
      a == 10 ||
      (a == 172 && b >= 16 && b <= 31) ||
      (a == 192 && b == 168) ||
      (a == 100 && b >= 64 && b <= 127) ||
      (a == 169 && b == 254)
    );
  }

  private static boolean isLocalOrPrivateHost(String hostname) {
    String lower = hostname.toLowerCase(Locale.ROOT);
    String bare =
      lower.startsWith("[") && lower.endsWith("]") ? lower.substring(1, lower.length() - 1) : lower;
    if ("localhost".equals(bare) || bare.endsWith(".localhost") || "::1".equals(bare)) {
      return true;
    }
    if (bare.startsWith("fc") || bare.startsWith("fd") || bare.startsWith("fe80:")) {
      return true;
    }
    if (bare.startsWith("::ffff:")) {
      String mapped = bare.substring("::ffff:".length());
      int[] mappedOctets = parseIpv4Octets(mapped);
      if (mappedOctets != null) {
        return isPrivateIpv4(mappedOctets);
      }
      Matcher hexMatcher = MAPPED_IPV4_HEX.matcher(mapped);
      if (hexMatcher.matches()) {
        int high = Integer.parseInt(hexMatcher.group(1), 16);
        int low = Integer.parseInt(hexMatcher.group(2), 16);
        return isPrivateIpv4(new int[] {
          (high >> 8) & 0xff,
          high & 0xff,
          (low >> 8) & 0xff,
          low & 0xff,
        });
      }
    }
    int[] octets = parseIpv4Octets(bare);
    return octets != null && isPrivateIpv4(octets);
  }
}
