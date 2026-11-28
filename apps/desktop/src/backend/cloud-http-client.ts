import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, rename, unlink } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import type { IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { dirname, join } from 'node:path'
import type { Readable } from 'node:stream'
import { URL } from 'node:url'
import {
  CLOUD_HEADERS,
  CLOUD_LIMITS,
  CLOUD_PROTOCOL_VERSION,
  CLOUD_ROUTES,
  OFFICIAL_CLOUD_SERVER_CA_PEM,
  SYNC_LIMITS,
  encodeCloudRelativePath,
  isCloudAccountProfile,
  isCloudAuthSessionResult,
  isCloudBackupList,
  isCloudBackupRestoreResult,
  isCloudGameSnapshot,
  isCloudGameSummary,
  isCloudHealthInfo,
  isCloudRevision,
  isCloudTransactionCommitResult,
  isCloudTransactionCreated,
  isOfficialCloudServerUrl,
  isOpaqueId,
  isOperationResult,
  isPosterHash,
  isSha256,
  isSyncBackupManifest,
} from '@savedata-sync/shared'
import type {
  CloudAccountProfile,
  CloudAuthSessionResult,
  CloudBackupList,
  CloudBackupRestoreRequest,
  CloudBackupRestoreResult,
  CloudCreateTransactionRequest,
  CloudGameSnapshot,
  CloudGameSummary,
  CloudHealthInfo,
  CloudLoginRequest,
  CloudRegisterRequest,
  CloudResetPasswordRequest,
  CloudSendCodeRequest,
  CloudTransactionCommitResult,
  CloudTransactionCreated,
  SyncBackupManifest,
} from '@savedata-sync/shared'
import { HttpOperationError } from './http-errors.ts'

const JSON_REQUEST_TIMEOUT_MS = 30_000
const HEADER_TIMESTAMP_MAX_ABS = 8.64e15

/** 封面下载结果。 */
export interface CloudDownloadedPoster {
  readonly data: Buffer
  readonly contentType: string
  readonly sha256: string | null
}

/** 分片文件流式上传结果。 */
export interface CloudUploadedFileResult {
  readonly fileIndex: number
  readonly sizeBytes: number
  readonly sha256: string
}

/** 文件流式下载结果。 */
export interface CloudDownloadedFileResult {
  readonly sizeBytes: number
  readonly sha256: string
  readonly modifiedAt: number | null
  readonly revision: number | null
}

/** 流式上传文件的可选控制参数。 */
export interface CloudUploadFileOptions {
  readonly signal?: AbortSignal | undefined
  readonly onBytesSent?: ((bytesSent: number) => void) | undefined
}

/** 流式下载文件的可选控制参数。 */
export interface CloudDownloadFileOptions {
  readonly signal?: AbortSignal | undefined
  readonly onBytesReceived?: ((bytesReceived: number) => void) | undefined
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function headerText(value: string | string[] | undefined): string | null {
  return typeof value === 'string' ? value : null
}

function assertHeaderProtocolVersion(raw: string | null): void {
  if (raw === null) {
    return
  }
  const version = Number(raw)
  if (!Number.isSafeInteger(version) || version !== CLOUD_PROTOCOL_VERSION) {
    throw new HttpOperationError('protocol-mismatch', `Unsupported cloud protocol version: ${raw}.`)
  }
}

function buildRequestUrl(
  baseUrl: string,
  routePath: string,
  query?: Readonly<Record<string, string>>,
): URL {
  const target = new URL(baseUrl)
  const prefix = target.pathname === '/' ? '' : target.pathname.replace(/\/+$/u, '')
  target.pathname = `${prefix}${routePath}`
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      target.searchParams.set(key, value)
    }
  }
  return target
}

function formatRoute(template: string, params: Readonly<Record<string, string | number>>): string {
  let path = template
  for (const [key, value] of Object.entries(params)) {
    path = path.replace(`{${key}}`, encodeURIComponent(String(value)))
  }
  return path
}

function mapNetworkError(error: unknown, signal?: AbortSignal): HttpOperationError {
  if (error instanceof HttpOperationError) {
    return error
  }
  if (signal?.aborted) {
    const reason: unknown = signal.reason
    if (reason instanceof HttpOperationError) {
      return reason
    }
    return new HttpOperationError('io-failure', 'The cloud transfer was cancelled.', error)
  }
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
    if (error.code === 'ETIMEDOUT' || error.code === 'ESOCKETTIMEDOUT') {
      return new HttpOperationError('timeout', 'The cloud server request timed out.', error)
    }
  }
  return new HttpOperationError('network-failure', 'Could not reach the cloud server.', error)
}

