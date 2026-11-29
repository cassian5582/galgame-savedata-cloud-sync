import { useEffect, useState } from 'react'
import { Button, Progress, Segmented, Skeleton, Switch, Tag } from 'antd'
import { ReloadOutlined, StopOutlined, SyncOutlined } from '@ant-design/icons'
import { formatBytes, toShownError, unwrap } from '@savedata-sync/shared'
import type { CloudSyncDirection, ShownError } from '@savedata-sync/shared'
import { ErrorText, Notice, SyncPlanSummary, useT } from '@savedata-sync/shared/ui'
import type { CloudSyncJobState, CloudSyncPreview } from '../../../../bridge/cloud-bridge.ts'
import type { AppMessage } from '../../app/app-message.ts'
import { desktopCloud } from '../../platform/sync-adapter.ts'
import { PlanDrawer } from '../transfer/PlanDrawer.tsx'
import type { PlanDrawerAction } from '../transfer/PlanDrawer.tsx'
import { formatCloudConversionText } from './cloud-conversion-text.ts'

/** 云同步预览与执行抽屉的传入目标。 */
export interface CloudSyncTarget {
  readonly localGameId: string
  readonly gameName: string
  readonly serverConfigId: string
  readonly serverName: string
  readonly cloudGameId: string
  /** 打开抽屉时默认选中的同步方向；省略时默认从本机上传到云端。 */
  readonly initialDirection?: CloudSyncDirection | undefined
}

/** {@link CloudSyncDrawer} 的参数。 */
export interface CloudSyncDrawerProps {
  /** 要执行云同步的目标；为 null 时抽屉关闭。 */
  readonly target: CloudSyncTarget | null
  readonly appMessage: AppMessage
  /** 关闭抽屉。 */
  readonly onClose: () => void
  /** 同步成功提交后回调，刷新绑定与远端列表。 */
  readonly onSynced: () => Promise<void> | void
}

