import { useState } from 'react'
import { Button, Input } from 'antd-mobile'
import {
  isInsecureCloudUrl,
  normalizeCloudBaseUrl,
  toShownError,
  unwrap,
} from '@savedata-sync/shared'
import type { CloudServerView } from '@savedata-sync/shared'
import { Notice, useT } from '@savedata-sync/shared/ui'
import type { AppMessage } from '../../app/app-message'
import type { ShowFailure } from '../../app/failure-message'
import { Sheet } from '../../components/Sheet'
import { androidCloud } from '../../platform/cloud'

/** {@link CloudServerSheet} 的参数。 */
export interface CloudServerSheetProps {
  /** 是否打开弹层。 */
  readonly isOpen: boolean
  /** 正在编辑的云服务器；新增时传 null。 */
  readonly server: CloudServerView | null
  readonly appMessage: AppMessage
  readonly showError: ShowFailure
  /** 关闭弹层。 */
  readonly onClose: () => void
  /** 保存成功后的回调。 */
  readonly onSaved: (server: CloudServerView) => Promise<void> | void
}

function checkInsecureUrl(rawUrl: string): boolean {
  try {
    return isInsecureCloudUrl(normalizeCloudBaseUrl(rawUrl))
  } catch {
    return false
  }
}

/** 添加或编辑自托管云服务器的底部弹层，支持测试连接与明文 HTTP 风险提醒。 */
export function CloudServerSheet({
  isOpen,
  server,
  appMessage,
  showError,
  onClose,
  onSaved,
}: CloudServerSheetProps): React.JSX.Element {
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
    androidCloud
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
      ? androidCloud.updateServer({
          id: server.id,
          name: name.trim(),
          baseUrl: baseUrl.trim(),
          ...(token.trim().length > 0 ? { token: token.trim() } : {}),
        })
      : androidCloud.addServer({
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
    <Sheet
      isOpen={isOpen}
      title={isEditing ? t('cloud.editServer') : t('cloud.addServer')}
      isBusy={isBusy}
      onClose={onClose}
    >
      <div className="cloud-stack">
        <label className="field">
          {t('cloud.serverName')}
          <Input value={name} maxLength={128} disabled={isBusy} onChange={setName} />
        </label>
        <label className="field">
          {t('cloud.serverUrl')}
          <Input
            value={baseUrl}
            maxLength={512}
            placeholder="https://saves.example.com"
            disabled={isBusy}
            onChange={setBaseUrl}
          />
        </label>
        {isInsecurePreview ? (
          <Notice tone="warning" text={t('cloud.insecureHttpWarning')} action={null} />
        ) : null}
        <label className="field">
          {t('cloud.serverToken')}
          <Input
            type="password"
            value={token}
            maxLength={512}
            placeholder={isEditing ? t('cloud.serverTokenKeepHint') : ''}
            disabled={isBusy}
            onChange={setToken}
          />
        </label>
        <div className="cloud-sheet-footer">
          <Button loading={isTesting} disabled={isSaving || !canTest} onClick={handleTest}>
            {t('cloud.testConnection')}
          </Button>
          <Button disabled={isBusy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            color="primary"
            loading={isSaving}
            disabled={isTesting || !canSubmit}
            onClick={handleSave}
          >
            {t('common.save')}
          </Button>
        </div>
      </div>
    </Sheet>
  )
}
