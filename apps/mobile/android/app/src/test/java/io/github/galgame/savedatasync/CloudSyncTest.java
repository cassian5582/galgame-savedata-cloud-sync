package io.github.galgame.savedatasync;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import com.sun.net.httpserver.HttpServer;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.Stream;
import org.junit.Test;

/** 验证 Android 原生 {@link CloudStore} 与 {@link CloudHttpClient} 的核心行为。 */
public class CloudSyncTest {

  @Test
  public void store_isolatesTokensAndPrunesRemovedGames() throws Exception {
    Path tempDir = Files.createTempDirectory("cloud-store-test-");
    try {
      final CloudStore store = new CloudStore(tempDir);
      assertEquals(
        "https://saves.example.com/root",
        CloudStore.normalizeBaseUrl("HTTPS://Saves.Example.COM:443/root///")
      );
      assertFalse(CloudStore.isInsecureHttpUrl("https://saves.example.com"));
      assertFalse(CloudStore.isInsecureHttpUrl("http://192.168.1.20:8787"));
      assertTrue(CloudStore.isInsecureHttpUrl("http://saves.example.com"));

      Map<String, Object> view = store.addServer(
        "Home NAS",
        "http://192.168.1.20:8787/",
        "secret-token-value",
        null
      );
      String serverConfigId = (String) view.get("id");
      assertNotNull(serverConfigId);
      assertEquals(Boolean.TRUE, view.get("hasToken"));
      assertEquals(Boolean.FALSE, view.get("isInsecureHttp"));
      assertNull(view.get("token"));

      CloudStore.Credentials cred = store.getCredentials(serverConfigId);
      assertEquals("secret-token-value", cred.token);

      String serversRaw = new String(
        Files.readAllBytes(tempDir.resolve(CloudStore.SERVERS_FILE)),
        StandardCharsets.UTF_8
      );
      assertFalse(serversRaw.contains("secret-token-value"));

      store.bindGame("game-a", serverConfigId, "cloud-a");
      store.bindGame("game-b", serverConfigId, "cloud-b");
      store.recordSyncSuccess("game-a", serverConfigId, "cloud-a", 3L, 1_700_000_000_000L);

      Map<String, Object> pruned = store.pruneRemovedGames(Set.of("game-a"));
      @SuppressWarnings("unchecked")
      List<Object> bindings = (List<Object>) pruned.get("bindings");
      assertEquals(1, bindings.size());
      @SuppressWarnings("unchecked")
      Map<String, Object> kept = (Map<String, Object>) bindings.get(0);
      assertEquals("game-a", kept.get("localGameId"));
      assertEquals(3L, kept.get("lastSyncedRevision"));

      Map<String, Object> empty = store.removeServer(serverConfigId);
      @SuppressWarnings("unchecked")
      List<Object> remainingServers = (List<Object>) empty.get("servers");
      assertTrue(remainingServers.isEmpty());
    } finally {
      deleteTree(tempDir);
    }
  }