/** 预览与执行本机和云服务器之间的双向存档同步。 */
export function CloudSyncDrawer({
  target,
  appMessage,
  onClose,
  onSynced,
}: CloudSyncDrawerProps): React.JSX.Element {
  const t = useT()
  const initialDirection: CloudSyncDirection = target?.initialDirection ?? 'local-to-cloud'
  const [direction, setDirection] = useState<CloudSyncDirection>(initialDirection)
  const [scanDirection, setScanDirection] = useState<CloudSyncDirection>(initialDirection)
  const [preview, setPreview] = useState<CloudSyncPreview | null>(null)
  const [job, setJob] = useState<CloudSyncJobState | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [isMutating, setIsMutating] = useState(false)
  const [error, setError] = useState<ShownError | null>(null)
  const [scanNonce, setScanNonce] = useState(0)

  const targetKey = target
    ? `${target.localGameId}:${target.serverConfigId}:${target.cloudGameId}:${initialDirection}`
    : ''
  const [syncedTargetKey, setSyncedTargetKey] = useState(targetKey)
  if (syncedTargetKey !== targetKey) {
    setSyncedTargetKey(targetKey)
    setDirection(initialDirection)
    setScanDirection(initialDirection)
    setPreview(null)
    setJob(null)
    setIsLoading(Boolean(target))
    setIsMutating(false)
    setError(null)
    setScanNonce(0)
  }

  useEffect(() => {
    if (!target) {
      return
    }
    let isCurrent = true
    desktopCloud()
      .prepareSync({
        localGameId: target.localGameId,
        serverConfigId: target.serverConfigId,
        cloudGameId: target.cloudGameId,
        direction: scanDirection,
        shouldBackup: true,
        shouldDeleteExtras: false,
      })
      .then((result) => {
        if (!isCurrent) {
          return
        }
        const nextPreview = unwrap(result)
        setPreview(nextPreview)
        setDirection(nextPreview.direction)
        setError(null)
      })
      .catch((cause: unknown) => {
        if (isCurrent) {
          setPreview(null)
          setError(toShownError(cause))
        }
      })
      .finally(() => {
        if (isCurrent) {
          setIsLoading(false)
        }
      })
    return () => {
      isCurrent = false
    }
  }, [target, scanNonce, scanDirection])

  const activeJobId = job?.status === 'running' ? job.jobId : null
  useEffect(() => {
    if (!activeJobId) {
      return
    }
    let isPolling = true
    let timer: ReturnType<typeof setTimeout> | null = null
    function poll(): void {
      desktopCloud()
        .job(activeJobId ?? '')
        .then((result) => {
          if (!isPolling) {
            return
          }
          const next = unwrap(result)
          setJob(next)
          if (next.status === 'running') {
            timer = setTimeout(poll, 250)
            return
          }
          if (next.status === 'succeeded') {
            appMessage.show({
              type: 'success',
              content: t('cloud.syncSucceeded'),
              slot: 'cloud-sync',
            })
            void Promise.resolve(onSynced()).catch(() => undefined)
          } else if (next.status === 'cancelled') {
            appMessage.show({
              type: 'info',
              content: t('cloud.syncCancelled'),
              slot: 'cloud-sync',
            })
          } else {
            appMessage.show({
              type: 'error',
              content: t('cloud.syncFailed'),
              slot: 'cloud-sync',
            })
          }
        })
        .catch((cause: unknown) => {
          if (isPolling) {
            setError(toShownError(cause))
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
  }, [activeJobId, appMessage, onSynced, t])

  function handleRescan(): void {
    if (!target || isLoading || job?.status === 'running') {
      return
    }
    setIsLoading(true)
    setJob(null)
    setError(null)
    setScanDirection(direction)
    setScanNonce((value) => value + 1)
  }

  function handleOptionChange(
    nextDirection: CloudSyncDirection,
    shouldBackup: boolean,
    shouldDeleteExtras: boolean,
  ): void {
    if (!preview || isLoading || isMutating || job?.status === 'running') {
      return
    }
    setIsMutating(true)
    setError(null)
    desktopCloud()
      .updatePreview({
        previewId: preview.previewId,
        direction: nextDirection,
        shouldBackup,
        shouldDeleteExtras,
      })
      .then((result) => {
        const updated = unwrap(result)
        setPreview(updated)
        setDirection(updated.direction)
      })
      .catch((cause: unknown) => {
        setError(toShownError(cause))
      })
      .finally(() => setIsMutating(false))
  }

  function handleStart(): void {
    if (
      !preview ||
      isLoading ||
      isMutating ||
      job?.status === 'running' ||
      !preview.plan.canExecute
    ) {
      return
    }
    setIsMutating(true)
    setError(null)
    desktopCloud()
      .executeSync(preview.previewId)
      .then((result) => {
        setJob(unwrap(result))
      })
      .catch((cause: unknown) => {
        setError(toShownError(cause))
      })
      .finally(() => setIsMutating(false))
  }

  function handleCancelJob(): void {
    if (!job || job.status !== 'running') {
      return
    }
    desktopCloud()
      .cancelJob(job.jobId)
      .then((result) => {
        setJob(unwrap(result))
      })
      .catch((cause: unknown) => {
        setError(toShownError(cause))
      })
  }

  const isRunning = job?.status === 'running'
  const isConflict = error?.code === 'revision-conflict' || job?.error?.code === 'revision-conflict'
  const percent =
    job && job.totalBytes > 0
      ? Math.min(100, Math.round((job.transferredBytes / job.totalBytes) * 100))
      : job?.status === 'succeeded'
        ? 100
        : 0

  let action: PlanDrawerAction | null = null
  if (isRunning) {
    action = {
      label: t('cloud.cancelSync'),
      icon: <StopOutlined />,
      isDanger: true,
      isLoading: false,
      isDisabled: false,
      onClick: handleCancelJob,
    }
  } else if (preview && (!job || job.status !== 'succeeded')) {
    action = {
      label: t('cloud.startSync'),
      icon: <SyncOutlined />,
      isDanger: false,
      isLoading: isMutating,
      isDisabled: isLoading || !preview.plan.canExecute,
      onClick: handleStart,
    }
  }

  return (
    <PlanDrawer
      isOpen={target !== null}
      title={t('cloud.syncTitle')}
      gameName={target?.gameName ?? ''}
      action={action}
      onClose={onClose}
    >
      <div className="cloud-drawer-stack">
        {target ? (
          <div className="cloud-sync-toolbar">
            <div className="cloud-sync-toolbar-row">
              <Segmented
                disabled={isLoading || isMutating || isRunning || job !== null}
                value={direction}
                options={[
                  { value: 'local-to-cloud', label: t('cloud.directionUpload') },
                  { value: 'cloud-to-local', label: t('cloud.directionDownload') },
                ]}
                onChange={(value) => {
                  if (preview) {
                    handleOptionChange(
                      value as CloudSyncDirection,
                      preview.shouldBackup,
                      preview.shouldDeleteExtras,
                    )
                  }
                }}
              />
              <Button
                icon={<ReloadOutlined />}
                disabled={isLoading || isMutating || isRunning}
                onClick={handleRescan}
              >
                {t('cloud.rescan')}
              </Button>
            </div>
            {preview ? (
              <div className="cloud-sync-options">
                <label className="cloud-switch-row">
                  <Switch
                    checked={preview.shouldBackup}
                    disabled={isLoading || isMutating || isRunning || job !== null}
                    onChange={(checked) =>
                      handleOptionChange(direction, checked, preview.shouldDeleteExtras)
                    }
                  />
                  <span>{t('cloud.optionBackup')}</span>
                </label>
                <label className="cloud-switch-row">
                  <Switch
                    checked={preview.shouldDeleteExtras}
                    disabled={isLoading || isMutating || isRunning || job !== null}
                    onChange={(checked) =>
                      handleOptionChange(direction, preview.shouldBackup, checked)
                    }
                  />
                  <span>{t('cloud.optionDeleteExtras')}</span>
                </label>
                <Tag>{t('cloud.revision', { revision: preview.cloudRevision })}</Tag>
              </div>
            ) : null}
          </div>
        ) : null}

        {isConflict ? (
          <Notice
            tone="error"
            text={t('cloud.revisionConflict')}
            action={{
              label: t('cloud.rescan'),
              isDisabled: isLoading || isRunning,
              onClick: handleRescan,
            }}
          />
        ) : error ? (
          <Notice tone="error" text={<ErrorText error={error} context={null} />} action={null} />
        ) : null}

        {job ? (
          <div className="cloud-job-card">
            <div className="cloud-job-head">
              <span>{t(`cloud.stage.${job.stage}`)}</span>
              <span>
                {job.completedFiles}/{job.totalFiles} · {formatBytes(job.transferredBytes)} /{' '}
                {formatBytes(job.totalBytes)}
              </span>
            </div>
            <Progress
              percent={percent}
              status={
                job.status === 'failed'
                  ? 'exception'
                  : job.status === 'succeeded'
                    ? 'success'
                    : 'active'
              }
            />
            {job.currentPath ? <small>{job.currentPath.join(' / ')}</small> : null}
            {job.conversion ? (
              job.conversion.status === 'succeeded' ? (
                <Tag color="green">{formatCloudConversionText(job.conversion, t)}</Tag>
              ) : (
                <Notice
                  tone="warning"
                  text={formatCloudConversionText(job.conversion, t)}
                  action={null}
                />
              )
            ) : null}
            {job.error && !isConflict ? (
              <Notice
                tone="error"
                text={<ErrorText error={job.error} context={null} />}
                action={null}
              />
            ) : null}
          </div>
        ) : null}

        {isLoading ? (
          <Skeleton active paragraph={{ rows: 5 }} />
        ) : preview && target ? (
          <SyncPlanSummary
            plan={preview.plan}
            source={
              direction === 'local-to-cloud'
                ? { name: t('task.techLocal'), kind: 'pc' }
                : { name: target.serverName, kind: 'cloud' }
            }
            target={
              direction === 'local-to-cloud'
                ? { name: target.serverName, kind: 'cloud' }
                : { name: t('task.techLocal'), kind: 'pc' }
            }
          />
        ) : null}
      </div>
    </PlanDrawer>
  )
}
