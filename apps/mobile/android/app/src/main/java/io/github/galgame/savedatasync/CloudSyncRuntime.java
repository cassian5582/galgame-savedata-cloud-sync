package io.github.galgame.savedatasync;

import static io.github.galgame.savedatasync.TransferJson.bytes;
import static io.github.galgame.savedatasync.TransferJson.copy;
import static io.github.galgame.savedatasync.TransferJson.list;
import static io.github.galgame.savedatasync.TransferJson.map;
import static io.github.galgame.savedatasync.TransferJson.object;
import static io.github.galgame.savedatasync.TransferSchema.error;
import static io.github.galgame.savedatasync.TransferSchema.id;
import static io.github.galgame.savedatasync.TransferSchema.number;

import android.content.Context;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;

/**
 * 进程内共享的云同步运行时，协调云服务器配置、差异准备、事务上传、受保护下载与历史备份恢复。
 *
 * <p>下载写回与云备份恢复本地阶段通过 {@link TargetOperation} 与局域网传输、本地恢复互斥；所有任务持应用 Context
 * 在后台线程池执行，切换页面不取消任务。
 */
final class CloudSyncRuntime {

  private static final int MAX_RETAINED = 32;
  private static final long PREPARATION_TTL_MS = 10 * 60 * 1000L;
  private static CloudSyncRuntime instance;

  private static final class PreparedSession {

    final String preparationId;
    final String kind;
    final String localGameId;
    final String serverConfigId;
    final String cloudGameId;
    final long cloudRevision;
    final String backupId;
    final String localRootId;
    final Map<String, Object> localSnapshot;
    final Map<String, Object> remoteSnapshot;
    final Map<String, Object> backupManifest;
    final long createdAt;

    PreparedSession(
      String preparationId,
      String kind,
      String localGameId,
      String serverConfigId,
      String cloudGameId,
      long cloudRevision,
      String backupId,
      String localRootId,
      Map<String, Object> localSnapshot,
      Map<String, Object> remoteSnapshot,
      Map<String, Object> backupManifest,
      long createdAt
    ) {
      this.preparationId = preparationId;
      this.kind = kind;
      this.localGameId = localGameId;
      this.serverConfigId = serverConfigId;
      this.cloudGameId = cloudGameId;
      this.cloudRevision = cloudRevision;
      this.backupId = backupId;
      this.localRootId = localRootId;
      this.localSnapshot = localSnapshot;
      this.remoteSnapshot = remoteSnapshot;
      this.backupManifest = backupManifest;
      this.createdAt = createdAt;
    }
  }

  private static final class CloudJob {

    final String jobId;
    final String kind;
    final String localGameId;
    final String serverConfigId;
    final String cloudGameId;
    final String backupId;
    final String direction;
    final long expectedRevision;
    final int totalFiles;
    final long totalBytes;
    final ArchiveControl control = new ArchiveControl();
    String status = "running";
    String stage;
    int completedFiles;
    long transferredBytes;
    List<String> currentPath;
    Long resultRevision;
    String cloudBackupId;
    String localBackupId;
    Object conversion;
    Object error;
    Object cleanupError;
    long updatedAt = System.currentTimeMillis();

    CloudJob(
      String jobId,
      String kind,
      String localGameId,
      String serverConfigId,
      String cloudGameId,
      String backupId,
      String direction,
      long expectedRevision,
      int totalFiles,
      long totalBytes,
      String initialStage
    ) {
      this.jobId = jobId;
      this.kind = kind;
      this.localGameId = localGameId;
      this.serverConfigId = serverConfigId;
      this.cloudGameId = cloudGameId;
      this.backupId = backupId;
      this.direction = direction;
      this.expectedRevision = expectedRevision;
      this.totalFiles = totalFiles;
      this.totalBytes = totalBytes;
      this.stage = initialStage;
    }

    Map<String, Object> toState() {
      return object(
        "jobId",
        jobId,
        "kind",
        kind,
        "localGameId",
        localGameId,
        "serverConfigId",
        serverConfigId,
        "cloudGameId",
        cloudGameId,
        "backupId",
        backupId,
        "direction",
        direction,
        "status",
        status,
        "stage",
        stage,
        "totalFiles",
        totalFiles,
        "completedFiles",
        completedFiles,
        "totalBytes",
        totalBytes,
        "transferredBytes",
        transferredBytes,
        "currentPath",
        currentPath,
        "expectedRevision",
        expectedRevision,
        "resultRevision",
        resultRevision,
        "cloudBackupId",
        cloudBackupId,
        "localBackupId",
        localBackupId,
        "conversion",
        conversion,
        "error",
        error,
        "cleanupError",
        cleanupError,
        "updatedAt",
        updatedAt
      );
    }
  }

  private final Context context;
  private final CloudStore store;
  private final CloudHttpClient client = new CloudHttpClient();
  private final PosterStore posterStore;
  private final ExecutorService workers = Executors.newCachedThreadPool();
  private final Map<String, PreparedSession> preparations = new LinkedHashMap<>();
  private final Map<String, CloudJob> jobs = new LinkedHashMap<>();

  private CloudSyncRuntime(Context context) {
    this.context = context.getApplicationContext();
    File filesDir = this.context.getFilesDir();
    this.store = new CloudStore(filesDir.toPath());
    this.posterStore = new PosterStore(new File(filesDir, "posters"));
  }

  /** 返回进程内共享的云同步运行时实例。 */
  static synchronized CloudSyncRuntime get(Context context) {
    if (instance == null) {
      instance = new CloudSyncRuntime(context);
    }
    return instance;
  }

  /** 若云同步运行时已初始化则返回实例，否则返回 null。 */
  static synchronized CloudSyncRuntime peek() {
    return instance;
  }

  synchronized boolean isBusy() {
    for (CloudJob job : jobs.values()) {
      if ("running".equals(job.status)) {
        return true;
      }
    }
    return false;
  }