  @Test
  public void client_attachesHeadersAndVerifiesDownloadedSha256() throws Exception {
    final Path tempDir = Files.createTempDirectory("cloud-http-test-");
    byte[] payload = "save-binary-content".getBytes(StandardCharsets.UTF_8);
    String sha256 = CloudHttpClient.toHex(MessageDigest.getInstance("SHA-256").digest(payload));
    AtomicReference<String> authHeader = new AtomicReference<>();
    AtomicReference<String> platformHeader = new AtomicReference<>();

    HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    server.createContext("/api/v1/health", exchange -> {
      byte[] body = (
        "{\"status\":\"success\",\"value\":{\"cloudProtocolVersion\":1," +
        "\"serverId\":\"srv-1\",\"serverName\":\"Cloud\",\"limits\":{" +
        "\"maxFiles\":1024,\"maxFileBytes\":268435456,\"maxTotalFileBytes\":1073741824," +
        "\"maxJsonBytes\":8388608,\"maxPosterBytes\":4194304," +
        "\"transactionLifetimeMs\":1800000,\"defaultBackupKeepCount\":10}," +
        "\"backupKeepCount\":10}}"
      ).getBytes(StandardCharsets.UTF_8);
      exchange.getResponseHeaders().set("x-cloud-protocol-version", "1");
      exchange.sendResponseHeaders(200, body.length);
      try (OutputStream out = exchange.getResponseBody()) {
        out.write(body);
      }
    });
    server.createContext("/api/v1/games", exchange -> {
      authHeader.set(exchange.getRequestHeaders().getFirst("Authorization"));
      platformHeader.set(exchange.getRequestHeaders().getFirst("X-Cloud-Platform"));
      String path = exchange.getRequestURI().getPath();
      if (path.endsWith("/files")) {
        exchange.getResponseHeaders().set("x-cloud-protocol-version", "1");
        exchange.getResponseHeaders().set("x-cloud-sha256", sha256);
        exchange.getResponseHeaders().set("x-cloud-modified-at", "1700000001000");
        exchange.sendResponseHeaders(200, payload.length);
        try (OutputStream out = exchange.getResponseBody()) {
          out.write(payload);
        }
        return;
      }
      byte[] unauthorized = (
        "{\"status\":\"error\",\"error\":{\"code\":\"unauthorized\"," +
        "\"message\":\"bad\",\"canRetry\":false}}"
      ).getBytes(StandardCharsets.UTF_8);
      if (!"Bearer tok-123".equals(authHeader.get())) {
        exchange.getResponseHeaders().set("x-cloud-protocol-version", "1");
        exchange.sendResponseHeaders(401, unauthorized.length);
        try (OutputStream out = exchange.getResponseBody()) {
          out.write(unauthorized);
        }
        return;
      }
      byte[] body = "{\"status\":\"success\",\"value\":[]}".getBytes(StandardCharsets.UTF_8);
      exchange.getResponseHeaders().set("x-cloud-protocol-version", "1");
      exchange.sendResponseHeaders(200, body.length);
      try (OutputStream out = exchange.getResponseBody()) {
        out.write(body);
      }
    });
    server.start();
    try {
      String baseUrl = "http://127.0.0.1:" + server.getAddress().getPort();
      CloudHttpClient client = new CloudHttpClient();
      ArchiveControl control = new ArchiveControl();

      Map<String, Object> health = client.health(baseUrl, control);
      assertEquals("srv-1", health.get("serverId"));

      List<Object> games = client.listGames(baseUrl, "tok-123", control);
      assertTrue(games.isEmpty());
      assertEquals("Bearer tok-123", authHeader.get());
      assertEquals("windows", platformHeader.get());

      try {
        client.listGames(baseUrl, "wrong", control);
        fail("Expected unauthorized ArchiveFailure");
      } catch (ArchiveFailure expected) {
        assertEquals("unauthorized", expected.code);
      }

      Path dest = tempDir.resolve("downloaded.bin");
      CloudHttpClient.DownloadedFile downloaded = client.downloadCurrentFile(
        baseUrl,
        "tok-123",
        "game-1",
        List.of("save.dat"),
        1L,
        dest,
        control,
        null
      );
      assertEquals(payload.length, downloaded.sizeBytes);
      assertEquals(sha256, downloaded.sha256);
      assertEquals(Long.valueOf(1_700_000_001_000L), downloaded.modifiedAt);
      assertEquals(
        "save-binary-content",
        new String(Files.readAllBytes(dest), StandardCharsets.UTF_8)
      );
    } finally {
      server.stop(0);
      deleteTree(tempDir);
    }
  }

  private static void deleteTree(Path root) throws Exception {
    if (!Files.exists(root)) {
      return;
    }
    try (Stream<Path> walk = Files.walk(root)) {
      for (Path path : walk.sorted((a, b) -> b.compareTo(a)).toArray(Path[]::new)) {
        Files.deleteIfExists(path);
      }
    }
  }
}
