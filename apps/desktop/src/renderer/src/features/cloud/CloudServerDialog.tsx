import { useEffect, useState } from 'react'
import { Button, Input, Modal } from 'antd'
import {
  CLOUD_LIMITS,
  OFFICIAL_CLOUD_SERVER_NAME,
  OFFICIAL_CLOUD_SERVER_URL,
  isCloudEmail,
  isCloudPassword,
  isCloudVerificationCode,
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
  /** 保存或认证成功后触发，传入最新云服务器视图。 */
  readonly onSaved: (server: CloudServerView) => Promise<void> | void
}

type ServerKind = 'official' | 'custom'
type OfficialAuthTab = 'login' | 'register' | 'reset'

function checkInsecureUrl(rawUrl: string): boolean {
  try {
    return isInsecureCloudUrl(normalizeCloudBaseUrl(rawUrl))
  } catch {
    return false
  }
}

/**
 * 新增或编辑云服务器的弹窗；支持一键切入官方服务器账号登录/注册/重置密码与自托管令牌配置。
 */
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
  const [serverKind, setServerKind] = useState<ServerKind>(
    server && !server.isOfficial ? 'custom' : 'official',
  )
  const [authTab, setAuthTab] = useState<OfficialAuthTab>('login')
  const [email, setEmail] = useState(server?.accountEmail ?? '')
  const [password, setPassword] = useState('')
  const [verificationCode, setVerificationCode] = useState('')
  const [cooldownEndsAt, setCooldownEndsAt] = useState(0)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [isSendingCode, setIsSendingCode] = useState(false)

  const [name, setName] = useState(server?.name ?? '')
  const [baseUrl, setBaseUrl] = useState(server?.baseUrl ?? '')
  const [token, setToken] = useState('')
  const [isTesting, setIsTesting] = useState(false)
  const [isSaving, setIsSaving] = useState(false)

  if (syncedKey !== serverKey) {
    setSyncedKey(serverKey)
    setServerKind(server && !server.isOfficial ? 'custom' : 'official')
    setAuthTab('login')
    setEmail(server?.accountEmail ?? '')
    setPassword('')
    setVerificationCode('')
    setCooldownEndsAt(0)
    setIsSendingCode(false)
    setName(server?.name ?? '')
    setBaseUrl(server?.baseUrl ?? '')
    setToken('')
    setIsTesting(false)
    setIsSaving(false)
  }

  const remainingSeconds =
    cooldownEndsAt > nowMs ? Math.max(1, Math.ceil((cooldownEndsAt - nowMs) / 1000)) : 0

  useEffect(() => {
    if (!isOpen || cooldownEndsAt <= Date.now()) {
      return
    }
    const timer = setInterval(() => {
      const current = Date.now()
      setNowMs(current)
    }, 1000)
    return () => clearInterval(timer)
  }, [isOpen, cooldownEndsAt])

  const isEditing = server !== null
  const isOfficial = serverKind === 'official'
  const isBusy = isTesting || isSaving || isSendingCode
  const trimmedEmail = email.trim().toLowerCase()
  const isEmailValid = isCloudEmail(trimmedEmail)
  const isPasswordValid = isCloudPassword(password)
  const isCodeValid =
    authTab === 'login'
      ? true
      : authTab === 'register'
        ? verificationCode.trim() === '' || isCloudVerificationCode(verificationCode.trim())
        : isCloudVerificationCode(verificationCode.trim())

  const isInsecurePreview = !isOfficial && checkInsecureUrl(baseUrl)
  const canSendCode =
    isOfficial &&
    (authTab === 'register' || authTab === 'reset') &&
    isEmailValid &&
    remainingSeconds === 0 &&
    !isBusy

  const canSubmitCustom =
    name.trim().length > 0 && baseUrl.trim().length > 0 && (isEditing || token.trim().length > 0)
  const canSubmitOfficial = isEmailValid && isPasswordValid && isCodeValid
  const canSubmit = isOfficial ? canSubmitOfficial : canSubmitCustom
  const canTestCustom =
    !isOfficial &&
    baseUrl.trim().length > 0 &&
    (token.trim().length > 0 || (isEditing && server.hasToken))

  function handleSendCode(): void {
    if (!canSendCode) {
      return
    }
    setIsSendingCode(true)
    showError(null)
    desktopCloud()
      .authSendCode({
        email: trimmedEmail,
        purpose: authTab === 'reset' ? 'reset-password' : 'register',
      })
      .then((result) => {
        unwrap(result)
        const now = Date.now()
        setNowMs(now)
        setCooldownEndsAt(now + 60_000)
        appMessage.show({
          type: 'success',
          content: t('cloud.codeSent'),
          slot: 'cloud-auth-code',
        })
      })
      .catch((cause: unknown) => showError(toShownError(cause)))
      .finally(() => setIsSendingCode(false))
  }

  function handleTest(): void {
    if (isBusy || !canTestCustom) {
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

    if (isOfficial) {
      if (authTab === 'reset') {
        desktopCloud()
          .authResetPassword({
            email: trimmedEmail,
            verificationCode: verificationCode.trim(),
            newPassword: password,
          })
          .then((result) => {
            unwrap(result)
            appMessage.show({
              type: 'success',
              content: t('cloud.passwordResetDone'),
              slot: 'cloud-auth-reset',
            })
            setAuthTab('login')
            setVerificationCode('')
            setPassword('')
          })
          .catch((cause: unknown) => showError(toShownError(cause)))
          .finally(() => setIsSaving(false))
        return
      }

      const authRequest =
        authTab === 'register'
          ? desktopCloud().authRegister({
              email: trimmedEmail,
              password,
              verificationCode: verificationCode.trim(),
            })
          : desktopCloud().authLogin({
              email: trimmedEmail,
              password,
            })

      authRequest
        .then(async (result) => {
          const authResult = unwrap(result)
          appMessage.show({
            type: 'success',
            content: t('cloud.serverSaved'),
            slot: 'cloud-server',
          })
          await onSaved(authResult.server)
        })
        .catch((cause: unknown) => showError(toShownError(cause)))
        .finally(() => setIsSaving(false))
      return
    }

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
          {!isOfficial ? (
            <Button loading={isTesting} disabled={isSaving || !canTestCustom} onClick={handleTest}>
              {t('cloud.testConnection')}
            </Button>
          ) : (
            <div />
          )}
          <div className="cloud-dialog-footer-end">
            <Button disabled={isBusy} onClick={onCancel}>
              {t('common.cancel')}
            </Button>
            <Button
              type="primary"
              loading={isSaving}
              disabled={isTesting || isSendingCode || !canSubmit}
              onClick={handleSave}
            >
              {isOfficial
                ? authTab === 'register'
                  ? t('cloud.authRegister')
                  : authTab === 'reset'
                    ? t('cloud.authResetPassword')
                    : t('cloud.authLogin')
                : t('common.save')}
            </Button>
          </div>
        </div>
      }
    >
      <div className="cloud-dialog-form">
        {!isEditing ? (
          <div className="cloud-inline-actions">
            <Button
              type={isOfficial ? 'primary' : 'default'}
              disabled={isBusy}
              onClick={() => {
                showError(null)
                setServerKind('official')
              }}
            >
              {t('cloud.officialServer')}
            </Button>
            <Button
              type={!isOfficial ? 'primary' : 'default'}
              disabled={isBusy}
              onClick={() => {
                showError(null)
                setServerKind('custom')
              }}
            >
              {t('cloud.selfHostedServer')}
            </Button>
          </div>
        ) : null}

        {isOfficial ? (
          <>
            <p className="cloud-server-url">
              {OFFICIAL_CLOUD_SERVER_NAME} · {OFFICIAL_CLOUD_SERVER_URL}
            </p>
            <div className="cloud-inline-actions">
              <Button
                size="small"
                type={authTab === 'login' ? 'primary' : 'default'}
                disabled={isBusy}
                onClick={() => {
                  showError(null)
                  setAuthTab('login')
                }}
              >
                {t('cloud.authLogin')}
              </Button>
              <Button
                size="small"
                type={authTab === 'register' ? 'primary' : 'default'}
                disabled={isBusy}
                onClick={() => {
                  showError(null)
                  setAuthTab('register')
                }}
              >
                {t('cloud.authRegister')}
              </Button>
              <Button
                size="small"
                type={authTab === 'reset' ? 'primary' : 'default'}
                disabled={isBusy}
                onClick={() => {
                  showError(null)
                  setAuthTab('reset')
                }}
              >
                {t('cloud.authResetPassword')}
              </Button>
            </div>
            <label className="library-field">
              {t('cloud.email')}
              <Input
                size="large"
                value={email}
                maxLength={CLOUD_LIMITS.maxEmailLength}
                placeholder="name@example.com"
                disabled={isBusy}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
            {authTab !== 'login' ? (
              <label className="library-field">
                {t('cloud.verificationCode')}
                <div className="cloud-inline-actions">
                  <Input
                    size="large"
                    value={verificationCode}
                    maxLength={CLOUD_LIMITS.verificationCodeLength}
                    disabled={isBusy}
                    onChange={(event) => setVerificationCode(event.target.value)}
                  />
                  <Button loading={isSendingCode} disabled={!canSendCode} onClick={handleSendCode}>
                    {remainingSeconds > 0
                      ? `${t('cloud.sendCode')} (${remainingSeconds}s)`
                      : t('cloud.sendCode')}
                  </Button>
                </div>
              </label>
            ) : null}
            <label className="library-field">
              {authTab === 'reset' ? t('cloud.newPassword') : t('cloud.password')}
              <Input.Password
                size="large"
                value={password}
                maxLength={CLOUD_LIMITS.maxPasswordLength}
                disabled={isBusy}
                onChange={(event) => setPassword(event.target.value)}
                onPressEnter={handleSave}
              />
            </label>
          </>
        ) : (
          <>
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
          </>
        )}
      </div>
    </Modal>
  )
}
