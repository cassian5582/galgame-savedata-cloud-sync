import { useEffect, useState } from 'react'
import { Button, ProgressBar, SpinLoading } from 'antd-mobile'
import {
  DeleteOutlined,
  DownloadOutlined,
  HistoryOutlined,
  RollbackOutlined,
} from '@ant-design/icons'
import { formatBytes, formatShortDateTime, toShownError, unwrap } from '@savedata-sync/shared'
import type { CloudBackupList, ShownError, SyncBackupManifest } from '@savedata-sync/shared'
import { BackupFiles, Notice, SyncPlanSummary, useT } from '@savedata-sync/shared/ui'
import type { AppMessage } from '../../app/app-message'
import type { ShowFailure } from '../../app/failure-message'
import type { Confirmation } from '../../app/navigation-types'
import { Sheet } from '../../components/Sheet'
import { androidCloud } from '../../platform/cloud'
import type { CloudSyncJobState, CloudSyncPreview } from '../../platform/cloud-bridge'

/** 打开云端历史备份弹层所需的目标信息。 */
export interface CloudBackupsTarget {
  readonly serverConfigId: string
  readonly serverName: string
  readonly cloudGameId: string
  readonly gameName: string
  readonly currentRevision: number
  readonly localGameId: string | null
  readonly hasLocalRoot: boolean
}

/** {@link CloudBackupsSheet} 的参数。 */
export interface CloudBackupsSheetProps {
  /** 要查看备份的目标；为 null 时关闭弹层。 */
  readonly target: CloudBackupsTarget | null
  readonly appMessage: AppMessage
  readonly showError: ShowFailure
  /** 发起确认弹窗。 */
  readonly onConfirm: (confirmation: Confirmation) => void
  /** 关闭弹层。 */
  readonly onClose: () => void
  /** 删除或回滚改变列表后触发。 */
  readonly onChanged: () => Promise<void> | void
}