  /** 返回供前台传输通知展示的云同步进度摘要；无运行任务时返回 null。 */
  synchronized Map<String, Object> notice() {
    CloudJob running = null;
    for (CloudJob job : jobs.values()) {
      if ("running".equals(job.status)) {
        running = job;
      }
    }
    if (running == null) {
      return null;
    }
    boolean isUpload = "local-to-cloud".equals(running.direction);
    String mappedStage = mapNoticeStage(running.stage);
    Map<String, Object> progress = object(
      "transferredBytes",
      running.transferredBytes,
      "totalFileBytes",
      running.totalBytes,
      "publishedFiles",
      running.completedFiles,
      "totalFiles",
      running.totalFiles
    );
    return object(
      "transferId",
      running.jobId,
      "isUpload",
      isUpload,
      "running",
      true,
      "stage",
      mappedStage,
      "progress",
      progress
    );
  }

  Map<String, Object> read() throws Exception {
    return store.read();
  }

  Map<String, Object> addServer(String name, String baseUrl, String token, String serverId)
    throws Exception {
    return store.addServer(name, baseUrl, token, serverId);
  }

  Map<String, Object> updateServer(
    String id,
    String name,
    String baseUrl,
    String token,
    boolean hasTokenUpdate,
    String serverId,
    boolean hasServerIdUpdate
  ) throws Exception {
    return store.updateServer(
      id,
      name,
      baseUrl,
      token,
      hasTokenUpdate,
      serverId,
      hasServerIdUpdate
    );
  }

  Map<String, Object> removeServer(String serverConfigId) throws Exception {
    return store.removeServer(serverConfigId);
  }

  Map<String, Object> testServer(String serverConfigId, String rawBaseUrl, String rawToken)
    throws Exception {
    String baseUrl;
    String token;
    String resolvedConfigId = null;
    if (serverConfigId != null) {
      CloudStore.Credentials saved = store.getCredentials(serverConfigId);
      resolvedConfigId = saved.id;
      baseUrl = rawBaseUrl == null ? saved.baseUrl : CloudStore.normalizeBaseUrl(rawBaseUrl);
      if (rawToken == null || rawToken.trim().isEmpty()) {
        token = saved.token;
      } else {
        token = rawToken.trim();
      }
    } else {
      if (rawBaseUrl == null || rawToken == null || rawToken.trim().isEmpty()) {
        throw new ArchiveFailure(
          "invalid-request",
          "Enter both the cloud server URL and API token."
        );
      }
      baseUrl = CloudStore.normalizeBaseUrl(rawBaseUrl);
      token = rawToken.trim();
    }
    ArchiveControl control = new ArchiveControl();
    Map<String, Object> health = client.health(baseUrl, control);
    List<Object> games = client.listGames(baseUrl, token, control);
    if (
      resolvedConfigId != null && rawBaseUrl == null && health.get("serverId") instanceof String
    ) {
      store.updateServerIdentity(resolvedConfigId, (String) health.get("serverId"));
    }
    return object("health", health, "gameCount", games.size());
  }

  Map<String, Object> listConverters(String serverConfigId) throws Exception {
    CloudStore.Credentials cred = store.getCredentials(serverConfigId);
    return client.listConverters(cred.baseUrl, cred.token, new ArchiveControl());
  }

  Map<String, Object> updateConverters(String serverConfigId) throws Exception {
    CloudStore.Credentials cred = store.getCredentials(serverConfigId);
    return client.updateConverters(cred.baseUrl, cred.token, new ArchiveControl());
  }

  List<Object> listGames(String serverConfigId) throws Exception {
    CloudStore.Credentials cred = store.getCredentials(serverConfigId);
    return client.listGames(cred.baseUrl, cred.token, new ArchiveControl());
  }

  Map<String, Object> createGame(String serverConfigId, String name) throws Exception {
    CloudStore.Credentials cred = store.getCredentials(serverConfigId);
    return client.createGame(cred.baseUrl, cred.token, name, new ArchiveControl());
  }

  Map<String, Object> renameGame(String serverConfigId, String cloudGameId, String name)
    throws Exception {
    id(cloudGameId);
    CloudStore.Credentials cred = store.getCredentials(serverConfigId);
    return client.renameGame(cred.baseUrl, cred.token, cloudGameId, name, new ArchiveControl());
  }

  Map<String, Object> setGameConverter(
    String serverConfigId,
    String cloudGameId,
    String converterId
  ) throws Exception {
    id(cloudGameId);
    CloudStore.Credentials cred = store.getCredentials(serverConfigId);
    return client.updateGameConverter(
      cred.baseUrl,
      cred.token,
      cloudGameId,
      converterId,
      new ArchiveControl()
    );
  }

  void deleteGame(String serverConfigId, String cloudGameId) throws Exception {
    id(cloudGameId);
    CloudStore.Credentials cred = store.getCredentials(serverConfigId);
    client.deleteGame(cred.baseUrl, cred.token, cloudGameId, new ArchiveControl());
  }

  Map<String, Object> bindGame(String localGameId, String serverConfigId, String cloudGameId)
    throws Exception {
    return store.bindGame(localGameId, serverConfigId, cloudGameId);
  }

  Map<String, Object> unbindGame(String localGameId, String serverConfigId) throws Exception {
    return store.unbindGame(localGameId, serverConfigId);
  }

  Map<String, Object> pruneGames(Set<String> validGameIds) throws Exception {
    return store.pruneRemovedGames(validGameIds);
  }