function parseOperationErrorFromBuffer(body: Buffer, status: number): HttpOperationError {
  if (body.length > 0 && body.length <= CLOUD_LIMITS.maxJsonBytes) {
    try {
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body)
      const parsed: unknown = JSON.parse(text)
      if (
        isOperationResult(parsed, (item): item is unknown => item !== undefined) &&
        parsed.status === 'error'
      ) {
        return new HttpOperationError(parsed.error.code, parsed.error.message)
      }
    } catch {
      /* 非 JSON 错误体按 HTTP 状态码映射。 */
    }
  }
  if (status === 401) {
    return new HttpOperationError('unauthorized', 'The cloud API token is invalid.')
  }
  if (status === 404) {
    return new HttpOperationError('not-found', 'The requested cloud resource does not exist.')
  }
  if (status === 409) {
    return new HttpOperationError('revision-conflict', 'The cloud game changed. Refresh and retry.')
  }
  if (status === 429) {
    return new HttpOperationError('busy', 'Too many requests to the cloud server.')
  }
  if (status === 413) {
    return new HttpOperationError('resource-limit', 'The cloud payload exceeds server limits.')
  }
  return new HttpOperationError('network-failure', `Cloud server returned HTTP ${status}.`)
}

function checkResponseEncoding(encoding: string | null): void {
  if (encoding !== null && encoding.toLowerCase() !== 'identity') {
    throw new HttpOperationError(
      'protocol-mismatch',
      `Unsupported cloud content encoding: ${encoding}.`,
    )
  }
}

async function readResponseBuffer(
  response: IncomingMessage,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  const lengthHeader = headerText(response.headers['content-length'])
  if (lengthHeader !== null && Number(lengthHeader) > maxBytes) {
    throw new HttpOperationError('resource-limit', 'The cloud response body is too large.')
  }
  const chunks: Buffer[] = []
  let total = 0
  return new Promise((resolve, reject) => {
    const cleanup = (): void => {
      signal?.removeEventListener('abort', onAbort)
    }
    const fail = (error: unknown): void => {
      cleanup()
      reject(mapNetworkError(error, signal))
    }
    const onAbort = (): void => fail(signal?.reason)
    if (signal?.aborted) {
      fail(signal.reason)
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    response.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > maxBytes) {
        fail(new HttpOperationError('resource-limit', 'The cloud response body is too large.'))
        return
      }
      chunks.push(chunk)
    })
    response.on('error', fail)
    response.on('end', () => {
      cleanup()
      if (response.complete === false) {
        reject(new HttpOperationError('network-failure', 'The cloud response ended unexpectedly.'))
        return
      }
      resolve(Buffer.concat(chunks, total))
    })
    response.on('close', () => {
      if (response.complete === false) {
        fail(new HttpOperationError('network-failure', 'The cloud response closed early.'))
      }
    })
  })
}

function openHttpRequest(
  url: URL,
  method: string,
  headers: Readonly<Record<string, string | number>>,
  timeoutMs: number,
): ReturnType<typeof httpRequest> {
  if (url.protocol === 'https:') {
    const ca =
      OFFICIAL_CLOUD_SERVER_CA_PEM.trim().length > 0 && isOfficialCloudServerUrl(url.origin)
        ? OFFICIAL_CLOUD_SERVER_CA_PEM
        : undefined
    return httpsRequest(url, { method, headers, timeout: timeoutMs, ...(ca ? { ca } : {}) })
  }
  return httpRequest(url, { method, headers, timeout: timeoutMs })
}

function isPosterHashEnvelope(value: unknown): value is { readonly posterHash: string } {
  return isPlainRecord(value) && Object.keys(value).length === 1 && isPosterHash(value.posterHash)
}

function isCloudGameSummaryArray(value: unknown): value is readonly CloudGameSummary[] {
  return Array.isArray(value) && value.every(isCloudGameSummary)
}

function isNullValue(value: unknown): value is null {
  return value === null
}

/**
 * 自托管云同步服务端的 HTTP/HTTPS REST 客户端；负责鉴权头附加、响应信封校验以及文件流校验传输。
 */