/** 移动端浏览云端游戏历史备份、恢复到本机、云端回滚与删除的底部弹层。 */
export function CloudBackupsSheet({
  target,
  appMessage,
  showError,
  onConfirm,
  onClose,
  onChanged,
}: CloudBackupsSheetProps): React.JSX.Element {
  const t = useT()
  const [listing, setListing] = useState<CloudBackupList | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [manifest, setManifest] = useState<SyncBackupManifest | null>(null)
  const [manifestError, setManifestError] = useState<ShownError | null>(null)
  const [isLoadingList, setIsLoadingList] = useState(false)
  const [isLoadingManifest, setIsLoadingManifest] = useState(false)
  const [restorePreview, setRestorePreview] = useState<CloudSyncPreview | null>(null)
  const [restoreJob, setRestoreJob] = useState<CloudSyncJobState | null>(null)
  const [isBusy, setIsBusy] = useState(false)
  const [reloadNonce, setReloadNonce] = useState(0)

  const targetKey = target ? `${target.serverConfigId}:${target.cloudGameId}` : ''
  const [syncedKey, setSyncedKey] = useState(targetKey)
  if (syncedKey !== targetKey) {
    setSyncedKey(targetKey)
    setListing(null)
    setSelectedId(null)
    setManifest(null)
    setManifestError(null)
    setIsLoadingList(Boolean(target))
    setIsLoadingManifest(false)
    setRestorePreview(null)
    setRestoreJob(null)
    setIsBusy(false)
    setReloadNonce(0)
  }

  useEffect(() => {
    if (!target) {
      return
    }
    let isCurrent = true
    androidCloud
      .listBackups(target.serverConfigId, target.cloudGameId)
      .then((result) => {
        if (!isCurrent) {
          return
        }
        const list = unwrap(result)
        setListing(list)
        setSelectedId((previous) =>
          previous && list.complete.some((item) => item.backupId === previous)
            ? previous
            : (list.complete[0]?.backupId ?? null),
        )
      })
      .catch((cause: unknown) => {
        if (isCurrent) {
          showError(toShownError(cause))
        }
      })
      .finally(() => {
        if (isCurrent) {
          setIsLoadingList(false)
        }
      })
    return () => {
      isCurrent = false
    }
  }, [target, reloadNonce, showError])

  useEffect(() => {
    if (!target || !selectedId) {
      return
    }
    let isCurrent = true
    androidCloud
      .backupManifest(target.serverConfigId, target.cloudGameId, selectedId)
      .then((result) => {
        if (isCurrent) {
          setManifest(unwrap(result))
          setManifestError(null)
        }
      })
      .catch((cause: unknown) => {
        if (isCurrent) {
          setManifest(null)
          setManifestError(toShownError(cause))
        }
      })
      .finally(() => {
        if (isCurrent) {
          setIsLoadingManifest(false)
        }
      })
    return () => {
      isCurrent = false
    }
  }, [target, selectedId])

  const activeRestoreJobId = restoreJob?.status === 'running' ? restoreJob.jobId : null
  useEffect(() => {
    if (!activeRestoreJobId) {
      return
    }
    let isPolling = true
    let timer: ReturnType<typeof setTimeout> | null = null
    function poll(): void {
      androidCloud
        .job(activeRestoreJobId ?? '')
        .then((result) => {
          if (!isPolling) {
            return
          }
          const next = unwrap(result)
          setRestoreJob(next)
          if (next.status === 'running') {
            timer = setTimeout(poll, 300)
            return
          }
          if (next.status === 'succeeded') {
            appMessage.show({
              type: 'success',
              content: t('cloud.syncSucceeded'),
              slot: 'cloud-restore-local',
            })
            setRestorePreview(null)
            void Promise.resolve(onChanged()).catch(() => undefined)
          } else if (next.error) {
            showError(next.error)
          }
        })
        .catch((cause: unknown) => {
          if (isPolling) {
            showError(toShownError(cause))
          }
        })
    }
    timer = setTimeout(poll, 300)
    return () => {
      isPolling = false
      if (timer) {
        clearTimeout(timer)
      }
    }
  }, [activeRestoreJobId, appMessage, onChanged, showError, t])

  const backups = listing?.complete ?? []
  const selected = backups.find((item) => item.backupId === selectedId) ?? null
  const isRestoreRunning = restoreJob?.status === 'running'

  function handleSelectBackup(backupId: string): void {
    if (backupId === selectedId || isBusy || isRestoreRunning) {
      return
    }
    setSelectedId(backupId)
    setManifest(null)
    setManifestError(null)
    setIsLoadingManifest(true)
    setRestorePreview(null)
    setRestoreJob(null)
  }

  function handlePrepareLocalRestore(): void {
    if (!target || !selected || !target.localGameId || !target.hasLocalRoot || isBusy) {
      return
    }
    setIsBusy(true)
    androidCloud
      .prepareRestoreBackup({
        localGameId: target.localGameId,
        serverConfigId: target.serverConfigId,
        cloudGameId: target.cloudGameId,
        backupId: selected.backupId,
      })
      .then((result) => {
        setRestorePreview(unwrap(result))
        setRestoreJob(null)
      })
      .catch((cause: unknown) => showError(toShownError(cause)))
      .finally(() => setIsBusy(false))
  }

  function handleExecuteLocalRestore(): void {
    if (!restorePreview || isBusy || isRestoreRunning) {
      return
    }
    setIsBusy(true)
    androidCloud
      .executeRestoreBackup(restorePreview.previewId)
      .then((result) => setRestoreJob(unwrap(result)))
      .catch((cause: unknown) => showError(toShownError(cause)))
      .finally(() => setIsBusy(false))
  }

  function handleRestoreOnCloud(): void {
    if (!target || !selected || isBusy || isRestoreRunning) {
      return
    }
    onConfirm({
      title: t('cloud.restoreOnCloudTitle'),
      text: t('cloud.restoreOnCloudConfirm'),
      okText: t('cloud.restoreOnCloud'),
      work: async () => {
        unwrap(
          await androidCloud.restoreBackupOnCloud(
            target.serverConfigId,
            target.cloudGameId,
            selected.backupId,
            target.currentRevision,
            target.localGameId ?? undefined,
          ),
        )
        appMessage.show({
          type: 'success',
          content: t('cloud.restoreOnCloudSucceeded'),
          slot: 'cloud-rollback',
        })
        setIsLoadingList(true)
        setReloadNonce((value) => value + 1)
        await onChanged()
      },
    })
  }

  function handleDeleteBackup(): void {
    if (!target || !selected || isBusy || isRestoreRunning) {
      return
    }
    onConfirm({
      title: t('cloud.deleteBackupTitle'),
      text: t('cloud.deleteBackupConfirm'),
      okText: t('backup.delete'),
      okType: 'danger',
      work: async () => {
        unwrap(
          await androidCloud.deleteBackup(
            target.serverConfigId,
            target.cloudGameId,
            selected.backupId,
          ),
        )
        setIsLoadingList(true)
        setReloadNonce((value) => value + 1)
        await onChanged()
      },
    })
  }

  return (
    <Sheet
      isOpen={target !== null}
      title={target ? `${t('cloud.backupsTitle')} · ${target.gameName}` : t('cloud.backupsTitle')}
      isBusy={isBusy || isRestoreRunning}
      onClose={onClose}
    >
      <div className="cloud-stack">
        {listing && listing.incomplete.length > 0 ? (
          <Notice
            tone="warning"
            text={t('cloud.incompleteBackups', { count: listing.incomplete.length })}
            action={null}
          />
        ) : null}

        {isLoadingList ? (
          <SpinLoading />
        ) : backups.length === 0 ? (
          <p className="muted">{t('cloud.noBackups')}</p>
        ) : (
          <>
            <div className="cloud-backup-list">
              {backups.map((item) => (
                <button
                  key={item.backupId}
                  type="button"
                  className={`cloud-backup-row${selected?.backupId === item.backupId ? ' is-selected' : ''}`}
                  onClick={() => handleSelectBackup(item.backupId)}
                >
                  <span>
                    <HistoryOutlined /> {formatShortDateTime(item.createdAt)}
                  </span>
                  <small>
                    {t('cloud.fileSummary', {
                      count: item.fileCount,
                      size: formatBytes(item.totalBytes),
                    })}
                  </small>
                </button>
              ))}
            </div>

            {selected ? (
              <>
                <div className="cloud-inline-actions">
                  <Button
                    size="small"
                    color="primary"
                    disabled={
                      !target?.localGameId || !target.hasLocalRoot || isBusy || isRestoreRunning
                    }
                    onClick={handlePrepareLocalRestore}
                  >
                    <DownloadOutlined /> {t('cloud.restoreToLocal')}
                  </Button>
                  <Button
                    size="small"
                    disabled={isBusy || isRestoreRunning}
                    onClick={handleRestoreOnCloud}
                  >
                    <RollbackOutlined /> {t('cloud.restoreOnCloud')}
                  </Button>
                  <Button
                    size="small"
                    color="danger"
                    disabled={isBusy || isRestoreRunning}
                    onClick={handleDeleteBackup}
                  >
                    <DeleteOutlined /> {t('backup.delete')}
                  </Button>
                </div>

                {restoreJob ? (
                  <div className="cloud-job-card">
                    <div className="cloud-card-head">
                      <strong>{t(`cloud.stage.${restoreJob.stage}`)}</strong>
                      <small>
                        {restoreJob.completedFiles}/{restoreJob.totalFiles} ·{' '}
                        {formatBytes(restoreJob.transferredBytes)} /{' '}
                        {formatBytes(restoreJob.totalBytes)}
                      </small>
                    </div>
                    <ProgressBar
                      percent={
                        restoreJob.totalBytes > 0
                          ? Math.min(
                              100,
                              Math.round(
                                (restoreJob.transferredBytes / restoreJob.totalBytes) * 100,
                              ),
                            )
                          : restoreJob.status === 'succeeded'
                            ? 100
                            : 0
                      }
                    />
                  </div>
                ) : null}

                {restorePreview ? (
                  <div className="cloud-stack">
                    <SyncPlanSummary
                      plan={restorePreview.plan}
                      source={{ name: target?.serverName ?? '', kind: 'cloud' }}
                      target={{ name: t('task.techLocal'), kind: 'mobile' }}
                    />
                    <div className="cloud-sheet-footer">
                      <Button
                        disabled={isBusy || isRestoreRunning}
                        onClick={() => setRestorePreview(null)}
                      >
                        {t('common.cancel')}
                      </Button>
                      <Button
                        color="primary"
                        loading={isBusy || isRestoreRunning}
                        disabled={!restorePreview.plan.canExecute}
                        onClick={handleExecuteLocalRestore}
                      >
                        {t('cloud.restoreToLocalTitle')}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <BackupFiles
                    rootName={target?.gameName ?? ''}
                    files={isLoadingManifest ? null : (manifest?.files ?? null)}
                    failure={manifestError?.message ?? null}
                  />
                )}
              </>
            ) : null}
          </>
        )}
      </div>
    </Sheet>
  )
}