  Map<String, Object> uploadPoster(String localGameId, String serverConfigId, String cloudGameId)
    throws Exception {
    id(localGameId);
    id(cloudGameId);
    Map<String, Object> info = AppStoragePlugin.gameInfo(context, localGameId);
    if (info == null) {
      throw new ArchiveFailure("not-found", "The local game does not exist.");
    }
    Object hashValue = info.get("posterHash");
    if (!(hashValue instanceof String) || !PosterRules.isPosterHash((String) hashValue)) {
      throw new ArchiveFailure("not-found", "This game has no local poster to upload.");
    }
    byte[] data = posterStore.read(localGameId, (String) hashValue);
    String contentType = detectPosterMimeType(data);
    if (contentType == null) {
      throw new ArchiveFailure("invalid-request", "The local poster format is unsupported.");
    }
    CloudStore.Credentials cred = store.getCredentials(serverConfigId);
    return client.putPoster(
      cred.baseUrl,
      cred.token,
      cloudGameId,
      data,
      contentType,
      new ArchiveControl()
    );
  }

  Map<String, Object> downloadPoster(String localGameId, String serverConfigId, String cloudGameId)
    throws Exception {
    id(localGameId);
    id(cloudGameId);
    if (AppStoragePlugin.gameInfo(context, localGameId) == null) {
      throw new ArchiveFailure("not-found", "The local game does not exist.");
    }
    CloudStore.Credentials cred = store.getCredentials(serverConfigId);
    byte[] data = client.getPoster(cred.baseUrl, cred.token, cloudGameId, new ArchiveControl());
    String posterHash = posterStore.save(localGameId, data);
    return object("posterHash", posterHash);
  }

  Map<String, Object> listBackups(String serverConfigId, String cloudGameId) throws Exception {
    id(cloudGameId);
    CloudStore.Credentials cred = store.getCredentials(serverConfigId);
    return client.listBackups(cred.baseUrl, cred.token, cloudGameId, new ArchiveControl());
  }

  Map<String, Object> backupManifest(String serverConfigId, String cloudGameId, String backupId)
    throws Exception {
    id(cloudGameId);
    id(backupId);
    CloudStore.Credentials cred = store.getCredentials(serverConfigId);
    return client.getBackupManifest(
      cred.baseUrl,
      cred.token,
      cloudGameId,
      backupId,
      new ArchiveControl()
    );
  }

  void deleteBackup(String serverConfigId, String cloudGameId, String backupId) throws Exception {
    id(cloudGameId);
    id(backupId);
    CloudStore.Credentials cred = store.getCredentials(serverConfigId);
    client.deleteBackup(cred.baseUrl, cred.token, cloudGameId, backupId, new ArchiveControl());
  }

  Map<String, Object> restoreBackupOnCloud(
    String serverConfigId,
    String cloudGameId,
    String backupId,
    long expectedRevision,
    String localGameId
  ) throws Exception {
    id(cloudGameId);
    id(backupId);
    CloudStore.Credentials cred = store.getCredentials(serverConfigId);
    Map<String, Object> result = client.restoreBackupOnCloud(
      cred.baseUrl,
      cred.token,
      cloudGameId,
      backupId,
      expectedRevision,
      new ArchiveControl()
    );
    if (localGameId != null) {
      Map<String, Object> binding = store.getBinding(localGameId, serverConfigId);
      if (binding != null && cloudGameId.equals(binding.get("cloudGameId"))) {
        long revision = number(result.get("revision"), 0, CloudStore.MAX_SAFE_INTEGER);
        long updatedAt = number(
          result.get("updatedAt"),
          -CloudStore.MAX_TIMESTAMP,
          CloudStore.MAX_TIMESTAMP
        );
        store.recordSyncSuccess(localGameId, serverConfigId, cloudGameId, revision, updatedAt);
      }
    }
    return result;
  }

  Map<String, Object> prepareSync(String localGameId, String serverConfigId, String cloudGameId)
    throws Exception {
    id(localGameId);
    id(cloudGameId);
    String rootId = requireLocalRootId(localGameId);
    CloudStore.Credentials cred = store.getCredentials(serverConfigId);
    ArchiveControl control = new ArchiveControl();
    Map<String, Object> localSnapshot = DirectoryRuntime.scanner(context).snapshotNow(
      rootId,
      control
    );
    Map<String, Object> remote = client.getSnapshot(cred.baseUrl, cred.token, cloudGameId, control);
    long revision = number(remote.get("revision"), 0, CloudStore.MAX_SAFE_INTEGER);
    Map<String, Object> remoteSnapshot = map(remote.get("snapshot"));
    String preparationId = UUID.randomUUID().toString();
    long createdAt = System.currentTimeMillis();
    PreparedSession session = new PreparedSession(
      preparationId,
      "sync",
      localGameId,
      serverConfigId,
      cloudGameId,
      revision,
      null,
      rootId,
      localSnapshot,
      remoteSnapshot,
      null,
      createdAt
    );
    savePreparation(session);
    return object(
      "preparationId",
      preparationId,
      "kind",
      "sync",
      "localGameId",
      localGameId,
      "serverConfigId",
      serverConfigId,
      "cloudGameId",
      cloudGameId,
      "cloudRevision",
      revision,
      "backupId",
      null,
      "localSnapshot",
      map(copy(localSnapshot)),
      "remoteSnapshot",
      map(copy(remoteSnapshot)),
      "createdAt",
      createdAt
    );
  }

  Map<String, Object> prepareRestoreBackup(
    String localGameId,
    String serverConfigId,
    String cloudGameId,
    String backupId
  ) throws Exception {
    id(localGameId);
    id(cloudGameId);
    id(backupId);
    String rootId = requireLocalRootId(localGameId);
    CloudStore.Credentials cred = store.getCredentials(serverConfigId);
    ArchiveControl control = new ArchiveControl();
    Map<String, Object> localSnapshot = DirectoryRuntime.scanner(context).snapshotNow(
      rootId,
      control
    );
    Map<String, Object> manifest = client.getBackupManifest(
      cred.baseUrl,
      cred.token,
      cloudGameId,
      backupId,
      control
    );
    String preparationId = UUID.randomUUID().toString();
    long createdAt = System.currentTimeMillis();
    PreparedSession session = new PreparedSession(
      preparationId,
      "restore-backup",
      localGameId,
      serverConfigId,
      cloudGameId,
      0L,
      backupId,
      rootId,
      localSnapshot,
      null,
      manifest,
      createdAt
    );
    savePreparation(session);
    return object(
      "preparationId",
      preparationId,
      "kind",
      "restore-backup",
      "localGameId",
      localGameId,
      "serverConfigId",
      serverConfigId,
      "cloudGameId",
      cloudGameId,
      "cloudRevision",
      0L,
      "backupId",
      backupId,
      "localSnapshot",
      map(copy(localSnapshot)),
      "backupManifest",
      map(copy(manifest)),
      "createdAt",
      createdAt
    );
  }

