import { useCallback, useEffect, useState } from 'react'
import { Button, Card, Empty, Input, Modal, Progress, Select, Skeleton, Tag } from 'antd'
import {
  ApiOutlined,
  CloudDownloadOutlined,
  CloudServerOutlined,
  CloudUploadOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  HistoryOutlined,
  LinkOutlined,
  PlusOutlined,
  ReloadOutlined,
  StopOutlined,
  SwapOutlined,
  SyncOutlined,
} from '@ant-design/icons'
import {
  findGameByName,
  formatBytes,
  formatShortDateTime,
  toShownError,
  unwrap,
} from '@savedata-sync/shared'
import type {
  CloudConverterCatalog,
  CloudGameSummary,
  CloudServerView,
  LibraryGame,
} from '@savedata-sync/shared'
import { Notice, useT } from '@savedata-sync/shared/ui'
import type { CloudSyncJobState, CloudStoreSnapshot } from '../../../../bridge/cloud-bridge.ts'
import type { AppMessage } from '../../app/app-message.ts'
import type { ShowFailure } from '../../app/failure-message.ts'
import { desktopCloud } from '../../platform/sync-adapter.ts'
import { formatCloudConversionText } from './cloud-conversion-text.ts'
import type { CloudBackupsTarget } from './CloudBackupsModal.tsx'
import type { CloudSyncTarget } from './CloudSyncDrawer.tsx'

/** {@link CloudPage} 的参数。 */
export interface CloudPageProps {
  /** 本机已添加的游戏列表。 */
  readonly games: readonly LibraryGame[]
  /** 桌面端云服务器和绑定快照。 */
  readonly cloudSnapshot: CloudStoreSnapshot
  /** 进行中任务与禁用状态。 */
  readonly isDisabled: boolean
  readonly appMessage: AppMessage
  readonly showError: ShowFailure
  /** 刷新云服务器与关联状态。 */
  readonly onRefreshCloud: () => Promise<void>
  /** 拉取云服务器游戏列表后同步入本机游戏库。 */
  readonly onRemoteGamesLoaded: (
    serverConfigId: string,
    remoteGames: readonly CloudGameSummary[],
  ) => Promise<void>
  /** 移除云服务器并清理未指定本地路径的占位游戏。 */
  readonly onRemoveServer: (server: CloudServerView) => Promise<void>
  /** 打开添加或编辑云服务器弹窗。 */
  readonly onOpenServerDialog: (server: CloudServerView | null) => void
  /** 为已绑定本机游戏开启云同步预览抽屉。 */
  readonly onOpenCloudSync: (target: CloudSyncTarget) => void
  /** 打开云端游戏历史备份弹窗。 */
  readonly onOpenCloudBackups: (target: CloudBackupsTarget) => void
  /** 从云服务器导入尚未在本机创建的游戏。 */
  readonly onImportCloudGame: (serverConfigId: string, remoteGame: CloudGameSummary) => void
}

