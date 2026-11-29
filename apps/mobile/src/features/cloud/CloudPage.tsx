import { useCallback, useEffect, useState } from 'react'
import { Button, Input, ProgressBar, SpinLoading } from 'antd-mobile'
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
import { ErrorText, Notice, useT } from '@savedata-sync/shared/ui'
import type { AppMessage } from '../../app/app-message'
import type { ShowFailure } from '../../app/failure-message'
import type { Confirmation } from '../../app/navigation-types'
import { ChoiceField } from '../../components/ChoiceField'
import { EmptyState } from '../../components/EmptyState'
import { Panel } from '../../components/Panel'
import { Sheet } from '../../components/Sheet'
import { androidCloud } from '../../platform/cloud'
import type { CloudStoreSnapshot, CloudSyncJobState } from '../../platform/cloud-bridge'
import { formatCloudConversionText } from './cloud-conversion-text'
import type { CloudBackupsTarget } from './CloudBackupsSheet'
import type { CloudSyncTarget } from './CloudSyncSheet'

/** {@link CloudPage} 的参数。 */
export interface CloudPageProps {
  /** 本机游戏列表。 */
  readonly games: readonly LibraryGame[]
  /** 移动端云服务器与关联快照。 */
  readonly cloudSnapshot: CloudStoreSnapshot
  /** 是否禁用操作。 */
  readonly isDisabled: boolean
  readonly appMessage: AppMessage
  readonly showError: ShowFailure
  /** 发起确认弹窗。 */
  readonly onConfirm: (confirmation: Confirmation) => void
  /** 刷新云配置快照。 */
  readonly onRefreshCloud: () => Promise<void>
  /** 拉取云端游戏列表后同步入本机游戏库。 */
  readonly onRemoteGamesLoaded: (
    serverConfigId: string,
    remoteGames: readonly CloudGameSummary[],
  ) => Promise<void>
  /** 移除云服务器并清理未指定本地目录的占位游戏。 */
  readonly onRemoveServer: (server: CloudServerView) => Promise<void>
  /** 打开添加或编辑云服务器弹层。 */
  readonly onOpenServerDialog: (server: CloudServerView | null) => void
  /** 打开云同步预览弹层。 */
  readonly onOpenCloudSync: (target: CloudSyncTarget) => void
  /** 打开云端历史备份弹层。 */
  readonly onOpenCloudBackups: (target: CloudBackupsTarget) => void
  /** 导入云端游戏到本机。 */
  readonly onImportCloudGame: (serverConfigId: string, remoteGame: CloudGameSummary) => void
  /** 向主界面登记返回键关闭当前子弹层的回调。 */
  readonly onOverlayChange: (close: (() => void) | null) => void
}