  Map<String, Object> executeSync(String preparationId, String direction, Object rawPlan)
    throws Exception {
    PreparedSession session = requireValidPreparation(preparationId, "sync");
    if (!"local-to-cloud".equals(direction) && !"cloud-to-local".equals(direction)) {
      throw new ArchiveFailure("invalid-request", "The cloud sync direction is invalid.");
    }
    SyncPlanModel.Plan plan = new SyncPlanModel.Plan(rawPlan);
    if (!"copy".equals(plan.reason)) {
      throw new ArchiveFailure("invalid-request", "Use executeRestoreBackup for backup restores.");
    }
    if (!session.localGameId.equals(plan.project)) {
      throw new ArchiveFailure("invalid-request", "The sync plan does not match the local game.");
    }
    boolean isUpload = "local-to-cloud".equals(direction);
    Map<String, Object> expectedSource = isUpload ? session.localSnapshot : session.remoteSnapshot;
    Map<String, Object> expectedTarget = isUpload ? session.remoteSnapshot : session.localSnapshot;
    if (
      !SyncPlanModel.same(plan.source.value, expectedSource) ||
      !SyncPlanModel.same(plan.target.value, expectedTarget)
    ) {
      throw new ArchiveFailure("invalid-request", "The sync plan does not match the preparation.");
    }
    return startJob(session, direction, plan);
  }

  Map<String, Object> executeRestoreBackup(String preparationId, Object rawPlan) throws Exception {
    PreparedSession session = requireValidPreparation(preparationId, "restore-backup");
    SyncPlanModel.Plan plan = new SyncPlanModel.Plan(rawPlan);
    if (!"restore".equals(plan.reason)) {
      throw new ArchiveFailure("invalid-request", "Use executeSync for regular cloud syncs.");
    }
    if (
      !session.localGameId.equals(plan.project) ||
      !SyncPlanModel.same(plan.target.value, session.localSnapshot)
    ) {
      throw new ArchiveFailure(
        "invalid-request",
        "The restore plan does not match the prepared snapshots."
      );
    }
    verifyRestoreSourceMatchesManifest(plan, session.backupManifest);
    return startJob(session, "cloud-to-local", plan);
  }

  synchronized List<Object> jobs() {
    List<CloudJob> items = new ArrayList<>(jobs.values());
    items.sort((a, b) -> Long.compare(b.updatedAt, a.updatedAt));
    List<Object> result = new ArrayList<>(items.size());
    for (CloudJob job : items) {
      result.add(job.toState());
    }
    return result;
  }

  synchronized Map<String, Object> job(String jobId) throws Exception {
    id(jobId);
    CloudJob job = jobs.get(jobId);
    if (job == null) {
      throw new ArchiveFailure("not-found", "The cloud sync task does not exist.");
    }
    return job.toState();
  }

  void cancelRunning() {
    List<CloudJob> active = new ArrayList<>();
    synchronized (this) {
      for (CloudJob job : jobs.values()) {
        if ("running".equals(job.status)) {
          active.add(job);
        }
      }
    }
    for (CloudJob job : active) {
      job.control.cancel();
    }
  }

  Map<String, Object> cancelJob(String jobId) throws Exception {
    id(jobId);
    CloudJob target;
    synchronized (this) {
      target = jobs.get(jobId);
      if (target == null) {
        throw new ArchiveFailure("not-found", "The cloud sync task does not exist.");
      }
    }
    target.control.cancel();
    synchronized (this) {
      return target.toState();
    }
  }

  private Map<String, Object> startJob(
    PreparedSession session,
    String direction,
    SyncPlanModel.Plan plan
  ) throws Exception {
    String currentRoot = requireLocalRootId(session.localGameId);
    if (!session.localRootId.equals(currentRoot)) {
      throw new ArchiveFailure("session-mismatch", "The local save directory changed. Scan again.");
    }
    store.getCredentials(session.serverConfigId);
    int totalFiles = (int) number(plan.value.get("transferFileCount"), 0, 1024);
    Object rawTotalBytes = plan.value.get("totalFileBytes");
    long totalBytes = rawTotalBytes == null ? 0L : number(rawTotalBytes, 0, BackupModel.MAX_TOTAL);
    boolean isUpload = "local-to-cloud".equals(direction);
    CloudJob job = new CloudJob(
      UUID.randomUUID().toString(),
      session.kind,
      session.localGameId,
      session.serverConfigId,
      session.cloudGameId,
      session.backupId,
      direction,
      session.cloudRevision,
      totalFiles,
      totalBytes,
      isUpload ? "hashing" : "downloading"
    );
    synchronized (this) {
      for (CloudJob existing : jobs.values()) {
        if (existing.localGameId.equals(session.localGameId) && "running".equals(existing.status)) {
          throw new ArchiveFailure("busy", "Another cloud sync task is running for this game.");
        }
      }
      preparations.remove(session.preparationId);
      evictFinishedJobs();
      jobs.put(job.jobId, job);
    }
    launchTransferNotificationBestEffort();
    workers.execute(() -> {
      if (isUpload) {
        runUploadJob(job, session, plan);
      } else {
        runDownloadJob(job, session, plan);
      }
    });
    synchronized (this) {
      return job.toState();
    }
  }