/** 云同步主页面：管理云服务器、远端游戏关联、双向同步入口和最近云同步任务。 */
export function CloudPage({
  games,
  cloudSnapshot,
  isDisabled,
  appMessage,
  showError,
  onRefreshCloud,
  onRemoteGamesLoaded,
  onRemoveServer,
  onOpenServerDialog,
  onOpenCloudSync,
  onOpenCloudBackups,
  onImportCloudGame,
}: CloudPageProps): React.JSX.Element {
  const t = useT()
  const { servers, bindings } = cloudSnapshot
  const [selectedServerId, setSelectedServerId] = useState<string | null>(servers[0]?.id ?? null)
  const [remoteGames, setRemoteGames] = useState<readonly CloudGameSummary[]>([])
  const [loadedGamesKey, setLoadedGamesKey] = useState<string | null>(null)
  const [jobs, setJobs] = useState<readonly CloudSyncJobState[]>([])
  const [testingId, setTestingId] = useState<string | null>(null)
  const [isCreateOpen, setIsCreateOpen] = useState(false)
  const [newGameName, setNewGameName] = useState('')
  const [renamingGame, setRenamingGame] = useState<CloudGameSummary | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [bindingTarget, setBindingTarget] = useState<CloudGameSummary | null>(null)
  const [bindLocalGameId, setBindLocalGameId] = useState<string | null>(null)
  const [isQuickUploadOpen, setIsQuickUploadOpen] = useState(false)
  const [quickUploadGameId, setQuickUploadGameId] = useState<string | null>(null)
  const [converterCatalog, setConverterCatalog] = useState<CloudConverterCatalog | null>(null)
  const [isUpdatingConverters, setIsUpdatingConverters] = useState(false)
  const [converterTarget, setConverterTarget] = useState<CloudGameSummary | null>(null)
  const [converterDraft, setConverterDraft] = useState<string>('')
  const [isMutating, setIsMutating] = useState(false)
  const [gamesRefreshNonce, setGamesRefreshNonce] = useState(0)

  const resolvedServerId =
    selectedServerId && servers.some((item) => item.id === selectedServerId)
      ? selectedServerId
      : (servers[0]?.id ?? null)
  if (resolvedServerId !== selectedServerId) {
    setSelectedServerId(resolvedServerId)
    setRemoteGames([])
    setConverterCatalog(null)
  }

  const selectedServer = servers.find((item) => item.id === resolvedServerId) ?? null
  const gamesRequestKey = resolvedServerId ? `${resolvedServerId}:${gamesRefreshNonce}` : null
  const isLoadingGames = gamesRequestKey !== null && loadedGamesKey !== gamesRequestKey
  const unboundLocalGames = selectedServer
    ? games.filter(
        (gameItem) =>
          !bindings.some(
            (binding) =>
              binding.serverConfigId === selectedServer.id && binding.localGameId === gameItem.id,
          ),
      )
    : []
  const hasReadyUnboundLocalGame = unboundLocalGames.some((item) => item.rootId !== null)

  const refreshGames = useCallback(() => {
    setGamesRefreshNonce((value) => value + 1)
  }, [])

  useEffect(() => {
    if (!resolvedServerId || !gamesRequestKey) {
      return
    }
    let isCurrent = true
    desktopCloud()
      .listConverters(resolvedServerId)
      .then((result) => {
        if (isCurrent) {
          setConverterCatalog(result.status === 'success' ? result.value : null)
        }
      })
      .catch(() => {
        if (isCurrent) {
          setConverterCatalog(null)
        }
      })
    desktopCloud()
      .listGames(resolvedServerId)
      .then((result) => {
        if (isCurrent) {
          const loaded = unwrap(result)
          setRemoteGames(loaded)
          void onRemoteGamesLoaded(resolvedServerId, loaded).catch(() => undefined)
        }
      })
      .catch((cause: unknown) => {
        if (isCurrent) {
          setRemoteGames([])
          showError(toShownError(cause))
        }
      })
      .finally(() => {
        if (isCurrent) {
          setLoadedGamesKey(gamesRequestKey)
        }
      })
    return () => {
      isCurrent = false
    }
  }, [resolvedServerId, gamesRequestKey, onRemoteGamesLoaded, showError])

  const hasRunningJob = jobs.some((job) => job.status === 'running')
  useEffect(() => {
    let isCurrent = true
    let timer: ReturnType<typeof setTimeout> | null = null
    function loadJobs(): void {
      desktopCloud()
        .jobs()
        .then((result) => {
          if (!isCurrent) {
            return
          }
          const next = unwrap(result)
          setJobs(next)
          if (next.some((item) => item.status === 'running')) {
            timer = setTimeout(loadJobs, 600)
          }
        })
        .catch(() => {
          /* 后台任务查询失败不阻塞服务器与游戏主区域交互。 */
        })
    }
    loadJobs()
    return () => {
      isCurrent = false
      if (timer) {
        clearTimeout(timer)
      }
    }
  }, [hasRunningJob, gamesRefreshNonce, cloudSnapshot])

  function handleTestServer(server: CloudServerView): void {
    if (testingId || isMutating) {
      return
    }
    setTestingId(server.id)
    showError(null)
    desktopCloud()
      .testServer({ serverConfigId: server.id })
      .then(async (result) => {
        const info = unwrap(result)
        appMessage.show({
          type: 'success',
          content: t('cloud.testSuccess', { name: info.health.serverName, count: info.gameCount }),
          slot: 'cloud-test',
        })
        await onRefreshCloud()
        if (server.id === resolvedServerId) {
          refreshGames()
        }
      })
      .catch((cause: unknown) => showError(toShownError(cause), t('cloud.testConnection')))
      .finally(() => setTestingId(null))
  }

  function handleDeleteServer(server: CloudServerView): void {
    Modal.confirm({
      title: t('cloud.deleteServerTitle'),
      content: t('cloud.deleteServerConfirm', { name: server.name }),
      okText: t('backup.delete'),
      okType: 'danger',
      cancelText: t('common.cancel'),
      onOk: async () => {
        try {
          await onRemoveServer(server)
          appMessage.show({
            type: 'success',
            content: t('cloud.serverDeleted'),
            slot: 'cloud-server',
          })
        } catch (cause: unknown) {
          showError(toShownError(cause))
        }
      },
    })
  }

  function handleCreateGame(): void {
    if (!selectedServer || !newGameName.trim() || isMutating) {
      return
    }
    const candidateName = newGameName.trim()
    const duplicate = findGameByName(
      remoteGames.map((item) => ({ id: item.gameId, name: item.name })),
      candidateName,
    )
    if (duplicate) {
      showError({ code: null, message: t('game.duplicateName') })
      return
    }
    setIsMutating(true)
    desktopCloud()
      .createGame(selectedServer.id, candidateName)
      .then((result) => {
        unwrap(result)
        setIsCreateOpen(false)
        setNewGameName('')
        refreshGames()
      })
      .catch((cause: unknown) => showError(toShownError(cause)))
      .finally(() => setIsMutating(false))
  }

  function handleRenameGame(): void {
    if (!selectedServer || !renamingGame || !renameDraft.trim() || isMutating) {
      return
    }
    const candidateName = renameDraft.trim()
    const duplicate = findGameByName(
      remoteGames.map((item) => ({ id: item.gameId, name: item.name })),
      candidateName,
      renamingGame.gameId,
    )
    if (duplicate) {
      showError({ code: null, message: t('game.duplicateName') })
      return
    }
    setIsMutating(true)
    desktopCloud()
      .renameGame(selectedServer.id, renamingGame.gameId, candidateName)
      .then((result) => {
        unwrap(result)
        setRenamingGame(null)
        setRenameDraft('')
        refreshGames()
      })
      .catch((cause: unknown) => showError(toShownError(cause)))
      .finally(() => setIsMutating(false))
  }

  function handleDeleteCloudGame(remote: CloudGameSummary): void {
    if (!selectedServer) {
      return
    }
    Modal.confirm({
      title: t('cloud.deleteGameTitle'),
      content: t('cloud.deleteGameConfirm', { name: remote.name }),
      okText: t('backup.delete'),
      okType: 'danger',
      cancelText: t('common.cancel'),
      onOk: async () => {
        try {
          unwrap(await desktopCloud().deleteGame(selectedServer.id, remote.gameId))
          const linked = bindings.filter(
            (item) =>
              item.serverConfigId === selectedServer.id && item.cloudGameId === remote.gameId,
          )
          for (const binding of linked) {
            unwrap(await desktopCloud().unbindGame(binding.localGameId, selectedServer.id))
          }
          await onRefreshCloud()
          refreshGames()
        } catch (cause: unknown) {
          showError(toShownError(cause))
        }
      },
    })
  }

  function handleConfirmBind(): void {
    if (!selectedServer || !bindingTarget || !bindLocalGameId || isMutating) {
      return
    }
    setIsMutating(true)
    desktopCloud()
      .bindGame(bindLocalGameId, selectedServer.id, bindingTarget.gameId)
      .then(async (result) => {
        unwrap(result)
        setBindingTarget(null)
        setBindLocalGameId(null)
        await onRefreshCloud()
      })
      .catch((cause: unknown) => showError(toShownError(cause)))
      .finally(() => setIsMutating(false))
  }

  function handleUnbind(localGameId: string): void {
    if (!selectedServer || isMutating) {
      return
    }
    setIsMutating(true)
    desktopCloud()
      .unbindGame(localGameId, selectedServer.id)
      .then(async (result) => {
        unwrap(result)
        await onRefreshCloud()
      })
      .catch((cause: unknown) => showError(toShownError(cause)))
      .finally(() => setIsMutating(false))
  }

  function openQuickUpload(): void {
    const firstReady = unboundLocalGames.find((item) => item.rootId !== null) ?? null
    setQuickUploadGameId(firstReady?.id ?? null)
    setIsQuickUploadOpen(true)
  }

  function handleQuickUpload(): void {
    if (!selectedServer || !quickUploadGameId || isMutating) {
      return
    }
    const localGame = games.find((item) => item.id === quickUploadGameId)
    if (!localGame || localGame.rootId === null) {
      return
    }
    setIsMutating(true)
    const matchedRemote = findGameByName(
      remoteGames.map((item) => ({ id: item.gameId, name: item.name })),
      localGame.name,
    )
    const ensureCloudGameId = matchedRemote
      ? Promise.resolve(matchedRemote.id)
      : desktopCloud()
          .createGame(selectedServer.id, localGame.name)
          .then((result) => unwrap(result).gameId)
    ensureCloudGameId
      .then(async (cloudGameId) => {
        unwrap(await desktopCloud().bindGame(localGame.id, selectedServer.id, cloudGameId))
        setIsQuickUploadOpen(false)
        setQuickUploadGameId(null)
        await onRefreshCloud()
        refreshGames()
        onOpenCloudSync({
          localGameId: localGame.id,
          gameName: localGame.name,
          serverConfigId: selectedServer.id,
          serverName: selectedServer.name,
          cloudGameId,
          initialDirection: 'local-to-cloud',
        })
      })
      .catch((cause: unknown) => showError(toShownError(cause)))
      .finally(() => setIsMutating(false))
  }

  function handleUpdateConverters(): void {
    if (!selectedServer || isUpdatingConverters || isMutating) {
      return
    }
    setIsUpdatingConverters(true)
    showError(null)
    desktopCloud()
      .updateConverters(selectedServer.id)
      .then((result) => {
        const catalog = unwrap(result)
        setConverterCatalog(catalog)
        appMessage.show({
          type: 'success',
          content: t('cloud.convertersUpdated', { count: catalog.converters.length }),
          slot: 'cloud-converters',
        })
      })
      .catch((cause: unknown) => showError(toShownError(cause)))
      .finally(() => setIsUpdatingConverters(false))
  }

  function handleSaveConverter(): void {
    if (!selectedServer || !converterTarget || isMutating) {
      return
    }
    setIsMutating(true)
    showError(null)
    desktopCloud()
      .setGameConverter(selectedServer.id, converterTarget.gameId, converterDraft || null)
      .then((result) => {
        unwrap(result)
        setConverterTarget(null)
        setConverterDraft('')
        appMessage.show({
          type: 'success',
          content: t('cloud.converterSaved'),
          slot: 'cloud-converter',
        })
        refreshGames()
      })
      .catch((cause: unknown) => showError(toShownError(cause)))
      .finally(() => setIsMutating(false))
  }

  function handleCancelJob(jobId: string): void {
    desktopCloud()
      .cancelJob(jobId)
      .then((result) => {
        const updated = unwrap(result)
        setJobs((items) => items.map((item) => (item.jobId === updated.jobId ? updated : item)))
      })
      .catch((cause: unknown) => showError(toShownError(cause)))
  }

  return (
    <div className="library-stack">
      <div className="library-section-heading">
        <h2>{t('cloud.servers')}</h2>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          disabled={isDisabled}
          onClick={() => onOpenServerDialog(null)}
        >
          {t('cloud.addServer')}
        </Button>
      </div>

      {servers.length ? (
        <div className="cloud-server-grid">
          {servers.map((server) => {
            const isSelected = server.id === selectedServer?.id
            return (
              <Card
                key={server.id}
                className={`cloud-server-card${isSelected ? ' is-selected' : ''}`}
                onClick={() => setSelectedServerId(server.id)}
              >
                <div className="cloud-server-card-head">
                  <div className="cloud-server-title">
                    <CloudServerOutlined />
                    <strong>{server.name}</strong>
                    <Tag color={server.hasToken ? 'green' : 'default'}>
                      {server.hasToken ? t('cloud.tokenSaved') : t('cloud.tokenMissing')}
                    </Tag>
                  </div>
                  <div
                    className="cloud-server-actions"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <Button
                      size="small"
                      icon={<ApiOutlined />}
                      loading={testingId === server.id}
                      disabled={isDisabled || !server.hasToken}
                      onClick={() => handleTestServer(server)}
                    >
                      {t('cloud.testConnection')}
                    </Button>
                    <Button
                      size="small"
                      icon={<EditOutlined />}
                      disabled={isDisabled}
                      onClick={() => onOpenServerDialog(server)}
                    >
                      {t('cloud.editServer')}
                    </Button>
                    <Button
                      size="small"
                      danger
                      icon={<DeleteOutlined />}
                      disabled={isDisabled}
                      onClick={() => handleDeleteServer(server)}
                    />
                  </div>
                </div>
                <p className="cloud-server-url">{server.baseUrl}</p>
                {server.isInsecureHttp ? (
                  <Notice tone="warning" text={t('cloud.insecureHttpWarning')} action={null} />
                ) : null}
              </Card>
            )
          })}
        </div>
      ) : (
        <Card>
          <Empty description={t('cloud.noServers')} />
        </Card>
      )}

      {selectedServer ? (
        <>
          <div className="library-section-heading">
            <h2>
              {t('cloud.remoteGames')} · {selectedServer.name}
            </h2>
            <div className="cloud-inline-actions">
              <Button
                icon={<ReloadOutlined />}
                loading={isLoadingGames}
                disabled={isDisabled}
                onClick={refreshGames}
              >
                {t('cloud.rescan')}
              </Button>
              {converterCatalog?.canUpdate ? (
                <Button
                  icon={<SyncOutlined />}
                  loading={isUpdatingConverters}
                  disabled={isDisabled || !selectedServer.hasToken}
                  onClick={handleUpdateConverters}
                >
                  {t('cloud.convertersUpdate')}
                </Button>
              ) : null}
              <Button
                type="primary"
                icon={<CloudUploadOutlined />}
                disabled={isDisabled || !selectedServer.hasToken || !hasReadyUnboundLocalGame}
                onClick={openQuickUpload}
              >
                {t('cloud.quickUploadLocal')}
              </Button>
              <Button
                icon={<PlusOutlined />}
                disabled={isDisabled || !selectedServer.hasToken}
                onClick={() => {
                  setNewGameName('')
                  setIsCreateOpen(true)
                }}
              >
                {t('cloud.createGame')}
              </Button>
            </div>
          </div>

          <Card>
            {isLoadingGames ? (
              <Skeleton active paragraph={{ rows: 4 }} />
            ) : remoteGames.length ? (
              <div className="cloud-game-list">
                {remoteGames.map((remote) => {
                  const binding =
                    bindings.find(
                      (item) =>
                        item.serverConfigId === selectedServer.id &&
                        item.cloudGameId === remote.gameId,
                    ) ?? null
                  const localGame = binding
                    ? (games.find((item) => item.id === binding.localGameId) ?? null)
                    : null
                  const converterLabel = remote.converterId
                    ? (converterCatalog?.converters.find((item) => item.id === remote.converterId)
                        ?.name ?? remote.converterId)
                    : null
                  return (
                    <div key={remote.gameId} className="cloud-game-row">
                      <div className="cloud-game-meta">
                        <div className="cloud-game-title-row">
                          <strong>{remote.name}</strong>
                          <Tag>{t('cloud.revision', { revision: remote.revision })}</Tag>
                          {converterLabel ? (
                            <Tag color="purple">
                              {t('cloud.converterEnabledTag', { name: converterLabel })}
                            </Tag>
                          ) : null}
                          {localGame ? (
                            <Tag color="blue">{t('cloud.boundTo', { name: localGame.name })}</Tag>
                          ) : (
                            <Tag>{t('cloud.unbound')}</Tag>
                          )}
                        </div>
                        <small>
                          {t('cloud.fileSummary', {
                            count: remote.fileCount,
                            size: formatBytes(remote.totalBytes),
                          })}{' '}
                          · {formatShortDateTime(remote.updatedAt)}
                        </small>
                      </div>
                      <div className="cloud-inline-actions">
                        {localGame ? (
                          <>
                            <Button
                              type="primary"
                              size="small"
                              icon={<CloudUploadOutlined />}
                              disabled={isDisabled || localGame.rootId === null}
                              onClick={() =>
                                onOpenCloudSync({
                                  localGameId: localGame.id,
                                  gameName: localGame.name,
                                  serverConfigId: selectedServer.id,
                                  serverName: selectedServer.name,
                                  cloudGameId: remote.gameId,
                                  initialDirection: 'local-to-cloud',
                                })
                              }
                            >
                              {t('cloud.syncToCloud')}
                            </Button>
                            <Button
                              size="small"
                              icon={<CloudDownloadOutlined />}
                              disabled={isDisabled || localGame.rootId === null}
                              onClick={() =>
                                onOpenCloudSync({
                                  localGameId: localGame.id,
                                  gameName: localGame.name,
                                  serverConfigId: selectedServer.id,
                                  serverName: selectedServer.name,
                                  cloudGameId: remote.gameId,
                                  initialDirection: 'cloud-to-local',
                                })
                              }
                            >
                              {t('cloud.syncFromCloud')}
                            </Button>
                            <Button
                              size="small"
                              disabled={isMutating}
                              onClick={() => handleUnbind(localGame.id)}
                            >
                              {t('cloud.unbindGame')}
                            </Button>
                          </>
                        ) : (
                          <>
                            <Button
                              type="primary"
                              size="small"
                              icon={<DownloadOutlined />}
                              disabled={isDisabled}
                              onClick={() => onImportCloudGame(selectedServer.id, remote)}
                            >
                              {t('cloud.importGame')}
                            </Button>
                            <Button
                              size="small"
                              icon={<LinkOutlined />}
                              disabled={isDisabled || games.length === 0}
                              onClick={() => {
                                setBindingTarget(remote)
                                setBindLocalGameId(games[0]?.id ?? null)
                              }}
                            >
                              {t('cloud.bindGame')}
                            </Button>
                          </>
                        )}
                        <Button
                          size="small"
                          icon={<SwapOutlined />}
                          disabled={isDisabled || !selectedServer.hasToken}
                          onClick={() => {
                            setConverterTarget(remote)
                            setConverterDraft(remote.converterId ?? '')
                          }}
                        >
                          {t('cloud.converterSetting')}
                        </Button>
                        <Button
                          size="small"
                          icon={<HistoryOutlined />}
                          disabled={isDisabled}
                          onClick={() =>
                            onOpenCloudBackups({
                              serverConfigId: selectedServer.id,
                              serverName: selectedServer.name,
                              cloudGameId: remote.gameId,
                              gameName: remote.name,
                              currentRevision: remote.revision,
                              localGameId: localGame?.id ?? null,
                              hasLocalRoot: Boolean(localGame?.rootId),
                            })
                          }
                        >
                          {t('cloud.backupsAction')}
                        </Button>
                        <Button
                          size="small"
                          icon={<EditOutlined />}
                          disabled={isDisabled}
                          onClick={() => {
                            setRenamingGame(remote)
                            setRenameDraft(remote.name)
                          }}
                        />
                        <Button
                          size="small"
                          danger
                          icon={<DeleteOutlined />}
                          disabled={isDisabled}
                          onClick={() => handleDeleteCloudGame(remote)}
                        />
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <Empty description={t('cloud.noRemoteGames')}>
                {selectedServer.hasToken && hasReadyUnboundLocalGame ? (
                  <div className="cloud-empty-action">
                    <Button
                      type="primary"
                      icon={<CloudUploadOutlined />}
                      disabled={isDisabled}
                      onClick={openQuickUpload}
                    >
                      {t('cloud.quickUploadLocal')}
                    </Button>
                  </div>
                ) : null}
              </Empty>
            )}
          </Card>
        </>
      ) : null}

      <div className="library-section-heading">
        <h2>{t('cloud.jobs')}</h2>
      </div>
      <Card>
        {jobs.length ? (
          <div className="cloud-job-list">
            {jobs.map((job) => {
              const localName =
                games.find((item) => item.id === job.localGameId)?.name ?? t('common.unknown')
              const serverName =
                servers.find((item) => item.id === job.serverConfigId)?.name ?? t('common.unknown')
              const percent =
                job.totalBytes > 0
                  ? Math.min(100, Math.round((job.transferredBytes / job.totalBytes) * 100))
                  : job.status === 'succeeded'
                    ? 100
                    : 0
              return (
                <div key={job.jobId} className="cloud-job-card">
                  <div className="cloud-job-head">
                    <strong>
                      {localName} ·{' '}
                      {job.direction === 'local-to-cloud'
                        ? t('cloud.directionUpload')
                        : t('cloud.directionDownload')}{' '}
                      ({serverName})
                    </strong>
                    <div className="cloud-inline-actions">
                      <span>{t(`cloud.stage.${job.stage}`)}</span>
                      {job.status === 'running' ? (
                        <Button
                          size="small"
                          danger
                          icon={<StopOutlined />}
                          onClick={() => handleCancelJob(job.jobId)}
                        >
                          {t('cloud.cancelSync')}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  <Progress
                    percent={percent}
                    status={
                      job.status === 'failed'
                        ? 'exception'
                        : job.status === 'succeeded'
                          ? 'success'
                          : job.status === 'cancelled'
                            ? 'normal'
                            : 'active'
                    }
                  />
                  <small>
                    {job.completedFiles}/{job.totalFiles} · {formatBytes(job.transferredBytes)} /{' '}
                    {formatBytes(job.totalBytes)} · {formatShortDateTime(job.updatedAt)}
                  </small>
                  {job.conversion ? (
                    <Tag
                      color={
                        job.conversion.status === 'succeeded'
                          ? 'green'
                          : job.conversion.status === 'partial'
                            ? 'orange'
                            : 'red'
                      }
                    >
                      {formatCloudConversionText(job.conversion, t)}
                    </Tag>
                  ) : null}
                </div>
              )
            })}
          </div>
        ) : (
          <Empty description={t('cloud.noJobs')} />
        )}
      </Card>

      <Modal
        open={isCreateOpen}
        title={t('cloud.createGame')}
        okText={t('common.save')}
        cancelText={t('common.cancel')}
        confirmLoading={isMutating}
        okButtonProps={{ disabled: !newGameName.trim() }}
        destroyOnHidden
        onOk={handleCreateGame}
        onCancel={() => setIsCreateOpen(false)}
      >
        <label className="library-field">
          {t('cloud.createGameName')}
          <Input
            size="large"
            value={newGameName}
            maxLength={128}
            onChange={(event) => setNewGameName(event.target.value)}
            onPressEnter={handleCreateGame}
          />
        </label>
      </Modal>

      <Modal
        open={renamingGame !== null}
        title={t('cloud.renameGame')}
        okText={t('common.save')}
        cancelText={t('common.cancel')}
        confirmLoading={isMutating}
        okButtonProps={{ disabled: !renameDraft.trim() }}
        destroyOnHidden
        onOk={handleRenameGame}
        onCancel={() => setRenamingGame(null)}
      >
        <label className="library-field">
          {t('game.name')}
          <Input
            size="large"
            value={renameDraft}
            maxLength={128}
            onChange={(event) => setRenameDraft(event.target.value)}
            onPressEnter={handleRenameGame}
          />
        </label>
      </Modal>

      <Modal
        open={bindingTarget !== null}
        title={t('cloud.bindGame')}
        okText={t('game.link')}
        cancelText={t('common.cancel')}
        confirmLoading={isMutating}
        okButtonProps={{ disabled: !bindLocalGameId }}
        destroyOnHidden
        onOk={handleConfirmBind}
        onCancel={() => setBindingTarget(null)}
      >
        <label className="library-field">
          {t('cloud.selectLocalGame')}
          <Select
            size="large"
            value={bindLocalGameId}
            options={games.map((gameItem) => ({ value: gameItem.id, label: gameItem.name }))}
            onChange={(value) => setBindLocalGameId(value)}
          />
        </label>
      </Modal>

      <Modal
        open={isQuickUploadOpen}
        title={t('cloud.quickUploadLocal')}
        okText={t('cloud.syncToCloud')}
        cancelText={t('common.cancel')}
        confirmLoading={isMutating}
        okButtonProps={{ disabled: !quickUploadGameId }}
        destroyOnHidden
        onOk={handleQuickUpload}
        onCancel={() => setIsQuickUploadOpen(false)}
      >
        <label className="library-field">
          {t('cloud.selectLocalGame')}
          <Select
            size="large"
            value={quickUploadGameId}
            options={unboundLocalGames.map((gameItem) => ({
              value: gameItem.id,
              disabled: gameItem.rootId === null,
              label:
                gameItem.rootId === null
                  ? `${gameItem.name} · ${t('game.noFolder')}`
                  : gameItem.name,
            }))}
            onChange={(value) => setQuickUploadGameId(value)}
          />
        </label>
      </Modal>
      <Modal
        open={converterTarget !== null}
        title={t('cloud.converterModalTitle')}
        okText={t('common.save')}
        cancelText={t('common.cancel')}
        confirmLoading={isMutating}
        destroyOnHidden
        onOk={handleSaveConverter}
        onCancel={() => setConverterTarget(null)}
      >
        <div className="cloud-dialog-form">
          {!converterCatalog || converterCatalog.converters.length === 0 ? (
            <Notice tone="warning" text={t('cloud.converterUnavailableHint')} action={null} />
          ) : null}
          <label className="library-field">
            {t('cloud.converterSetting')}
            <Select
              size="large"
              value={converterDraft}
              options={[
                { value: '', label: t('cloud.converterDisabled') },
                ...(converterCatalog?.converters ?? []).map((item) => ({
                  value: item.id,
                  label: item.version ? `${item.name} (${item.version})` : item.name,
                })),
                ...(converterTarget?.converterId &&
                !(converterCatalog?.converters ?? []).some(
                  (item) => item.id === converterTarget.converterId,
                )
                  ? [{ value: converterTarget.converterId, label: converterTarget.converterId }]
                  : []),
              ]}
              onChange={(value) => setConverterDraft(value)}
            />
          </label>
        </div>
      </Modal>
    </div>
  )
}
