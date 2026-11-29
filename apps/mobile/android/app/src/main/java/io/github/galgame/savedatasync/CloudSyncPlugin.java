package io.github.galgame.savedatasync;

import static io.github.galgame.savedatasync.TransferJson.bytes;
import static io.github.galgame.savedatasync.TransferJson.list;
import static io.github.galgame.savedatasync.TransferJson.object;
import static io.github.galgame.savedatasync.TransferJson.parse;
import static io.github.galgame.savedatasync.TransferSchema.id;
import static io.github.galgame.savedatasync.TransferSchema.number;
import static io.github.galgame.savedatasync.TransferSchema.shape;
import static io.github.galgame.savedatasync.TransferSchema.string;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;

/** 自托管云同步的 Capacitor 原生插件：管理服务器、访问令牌、转换工具、云端游戏、同步任务和历史备份。 */
@CapacitorPlugin(name = "CloudSync")
public class CloudSyncPlugin extends Plugin {

  private final ExecutorService executor = Executors.newFixedThreadPool(4);
  private volatile boolean isDestroyed;

  private interface Work {
    Object run(CloudSyncRuntime runtime) throws Exception;
  }

  private Map<String, Object> arguments(PluginCall call, String... fields) throws Exception {
    return shape(parse(call.getData().toString().getBytes(StandardCharsets.UTF_8)), fields);
  }

  private void submit(PluginCall call, Work work) {
    try {
      executor.execute(() -> {
        try {
          if (isDestroyed) {
            throw new ArchiveFailure("unsupported-operation", "The cloud bridge is closed.");
          }
          Object value = work.run(CloudSyncRuntime.get(getContext()));
          call.resolve(
            new JSObject(
              new String(bytes(object("status", "success", "value", value)), StandardCharsets.UTF_8)
            )
          );
        } catch (Exception cause) {
          ArchiveFailure failure = ArchiveFailure.from(cause);
          try {
            call.resolve(
              new JSObject(
                new String(
                  bytes(
                    object(
                      "status",
                      "error",
                      "error",
                      object(
                        "code",
                        failure.code,
                        "message",
                        failure.getMessage(),
                        "canRetry",
                        false
                      )
                    )
                  ),
                  StandardCharsets.UTF_8
                )
              )
            );
          } catch (Exception invalid) {
            call.resolve(
              new DirectoryFailure(
                "internal-error",
                "The cloud response is invalid.",
                invalid
              ).result()
            );
          }
        }
      });
    } catch (RejectedExecutionException cause) {
      call.resolve(
        new DirectoryFailure("unsupported-operation", "The cloud bridge is closed.", cause).result()
      );
    }
  }

  @PluginMethod
  public void read(PluginCall call) {
    submit(call, runtime -> {
      arguments(call);
      return runtime.read();
    });
  }

  @PluginMethod
  public void addServer(PluginCall call) {
    submit(call, runtime -> {
      Map<String, Object> data = parseCallMap(call);
      String name = string(data.get("name"));
      String baseUrl = string(data.get("baseUrl"));
      String token = string(data.get("token"));
      Object rawServerId = data.get("serverId");
      String serverId = rawServerId == null ? null : id(rawServerId);
      return runtime.addServer(name, baseUrl, token, serverId);
    });
  }

  @PluginMethod
  public void updateServer(PluginCall call) {
    submit(call, runtime -> {
      Map<String, Object> data = parseCallMap(call);
      String serverConfigId = id(data.get("id"));
      String name = data.containsKey("name") ? string(data.get("name")) : null;
      String baseUrl = data.containsKey("baseUrl") ? string(data.get("baseUrl")) : null;
      boolean hasTokenUpdate = data.containsKey("token");
      Object rawToken = data.get("token");
      String token = hasTokenUpdate && rawToken != null ? string(rawToken) : null;
      boolean hasServerIdUpdate = data.containsKey("serverId");
      Object rawServerId = data.get("serverId");
      String serverId = hasServerIdUpdate && rawServerId != null ? id(rawServerId) : null;
      return runtime.updateServer(
        serverConfigId,
        name,
        baseUrl,
        token,
        hasTokenUpdate,
        serverId,
        hasServerIdUpdate
      );
    });
  }