  private void launchTransferNotificationBestEffort() {
    if (!TransferService.notificationsAllowed(context)) {
      return;
    }
    try {
      TransferService.launch(context);
    } catch (Exception ignored) {
      /* 通知栏服务未就绪时不阻塞云同步传输本身。 */
    }
  }

  private void runUploadJob(CloudJob job, PreparedSession session, SyncPlanModel.Plan plan) {
    String createdTxId = null;
    boolean hasCommitted = false;
    CloudStore.Credentials cred = null;
    try {
      cred = store.getCredentials(session.serverConfigId);
      verifyRootStillBound(session);
      if (plan.writes.isEmpty()) {
        store.recordSyncSuccess(
          session.localGameId,
          session.serverConfigId,
          session.cloudGameId,
          session.cloudRevision,
          System.currentTimeMillis()
        );
        finishSuccess(job, session.cloudRevision, null, null, null);
        return;
      }

      List<Object> createDirectories = new ArrayList<>();
      List<Object> deleteFiles = new ArrayList<>();
      List<Object> deleteDirectories = new ArrayList<>();
      List<Map<String, Object>> uploadEntries = new ArrayList<>();
      for (Map<String, Object> operation : plan.writes) {
        Object action = operation.get("action");
        if ("create-directory".equals(action)) {
          createDirectories.add(operation.get("path"));
        } else if ("delete-file".equals(action)) {
          deleteFiles.add(operation.get("path"));
        } else if ("delete-directory".equals(action)) {
          deleteDirectories.add(operation.get("path"));
        } else if (SyncPlanModel.isFileWrite(operation)) {
          Map<String, Object> entry = plan.source.entry(operation.get("sourceEntryId"));
          uploadEntries.add(entry);
        }
      }

      updateJob(job, "hashing", null, job.completedFiles, job.transferredBytes);
      DirectorySyncSource syncSource = new DirectorySyncSource(DirectoryRuntime.store(context));
      List<Object> uploadSpecs = new ArrayList<>(uploadEntries.size());
      for (Map<String, Object> entry : uploadEntries) {
        job.control.check();
        verifyRootStillBound(session);
        List<String> entryPath = BackupModel.path(entry.get("path"));
        updateJob(job, "hashing", entryPath, job.completedFiles, job.transferredBytes);
        String sha256 = computeLocalFileSha256(syncSource, session.localRootId, entry, job.control);
        uploadSpecs.add(
          object(
            "path",
            entryPath,
            "sizeBytes",
            entry.get("sizeBytes"),
            "modifiedAt",
            entry.get("modifiedAt"),
            "sha256",
            sha256
          )
        );
      }

      Map<String, Object> txRequest = object(
        "expectedRevision",
        session.cloudRevision,
        "shouldBackup",
        plan.shouldBackup,
        "createDirectories",
        createDirectories,
        "uploadFiles",
        uploadSpecs,
        "deleteFiles",
        deleteFiles,
        "deleteDirectories",
        deleteDirectories
      );
      Map<String, Object> created = client.createTransaction(
        cred.baseUrl,
        cred.token,
        session.cloudGameId,
        txRequest,
        job.control
      );
      createdTxId = (String) created.get("transactionId");

      updateJob(job, "uploading", null, 0, 0);
      long completedBytes = 0;
      int completedFiles = 0;
      List<Object> requiredIndexes = list(created.get("requiredFileIndexes"));
      for (Object rawIndex : requiredIndexes) {
        int fileIndex = (int) number(rawIndex, 0, uploadEntries.size() - 1);
        Map<String, Object> entry = uploadEntries.get(fileIndex);
        Map<String, Object> spec = map(uploadSpecs.get(fileIndex));
        verifyRootStillBound(session);
        List<String> entryPath = BackupModel.path(spec.get("path"));
        updateJob(job, "uploading", entryPath, completedFiles, completedBytes);
        long sizeBytes = number(entry.get("sizeBytes"), 0, BackupModel.MAX_FILE);
        String expectedSha256 = (String) spec.get("sha256");
        ArchiveModel.Source source = syncSource.file(session.localRootId, id(entry.get("entryId")));
        ArchiveModel.Observation before = source.observe(job.control);
        long baseBytes = completedBytes;
        int currentCount = completedFiles;
        Map<String, Object> uploaded;
        try (InputStream input = source.open(job.control)) {
          uploaded = client.uploadTransactionFile(
            cred.baseUrl,
            cred.token,
            session.cloudGameId,
            createdTxId,
            fileIndex,
            input,
            sizeBytes,
            job.control,
            bytesSent -> updateJob(job, "uploading", entryPath, currentCount, baseBytes + bytesSent)
          );
        }
        ArchiveModel.Observation after = source.observe(job.control);
        if (!before.same(after) || !expectedSha256.equals(uploaded.get("sha256"))) {
          throw new ArchiveFailure("source-changed", "The local save file changed during upload.");
        }
        completedBytes += sizeBytes;
        completedFiles += 1;
        updateJob(job, "uploading", entryPath, completedFiles, completedBytes);
      }

      updateJob(job, "committing", null, completedFiles, completedBytes);
      Map<String, Object> commitResult = client.commitTransaction(
        cred.baseUrl,
        cred.token,
        session.cloudGameId,
        createdTxId,
        job.control
      );
      hasCommitted = true;
      long newRevision = number(commitResult.get("revision"), 0, CloudStore.MAX_SAFE_INTEGER);
      long updatedAt = number(
        commitResult.get("updatedAt"),
        -CloudStore.MAX_TIMESTAMP,
        CloudStore.MAX_TIMESTAMP
      );
      store.recordSyncSuccess(
        session.localGameId,
        session.serverConfigId,
        session.cloudGameId,
        newRevision,
        updatedAt
      );
      String cloudBackupId =
        commitResult.get("backupId") instanceof String
          ? (String) commitResult.get("backupId")
          : null;
      finishSuccess(job, newRevision, cloudBackupId, null, commitResult.get("conversion"));
    } catch (Exception failure) {
      finishWithFailure(job, failure);
    } finally {
      if (createdTxId != null && !hasCommitted && cred != null) {
        try {
          client.cancelTransaction(
            cred.baseUrl,
            cred.token,
            session.cloudGameId,
            createdTxId,
            new ArchiveControl(System::nanoTime, TimeUnit.SECONDS.toNanos(10))
          );
        } catch (Exception ignored) {
          /* 服务端上传暂存会自动过期清理。 */
        }
      }
    }
  }

