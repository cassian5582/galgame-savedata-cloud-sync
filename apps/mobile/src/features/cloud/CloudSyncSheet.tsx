import { useEffect, useState } from 'react'
import { Button, ProgressBar, SpinLoading, Switch } from 'antd-mobile'
import { ReloadOutlined, StopOutlined, SyncOutlined } from '@ant-design/icons'
import { formatBytes, toShownError, unwrap } from '@savedata-sync/shared'
import type { CloudSyncDirection, ShownError } from '@savedata-sync/shared'
import { ErrorText, Notice, SyncPlanSummary, useT } from '@savedata-sync/shared/ui'
import type { AppMessage } from '../../app/app-message'
import { Sheet } from '../../components/Sheet'
import { androidCloud } from '../../platform/cloud'
import type { CloudSyncJobState, CloudSyncPreview } from '../../platform/cloud-bridge'
import { formatCloudConversionText } from './cloud-conversion-text'

/** 云同步预览与执行弹层的传入目标。 */
export interface CloudSyncTarget {
  readonly localGameId: string
  readonly gameName: string
  readonly serverConfigId: string
  readonly serverName: string
  readonly cloudGameId: string
  /** 默认同步方向，省略时默认为上传到云端。 */
  readonly initialDirection?: CloudSyncDirection | undefined
}

/** {@link CloudSyncSheet} 的参数。 */
export interface CloudSyncSheetProps {
  /** 要执行云同步的目标；为 null 时关闭弹层。 */
  readonly target: CloudSyncTarget | null
  readonly appMessage: AppMessage
  /** 关闭弹层。 */
  readonly onClose: () => void
  /** 同步成功提交后的回调。 */
  readonly onSynced: () => Promise<void> | void
}

/** 移动端云同步预览、选项切换、进度查看与取消的底部弹层。 */
export function CloudSyncSheet({
  target,
  appMessage,
  onClose,
  onSynced,
}: CloudSyncSheetProps): React.JSX.Element {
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
    androidCloud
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
      androidCloud
        .job(activeJobId ?? '')
        .then((result) => {
          if (!isPolling) {
            return
          }
          const next = unwrap(result)
          setJob(next)
          if (next.status === 'running') {
            timer = setTimeout(poll, 300)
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
    timer = setTimeout(poll, 300)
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
    try {
      const updated = unwrap(
        androidCloud.updatePreview({
          previewId: preview.previewId,
          direction: nextDirection,
          shouldBackup,
          shouldDeleteExtras,
        }),
      )
      setPreview(updated)
      setDirection(updated.direction)
    } catch (cause: unknown) {
      setError(toShownError(cause))
    } finally {
      setIsMutating(false)
    }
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
    androidCloud
      .executeSync(preview.previewId)
      .then((result) => setJob(unwrap(result)))
      .catch((cause: unknown) => setError(toShownError(cause)))
      .finally(() => setIsMutating(false))
  }

  function handleCancel(): void {
    if (!job || job.status !== 'running') {
      return
    }
    androidCloud
      .cancelJob(job.jobId)
      .then((result) => setJob(unwrap(result)))
      .catch((cause: unknown) => setError(toShownError(cause)))
  }

  const isRunning = job?.status === 'running'
  const isConflict = error?.code === 'revision-conflict' || job?.error?.code === 'revision-conflict'
  const percent =
    job && job.totalBytes > 0
      ? Math.min(100, Math.round((job.transferredBytes / job.totalBytes) * 100))
      : job?.status === 'succeeded'
        ? 100
        : 0

  return (
    <Sheet
      isOpen={target !== null}
      title={target ? `${t('cloud.syncTitle')} · ${target.gameName}` : t('cloud.syncTitle')}
      isBusy={isRunning}
      onClose={onClose}
    >
      <div className="cloud-stack">
        {target ? (
          <>
            <div className="cloud-direction-row">
              <Button
                color={direction === 'local-to-cloud' ? 'primary' : 'default'}
                disabled={isLoading || isMutating || isRunning || job !== null}
                onClick={() => {
                  if (preview) {
                    handleOptionChange(
                      'local-to-cloud',
                      preview.shouldBackup,
                      preview.shouldDeleteExtras,
                    )
                  }
                }}
              >
                {t('cloud.directionUpload')}
              </Button>
              <Button
                color={direction === 'cloud-to-local' ? 'primary' : 'default'}
                disabled={isLoading || isMutating || isRunning || job !== null}
                onClick={() => {
                  if (preview) {
                    handleOptionChange(
                      'cloud-to-local',
                      preview.shouldBackup,
                      preview.shouldDeleteExtras,
                    )
                  }
                }}
              >
                {t('cloud.directionDownload')}
              </Button>
            </div>
            <div className="cloud-inline-actions">
              <Button
                size="small"
                disabled={isLoading || isMutating || isRunning}
                onClick={handleRescan}
              >
                <ReloadOutlined /> {t('cloud.rescan')}
              </Button>
              {preview ? (
                <span className="cloud-tag">
                  {t('cloud.revision', { revision: preview.cloudRevision })}
                </span>
              ) : null}
            </div>
          </>
        ) : null}

        {preview ? (
          <div className="panel">
            <label className="cloud-switch-row">
              <span>{t('cloud.optionBackup')}</span>
              <Switch
                checked={preview.shouldBackup}
                disabled={isLoading || isMutating || isRunning || job !== null}
                onChange={(checked) =>
                  handleOptionChange(direction, checked, preview.shouldDeleteExtras)
                }
              />
            </label>
            <label className="cloud-switch-row">
              <span>{t('cloud.optionDeleteExtras')}</span>
              <Switch
                checked={preview.shouldDeleteExtras}
                disabled={isLoading || isMutating || isRunning || job !== null}
                onChange={(checked) => handleOptionChange(direction, preview.shouldBackup, checked)}
              />
            </label>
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
            <div className="cloud-card-head">
              <strong>{t(`cloud.stage.${job.stage}`)}</strong>
              <small>
                {job.completedFiles}/{job.totalFiles} · {formatBytes(job.transferredBytes)} /{' '}
                {formatBytes(job.totalBytes)}
              </small>
            </div>
            <ProgressBar percent={percent} />
            {job.currentPath ? <small>{job.currentPath.join(' / ')}</small> : null}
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
          <SpinLoading />
        ) : preview && target ? (
          <SyncPlanSummary
            plan={preview.plan}
            source={
              direction === 'local-to-cloud'
                ? { name: t('task.techLocal'), kind: 'mobile' }
                : { name: target.serverName, kind: 'cloud' }
            }
            target={
              direction === 'local-to-cloud'
                ? { name: target.serverName, kind: 'cloud' }
                : { name: t('task.techLocal'), kind: 'mobile' }
            }
          />
        ) : null}

        {isRunning ? (
          <Button block color="danger" onClick={handleCancel}>
            <StopOutlined /> {t('cloud.cancelSync')}
          </Button>
        ) : preview && (!job || job.status !== 'succeeded') ? (
          <Button
            block
            color="primary"
            loading={isMutating}
            disabled={isLoading || !preview.plan.canExecute}
            onClick={handleStart}
          >
            <SyncOutlined /> {t('cloud.startSync')}
          </Button>
        ) : null}
      </div>
    </Sheet>
  )
}
