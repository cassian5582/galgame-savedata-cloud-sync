import { useState } from 'react'
import { Button, Input, Modal } from 'antd'
import {
  isInsecureCloudUrl,
  normalizeCloudBaseUrl,
  toShownError,
  unwrap,
} from '@savedata-sync/shared'
import type { CloudServerView } from '@savedata-sync/shared'
import { Notice, useT } from '@savedata-sync/shared/ui'
import type { AppMessage } from '../../app/app-message.ts'
import type { ShowFailure } from '../../app/failure-message.ts'
import { desktopCloud } from '../../platform/sync-adapter.ts'

/** {@link CloudServerDialog} 的参数。 */
export interface CloudServerDialogProps {
  /** 是否打开弹窗。 */
  readonly isOpen: boolean
  /** 正在编辑的云服务器；新增模式传 null。 */
  readonly server: CloudServerView | null
  readonly appMessage: AppMessage
  readonly showError: ShowFailure
  /** 关闭弹窗时触发。 */
  readonly onCancel: () => void
  /** 保存成功后触发，传入最新云服务器视图。 */
  readonly onSaved: (server: CloudServerView) => Promise<void> | void
}

function checkInsecureUrl(rawUrl: string): boolean {
  try {
    return isInsecureCloudUrl(normalizeCloudBaseUrl(rawUrl))
  } catch {
    return false
  }
}

/** 新增或编辑自托管云服务器的弹窗，支持测试连接与明文 HTTP 风险提醒。 */
export function CloudServerDialog({
  isOpen,
  server,
  appMessage,
  showError,
  onCancel,
  onSaved,
}: CloudServerDialogProps): React.JSX.Element {
  const t = useT()
  const serverKey = `${isOpen ? '1' : '0'}:${server?.id ?? 'new'}`
  const [syncedKey, setSyncedKey] = useState(serverKey)
  const [name, setName] = useState(server?.name ?? '')
  const [baseUrl, setBaseUrl] = useState(server?.baseUrl ?? '')
  const [token, setToken] = useState('')
  const [isTesting, setIsTesting] = useState(false)
  const [isSaving, setIsSaving] = useState(false)

  if (syncedKey !== serverKey) {
    setSyncedKey(serverKey)
    setName(server?.name ?? '')
    setBaseUrl(server?.baseUrl ?? '')
    setToken('')
    setIsTesting(false)
    setIsSaving(false)
  }

  const isEditing = server !== null
  const isBusy = isTesting || isSaving
  const isInsecurePreview = checkInsecureUrl(baseUrl)
  const canSubmit =
    name.trim().length > 0 && baseUrl.trim().length > 0 && (isEditing || token.trim().length > 0)
  const canTest =
    baseUrl.trim().length > 0 && (token.trim().length > 0 || (isEditing && server.hasToken))

  function handleTest(): void {
    if (isBusy || !canTest) {
      return
    }
    setIsTesting(true)
    showError(null)
    desktopCloud()
      .testServer({
        ...(server ? { serverConfigId: server.id } : {}),
        baseUrl: baseUrl.trim(),
        ...(token.trim().length > 0 ? { token: token.trim() } : {}),
      })
      .then((result) => {
        const info = unwrap(result)
        appMessage.show({
          type: 'success',
          content: t('cloud.testSuccess', { name: info.health.serverName, count: info.gameCount }),
          slot: 'cloud-test',
        })
      })
      .catch((cause: unknown) => showError(toShownError(cause), t('cloud.testConnection')))
      .finally(() => setIsTesting(false))
  }

  function handleSave(): void {
    if (isBusy || !canSubmit) {
      return
    }
    setIsSaving(true)
    showError(null)
    const request = server
      ? desktopCloud().updateServer({
          id: server.id,
          name: name.trim(),
          baseUrl: baseUrl.trim(),
          ...(token.trim().length > 0 ? { token: token.trim() } : {}),
        })
      : desktopCloud().addServer({
          name: name.trim(),
          baseUrl: baseUrl.trim(),
          token: token.trim(),
        })
    request
      .then(async (result) => {
        const saved = unwrap(result)
        appMessage.show({
          type: 'success',
          content: t('cloud.serverSaved'),
          slot: 'cloud-server',
        })
        await onSaved(saved)
      })
      .catch((cause: unknown) => showError(toShownError(cause)))
      .finally(() => setIsSaving(false))
  }

  return (
    <Modal
      open={isOpen}
      title={isEditing ? t('cloud.editServer') : t('cloud.addServer')}
      destroyOnHidden
      mask={{ closable: !isBusy }}
      onCancel={onCancel}
      footer={
        <div className="cloud-dialog-footer">
          <Button loading={isTesting} disabled={isSaving || !canTest} onClick={handleTest}>
            {t('cloud.testConnection')}
          </Button>
          <div className="cloud-dialog-footer-end">
            <Button disabled={isBusy} onClick={onCancel}>
              {t('common.cancel')}
            </Button>
            <Button
              type="primary"
              loading={isSaving}
              disabled={isTesting || !canSubmit}
              onClick={handleSave}
            >
              {t('common.save')}
            </Button>
          </div>
        </div>
      }
    >
      <div className="cloud-dialog-form">
        <label className="library-field">
          {t('cloud.serverName')}
          <Input
            size="large"
            value={name}
            maxLength={128}
            disabled={isBusy}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="library-field">
          {t('cloud.serverUrl')}
          <Input
            size="large"
            value={baseUrl}
            maxLength={512}
            placeholder="https://saves.example.com"
            disabled={isBusy}
            onChange={(event) => setBaseUrl(event.target.value)}
          />
        </label>
        {isInsecurePreview ? (
          <Notice tone="warning" text={t('cloud.insecureHttpWarning')} action={null} />
        ) : null}
        <label className="library-field">
          {t('cloud.serverToken')}
          <Input.Password
            size="large"
            value={token}
            maxLength={512}
            placeholder={isEditing ? t('cloud.serverTokenKeepHint') : ''}
            disabled={isBusy}
            onChange={(event) => setToken(event.target.value)}
            onPressEnter={handleSave}
          />
        </label>
      </div>
    </Modal>
  )
}