  private void runDownloadJob(CloudJob job, PreparedSession session, SyncPlanModel.Plan plan) {
    Path stagedDir = context.getCacheDir().toPath().resolve("cloud-downloads").resolve(job.jobId);
    Object operationToken = new Object();
    boolean hasToken = false;
    SyncWriter writer = null;
    try {
      CloudStore.Credentials cred = store.getCredentials(session.serverConfigId);
      verifyRootStillBound(session);
      if (plan.writes.isEmpty()) {
        if ("sync".equals(session.kind)) {
          Map<String, Object> remote = client.getSnapshot(
            cred.baseUrl,
            cred.token,
            session.cloudGameId,
            job.control
          );
          long revision = number(remote.get("revision"), 0, CloudStore.MAX_SAFE_INTEGER);
          if (revision != session.cloudRevision) {
            throw new ArchiveFailure(
              "revision-conflict",
              "The cloud game changed before sync ran. Scan again."
            );
          }
          store.recordSyncSuccess(
            session.localGameId,
            session.serverConfigId,
            session.cloudGameId,
            session.cloudRevision,
            System.currentTimeMillis()
          );
        }
        finishSuccess(
          job,
          "sync".equals(session.kind) ? session.cloudRevision : null,
          null,
          null,
          null
        );
        return;
      }

      if (!TargetOperation.acquire(operationToken)) {
        throw new ArchiveFailure("busy", "Another transfer or restore task is currently running.");
      }
      hasToken = true;

      DirectoryStore directoryStore = DirectoryRuntime.store(context);
      BackupStore backups = DirectoryRuntime.backups(context);
      writer = new SyncWriter(
        new DirectorySyncBackend(context, directoryStore, (projectId, rootId) -> {
          Map<String, Object> info = AppStoragePlugin.gameInfo(context, projectId);
          if (info == null || !rootId.equals(info.get("rootId"))) {
            throw new ArchiveFailure(
              "permission-denied",
              "The target directory does not match this local project binding."
            );
          }
        }),
        backups
      );

      SyncWriter.Execution execution = new SyncWriter.Execution(
        operationToken,
        System.currentTimeMillis(),
        new SyncWriter.Observer() {
          @Override
          public void stage(String nextStage) {
            if ("backing-up".equals(nextStage)) {
              updateJob(job, "backing-up", null, job.completedFiles, job.transferredBytes);
            } else if ("writing".equals(nextStage)) {
              updateJob(job, "writing", null, job.completedFiles, job.transferredBytes);
            }
          }
        }
      );

      writer.checkReceiveSpace(
        plan,
        context.getCacheDir().toPath(),
        job.totalBytes,
        job.control,
        execution
      );

      List<Map<String, Object>> downloadEntries = new ArrayList<>();
      for (Map<String, Object> operation : plan.writes) {
        if (SyncPlanModel.isFileWrite(operation)) {
          downloadEntries.add(plan.source.entry(operation.get("sourceEntryId")));
        }
      }
      if (downloadEntries.isEmpty() && "sync".equals(session.kind)) {
        Map<String, Object> remote = client.getSnapshot(
          cred.baseUrl,
          cred.token,
          session.cloudGameId,
          job.control
        );
        long revision = number(remote.get("revision"), 0, CloudStore.MAX_SAFE_INTEGER);
        if (revision != session.cloudRevision) {
          throw new ArchiveFailure(
            "revision-conflict",
            "The cloud game changed before sync ran. Scan again."
          );
        }
      }

      Map<String, Path> stagedFiles = new HashMap<>();
      updateJob(job, "downloading", null, 0, 0);
      long completedBytes = 0;
      int completedFiles = 0;
      for (int i = 0; i < downloadEntries.size(); i++) {
        job.control.check();
        verifyRootStillBound(session);
        Map<String, Object> entry = downloadEntries.get(i);
        List<String> entryPath = BackupModel.path(entry.get("path"));
        updateJob(job, "downloading", entryPath, completedFiles, completedBytes);
        Path destPath = stagedDir.resolve(i + ".bin");
        long baseBytes = completedBytes;
        int currentCount = completedFiles;
        CloudHttpClient.DownloadedFile downloaded = "restore-backup".equals(session.kind)
          ? client.downloadBackupFile(
              cred.baseUrl,
              cred.token,
              session.cloudGameId,
              session.backupId,
              entryPath,
              destPath,
              job.control,
              received ->
                updateJob(job, "downloading", entryPath, currentCount, baseBytes + received)
            )
          : client.downloadCurrentFile(
              cred.baseUrl,
              cred.token,
              session.cloudGameId,
              entryPath,
              session.cloudRevision,
              destPath,
              job.control,
              received ->
                updateJob(job, "downloading", entryPath, currentCount, baseBytes + received)
            );
        long expectedSize = number(entry.get("sizeBytes"), 0, BackupModel.MAX_FILE);
        if (downloaded.sizeBytes != expectedSize) {
          throw new ArchiveFailure(
            "checksum-mismatch",
            "The downloaded file size differs from the sync plan."
          );
        }
        stagedFiles.put(id(entry.get("entryId")), destPath);
        completedBytes += downloaded.sizeBytes;
        completedFiles += 1;
        updateJob(job, "downloading", entryPath, completedFiles, completedBytes);
      }

      SyncWriter.Material material = buildStagedMaterial(plan, stagedFiles);
      Map<String, Object> applyResult = writer.apply(plan.value, material, job.control, execution);
      String localBackupId =
        applyResult.get("backupId") instanceof String ? (String) applyResult.get("backupId") : null;
      Object cleanupError = applyResult.get("cleanupError");
      Object applyError = applyResult.get("error");
      List<Object> outcomes = list(applyResult.get("outcomes"));
      boolean isAllSucceeded = applyError == null;
      boolean isAnyCancelled = false;
      Object failedOutcomeError = null;
      for (Object item : outcomes) {
        Map<String, Object> outcome = map(item);
        Object outcomeStatus = outcome.get("status");
        if (!"succeeded".equals(outcomeStatus)) {
          isAllSucceeded = false;
        }
        if ("cancelled".equals(outcomeStatus)) {
          isAnyCancelled = true;
        }
        if (failedOutcomeError == null && outcome.get("error") != null) {
          failedOutcomeError = outcome.get("error");
        }
      }

      if (isAllSucceeded) {
        if ("sync".equals(session.kind)) {
          store.recordSyncSuccess(
            session.localGameId,
            session.serverConfigId,
            session.cloudGameId,
            session.cloudRevision,
            System.currentTimeMillis()
          );
        }
        synchronized (this) {
          job.status = "succeeded";
          job.stage = "done";
          job.currentPath = null;
          job.resultRevision = "sync".equals(session.kind) ? session.cloudRevision : null;
          job.localBackupId = localBackupId;
          job.cleanupError = cleanupError;
          job.updatedAt = System.currentTimeMillis();
        }
      } else {
        Object finalError = isAnyCancelled
          ? null
          : applyError != null
            ? applyError
            : failedOutcomeError;
        synchronized (this) {
          job.status = isAnyCancelled ? "cancelled" : "failed";
          job.stage = "done";
          job.currentPath = null;
          job.localBackupId = localBackupId;
          job.error = finalError;
          job.cleanupError = cleanupError;
          job.updatedAt = System.currentTimeMillis();
        }
      }
    } catch (Exception failure) {
      finishWithFailure(job, failure);
    } finally {
      if (writer != null) {
        try {
          writer.close();
        } catch (Exception ignored) {
          /* 关闭临时 SyncWriter 实例。 */
        }
      }
      if (hasToken) {
        TargetOperation.release(operationToken);
      }
      deleteDirectoryRecursively(stagedDir);
    }
  }