export class CloudHttpClient {
  private async sendJson<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    baseUrl: string,
    routePath: string,
    guard: (value: unknown) => value is T,
    options: {
      readonly token?: string | undefined
      readonly body?: unknown
      readonly rawBody?: Buffer | undefined
      readonly contentType?: string | undefined
      readonly signal?: AbortSignal | undefined
    } = {},
  ): Promise<T> {
    const url = buildRequestUrl(baseUrl, routePath)
    const payload =
      options.rawBody !== undefined
        ? options.rawBody
        : options.body !== undefined
          ? Buffer.from(JSON.stringify(options.body), 'utf8')
          : null
    const headers: Record<string, string | number> = {
      accept: 'application/json',
    }
    if (options.token !== undefined) {
      headers[CLOUD_HEADERS.authorization] = `Bearer ${options.token}`
    }
    if (payload !== null) {
      headers['content-type'] = options.contentType ?? 'application/json; charset=utf-8'
      headers['content-length'] = payload.length
    }

    const { status, body, responseHeaders } = await new Promise<{
      status: number
      body: Buffer
      responseHeaders: Readonly<Record<string, string | string[] | undefined>>
    }>((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(mapNetworkError(options.signal.reason, options.signal))
        return
      }
      const req = openHttpRequest(url, method, headers, JSON_REQUEST_TIMEOUT_MS)
      const onAbort = (): void => {
        req.destroy(mapNetworkError(options.signal?.reason, options.signal))
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })
      const cleanup = (): void => {
        options.signal?.removeEventListener('abort', onAbort)
      }
      req.on('timeout', () => {
        req.destroy(new HttpOperationError('timeout', 'The cloud server request timed out.'))
      })
      req.on('error', (error) => {
        cleanup()
        reject(mapNetworkError(error, options.signal))
      })
      req.on('response', (response) => {
        const handleResponse = async (): Promise<void> => {
          try {
            assertHeaderProtocolVersion(headerText(response.headers[CLOUD_HEADERS.protocolVersion]))
            checkResponseEncoding(headerText(response.headers['content-encoding']))
            const bytes = await readResponseBuffer(
              response,
              CLOUD_LIMITS.maxJsonBytes,
              options.signal,
            )
            cleanup()
            resolve({
              status: response.statusCode ?? 0,
              body: bytes,
              responseHeaders: response.headers,
            })
          } catch (error) {
            cleanup()
            reject(mapNetworkError(error, options.signal))
          }
        }
        handleResponse().catch((error: unknown) => {
          cleanup()
          reject(mapNetworkError(error, options.signal))
        })
      })
      req.end(payload ?? undefined)
    })

    assertHeaderProtocolVersion(headerText(responseHeaders[CLOUD_HEADERS.protocolVersion]))
    let parsed: unknown
    try {
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body)
      parsed = JSON.parse(text)
    } catch (error) {
      if (status >= 400) {
        throw parseOperationErrorFromBuffer(body, status)
      }
      throw new HttpOperationError(
        'protocol-mismatch',
        'The cloud server response is not JSON.',
        error,
      )
    }
    if (isOperationResult(parsed, (item): item is unknown => item !== undefined)) {
      if (parsed.status === 'error') {
        throw new HttpOperationError(parsed.error.code, parsed.error.message)
      }
      if (status < 200 || status >= 300) {
        throw new HttpOperationError('protocol-mismatch', `Unexpected HTTP status ${status}.`)
      }
      if (!guard(parsed.value)) {
        throw new HttpOperationError(
          'protocol-mismatch',
          'The cloud server response schema is invalid.',
        )
      }
      return parsed.value
    }
    throw parseOperationErrorFromBuffer(body, status)
  }

  /** 读取云服务器健康状态与协议版本；此接口不需要鉴权。 */
  health(baseUrl: string, signal?: AbortSignal): Promise<CloudHealthInfo> {
    return this.sendJson('GET', baseUrl, CLOUD_ROUTES.health, isCloudHealthInfo, { signal })
  }

  /** 请求服务端发送邮箱验证码。 */
  async sendAuthCode(
    baseUrl: string,
    payload: CloudSendCodeRequest,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.sendJson('POST', baseUrl, CLOUD_ROUTES.authSendCode, isNullValue, {
      body: payload,
      signal,
    })
  }

  /** 在官方账号模式服务器注册新账号并获取会话令牌。 */
  registerAccount(
    baseUrl: string,
    payload: CloudRegisterRequest,
    signal?: AbortSignal,
  ): Promise<CloudAuthSessionResult> {
    return this.sendJson('POST', baseUrl, CLOUD_ROUTES.authRegister, isCloudAuthSessionResult, {
      body: payload,
      signal,
    })
  }

  /** 使用邮箱与密码登录并获取个人会话令牌。 */
  loginAccount(
    baseUrl: string,
    payload: CloudLoginRequest,
    signal?: AbortSignal,
  ): Promise<CloudAuthSessionResult> {
    return this.sendJson('POST', baseUrl, CLOUD_ROUTES.authLogin, isCloudAuthSessionResult, {
      body: payload,
      signal,
    })
  }

  /** 通过邮箱验证码重置账号密码。 */
  async resetPassword(
    baseUrl: string,
    payload: CloudResetPasswordRequest,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.sendJson('POST', baseUrl, CLOUD_ROUTES.authResetPassword, isNullValue, {
      body: payload,
      signal,
    })
  }

  /** 吊销当前个人会话令牌。 */
  async logoutAccount(baseUrl: string, token: string, signal?: AbortSignal): Promise<void> {
    await this.sendJson('POST', baseUrl, CLOUD_ROUTES.authLogout, isNullValue, {
      token,
      signal,
    })
  }

  /** 读取当前账号信息及当月/累计出网下载流量统计。 */
  getAccountProfile(
    baseUrl: string,
    token: string,
    signal?: AbortSignal,
  ): Promise<CloudAccountProfile> {
    return this.sendJson('GET', baseUrl, CLOUD_ROUTES.accountMe, isCloudAccountProfile, {
      token,
      signal,
    })
  }

  /** 列出云端游戏列表。 */
  listGames(
    baseUrl: string,
    token: string,
    signal?: AbortSignal,
  ): Promise<readonly CloudGameSummary[]> {
    return this.sendJson('GET', baseUrl, CLOUD_ROUTES.games, isCloudGameSummaryArray, {
      token,
      signal,
    })
  }

  /** 在云端创建新游戏。 */
  createGame(
    baseUrl: string,
    token: string,
    name: string,
    signal?: AbortSignal,
  ): Promise<CloudGameSummary> {
    return this.sendJson('POST', baseUrl, CLOUD_ROUTES.games, isCloudGameSummary, {
      token,
      body: { name },
      signal,
    })
  }

  /** 重命名云端游戏。 */
  renameGame(
    baseUrl: string,
    token: string,
    gameId: string,
    name: string,
    signal?: AbortSignal,
  ): Promise<CloudGameSummary> {
    if (!isOpaqueId(gameId)) {
      throw new HttpOperationError('invalid-request', 'The cloud game reference is invalid.')
    }
    return this.sendJson(
      'PATCH',
      baseUrl,
      formatRoute(CLOUD_ROUTES.game, { gameId }),
      isCloudGameSummary,
      { token, body: { name }, signal },
    )
  }

  /** 删除云端游戏及其存档、备份和封面。 */
  async deleteGame(
    baseUrl: string,
    token: string,
    gameId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    if (!isOpaqueId(gameId)) {
      throw new HttpOperationError('invalid-request', 'The cloud game reference is invalid.')
    }
    await this.sendJson(
      'DELETE',
      baseUrl,
      formatRoute(CLOUD_ROUTES.game, { gameId }),
      isNullValue,
      {
        token,
        signal,
      },
    )
  }

  /** 下载云端游戏封面原始字节。 */
  async getPoster(
    baseUrl: string,
    token: string,
    gameId: string,
    signal?: AbortSignal,
  ): Promise<CloudDownloadedPoster> {
    if (!isOpaqueId(gameId)) {
      throw new HttpOperationError('invalid-request', 'The cloud game reference is invalid.')
    }
    const url = buildRequestUrl(baseUrl, formatRoute(CLOUD_ROUTES.poster, { gameId }))
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(mapNetworkError(signal.reason, signal))
        return
      }
      const req = openHttpRequest(
        url,
        'GET',
        { [CLOUD_HEADERS.authorization]: `Bearer ${token}` },
        JSON_REQUEST_TIMEOUT_MS,
      )
      const onAbort = (): void => {
        req.destroy(mapNetworkError(signal?.reason, signal))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      const cleanup = (): void => {
        signal?.removeEventListener('abort', onAbort)
      }
      req.on('timeout', () => {
        req.destroy(new HttpOperationError('timeout', 'The cloud poster request timed out.'))
      })
      req.on('error', (error) => {
        cleanup()
        reject(mapNetworkError(error, signal))
      })
      req.on('response', (response) => {
        const handleResponse = async (): Promise<void> => {
          try {
            assertHeaderProtocolVersion(headerText(response.headers[CLOUD_HEADERS.protocolVersion]))
            checkResponseEncoding(headerText(response.headers['content-encoding']))
            const status = response.statusCode ?? 0
            if (status !== 200) {
              const body = await readResponseBuffer(response, CLOUD_LIMITS.maxJsonBytes, signal)
              cleanup()
              reject(parseOperationErrorFromBuffer(body, status))
              return
            }
            const data = await readResponseBuffer(response, CLOUD_LIMITS.maxPosterBytes, signal)
            cleanup()
            const sha256Header = headerText(response.headers[CLOUD_HEADERS.sha256])
            const contentType = headerText(response.headers['content-type']) ?? 'image/png'
            resolve({
              data,
              contentType,
              sha256: sha256Header && isSha256(sha256Header) ? sha256Header : null,
            })
          } catch (error) {
            cleanup()
            reject(mapNetworkError(error, signal))
          }
        }
        handleResponse().catch((error: unknown) => {
          cleanup()
          reject(mapNetworkError(error, signal))
        })
      })
      req.end()
    })
  }

  /** 上传或替换云端游戏封面。 */
  putPoster(
    baseUrl: string,
    token: string,
    gameId: string,
    data: Buffer,
    contentType: string,
    signal?: AbortSignal,
  ): Promise<{ readonly posterHash: string }> {
    if (!isOpaqueId(gameId) || data.length === 0 || data.length > CLOUD_LIMITS.maxPosterBytes) {
      throw new HttpOperationError('invalid-request', 'The poster payload is invalid.')
    }
    return this.sendJson(
      'PUT',
      baseUrl,
      formatRoute(CLOUD_ROUTES.poster, { gameId }),
      isPosterHashEnvelope,
      { token, rawBody: data, contentType, signal },
    )
  }

  /** 删除云端游戏封面。 */
  async deletePoster(
    baseUrl: string,
    token: string,
    gameId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    if (!isOpaqueId(gameId)) {
      throw new HttpOperationError('invalid-request', 'The cloud game reference is invalid.')
    }
    await this.sendJson(
      'DELETE',
      baseUrl,
      formatRoute(CLOUD_ROUTES.poster, { gameId }),
      isNullValue,
      { token, signal },
    )
  }

  /** 读取云端游戏当前快照与版本号。 */
  getSnapshot(
    baseUrl: string,
    token: string,
    gameId: string,
    signal?: AbortSignal,
  ): Promise<CloudGameSnapshot> {
    if (!isOpaqueId(gameId)) {
      throw new HttpOperationError('invalid-request', 'The cloud game reference is invalid.')
    }
    return this.sendJson(
      'GET',
      baseUrl,
      formatRoute(CLOUD_ROUTES.snapshot, { gameId }),
      isCloudGameSnapshot,
      { token, signal },
    )
  }

  /** 创建上传事务。 */
  createTransaction(
    baseUrl: string,
    token: string,
    gameId: string,
    request: CloudCreateTransactionRequest,
    signal?: AbortSignal,
  ): Promise<CloudTransactionCreated> {
    if (!isOpaqueId(gameId)) {
      throw new HttpOperationError('invalid-request', 'The cloud game reference is invalid.')
    }
    return this.sendJson(
      'POST',
      baseUrl,
      formatRoute(CLOUD_ROUTES.transactions, { gameId }),
      isCloudTransactionCreated,
      { token, body: request, signal },
    )
  }

  /** 流式上传事务中的第 fileIndex 个差异文件并计算实际发送字节数与 SHA-256。 */
  async uploadTransactionFile(
    baseUrl: string,
    token: string,
    gameId: string,
    txId: string,
    fileIndex: number,
    stream: Readable,
    sizeBytes: number,
    options: CloudUploadFileOptions = {},
  ): Promise<CloudUploadedFileResult> {
    if (
      !isOpaqueId(gameId) ||
      !isOpaqueId(txId) ||
      !Number.isSafeInteger(fileIndex) ||
      fileIndex < 0 ||
      !Number.isSafeInteger(sizeBytes) ||
      sizeBytes < 0 ||
      sizeBytes > CLOUD_LIMITS.maxFileBytes
    ) {
      stream.destroy()
      throw new HttpOperationError('invalid-request', 'The upload file parameters are invalid.')
    }
    const url = buildRequestUrl(
      baseUrl,
      formatRoute(CLOUD_ROUTES.transactionFile, { gameId, txId, fileIndex }),
    )
    const signal = options.signal
    const hasher = createHash('sha256')
    let sent = 0

    const responseData = await new Promise<{
      status: number
      body: Buffer
      responseHeaders: Readonly<Record<string, string | string[] | undefined>>
    }>((resolve, reject) => {
      if (signal?.aborted) {
        stream.destroy()
        reject(mapNetworkError(signal.reason, signal))
        return
      }
      const req = openHttpRequest(
        url,
        'PUT',
        {
          [CLOUD_HEADERS.authorization]: `Bearer ${token}`,
          'content-type': 'application/octet-stream',
          'content-length': sizeBytes,
          accept: 'application/json',
        },
        SYNC_LIMITS.scanTimeoutMs,
      )
      let isSettled = false
      const cleanup = (): void => {
        signal?.removeEventListener('abort', onAbort)
      }
      const fail = (error: unknown): void => {
        if (isSettled) {
          return
        }
        isSettled = true
        cleanup()
        stream.destroy()
        req.destroy()
        reject(mapNetworkError(error, signal))
      }
      const onAbort = (): void => fail(signal?.reason)
      signal?.addEventListener('abort', onAbort, { once: true })

      req.on('timeout', () =>
        fail(new HttpOperationError('timeout', 'Uploading a file to the cloud timed out.')),
      )
      req.on('error', fail)
      stream.on('error', fail)
      stream.on('data', (chunk: Buffer) => {
        sent += chunk.length
        if (sent > sizeBytes) {
          fail(new HttpOperationError('source-changed', 'The local file grew while uploading.'))
          return
        }
        hasher.update(chunk)
        options.onBytesSent?.(sent)
      })
      req.on('response', (response) => {
        const handleResponse = async (): Promise<void> => {
          try {
            assertHeaderProtocolVersion(headerText(response.headers[CLOUD_HEADERS.protocolVersion]))
            checkResponseEncoding(headerText(response.headers['content-encoding']))
            const body = await readResponseBuffer(response, CLOUD_LIMITS.maxJsonBytes, signal)
            if (isSettled) {
              return
            }
            isSettled = true
            cleanup()
            resolve({
              status: response.statusCode ?? 0,
              body,
              responseHeaders: response.headers,
            })
          } catch (error) {
            fail(error)
          }
        }
        handleResponse().catch(fail)
      })
      stream.pipe(req)
    })

    assertHeaderProtocolVersion(
      headerText(responseData.responseHeaders[CLOUD_HEADERS.protocolVersion]),
    )
    if (sent !== sizeBytes) {
      throw new HttpOperationError(
        'source-changed',
        'The local file length changed before upload completed.',
      )
    }
    let parsed: unknown
    try {
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        responseData.body,
      )
      parsed = JSON.parse(text)
    } catch (error) {
      if (responseData.status >= 400) {
        throw parseOperationErrorFromBuffer(responseData.body, responseData.status)
      }
      throw new HttpOperationError('protocol-mismatch', 'The upload response is invalid.', error)
    }
    if (isOperationResult(parsed, isNullValue)) {
      if (parsed.status === 'error') {
        throw new HttpOperationError(parsed.error.code, parsed.error.message)
      }
      if (responseData.status < 200 || responseData.status >= 300) {
        throw new HttpOperationError(
          'protocol-mismatch',
          `Unexpected HTTP status ${responseData.status}.`,
        )
      }
      return {
        fileIndex,
        sizeBytes: sent,
        sha256: hasher.digest('hex'),
      }
    }
    throw parseOperationErrorFromBuffer(responseData.body, responseData.status)
  }

  /** 提交上传事务。 */
  commitTransaction(
    baseUrl: string,
    token: string,
    gameId: string,
    txId: string,
    signal?: AbortSignal,
  ): Promise<CloudTransactionCommitResult> {
    if (!isOpaqueId(gameId) || !isOpaqueId(txId)) {
      throw new HttpOperationError('invalid-request', 'The transaction reference is invalid.')
    }
    return this.sendJson(
      'POST',
      baseUrl,
      formatRoute(CLOUD_ROUTES.transactionCommit, { gameId, txId }),
      isCloudTransactionCommitResult,
      { token, signal },
    )
  }

  /** 取消并清理上传暂存事务。 */
  async cancelTransaction(
    baseUrl: string,
    token: string,
    gameId: string,
    txId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    if (!isOpaqueId(gameId) || !isOpaqueId(txId)) {
      throw new HttpOperationError('invalid-request', 'The transaction reference is invalid.')
    }
    await this.sendJson(
      'DELETE',
      baseUrl,
      formatRoute(CLOUD_ROUTES.transaction, { gameId, txId }),
      isNullValue,
      { token, signal },
    )
  }

  /** 流式下载云端当前存档文件到本地目标路径，校验字节上限与 x-cloud-sha256。 */
  downloadCurrentFile(
    baseUrl: string,
    token: string,
    gameId: string,
    relativePath: readonly string[],
    expectedRevision: number | null,
    destPath: string,
    options: CloudDownloadFileOptions = {},
  ): Promise<CloudDownloadedFileResult> {
    if (!isOpaqueId(gameId)) {
      throw new HttpOperationError('invalid-request', 'The cloud game reference is invalid.')
    }
    if (expectedRevision !== null && !isCloudRevision(expectedRevision)) {
      throw new HttpOperationError('invalid-request', 'The expected cloud revision is invalid.')
    }
    const query: Record<string, string> = {
      path: encodeCloudRelativePath(relativePath),
      ...(expectedRevision !== null ? { revision: String(expectedRevision) } : {}),
    }
    return this.streamDownloadToFile(
      baseUrl,
      token,
      formatRoute(CLOUD_ROUTES.files, { gameId }),
      query,
      destPath,
      options,
    )
  }

  /** 列出云端游戏的历史备份轮次与不完整轮次。 */
  listBackups(
    baseUrl: string,
    token: string,
    gameId: string,
    signal?: AbortSignal,
  ): Promise<CloudBackupList> {
    if (!isOpaqueId(gameId)) {
      throw new HttpOperationError('invalid-request', 'The cloud game reference is invalid.')
    }
    return this.sendJson(
      'GET',
      baseUrl,
      formatRoute(CLOUD_ROUTES.backups, { gameId }),
      isCloudBackupList,
      { token, signal },
    )
  }

  /** 读取云端单轮备份的清单。 */
  getBackupManifest(
    baseUrl: string,
    token: string,
    gameId: string,
    backupId: string,
    signal?: AbortSignal,
  ): Promise<SyncBackupManifest> {
    if (!isOpaqueId(gameId) || !isOpaqueId(backupId)) {
      throw new HttpOperationError('invalid-request', 'The cloud backup reference is invalid.')
    }
    return this.sendJson(
      'GET',
      baseUrl,
      formatRoute(CLOUD_ROUTES.backup, { gameId, backupId }),
      isSyncBackupManifest,
      { token, signal },
    )
  }

  /** 流式下载云端某轮备份中的单个文件到本地目标路径，校验字节上限与 x-cloud-sha256。 */
  downloadBackupFile(
    baseUrl: string,
    token: string,
    gameId: string,
    backupId: string,
    relativePath: readonly string[],
    destPath: string,
    options: CloudDownloadFileOptions = {},
  ): Promise<CloudDownloadedFileResult> {
    if (!isOpaqueId(gameId) || !isOpaqueId(backupId)) {
      throw new HttpOperationError('invalid-request', 'The cloud backup reference is invalid.')
    }
    return this.streamDownloadToFile(
      baseUrl,
      token,
      formatRoute(CLOUD_ROUTES.backupFiles, { gameId, backupId }),
      { path: encodeCloudRelativePath(relativePath) },
      destPath,
      options,
    )
  }

  /** 在云端将当前存档回滚到指定历史备份轮次。 */
  restoreBackupOnCloud(
    baseUrl: string,
    token: string,
    gameId: string,
    backupId: string,
    expectedRevision: number,
    signal?: AbortSignal,
  ): Promise<CloudBackupRestoreResult> {
    if (!isOpaqueId(gameId) || !isOpaqueId(backupId) || !isCloudRevision(expectedRevision)) {
      throw new HttpOperationError('invalid-request', 'The cloud restore parameters are invalid.')
    }
    const body: CloudBackupRestoreRequest = { expectedRevision }
    return this.sendJson(
      'POST',
      baseUrl,
      formatRoute(CLOUD_ROUTES.backupRestore, { gameId, backupId }),
      isCloudBackupRestoreResult,
      { token, body, signal },
    )
  }

  /** 删除云端指定的历史备份轮次。 */
  async deleteBackup(
    baseUrl: string,
    token: string,
    gameId: string,
    backupId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    if (!isOpaqueId(gameId) || !isOpaqueId(backupId)) {
      throw new HttpOperationError('invalid-request', 'The cloud backup reference is invalid.')
    }
    await this.sendJson(
      'DELETE',
      baseUrl,
      formatRoute(CLOUD_ROUTES.backup, { gameId, backupId }),
      isNullValue,
      { token, signal },
    )
  }

  private async streamDownloadToFile(
    baseUrl: string,
    token: string,
    routePath: string,
    query: Readonly<Record<string, string>>,
    destPath: string,
    options: CloudDownloadFileOptions,
  ): Promise<CloudDownloadedFileResult> {
    await mkdir(dirname(destPath), { recursive: true })
    const temporaryPath = join(dirname(destPath), `.download-${randomUUID()}.tmp`)
    const url = buildRequestUrl(baseUrl, routePath, query)
    const signal = options.signal

    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(mapNetworkError(signal.reason, signal))
        return
      }
      const req = openHttpRequest(
        url,
        'GET',
        { [CLOUD_HEADERS.authorization]: `Bearer ${token}` },
        SYNC_LIMITS.scanTimeoutMs,
      )
      let isSettled = false
      const cleanup = (): void => {
        signal?.removeEventListener('abort', onAbort)
      }
      const fail = (error: unknown): void => {
        if (isSettled) {
          return
        }
        isSettled = true
        cleanup()
        req.destroy()
        void unlink(temporaryPath)
          .catch(() => undefined)
          .finally(() => reject(mapNetworkError(error, signal)))
      }
      const onAbort = (): void => fail(signal?.reason)
      signal?.addEventListener('abort', onAbort, { once: true })

      req.on('timeout', () =>
        fail(new HttpOperationError('timeout', 'Downloading a file from the cloud timed out.')),
      )
      req.on('error', fail)
      req.on('response', (response) => {
        const handleResponse = async (): Promise<void> => {
          try {
            assertHeaderProtocolVersion(headerText(response.headers[CLOUD_HEADERS.protocolVersion]))
            checkResponseEncoding(headerText(response.headers['content-encoding']))
            const status = response.statusCode ?? 0
            if (status !== 200) {
              const body = await readResponseBuffer(response, CLOUD_LIMITS.maxJsonBytes, signal)
              fail(parseOperationErrorFromBuffer(body, status))
              return
            }
            const lengthHeader = headerText(response.headers['content-length'])
            const expectedLength = lengthHeader !== null ? Number(lengthHeader) : null
            if (
              expectedLength !== null &&
              (!Number.isSafeInteger(expectedLength) ||
                expectedLength < 0 ||
                expectedLength > CLOUD_LIMITS.maxFileBytes)
            ) {
              fail(
                new HttpOperationError(
                  'resource-limit',
                  'The cloud file size exceeds the allowed limit.',
                ),
              )
              return
            }
            const expectedSha = headerText(response.headers[CLOUD_HEADERS.sha256])
            if (expectedSha !== null && !isSha256(expectedSha)) {
              fail(new HttpOperationError('protocol-mismatch', 'Invalid cloud checksum header.'))
              return
            }
            const rawModifiedAt = headerText(response.headers[CLOUD_HEADERS.modifiedAt])
            const modifiedAt =
              rawModifiedAt !== null && /^-?\d+$/.test(rawModifiedAt) ? Number(rawModifiedAt) : null
            if (
              modifiedAt !== null &&
              (!Number.isSafeInteger(modifiedAt) || Math.abs(modifiedAt) > HEADER_TIMESTAMP_MAX_ABS)
            ) {
              fail(new HttpOperationError('protocol-mismatch', 'Invalid cloud timestamp header.'))
              return
            }
            const rawRevision = headerText(response.headers[CLOUD_HEADERS.revision])
            const revision =
              rawRevision !== null && /^\d+$/.test(rawRevision) ? Number(rawRevision) : null
            if (revision !== null && !isCloudRevision(revision)) {
              fail(new HttpOperationError('protocol-mismatch', 'Invalid cloud revision header.'))
              return
            }

            const handle = await open(temporaryPath, 'wx', 0o600)
            const hasher = createHash('sha256')
            let received = 0
            try {
              for await (const chunk of response.iterator({ destroyOnReturn: false })) {
                if (signal?.aborted) {
                  throw mapNetworkError(signal.reason, signal)
                }
                if (!Buffer.isBuffer(chunk)) {
                  throw new HttpOperationError('io-failure', 'Unexpected stream chunk type.')
                }
                received += chunk.length
                if (received > CLOUD_LIMITS.maxFileBytes) {
                  throw new HttpOperationError(
                    'resource-limit',
                    'The downloaded cloud file exceeds the allowed limit.',
                  )
                }
                hasher.update(chunk)
                for (let offset = 0; offset < chunk.length;) {
                  const written = await handle.write(chunk, offset, chunk.length - offset)
                  if (written.bytesWritten === 0) {
                    throw new HttpOperationError(
                      'io-failure',
                      'Failed to write downloaded cloud file.',
                    )
                  }
                  offset += written.bytesWritten
                }
                options.onBytesReceived?.(received)
              }
              if (!response.complete) {
                throw new HttpOperationError(
                  'network-failure',
                  'The cloud file download ended unexpectedly.',
                )
              }
              if (expectedLength !== null && received !== expectedLength) {
                throw new HttpOperationError(
                  'checksum-mismatch',
                  'The downloaded cloud file length does not match the header.',
                )
              }
              const actualSha = hasher.digest('hex')
              if (expectedSha !== null && actualSha !== expectedSha) {
                throw new HttpOperationError(
                  'checksum-mismatch',
                  'The downloaded cloud file checksum does not match.',
                )
              }
              await handle.close()
              await rename(temporaryPath, destPath)
              if (isSettled) {
                await unlink(destPath).catch(() => undefined)
                return
              }
              isSettled = true
              cleanup()
              resolve({ sizeBytes: received, sha256: actualSha, modifiedAt, revision })
            } catch (error) {
              await handle.close().catch(() => undefined)
              fail(error)
            }
          } catch (error) {
            fail(error)
          }
        }
        handleResponse().catch(fail)
      })
      req.end()
    })
  }
}
