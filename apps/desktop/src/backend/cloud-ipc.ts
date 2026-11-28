import {
  isCloudBackupRestoreRequest,
  isCloudLoginRequest,
  isCloudRegisterRequest,
  isCloudResetPasswordRequest,
  isCloudSendCodeRequest,
  isOpaqueId,
} from '@savedata-sync/shared'
import type { CloudSyncDirection } from '@savedata-sync/shared'
import { CLOUD_CHANNELS } from '../bridge/cloud-bridge.ts'
import type { ChannelRegistry } from './channel-registry.ts'
import type {
  AddCloudServerInput,
  DesktopCloudStore,
  UpdateCloudServerInput,
} from './cloud-store.ts'
import type { DesktopCloudSyncEngine } from './cloud-sync-engine.ts'
import { HttpOperationError, toHttpError } from './http-errors.ts'

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireObject(
  args: readonly unknown[],
  allowedKeys: readonly string[],
): Record<string, unknown> {
  const value = args[0]
  if (
    args.length !== 1 ||
    !isPlainRecord(value) ||
    Object.keys(value).some((key) => !allowedKeys.includes(key))
  ) {
    throw new HttpOperationError('invalid-request', 'The cloud request parameters are invalid.')
  }
  return value
}

function requireDirection(value: unknown): CloudSyncDirection {
  if (value !== 'local-to-cloud' && value !== 'cloud-to-local') {
    throw new HttpOperationError('invalid-request', 'The cloud sync direction is invalid.')
  }
  return value
}

/**
 * 注册自托管云同步的桌面端 IPC 通道，对外隐藏访问令牌原文并将错误脱敏为 OperationResult。
 *
 * @returns 移除这些通道处理函数的清理函数。
 */