  private SyncWriter.Material buildStagedMaterial(
    SyncPlanModel.Plan plan,
    Map<String, Path> stagedFiles
  ) {
    return new SyncWriter.Material() {
      @Override
      public Map<String, Object> snapshot() throws Exception {
        return map(copy(plan.source.value));
      }

      @Override
      public ArchiveModel.Source file(String entryId) throws Exception {
        Map<String, Object> entry = plan.source.entry(entryId);
        Path path = stagedFiles.get(entryId);
        if (path == null) {
          throw new ArchiveFailure("not-found", "The staged cloud file does not exist.");
        }
        return new StagedFileSource(path, entry);
      }
    };
  }

  private static final class StagedFileSource implements ArchiveModel.Source {

    private final Path path;
    private final Map<String, Object> entry;

    StagedFileSource(Path path, Map<String, Object> entry) {
      this.path = path;
      this.entry = entry;
    }

    @Override
    public ArchiveModel.Observation observe(ArchiveControl control) throws Exception {
      control.check();
      if (!Files.isRegularFile(path)) {
        throw new ArchiveFailure("source-changed", "The staged cloud file disappeared.");
      }
      long actualSize = Files.size(path);
      return new ArchiveModel.Observation(
        path.toString(),
        (String) entry.get("entryId"),
        null,
        path.getFileName().toString(),
        actualSize,
        (Long) entry.get("modifiedAt")
      );
    }

    @Override
    public InputStream open(ArchiveControl control) throws Exception {
      control.check();
      return Files.newInputStream(path, StandardOpenOption.READ);
    }
  }

  private static String computeLocalFileSha256(
    DirectorySyncSource source,
    String rootId,
    Map<String, Object> entry,
    ArchiveControl control
  ) throws Exception {
    ArchiveModel.Source fileSource = source.file(rootId, id(entry.get("entryId")));
    ArchiveModel.Observation before = fileSource.observe(control);
    MessageDigest digest = MessageDigest.getInstance("SHA-256");
    byte[] buffer = new byte[CloudHttpClient.BUFFER_SIZE];
    long total = 0;
    try (InputStream input = fileSource.open(control)) {
      int count;
      while ((count = input.read(buffer)) != -1) {
        control.check();
        if (count == 0) {
          continue;
        }
        total += count;
        digest.update(buffer, 0, count);
      }
    }
    ArchiveModel.Observation after = fileSource.observe(control);
    long expectedSize = number(entry.get("sizeBytes"), 0, BackupModel.MAX_FILE);
    if (!before.same(after) || total != expectedSize) {
      throw new ArchiveFailure("source-changed", "The local save file changed while reading.");
    }
    return CloudHttpClient.toHex(digest.digest());
  }

  private String requireLocalRootId(String localGameId) throws ArchiveFailure {
    Map<String, Object> info = AppStoragePlugin.gameInfo(context, localGameId);
    if (info == null) {
      throw new ArchiveFailure("not-found", "The local game does not exist.");
    }
    Object rootId = info.get("rootId");
    if (!(rootId instanceof String)) {
      throw new ArchiveFailure("not-found", "Choose a local save folder for this game first.");
    }
    return (String) rootId;
  }

  private void verifyRootStillBound(PreparedSession session) throws ArchiveFailure {
    String currentRoot = requireLocalRootId(session.localGameId);
    if (!session.localRootId.equals(currentRoot)) {
      throw new ArchiveFailure("session-mismatch", "The local save directory changed during sync.");
    }
  }