  @PluginMethod
  public void removeServer(PluginCall call) {
    submit(call, runtime ->
      runtime.removeServer(id(arguments(call, "serverConfigId").get("serverConfigId")))
    );
  }

  @PluginMethod
  public void testServer(PluginCall call) {
    submit(call, runtime -> {
      Map<String, Object> data = parseCallMap(call);
      Object rawId = data.get("serverConfigId");
      String serverConfigId = rawId == null ? null : id(rawId);
      Object rawUrl = data.get("baseUrl");
      String baseUrl = rawUrl == null ? null : string(rawUrl);
      Object rawToken = data.get("token");
      String token = rawToken == null ? null : string(rawToken);
      return runtime.testServer(serverConfigId, baseUrl, token);
    });
  }

  @PluginMethod
  public void listConverters(PluginCall call) {
    submit(call, runtime ->
      runtime.listConverters(id(arguments(call, "serverConfigId").get("serverConfigId")))
    );
  }

  @PluginMethod
  public void updateConverters(PluginCall call) {
    submit(call, runtime ->
      runtime.updateConverters(id(arguments(call, "serverConfigId").get("serverConfigId")))
    );
  }

  @PluginMethod
  public void listGames(PluginCall call) {
    submit(call, runtime ->
      runtime.listGames(id(arguments(call, "serverConfigId").get("serverConfigId")))
    );
  }

  @PluginMethod
  public void createGame(PluginCall call) {
    submit(call, runtime -> {
      Map<String, Object> args = arguments(call, "serverConfigId", "name");
      return runtime.createGame(id(args.get("serverConfigId")), string(args.get("name")));
    });
  }

  @PluginMethod
  public void renameGame(PluginCall call) {
    submit(call, runtime -> {
      Map<String, Object> args = arguments(call, "serverConfigId", "cloudGameId", "name");
      return runtime.renameGame(
        id(args.get("serverConfigId")),
        id(args.get("cloudGameId")),
        string(args.get("name"))
      );
    });
  }

  @PluginMethod
  public void setGameConverter(PluginCall call) {
    submit(call, runtime -> {
      Map<String, Object> args = arguments(call, "serverConfigId", "cloudGameId", "converterId");
      Object rawConverter = args.get("converterId");
      String converterId = rawConverter == null ? null : string(rawConverter);
      return runtime.setGameConverter(
        id(args.get("serverConfigId")),
        id(args.get("cloudGameId")),
        converterId
      );
    });
  }

  @PluginMethod
  public void deleteGame(PluginCall call) {
    submit(call, runtime -> {
      Map<String, Object> args = arguments(call, "serverConfigId", "cloudGameId");
      runtime.deleteGame(id(args.get("serverConfigId")), id(args.get("cloudGameId")));
      return null;
    });
  }

  @PluginMethod
  public void bindGame(PluginCall call) {
    submit(call, runtime -> {
      Map<String, Object> args = arguments(call, "localGameId", "serverConfigId", "cloudGameId");
      return runtime.bindGame(
        id(args.get("localGameId")),
        id(args.get("serverConfigId")),
        id(args.get("cloudGameId"))
      );
    });
  }

  @PluginMethod
  public void unbindGame(PluginCall call) {
    submit(call, runtime -> {
      Map<String, Object> args = arguments(call, "localGameId", "serverConfigId");
      return runtime.unbindGame(id(args.get("localGameId")), id(args.get("serverConfigId")));
    });
  }

  @PluginMethod
  public void pruneGames(PluginCall call) {
    submit(call, runtime -> {
      Map<String, Object> args = arguments(call, "validGameIds");
      Set<String> validIds = new HashSet<>();
      for (Object item : list(args.get("validGameIds"))) {
        validIds.add(id(item));
      }
      return runtime.pruneGames(validIds);
    });
  }

  @PluginMethod
  public void uploadPoster(PluginCall call) {
    submit(call, runtime -> {
      Map<String, Object> args = arguments(call, "localGameId", "serverConfigId", "cloudGameId");
      return runtime.uploadPoster(
        id(args.get("localGameId")),
        id(args.get("serverConfigId")),
        id(args.get("cloudGameId"))
      );
    });
  }

