import { useEffect, useState } from 'react'
import { Button, Empty, Modal, Progress, Skeleton } from 'antd'
import {
  DeleteOutlined,
  DownloadOutlined,
  HistoryOutlined,
  RollbackOutlined,
} from '@ant-design/icons'
import { formatBytes, formatShortDateTime, toShownError, unwrap } from '@savedata-sync/shared'
import type { CloudBackupList, ShownError, SyncBackupManifest } from '@savedata-sync/shared'
import { BackupFiles, Notice, SyncPlanSummary, useT } from '@savedata-sync/shared/ui'
import type { CloudSyncJobState, CloudSyncPreview } from '../../../../bridge/cloud-bridge.ts'
import type { AppMessage } from '../../app/app-message.ts'
import type { ShowFailure } from '../../app/failure-message.ts'
import { desktopCloud } from '../../platform/sync-adapter.ts'

/** 打开云端历史备份弹窗所需的游戏目标。 */
export interface CloudBackupsTarget {
  readonly serverConfigId: string
  readonly serverName: string
  readonly cloudGameId: string
  readonly gameName: string
  readonly currentRevision: number
  readonly localGameId: string | null
  readonly hasLocalRoot: boolean
}

/** {@link CloudBackupsModal} 的参数。 */
export interface CloudBackupsModalProps {
  /** 要查看云端备份的游戏目标；为 null 时弹窗关闭。 */
  readonly target: CloudBackupsTarget | null
  readonly appMessage: AppMessage
  readonly showError: ShowFailure
  /** 关闭弹窗。 */
  readonly onClose: () => void
  /** 回滚或删除改变了云端版本号或列表后触发。 */
  readonly onChanged: () => Promise<void> | void
}

/** 浏览云端游戏的历史备份轮次，支持恢复到本机、云端回滚和删除备份。 */
export function CloudBackupsModal({
  target,
  appMessage,
  showError,
  onClose,
  onChanged,
}: CloudBackupsModalProps): React.JSX.Element {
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
    desktopCloud()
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
    desktopCloud()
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
      desktopCloud()
        .job(activeRestoreJobId ?? '')
        .then((result) => {
          if (!isPolling) {
            return
          }
          const next = unwrap(result)
          setRestoreJob(next)
          if (next.status === 'running') {
            timer = setTimeout(poll, 250)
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
    timer = setTimeout(poll, 250)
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
    desktopCloud()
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
    desktopCloud()
      .executeRestoreBackup(restorePreview.previewId)
      .then((result) => {
        setRestoreJob(unwrap(result))
      })
      .catch((cause: unknown) => showError(toShownError(cause)))
      .finally(() => setIsBusy(false))
  }

  function handleRestoreOnCloud(): void {
    if (!target || !selected || isBusy || isRestoreRunning) {
      return
    }
    Modal.confirm({
      title: t('cloud.restoreOnCloudTitle'),
      content: t('cloud.restoreOnCloudConfirm'),
      okText: t('cloud.restoreOnCloud'),
      cancelText: t('common.cancel'),
      onOk: async () => {
        try {
          unwrap(
            await desktopCloud().restoreBackupOnCloud(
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
        } catch (cause: unknown) {
          showError(toShownError(cause))
        }
      },
    })
  }

  function handleDeleteBackup(): void {
    if (!target || !selected || isBusy || isRestoreRunning) {
      return
    }
    Modal.confirm({
      title: t('cloud.deleteBackupTitle'),
      content: t('cloud.deleteBackupConfirm'),
      okText: t('backup.delete'),
      okType: 'danger',
      cancelText: t('common.cancel'),
      onOk: async () => {
        try {
          unwrap(
            await desktopCloud().deleteBackup(
              target.serverConfigId,
              target.cloudGameId,
              selected.backupId,
            ),
          )
          setIsLoadingList(true)
          setReloadNonce((value) => value + 1)
          await onChanged()
        } catch (cause: unknown) {
          showError(toShownError(cause))
        }
      },
    })
  }

  return (
    <Modal
      open={target !== null}
      title={target ? `${t('cloud.backupsTitle')} · ${target.gameName}` : t('cloud.backupsTitle')}
      width={780}
      destroyOnHidden
      footer={null}
      mask={{ closable: !isBusy && !isRestoreRunning }}
      onCancel={onClose}
    >
      {listing && listing.incomplete.length > 0 ? (
        <div className="cloud-modal-notice">
          <Notice
            tone="warning"
            text={t('cloud.incompleteBackups', { count: listing.incomplete.length })}
            action={null}
          />
        </div>
      ) : null}

      {isLoadingList ? (
        <Skeleton active paragraph={{ rows: 5 }} />
      ) : backups.length === 0 ? (
        <Empty description={t('cloud.noBackups')} />
      ) : (
        <div className="cloud-backup-columns">
          <div className="cloud-backup-list">
            {backups.map((item) => (
              <button
                key={item.backupId}
                type="button"
                className={`cloud-backup-item ss-pressable${selected?.backupId === item.backupId ? ' is-selected' : ''}`}
                onClick={() => handleSelectBackup(item.backupId)}
              >
                <div className="cloud-backup-item-title">
                  <HistoryOutlined />
                  <span>{formatShortDateTime(item.createdAt)}</span>
                </div>
                <small>
                  {t('cloud.fileSummary', {
                    count: item.fileCount,
                    size: formatBytes(item.totalBytes),
                  })}
                </small>
              </button>
            ))}
          </div>
          <div className="cloud-backup-detail">
            {selected ? (
              <>
                <div className="cloud-backup-actions">
                  <Button
                    type="primary"
                    icon={<DownloadOutlined />}
                    disabled={
                      !target?.localGameId || !target.hasLocalRoot || isBusy || isRestoreRunning
                    }
                    onClick={handlePrepareLocalRestore}
                  >
                    {t('cloud.restoreToLocal')}
                  </Button>
                  <Button
                    icon={<RollbackOutlined />}
                    disabled={isBusy || isRestoreRunning}
                    onClick={handleRestoreOnCloud}
                  >
                    {t('cloud.restoreOnCloud')}
                  </Button>
                  <Button
                    danger
                    icon={<DeleteOutlined />}
                    disabled={isBusy || isRestoreRunning}
                    onClick={handleDeleteBackup}
                  >
                    {t('backup.delete')}
                  </Button>
                </div>

                {restoreJob ? (
                  <div className="cloud-job-card">
                    <div className="cloud-job-head">
                      <span>{t(`cloud.stage.${restoreJob.stage}`)}</span>
                      <span>
                        {restoreJob.completedFiles}/{restoreJob.totalFiles} ·{' '}
                        {formatBytes(restoreJob.transferredBytes)} /{' '}
                        {formatBytes(restoreJob.totalBytes)}
                      </span>
                    </div>
                    <Progress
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
                      status={
                        restoreJob.status === 'failed'
                          ? 'exception'
                          : restoreJob.status === 'succeeded'
                            ? 'success'
                            : 'active'
                      }
                    />
                  </div>
                ) : null}

                {restorePreview ? (
                  <div className="cloud-restore-preview">
                    <SyncPlanSummary
                      plan={restorePreview.plan}
                      source={{ name: target?.serverName ?? '', kind: 'cloud' }}
                      target={{ name: t('task.techLocal'), kind: 'pc' }}
                    />
                    <div className="cloud-restore-confirm-bar">
                      <Button
                        disabled={isBusy || isRestoreRunning}
                        onClick={() => setRestorePreview(null)}
                      >
                        {t('common.cancel')}
                      </Button>
                      <Button
                        type="primary"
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
          </div>
        </div>
      )}
    </Modal>
  )
}