  private static void verifyRestoreSourceMatchesManifest(
    SyncPlanModel.Plan plan,
    Map<String, Object> manifest
  ) throws Exception {
    List<Object> manifestFiles = list(manifest.get("files"));
    Map<String, Long> expectedSizes = new HashMap<>();
    for (Object item : manifestFiles) {
      Map<String, Object> file = map(item);
      expectedSizes.put(
        id(file.get("fileId")),
        number(file.get("sizeBytes"), 0, BackupModel.MAX_FILE)
      );
    }
    int planFileCount = 0;
    for (Map<String, Object> entry : plan.source.ids.values()) {
      if ("file".equals(entry.get("kind"))) {
        planFileCount++;
        String entryId = id(entry.get("entryId"));
        Long expected = expectedSizes.get(entryId);
        Long actual = number(entry.get("sizeBytes"), 0, BackupModel.MAX_FILE);
        if (!actual.equals(expected)) {
          throw new ArchiveFailure(
            "invalid-request",
            "The restore plan source files differ from the cloud backup manifest."
          );
        }
      }
    }
    if (planFileCount != manifestFiles.size()) {
      throw new ArchiveFailure(
        "invalid-request",
        "The restore plan file count differs from the cloud backup manifest."
      );
    }
  }

  private synchronized void savePreparation(PreparedSession session) {
    while (preparations.size() >= MAX_RETAINED) {
      String oldestKey = preparations.keySet().iterator().next();
      preparations.remove(oldestKey);
    }
    preparations.put(session.preparationId, session);
  }

  private synchronized PreparedSession requireValidPreparation(
    String preparationId,
    String expectedKind
  ) throws ArchiveFailure {
    if (preparationId == null || !PosterRules.isOpaqueId(preparationId)) {
      throw new ArchiveFailure("invalid-request", "The cloud preparation reference is invalid.");
    }
    PreparedSession session = preparations.get(preparationId);
    if (session == null || !expectedKind.equals(session.kind)) {
      throw new ArchiveFailure("not-found", "The cloud sync preview expired. Scan again.");
    }
    if (System.currentTimeMillis() - session.createdAt > PREPARATION_TTL_MS) {
      preparations.remove(preparationId);
      throw new ArchiveFailure("plan-expired", "The cloud sync preview expired. Scan again.");
    }
    return session;
  }

  private void evictFinishedJobs() {
    while (jobs.size() >= MAX_RETAINED) {
      String finishedKey = null;
      for (Map.Entry<String, CloudJob> entry : jobs.entrySet()) {
        if (!"running".equals(entry.getValue().status)) {
          finishedKey = entry.getKey();
          break;
        }
      }
      if (finishedKey == null) {
        break;
      }
      jobs.remove(finishedKey);
    }
  }

  private synchronized void updateJob(
    CloudJob job,
    String stage,
    List<String> currentPath,
    int completedFiles,
    long transferredBytes
  ) {
    job.stage = stage;
    job.currentPath = currentPath;
    job.completedFiles = completedFiles;
    job.transferredBytes = transferredBytes;
    job.updatedAt = System.currentTimeMillis();
  }

  private synchronized void finishSuccess(
    CloudJob job,
    Long resultRevision,
    String cloudBackupId,
    String localBackupId,
    Object conversion
  ) {
    job.status = "succeeded";
    job.stage = "done";
    job.completedFiles = job.totalFiles;
    job.transferredBytes = job.totalBytes;
    job.currentPath = null;
    job.resultRevision = resultRevision;
    job.cloudBackupId = cloudBackupId;
    job.localBackupId = localBackupId;
    job.conversion = conversion;
    job.updatedAt = System.currentTimeMillis();
  }

  private synchronized void finishWithFailure(CloudJob job, Exception failure) {
    ArchiveFailure normalized = ArchiveFailure.from(failure);
    if (normalized.isCancelled) {
      job.status = "cancelled";
      job.error = null;
    } else {
      job.status = "failed";
      job.error = error(normalized.code, normalized.getMessage());
    }
    job.stage = "done";
    job.currentPath = null;
    job.updatedAt = System.currentTimeMillis();
  }

  private static String mapNoticeStage(String stage) {
    if ("hashing".equals(stage) || "committing".equals(stage)) {
      return "preparing";
    }
    if ("uploading".equals(stage) || "downloading".equals(stage)) {
      return "transferring";
    }
    if ("backing-up".equals(stage)) {
      return "backing-up";
    }
    if ("writing".equals(stage)) {
      return "writing";
    }
    return "preparing";
  }

  private static String detectPosterMimeType(byte[] data) {
    if (
      data.length >= 12 &&
      new String(data, 0, 4, StandardCharsets.ISO_8859_1).equals("RIFF") &&
      new String(data, 8, 4, StandardCharsets.ISO_8859_1).equals("WEBP")
    ) {
      return "image/webp";
    }
    if (
      data.length >= 3 && data[0] == (byte) 0xff && data[1] == (byte) 0xd8 && data[2] == (byte) 0xff
    ) {
      return "image/jpeg";
    }
    if (
      data.length >= 8 &&
      data[0] == (byte) 0x89 &&
      data[1] == 'P' &&
      data[2] == 'N' &&
      data[3] == 'G'
    ) {
      return "image/png";
    }
    if (
      data.length >= 6 &&
      (new String(data, 0, 6, StandardCharsets.ISO_8859_1).equals("GIF87a") ||
        new String(data, 0, 6, StandardCharsets.ISO_8859_1).equals("GIF89a"))
    ) {
      return "image/gif";
    }
    return null;
  }

  private static void deleteDirectoryRecursively(Path root) {
    if (root == null || !Files.exists(root)) {
      return;
    }
    try (Stream<Path> walk = Files.walk(root)) {
      walk.sorted(Comparator.reverseOrder()).forEach(path -> {
        try {
          Files.deleteIfExists(path);
        } catch (IOException ignored) {
          /* 临时缓存目录清理失败时保留待下次启动忽略。 */
        }
      });
    } catch (IOException ignored) {
      /* 遍历清理缓存失败不影响任务结束状态。 */
    }
  }
}