export function registerCloudIpc(
  ipc: ChannelRegistry,
  store: DesktopCloudStore,
  engine: DesktopCloudSyncEngine,
): () => void {
  const handle = (channel: string, run: (args: readonly unknown[]) => unknown): void => {
    ipc.handle(channel, async (...args: unknown[]) => {
      try {
        return { status: 'success', value: await run(args) }
      } catch (error) {
        return { status: 'error', error: toHttpError(error).operationError }
      }
    })
  }

  handle(CLOUD_CHANNELS.read, (args) => {
    if (args.length !== 0) {
      throw new HttpOperationError('invalid-request', 'Cloud read parameters are invalid.')
    }
    return store.snapshot()
  })

  handle(CLOUD_CHANNELS.addServer, (args) => {
    const body = requireObject(args, ['name', 'baseUrl', 'token', 'serverId'])
    if (
      typeof body.name !== 'string' ||
      typeof body.baseUrl !== 'string' ||
      typeof body.token !== 'string' ||
      (body.serverId !== undefined && body.serverId !== null && typeof body.serverId !== 'string')
    ) {
      throw new HttpOperationError('invalid-request', 'Cloud server fields are invalid.')
    }
    return store.addServer(body as unknown as AddCloudServerInput)
  })

  handle(CLOUD_CHANNELS.updateServer, (args) => {
    const body = requireObject(args, ['id', 'name', 'baseUrl', 'token', 'serverId'])
    if (
      !isOpaqueId(body.id) ||
      (body.name !== undefined && typeof body.name !== 'string') ||
      (body.baseUrl !== undefined && typeof body.baseUrl !== 'string') ||
      (body.token !== undefined && body.token !== null && typeof body.token !== 'string') ||
      (body.serverId !== undefined && body.serverId !== null && typeof body.serverId !== 'string')
    ) {
      throw new HttpOperationError('invalid-request', 'Cloud server update fields are invalid.')
    }
    return store.updateServer(body as unknown as UpdateCloudServerInput)
  })

  handle(CLOUD_CHANNELS.removeServer, async (args) => {
    const body = requireObject(args, ['serverConfigId'])
    if (!isOpaqueId(body.serverConfigId)) {
      throw new HttpOperationError('invalid-request', 'The cloud server reference is invalid.')
    }
    await store.removeServer(body.serverConfigId)
    return store.snapshot()
  })

  handle(CLOUD_CHANNELS.testServer, (args) => {
    const body = requireObject(args, ['serverConfigId', 'baseUrl', 'token'])
    if (
      (body.serverConfigId !== undefined && !isOpaqueId(body.serverConfigId)) ||
      (body.baseUrl !== undefined && typeof body.baseUrl !== 'string') ||
      (body.token !== undefined && typeof body.token !== 'string')
    ) {
      throw new HttpOperationError('invalid-request', 'Cloud server test parameters are invalid.')
    }
    return engine.testServer({
      ...(typeof body.serverConfigId === 'string' ? { serverConfigId: body.serverConfigId } : {}),
      ...(typeof body.baseUrl === 'string' ? { baseUrl: body.baseUrl } : {}),
      ...(typeof body.token === 'string' ? { token: body.token } : {}),
    })
  })

  handle(CLOUD_CHANNELS.listGames, (args) => {
    const body = requireObject(args, ['serverConfigId'])
    if (!isOpaqueId(body.serverConfigId)) {
      throw new HttpOperationError('invalid-request', 'The cloud server reference is invalid.')
    }
    return engine.listRemoteGames(body.serverConfigId)
  })

  handle(CLOUD_CHANNELS.createGame, (args) => {
    const body = requireObject(args, ['serverConfigId', 'name'])
    if (!isOpaqueId(body.serverConfigId) || typeof body.name !== 'string') {
      throw new HttpOperationError('invalid-request', 'Cloud game creation fields are invalid.')
    }
    return engine.createRemoteGame(body.serverConfigId, body.name)
  })

  handle(CLOUD_CHANNELS.renameGame, (args) => {
    const body = requireObject(args, ['serverConfigId', 'cloudGameId', 'name'])
    if (
      !isOpaqueId(body.serverConfigId) ||
      !isOpaqueId(body.cloudGameId) ||
      typeof body.name !== 'string'
    ) {
      throw new HttpOperationError('invalid-request', 'Cloud game rename fields are invalid.')
    }
    return engine.renameRemoteGame(body.serverConfigId, body.cloudGameId, body.name)
  })

  handle(CLOUD_CHANNELS.deleteGame, async (args) => {
    const body = requireObject(args, ['serverConfigId', 'cloudGameId'])
    if (!isOpaqueId(body.serverConfigId) || !isOpaqueId(body.cloudGameId)) {
      throw new HttpOperationError('invalid-request', 'Cloud game delete fields are invalid.')
    }
    await engine.deleteRemoteGame(body.serverConfigId, body.cloudGameId)
    return null
  })

  handle(CLOUD_CHANNELS.bindGame, async (args) => {
    const body = requireObject(args, ['localGameId', 'serverConfigId', 'cloudGameId'])
    if (
      !isOpaqueId(body.localGameId) ||
      !isOpaqueId(body.serverConfigId) ||
      !isOpaqueId(body.cloudGameId)
    ) {
      throw new HttpOperationError('invalid-request', 'Cloud game binding fields are invalid.')
    }
    await store.bindGame({
      localGameId: body.localGameId,
      serverConfigId: body.serverConfigId,
      cloudGameId: body.cloudGameId,
    })
    return store.snapshot()
  })

  handle(CLOUD_CHANNELS.unbindGame, async (args) => {
    const body = requireObject(args, ['localGameId', 'serverConfigId'])
    if (!isOpaqueId(body.localGameId) || !isOpaqueId(body.serverConfigId)) {
      throw new HttpOperationError('invalid-request', 'Cloud game unbind fields are invalid.')
    }
    await store.unbindGame(body.localGameId, body.serverConfigId)
    return store.snapshot()
  })

  handle(CLOUD_CHANNELS.uploadPoster, (args) => {
    const body = requireObject(args, ['localGameId', 'serverConfigId', 'cloudGameId'])
    if (
      !isOpaqueId(body.localGameId) ||
      !isOpaqueId(body.serverConfigId) ||
      !isOpaqueId(body.cloudGameId)
    ) {
      throw new HttpOperationError('invalid-request', 'Cloud poster fields are invalid.')
    }
    return engine.uploadGamePoster(body.localGameId, body.serverConfigId, body.cloudGameId)
  })

  handle(CLOUD_CHANNELS.downloadPoster, (args) => {
    const body = requireObject(args, ['localGameId', 'serverConfigId', 'cloudGameId'])
    if (
      !isOpaqueId(body.localGameId) ||
      !isOpaqueId(body.serverConfigId) ||
      !isOpaqueId(body.cloudGameId)
    ) {
      throw new HttpOperationError('invalid-request', 'Cloud poster fields are invalid.')
    }
    return engine.downloadGamePoster(body.localGameId, body.serverConfigId, body.cloudGameId)
  })

  handle(CLOUD_CHANNELS.prepareSync, (args) => {
    const body = requireObject(args, [
      'localGameId',
      'serverConfigId',
      'cloudGameId',
      'direction',
      'shouldBackup',
      'shouldDeleteExtras',
    ])
    if (
      !isOpaqueId(body.localGameId) ||
      !isOpaqueId(body.serverConfigId) ||
      !isOpaqueId(body.cloudGameId) ||
      (body.shouldBackup !== undefined && typeof body.shouldBackup !== 'boolean') ||
      (body.shouldDeleteExtras !== undefined && typeof body.shouldDeleteExtras !== 'boolean')
    ) {
      throw new HttpOperationError('invalid-request', 'Cloud sync preview fields are invalid.')
    }
    return engine.prepareSync({
      localGameId: body.localGameId,
      serverConfigId: body.serverConfigId,
      cloudGameId: body.cloudGameId,
      direction: requireDirection(body.direction),
      ...(typeof body.shouldBackup === 'boolean' ? { shouldBackup: body.shouldBackup } : {}),
      ...(typeof body.shouldDeleteExtras === 'boolean'
        ? { shouldDeleteExtras: body.shouldDeleteExtras }
        : {}),
    })
  })

  handle(CLOUD_CHANNELS.updatePreview, (args) => {
    const body = requireObject(args, [
      'previewId',
      'direction',
      'shouldBackup',
      'shouldDeleteExtras',
    ])
    if (
      !isOpaqueId(body.previewId) ||
      typeof body.shouldBackup !== 'boolean' ||
      typeof body.shouldDeleteExtras !== 'boolean'
    ) {
      throw new HttpOperationError('invalid-request', 'Cloud preview update fields are invalid.')
    }
    return engine.updatePreview({
      previewId: body.previewId,
      direction: requireDirection(body.direction),
      shouldBackup: body.shouldBackup,
      shouldDeleteExtras: body.shouldDeleteExtras,
    })
  })

  handle(CLOUD_CHANNELS.executeSync, (args) => {
    const body = requireObject(args, ['previewId'])
    if (!isOpaqueId(body.previewId)) {
      throw new HttpOperationError(
        'invalid-request',
        'The cloud sync preview reference is invalid.',
      )
    }
    return engine.executeSync(body.previewId)
  })

  handle(CLOUD_CHANNELS.jobs, (args) => {
    if (args.length !== 0) {
      throw new HttpOperationError('invalid-request', 'Cloud job list parameters are invalid.')
    }
    return engine.listJobs()
  })

  handle(CLOUD_CHANNELS.job, (args) => {
    const body = requireObject(args, ['jobId'])
    if (!isOpaqueId(body.jobId)) {
      throw new HttpOperationError('invalid-request', 'The cloud job reference is invalid.')
    }
    return engine.getJob(body.jobId)
  })

  handle(CLOUD_CHANNELS.cancelJob, (args) => {
    const body = requireObject(args, ['jobId'])
    if (!isOpaqueId(body.jobId)) {
      throw new HttpOperationError('invalid-request', 'The cloud job reference is invalid.')
    }
    return engine.cancelJob(body.jobId)
  })

  handle(CLOUD_CHANNELS.listBackups, (args) => {
    const body = requireObject(args, ['serverConfigId', 'cloudGameId'])
    if (!isOpaqueId(body.serverConfigId) || !isOpaqueId(body.cloudGameId)) {
      throw new HttpOperationError('invalid-request', 'Cloud backup query fields are invalid.')
    }
    return engine.listCloudBackups(body.serverConfigId, body.cloudGameId)
  })

  handle(CLOUD_CHANNELS.backupManifest, (args) => {
    const body = requireObject(args, ['serverConfigId', 'cloudGameId', 'backupId'])
    if (
      !isOpaqueId(body.serverConfigId) ||
      !isOpaqueId(body.cloudGameId) ||
      !isOpaqueId(body.backupId)
    ) {
      throw new HttpOperationError('invalid-request', 'Cloud backup reference fields are invalid.')
    }
    return engine.getCloudBackupManifest(body.serverConfigId, body.cloudGameId, body.backupId)
  })

  handle(CLOUD_CHANNELS.deleteBackup, async (args) => {
    const body = requireObject(args, ['serverConfigId', 'cloudGameId', 'backupId'])
    if (
      !isOpaqueId(body.serverConfigId) ||
      !isOpaqueId(body.cloudGameId) ||
      !isOpaqueId(body.backupId)
    ) {
      throw new HttpOperationError('invalid-request', 'Cloud backup reference fields are invalid.')
    }
    await engine.deleteCloudBackup(body.serverConfigId, body.cloudGameId, body.backupId)
    return null
  })

  handle(CLOUD_CHANNELS.restoreBackupOnCloud, (args) => {
    const body = requireObject(args, [
      'serverConfigId',
      'cloudGameId',
      'backupId',
      'expectedRevision',
      'localGameId',
    ])
    if (
      !isOpaqueId(body.serverConfigId) ||
      !isOpaqueId(body.cloudGameId) ||
      !isOpaqueId(body.backupId) ||
      !isCloudBackupRestoreRequest({ expectedRevision: body.expectedRevision }) ||
      (body.localGameId !== undefined && !isOpaqueId(body.localGameId))
    ) {
      throw new HttpOperationError('invalid-request', 'Cloud backup restore fields are invalid.')
    }
    return engine.restoreCloudBackupOnServer(
      body.serverConfigId,
      body.cloudGameId,
      body.backupId,
      body.expectedRevision as number,
      typeof body.localGameId === 'string' ? body.localGameId : undefined,
    )
  })

  handle(CLOUD_CHANNELS.prepareRestoreBackup, (args) => {
    const body = requireObject(args, ['localGameId', 'serverConfigId', 'cloudGameId', 'backupId'])
    if (
      !isOpaqueId(body.localGameId) ||
      !isOpaqueId(body.serverConfigId) ||
      !isOpaqueId(body.cloudGameId) ||
      !isOpaqueId(body.backupId)
    ) {
      throw new HttpOperationError('invalid-request', 'Cloud backup restore fields are invalid.')
    }
    return engine.prepareRestoreCloudBackup({
      localGameId: body.localGameId,
      serverConfigId: body.serverConfigId,
      cloudGameId: body.cloudGameId,
      backupId: body.backupId,
    })
  })

  handle(CLOUD_CHANNELS.executeRestoreBackup, (args) => {
    const body = requireObject(args, ['previewId'])
    if (!isOpaqueId(body.previewId)) {
      throw new HttpOperationError(
        'invalid-request',
        'The cloud restore preview reference is invalid.',
      )
    }
    return engine.executeRestoreBackup(body.previewId)
  })

  handle(CLOUD_CHANNELS.authSendCode, async (args) => {
    const body = args[0]
    if (args.length !== 1 || !isCloudSendCodeRequest(body)) {
      throw new HttpOperationError('invalid-request', 'Invalid verification code request.')
    }
    await engine.sendOfficialAuthCode(body)
    return null
  })

  handle(CLOUD_CHANNELS.authRegister, (args) => {
    const body = args[0]
    if (args.length !== 1 || !isCloudRegisterRequest(body)) {
      throw new HttpOperationError('invalid-request', 'Invalid registration parameters.')
    }
    return engine.registerOfficialAccount(body)
  })

  handle(CLOUD_CHANNELS.authLogin, (args) => {
    const body = args[0]
    if (args.length !== 1 || !isCloudLoginRequest(body)) {
      throw new HttpOperationError('invalid-request', 'Invalid login parameters.')
    }
    return engine.loginOfficialAccount(body)
  })

  handle(CLOUD_CHANNELS.authResetPassword, async (args) => {
    const body = args[0]
    if (args.length !== 1 || !isCloudResetPasswordRequest(body)) {
      throw new HttpOperationError('invalid-request', 'Invalid password reset parameters.')
    }
    await engine.resetOfficialPassword(body)
    return null
  })

  handle(CLOUD_CHANNELS.authLogout, (args) => {
    const body = requireObject(args, ['serverConfigId'])
    if (!isOpaqueId(body.serverConfigId)) {
      throw new HttpOperationError('invalid-request', 'The cloud server reference is invalid.')
    }
    return engine.logoutServerAccount(body.serverConfigId)
  })

  handle(CLOUD_CHANNELS.accountProfile, (args) => {
    const body = requireObject(args, ['serverConfigId'])
    if (!isOpaqueId(body.serverConfigId)) {
      throw new HttpOperationError('invalid-request', 'The cloud server reference is invalid.')
    }
    return engine.getAccountProfile(body.serverConfigId)
  })

  return () => {
    for (const channel of Object.values(CLOUD_CHANNELS)) {
      ipc.removeHandler(channel)
    }
  }
}