  @PluginMethod
  public void downloadPoster(PluginCall call) {
    submit(call, runtime -> {
      Map<String, Object> args = arguments(call, "localGameId", "serverConfigId", "cloudGameId");
      return runtime.downloadPoster(
        id(args.get("localGameId")),
        id(args.get("serverConfigId")),
        id(args.get("cloudGameId"))
      );
    });
  }

  @PluginMethod
  public void prepareSync(PluginCall call) {
    submit(call, runtime -> {
      Map<String, Object> args = arguments(call, "localGameId", "serverConfigId", "cloudGameId");
      return runtime.prepareSync(
        id(args.get("localGameId")),
        id(args.get("serverConfigId")),
        id(args.get("cloudGameId"))
      );
    });
  }

  @PluginMethod
  public void executeSync(PluginCall call) {
    submit(call, runtime -> {
      Map<String, Object> args = arguments(call, "preparationId", "direction", "plan");
      return runtime.executeSync(
        id(args.get("preparationId")),
        string(args.get("direction")),
        args.get("plan")
      );
    });
  }

  @PluginMethod
  public void jobs(PluginCall call) {
    submit(call, runtime -> {
      arguments(call);
      return runtime.jobs();
    });
  }

  @PluginMethod
  public void job(PluginCall call) {
    submit(call, runtime -> runtime.job(id(arguments(call, "jobId").get("jobId"))));
  }

  @PluginMethod
  public void cancelJob(PluginCall call) {
    submit(call, runtime -> runtime.cancelJob(id(arguments(call, "jobId").get("jobId"))));
  }

  @PluginMethod
  public void listBackups(PluginCall call) {
    submit(call, runtime -> {
      Map<String, Object> args = arguments(call, "serverConfigId", "cloudGameId");
      return runtime.listBackups(id(args.get("serverConfigId")), id(args.get("cloudGameId")));
    });
  }

  @PluginMethod
  public void backupManifest(PluginCall call) {
    submit(call, runtime -> {
      Map<String, Object> args = arguments(call, "serverConfigId", "cloudGameId", "backupId");
      return runtime.backupManifest(
        id(args.get("serverConfigId")),
        id(args.get("cloudGameId")),
        id(args.get("backupId"))
      );
    });
  }

  @PluginMethod
  public void deleteBackup(PluginCall call) {
    submit(call, runtime -> {
      Map<String, Object> args = arguments(call, "serverConfigId", "cloudGameId", "backupId");
      runtime.deleteBackup(
        id(args.get("serverConfigId")),
        id(args.get("cloudGameId")),
        id(args.get("backupId"))
      );
      return null;
    });
  }

  @PluginMethod
  public void restoreBackupOnCloud(PluginCall call) {
    submit(call, runtime -> {
      Map<String, Object> data = parseCallMap(call);
      String serverConfigId = id(data.get("serverConfigId"));
      String cloudGameId = id(data.get("cloudGameId"));
      String backupId = id(data.get("backupId"));
      long expectedRevision = number(data.get("expectedRevision"), 0, CloudStore.MAX_SAFE_INTEGER);
      Object rawLocalGameId = data.get("localGameId");
      String localGameId = rawLocalGameId == null ? null : id(rawLocalGameId);
      return runtime.restoreBackupOnCloud(
        serverConfigId,
        cloudGameId,
        backupId,
        expectedRevision,
        localGameId
      );
    });
  }

  @PluginMethod
  public void prepareRestoreBackup(PluginCall call) {
    submit(call, runtime -> {
      Map<String, Object> args = arguments(
        call,
        "localGameId",
        "serverConfigId",
        "cloudGameId",
        "backupId"
      );
      return runtime.prepareRestoreBackup(
        id(args.get("localGameId")),
        id(args.get("serverConfigId")),
        id(args.get("cloudGameId")),
        id(args.get("backupId"))
      );
    });
  }

  @PluginMethod
  public void executeRestoreBackup(PluginCall call) {
    submit(call, runtime -> {
      Map<String, Object> args = arguments(call, "preparationId", "plan");
      return runtime.executeRestoreBackup(id(args.get("preparationId")), args.get("plan"));
    });
  }

  private static Map<String, Object> parseCallMap(PluginCall call) throws Exception {
    return TransferJson.map(parse(call.getData().toString().getBytes(StandardCharsets.UTF_8)));
  }

  @Override
  protected void handleOnDestroy() {
    isDestroyed = true;
    executor.shutdownNow();
  }
}