/** 移动端云同步主页：管理云服务器、云端游戏、存档转换工具、同步任务和历史记录。 */
export function CloudPage({
  games,
  cloudSnapshot,
  isDisabled,
  appMessage,
  showError,
  onConfirm,
  onRefreshCloud,
  onRemoteGamesLoaded,
  onRemoveServer,
  onOpenServerDialog,
  onOpenCloudSync,
  onOpenCloudBackups,
  onImportCloudGame,
  onOverlayChange,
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
  const [bindLocalGameId, setBindLocalGameId] = useState('')
  const [isQuickUploadOpen, setIsQuickUploadOpen] = useState(false)
  const [quickUploadGameId, setQuickUploadGameId] = useState('')
  const [converterCatalog, setConverterCatalog] = useState<CloudConverterCatalog | null>(null)
  const [isUpdatingConverters, setIsUpdatingConverters] = useState(false)
  const [converterTarget, setConverterTarget] = useState<CloudGameSummary | null>(null)
  const [converterDraft, setConverterDraft] = useState('')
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
  const readyUnboundLocalGames = unboundLocalGames.filter((item) => item.rootId !== null)
  const hasOverlayOpen =
    isCreateOpen ||
    renamingGame !== null ||
    bindingTarget !== null ||
    isQuickUploadOpen ||
    converterTarget !== null

  useEffect(() => {
    if (!hasOverlayOpen) {
      return
    }
    onOverlayChange(() => {
      if (isMutating) {
        return
      }
      setIsCreateOpen(false)
      setRenamingGame(null)
      setBindingTarget(null)
      setIsQuickUploadOpen(false)
      setConverterTarget(null)
    })
    return () => onOverlayChange(null)
  }, [hasOverlayOpen, isMutating, onOverlayChange])

  const refreshGames = useCallback(() => {
    setGamesRefreshNonce((value) => value + 1)
  }, [])

  useEffect(() => {
    if (!resolvedServerId || !gamesRequestKey) {
      return
    }
    let isCurrent = true
    androidCloud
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
    androidCloud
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
      androidCloud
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
          /* 任务列表查询失败时不阻塞页面主交互。 */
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
    androidCloud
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
    onConfirm({
      title: t('cloud.deleteServerTitle'),
      text: t('cloud.deleteServerConfirm', { name: server.name }),
      okText: t('backup.delete'),
      okType: 'danger',
      work: async () => {
        await onRemoveServer(server)
        appMessage.show({
          type: 'success',
          content: t('cloud.serverDeleted'),
          slot: 'cloud-server',
        })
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
    androidCloud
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
    androidCloud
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
    onConfirm({
      title: t('cloud.deleteGameTitle'),
      text: t('cloud.deleteGameConfirm', { name: remote.name }),
      okText: t('backup.delete'),
      okType: 'danger',
      work: async () => {
        unwrap(await androidCloud.deleteGame(selectedServer.id, remote.gameId))
        const linked = bindings.filter(
          (item) => item.serverConfigId === selectedServer.id && item.cloudGameId === remote.gameId,
        )
        for (const binding of linked) {
          unwrap(await androidCloud.unbindGame(binding.localGameId, selectedServer.id))
        }
        await onRefreshCloud()
        refreshGames()
      },
    })
  }

  function handleConfirmBind(): void {
    if (!selectedServer || !bindingTarget || !bindLocalGameId || isMutating) {
      return
    }
    setIsMutating(true)
    androidCloud
      .bindGame(bindLocalGameId, selectedServer.id, bindingTarget.gameId)
      .then(async (result) => {
        unwrap(result)
        setBindingTarget(null)
        setBindLocalGameId('')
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
    androidCloud
      .unbindGame(localGameId, selectedServer.id)
      .then(async (result) => {
        unwrap(result)
        await onRefreshCloud()
      })
      .catch((cause: unknown) => showError(toShownError(cause)))
      .finally(() => setIsMutating(false))
  }

  function openQuickUpload(): void {
    const firstReady = readyUnboundLocalGames[0] ?? null
    setQuickUploadGameId(firstReady?.id ?? '')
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
      : androidCloud
          .createGame(selectedServer.id, localGame.name)
          .then((result) => unwrap(result).gameId)
    ensureCloudGameId
      .then(async (cloudGameId) => {
        unwrap(await androidCloud.bindGame(localGame.id, selectedServer.id, cloudGameId))
        setIsQuickUploadOpen(false)
        setQuickUploadGameId('')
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
    androidCloud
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
    androidCloud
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
    androidCloud
      .cancelJob(jobId)
      .then((result) => {
        const updated = unwrap(result)
        setJobs((items) => items.map((item) => (item.jobId === updated.jobId ? updated : item)))
      })
      .catch((cause: unknown) => showError(toShownError(cause)))
  }

  return (
    <div className="cloud-stack">
      <div className="cloud-section-heading">
        <h2>{t('cloud.servers')}</h2>
        <Button
          size="small"
          color="primary"
          disabled={isDisabled}
          onClick={() => onOpenServerDialog(null)}
        >
          <PlusOutlined /> {t('cloud.addServer')}
        </Button>
      </div>

      {servers.length ? (
        <div className="cloud-stack">
          {servers.map((server) => {
            const isSelected = server.id === selectedServer?.id
            return (
              <div
                key={server.id}
                role="button"
                tabIndex={0}
                className={`cloud-card-item${isSelected ? ' is-selected' : ''}`}
                onClick={() => setSelectedServerId(server.id)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    setSelectedServerId(server.id)
                  }
                }}
              >
                <div className="cloud-card-head">
                  <div className="cloud-card-title">
                    <CloudServerOutlined />
                    <strong>{server.name}</strong>
                    <span className={`cloud-tag${server.hasToken ? ' is-ok' : ''}`}>
                      {server.hasToken ? t('cloud.tokenSaved') : t('cloud.tokenMissing')}
                    </span>
                  </div>
                </div>
                <p className="cloud-server-url">{server.baseUrl}</p>
                {server.isInsecureHttp ? (
                  <Notice tone="warning" text={t('cloud.insecureHttpWarning')} action={null} />
                ) : null}
                <div className="cloud-inline-actions" onClick={(event) => event.stopPropagation()}>
                  <Button
                    size="small"
                    loading={testingId === server.id}
                    disabled={isDisabled || !server.hasToken}
                    onClick={() => handleTestServer(server)}
                  >
                    <ApiOutlined /> {t('cloud.testConnection')}
                  </Button>
                  <Button
                    size="small"
                    disabled={isDisabled}
                    onClick={() => onOpenServerDialog(server)}
                  >
                    <EditOutlined /> {t('cloud.editServer')}
                  </Button>
                  <Button
                    size="small"
                    color="danger"
                    disabled={isDisabled}
                    onClick={() => handleDeleteServer(server)}
                  >
                    <DeleteOutlined />
                  </Button>
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <Panel>
          <EmptyState description={t('cloud.noServers')} />
        </Panel>
      )}

      {selectedServer ? (
        <>
          <div className="cloud-section-heading">
            <h2>
              {t('cloud.remoteGames')} · {selectedServer.name}
            </h2>
            <div className="cloud-inline-actions">
              <Button
                size="small"
                loading={isLoadingGames}
                disabled={isDisabled}
                onClick={refreshGames}
              >
                <ReloadOutlined /> {t('cloud.rescan')}
              </Button>
              {converterCatalog?.canUpdate ? (
                <Button
                  size="small"
                  loading={isUpdatingConverters}
                  disabled={isDisabled || !selectedServer.hasToken}
                  onClick={handleUpdateConverters}
                >
                  <SyncOutlined /> {t('cloud.convertersUpdate')}
                </Button>
              ) : null}
              <Button
                size="small"
                color="primary"
                disabled={
                  isDisabled || !selectedServer.hasToken || readyUnboundLocalGames.length === 0
                }
                onClick={openQuickUpload}
              >
                <CloudUploadOutlined /> {t('cloud.quickUploadLocal')}
              </Button>
              <Button
                size="small"
                disabled={isDisabled || !selectedServer.hasToken}
                onClick={() => {
                  setNewGameName('')
                  setIsCreateOpen(true)
                }}
              >
                <PlusOutlined /> {t('cloud.createGame')}
              </Button>
            </div>
          </div>

          {isLoadingGames ? (
            <Panel>
              <SpinLoading />
            </Panel>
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
                      <div className="cloud-card-title">
                        <strong>{remote.name}</strong>
                        <span className="cloud-tag">
                          {t('cloud.revision', { revision: remote.revision })}
                        </span>
                        {converterLabel ? (
                          <span className="cloud-tag is-accent">
                            {t('cloud.converterEnabledTag', { name: converterLabel })}
                          </span>
                        ) : null}
                        {localGame ? (
                          <span className="cloud-tag is-accent">
                            {t('cloud.boundTo', { name: localGame.name })}
                          </span>
                        ) : (
                          <span className="cloud-tag">{t('cloud.unbound')}</span>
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
                            size="small"
                            color="primary"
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
                            <CloudUploadOutlined /> {t('cloud.syncToCloud')}
                          </Button>
                          <Button
                            size="small"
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
                            <CloudDownloadOutlined /> {t('cloud.syncFromCloud')}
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
                            size="small"
                            color="primary"
                            disabled={isDisabled}
                            onClick={() => onImportCloudGame(selectedServer.id, remote)}
                          >
                            <DownloadOutlined /> {t('cloud.importGame')}
                          </Button>
                          <Button
                            size="small"
                            disabled={isDisabled || games.length === 0}
                            onClick={() => {
                              setBindingTarget(remote)
                              setBindLocalGameId(games[0]?.id ?? '')
                            }}
                          >
                            <LinkOutlined /> {t('cloud.bindGame')}
                          </Button>
                        </>
                      )}
                      <Button
                        size="small"
                        disabled={isDisabled || !selectedServer.hasToken}
                        onClick={() => {
                          setConverterTarget(remote)
                          setConverterDraft(remote.converterId ?? '')
                        }}
                      >
                        <SwapOutlined /> {t('cloud.converterSetting')}
                      </Button>
                      <Button
                        size="small"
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
                        <HistoryOutlined /> {t('cloud.backupsAction')}
                      </Button>
                      <Button
                        size="small"
                        disabled={isDisabled}
                        onClick={() => {
                          setRenamingGame(remote)
                          setRenameDraft(remote.name)
                        }}
                      >
                        <EditOutlined />
                      </Button>
                      <Button
                        size="small"
                        color="danger"
                        disabled={isDisabled}
                        onClick={() => handleDeleteCloudGame(remote)}
                      >
                        <DeleteOutlined />
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <Panel>
              <EmptyState description={t('cloud.noRemoteGames')} />
              {selectedServer.hasToken && readyUnboundLocalGames.length > 0 ? (
                <div className="cloud-sheet-footer">
                  <Button color="primary" block disabled={isDisabled} onClick={openQuickUpload}>
                    <CloudUploadOutlined /> {t('cloud.quickUploadLocal')}
                  </Button>
                </div>
              ) : null}
            </Panel>
          )}
        </>
      ) : null}

      <div className="cloud-section-heading">
        <h2>{t('cloud.jobs')}</h2>
      </div>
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
                <div className="cloud-card-head">
                  <strong>
                    {localName} ·{' '}
                    {job.direction === 'local-to-cloud'
                      ? t('cloud.directionUpload')
                      : t('cloud.directionDownload')}{' '}
                    ({serverName})
                  </strong>
                  <div className="cloud-inline-actions">
                    <small>{t(`cloud.stage.${job.stage}`)}</small>
                    {job.status === 'running' ? (
                      <Button
                        size="small"
                        color="danger"
                        onClick={() => handleCancelJob(job.jobId)}
                      >
                        <StopOutlined /> {t('cloud.cancelSync')}
                      </Button>
                    ) : null}
                  </div>
                </div>
                <ProgressBar percent={percent} />
                {job.conversion ? (
                  job.conversion.status === 'succeeded' ? (
                    <span className="cloud-tag is-ok">
                      {formatCloudConversionText(job.conversion, t)}
                    </span>
                  ) : (
                    <Notice
                      tone="warning"
                      text={formatCloudConversionText(job.conversion, t)}
                      action={null}
                    />
                  )
                ) : null}
                {job.error ? (
                  <Notice
                    tone="error"
                    text={<ErrorText error={job.error} context={null} />}
                    action={null}
                  />
                ) : null}
              </div>
            )
          })}
        </div>
      ) : (
        <Panel>
          <EmptyState description={t('cloud.noJobs')} />
        </Panel>
      )}

      <Sheet
        isOpen={isCreateOpen}
        title={t('cloud.createGame')}
        isBusy={isMutating}
        onClose={() => setIsCreateOpen(false)}
      >
        <div className="cloud-stack">
          <label className="field">
            {t('cloud.createGameName')}
            <Input
              value={newGameName}
              maxLength={128}
              disabled={isMutating}
              onChange={setNewGameName}
            />
          </label>
          <div className="cloud-sheet-footer">
            <Button disabled={isMutating} onClick={() => setIsCreateOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              color="primary"
              loading={isMutating}
              disabled={!newGameName.trim()}
              onClick={handleCreateGame}
            >
              {t('common.save')}
            </Button>
          </div>
        </div>
      </Sheet>

      <Sheet
        isOpen={renamingGame !== null}
        title={t('cloud.renameGame')}
        isBusy={isMutating}
        onClose={() => setRenamingGame(null)}
      >
        <div className="cloud-stack">
          <label className="field">
            {t('game.name')}
            <Input
              value={renameDraft}
              maxLength={128}
              disabled={isMutating}
              onChange={setRenameDraft}
            />
          </label>
          <div className="cloud-sheet-footer">
            <Button disabled={isMutating} onClick={() => setRenamingGame(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              color="primary"
              loading={isMutating}
              disabled={!renameDraft.trim()}
              onClick={handleRenameGame}
            >
              {t('common.save')}
            </Button>
          </div>
        </div>
      </Sheet>

      <Sheet
        isOpen={bindingTarget !== null}
        title={t('cloud.bindGame')}
        isBusy={isMutating}
        onClose={() => setBindingTarget(null)}
      >
        <div className="cloud-stack">
          <ChoiceField
            label={t('cloud.selectLocalGame')}
            value={bindLocalGameId}
            isDisabled={isMutating}
            options={games.map((item) => ({ value: item.id, label: item.name }))}
            onChange={setBindLocalGameId}
          />
          <div className="cloud-sheet-footer">
            <Button disabled={isMutating} onClick={() => setBindingTarget(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              color="primary"
              loading={isMutating}
              disabled={!bindLocalGameId}
              onClick={handleConfirmBind}
            >
              {t('common.save')}
            </Button>
          </div>
        </div>
      </Sheet>

      <Sheet
        isOpen={isQuickUploadOpen}
        title={t('cloud.quickUploadLocal')}
        isBusy={isMutating}
        onClose={() => setIsQuickUploadOpen(false)}
      >
        <div className="cloud-stack">
          <ChoiceField
            label={t('cloud.selectLocalGame')}
            value={quickUploadGameId}
            isDisabled={isMutating}
            options={readyUnboundLocalGames.map((item) => ({ value: item.id, label: item.name }))}
            onChange={setQuickUploadGameId}
          />
          <div className="cloud-sheet-footer">
            <Button disabled={isMutating} onClick={() => setIsQuickUploadOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              color="primary"
              loading={isMutating}
              disabled={!quickUploadGameId}
              onClick={handleQuickUpload}
            >
              {t('cloud.syncToCloud')}
            </Button>
          </div>
        </div>
      </Sheet>

      <Sheet
        isOpen={converterTarget !== null}
        title={t('cloud.converterModalTitle')}
        isBusy={isMutating}
        onClose={() => setConverterTarget(null)}
      >
        <div className="cloud-stack">
          {converterCatalog && converterCatalog.converters.length === 0 ? (
            <p className="muted">{t('cloud.converterUnavailableHint')}</p>
          ) : null}
          <ChoiceField
            label={t('cloud.converterSetting')}
            value={converterDraft}
            isDisabled={isMutating}
            options={[
              { value: '', label: t('cloud.converterDisabled') },
              ...(converterCatalog?.converters ?? []).map((item) => ({
                value: item.id,
                label: item.version ? `${item.name} (${item.version})` : item.name,
              })),
            ]}
            onChange={setConverterDraft}
          />
          <div className="cloud-sheet-footer">
            <Button disabled={isMutating} onClick={() => setConverterTarget(null)}>
              {t('common.cancel')}
            </Button>
            <Button color="primary" loading={isMutating} onClick={handleSaveConverter}>
              {t('common.save')}
            </Button>
          </div>
        </div>
      </Sheet>
    </div>
  )
}
