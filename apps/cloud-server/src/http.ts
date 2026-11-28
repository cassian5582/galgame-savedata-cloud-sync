import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { pipeline } from 'node:stream/promises'
import {
  CLOUD_HEADERS,
  CLOUD_LIMITS,
  CLOUD_PROTOCOL_VERSION,
  HTTP_ERROR_STATUS,
  POSTER_MIME_TYPES,
  decodeCloudRelativePath,
  isCloudBackupRestoreRequest,
  isCloudCreateTransactionRequest,
  isCloudLoginRequest,
  isCloudRegisterRequest,
  isCloudResetPasswordRequest,
  isCloudRevision,
  isCloudSendCodeRequest,
  isOpaqueId,
} from '@savedata-sync/shared'
import type { OperationResult } from '@savedata-sync/shared'
import { AccountStore } from './accounts.ts'
import { TokenAuthenticator, extractBearerToken, resolveClientIp } from './auth.ts'
import type { CloudServerConfig } from './config.ts'
import { CloudServerError, toCloudServerError } from './errors.ts'
import type { EmailSender } from './mailer.ts'
import type { CloudStorage } from './storage.ts'

/** 创建云同步 HTTP 服务的可选依赖。 */
export interface CloudHttpServerOptions {
  readonly accountStore?: AccountStore
  readonly emailSender?: EmailSender
}

/** 已启动的云同步 HTTP 服务句柄。 */
export interface CloudHttpServer {
  /** 启动监听并返回实际绑定的地址与端口。 */
  start(): Promise<{ readonly host: string; readonly port: number }>
  /** 停止接收新请求并关闭连接。 */
  stop(): Promise<void>
}

interface ParsedRoute {
  readonly kind:
    | 'health'
    | 'auth-send-code'
    | 'auth-register'
    | 'auth-login'
    | 'auth-reset-password'
    | 'auth-logout'
    | 'account-me'
    | 'games'
    | 'game'
    | 'poster'
    | 'snapshot'
    | 'transactions'
    | 'transaction'
    | 'transaction-file'
    | 'transaction-commit'
    | 'files'
    | 'backups'
    | 'backup'
    | 'backup-files'
    | 'backup-restore'
  readonly gameId: string | null
  readonly txId: string | null
  readonly fileIndex: number | null
  readonly backupId: string | null
  readonly path: readonly string[] | null
  readonly revision: number | null
}

function invalidRequest(message = 'The HTTP request format is invalid.'): never {
  throw new CloudServerError('invalid-request', message)
}

function readNameBody(body: unknown): string {
  if (
    typeof body !== 'object' ||
    body === null ||
    Array.isArray(body) ||
    Object.keys(body).length !== 1 ||
    !('name' in body) ||
    typeof body.name !== 'string' ||
    body.name.trim().length === 0 ||
    body.name.trim().length > CLOUD_LIMITS.maxNameLength ||
    /[\uD800-\uDFFF]/u.test(body.name)
  ) {
    invalidRequest('Expected { name }.')
  }
  return body.name
}

function inspectJsonKeys(text: string): void {
  let position = 0
  const skip = (): void => {
    while (/\s/.test(text[position] ?? '') && position < text.length) {
      position++
    }
  }
  const readString = (): string => {
    const start = position++
    while (position < text.length) {
      const ch = text[position++]
      if (ch === '\\') {
        position++
      } else if (ch === '"') {
        return JSON.parse(text.slice(start, position)) as string
      }
    }
    return invalidRequest()
  }
  const readValue = (depth: number): void => {
    if (depth > 128) {
      invalidRequest()
    }
    skip()
    const ch = text[position]
    if (ch === '"') {
      readString()
      return
    }
    if (ch === '{' || ch === '[') {
      const isObject = ch === '{'
      const end = isObject ? '}' : ']'
      const keys = new Set<string>()
      position++
      skip()
      if (text[position] === end) {
        position++
        return
      }
      while (position < text.length) {
        if (isObject) {
          skip()
          const key = readString()
          if (keys.has(key)) {
            invalidRequest()
          }
          keys.add(key)
          skip()
          position++
        }
        readValue(depth + 1)
        skip()
        if (text[position++] === end) {
          return
        }
      }
      invalidRequest()
    }
    while (position < text.length && !/[\s,}\]]/.test(text[position] ?? '')) {
      position++
    }
  }
  readValue(0)
}

function inspectHeaders(request: IncomingMessage): void {
  const names = new Set<string>()
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    const name = request.rawHeaders[index]?.toLowerCase()
    if (!name || names.has(name)) {
      invalidRequest('Duplicate or malformed HTTP headers.')
    }
    names.add(name)
  }
  if (!names.has('host') || names.has('content-encoding') || names.has('range')) {
    invalidRequest('Unsupported HTTP header.')
  }
  const length = request.headers['content-length']
  const encoding = request.headers['transfer-encoding']
  if (length !== undefined && (typeof length !== 'string' || !/^(0|[1-9]\d*)$/.test(length))) {
    invalidRequest('Invalid Content-Length header.')
  }
  if (encoding !== undefined && (encoding !== 'chunked' || length !== undefined)) {
    invalidRequest('Invalid Transfer-Encoding header.')
  }
}

function parseQuery(rawQuery: string, allowedKeys: readonly string[]): ReadonlyMap<string, string> {
  const query = new Map<string, string>()
  if (rawQuery.length === 0) {
    return query
  }
  for (const field of rawQuery.split('&')) {
    const separator = field.indexOf('=')
    if (separator <= 0) {
      invalidRequest()
    }
    const key = decodeURIComponent(field.slice(0, separator))
    const value = decodeURIComponent(field.slice(separator + 1).replaceAll('+', ' '))
    if (!allowedKeys.includes(key) || query.has(key)) {
      invalidRequest()
    }
    query.set(key, value)
  }
  return query
}

function parseRoute(request: IncomingMessage): ParsedRoute {
  const url = request.url ?? ''
  if (!url.startsWith('/') || url.startsWith('//') || url.length > 4096 || /[#\\\s]/.test(url)) {
    invalidRequest()
  }
  const parts = url.split('?')
  if (parts.length > 2) {
    invalidRequest()
  }

  let segments: string[]
  try {
    segments = (parts[0] ?? '').split('/').slice(1).map(decodeURIComponent)
  } catch {
    invalidRequest('Invalid URL path encoding.')
  }
  const rawQuery = parts[1] ?? ''
  const method = request.method ?? ''
  const [api, version, resource, gameId, subResource, subId, leaf, fileIndexRaw] = segments

  if (api !== 'api' || version !== 'v1') {
    invalidRequest('Unknown API version.')
  }

  if (segments.length === 3 && resource === 'health' && method === 'GET') {
    parseQuery(rawQuery, [])
    return {
      kind: 'health',
      gameId: null,
      txId: null,
      fileIndex: null,
      backupId: null,
      path: null,
      revision: null,
    }
  }

  if (segments.length === 4 && resource === 'auth' && method === 'POST') {
    parseQuery(rawQuery, [])
    const authKindMap: Readonly<Record<string, ParsedRoute['kind']>> = {
      'send-code': 'auth-send-code',
      register: 'auth-register',
      login: 'auth-login',
      'reset-password': 'auth-reset-password',
      logout: 'auth-logout',
    }
    const matched = authKindMap[gameId ?? '']
    if (matched) {
      return {
        kind: matched,
        gameId: null,
        txId: null,
        fileIndex: null,
        backupId: null,
        path: null,
        revision: null,
      }
    }
    invalidRequest('Unknown auth route.')
  }

  if (segments.length === 4 && resource === 'account' && gameId === 'me' && method === 'GET') {
    parseQuery(rawQuery, [])
    return {
      kind: 'account-me',
      gameId: null,
      txId: null,
      fileIndex: null,
      backupId: null,
      path: null,
      revision: null,
    }
  }

  if (segments.length === 3 && resource === 'games' && (method === 'GET' || method === 'POST')) {
    parseQuery(rawQuery, [])
    return {
      kind: 'games',
      gameId: null,
      txId: null,
      fileIndex: null,
      backupId: null,
      path: null,
      revision: null,
    }
  }

  if (resource !== 'games' || !isOpaqueId(gameId)) {
    invalidRequest('Unknown route or invalid game ID.')
  }

  if (segments.length === 4 && (method === 'PATCH' || method === 'DELETE')) {
    parseQuery(rawQuery, [])
    return {
      kind: 'game',
      gameId,
      txId: null,
      fileIndex: null,
      backupId: null,
      path: null,
      revision: null,
    }
  }

  if (
    segments.length === 5 &&
    subResource === 'poster' &&
    (method === 'GET' || method === 'PUT' || method === 'DELETE')
  ) {
    parseQuery(rawQuery, [])
    return {
      kind: 'poster',
      gameId,
      txId: null,
      fileIndex: null,
      backupId: null,
      path: null,
      revision: null,
    }
  }

  if (segments.length === 5 && subResource === 'snapshot' && method === 'GET') {
    parseQuery(rawQuery, [])
    return {
      kind: 'snapshot',
      gameId,
      txId: null,
      fileIndex: null,
      backupId: null,
      path: null,
      revision: null,
    }
  }

  if (segments.length === 5 && subResource === 'files' && method === 'GET') {
    const query = parseQuery(rawQuery, ['path', 'revision'])
    const rawPath = query.get('path')
    const decodedPath = typeof rawPath === 'string' ? decodeCloudRelativePath(rawPath) : null
    if (!decodedPath) {
      invalidRequest('Invalid file path.')
    }
    const rawRevision = query.get('revision')
    let revision: number | null = null
    if (rawRevision !== undefined) {
      if (!/^\d+$/.test(rawRevision) || !isCloudRevision(Number(rawRevision))) {
        invalidRequest('Invalid revision parameter.')
      }
      revision = Number(rawRevision)
    }
    return {
      kind: 'files',
      gameId,
      txId: null,
      fileIndex: null,
      backupId: null,
      path: decodedPath,
      revision,
    }
  }

  if (segments.length === 5 && subResource === 'transactions' && method === 'POST') {
    parseQuery(rawQuery, [])
    return {
      kind: 'transactions',
      gameId,
      txId: null,
      fileIndex: null,
      backupId: null,
      path: null,
      revision: null,
    }
  }

  if (subResource === 'transactions' && isOpaqueId(subId)) {
    if (segments.length === 6 && method === 'DELETE') {
      parseQuery(rawQuery, [])
      return {
        kind: 'transaction',
        gameId,
        txId: subId,
        fileIndex: null,
        backupId: null,
        path: null,
        revision: null,
      }
    }
    if (segments.length === 7 && leaf === 'commit' && method === 'POST') {
      parseQuery(rawQuery, [])
      return {
        kind: 'transaction-commit',
        gameId,
        txId: subId,
        fileIndex: null,
        backupId: null,
        path: null,
        revision: null,
      }
    }
    if (
      segments.length === 8 &&
      leaf === 'files' &&
      typeof fileIndexRaw === 'string' &&
      /^(0|[1-9]\d*)$/.test(fileIndexRaw) &&
      method === 'PUT'
    ) {
      parseQuery(rawQuery, [])
      return {
        kind: 'transaction-file',
        gameId,
        txId: subId,
        fileIndex: Number(fileIndexRaw),
        backupId: null,
        path: null,
        revision: null,
      }
    }
  }

  if (segments.length === 5 && subResource === 'backups' && method === 'GET') {
    parseQuery(rawQuery, [])
    return {
      kind: 'backups',
      gameId,
      txId: null,
      fileIndex: null,
      backupId: null,
      path: null,
      revision: null,
    }
  }

  if (subResource === 'backups' && isOpaqueId(subId)) {
    if (segments.length === 6 && (method === 'GET' || method === 'DELETE')) {
      parseQuery(rawQuery, [])
      return {
        kind: 'backup',
        gameId,
        txId: null,
        fileIndex: null,
        backupId: subId,
        path: null,
        revision: null,
      }
    }
    if (segments.length === 7 && leaf === 'restore' && method === 'POST') {
      parseQuery(rawQuery, [])
      return {
        kind: 'backup-restore',
        gameId,
        txId: null,
        fileIndex: null,
        backupId: subId,
        path: null,
        revision: null,
      }
    }
    if (segments.length === 7 && leaf === 'files' && method === 'GET') {
      const query = parseQuery(rawQuery, ['path'])
      const rawPath = query.get('path')
      const decodedPath = typeof rawPath === 'string' ? decodeCloudRelativePath(rawPath) : null
      if (!decodedPath) {
        invalidRequest('Invalid backup file path.')
      }
      return {
        kind: 'backup-files',
        gameId,
        txId: null,
        fileIndex: null,
        backupId: subId,
        path: decodedPath,
        revision: null,
      }
    }
  }

  return invalidRequest('Unknown route.')
}

async function readBinaryBody(request: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const length = request.headers['content-length']
  if (length !== undefined && Number(length) > maxBytes) {
    throw new CloudServerError('resource-limit', 'Request body exceeds limit.')
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(chunk)) {
      invalidRequest()
    }
    size += chunk.length
    if (size > maxBytes) {
      throw new CloudServerError('resource-limit', 'Request body exceeds limit.')
    }
    chunks.push(chunk)
  }
  if (!request.complete || request.rawTrailers.length > 0) {
    invalidRequest('Incomplete request body.')
  }
  return Buffer.concat(chunks, size)
}

async function readJsonBody(request: IncomingMessage, maxJsonBytes: number): Promise<unknown> {
  const type = request.headers['content-type']
  if (typeof type !== 'string' || !/^application\/json(?:;\s*charset=utf-8)?$/i.test(type)) {
    invalidRequest('Expected application/json request body.')
  }
  const bytes = await readBinaryBody(request, maxJsonBytes)
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    const parsed = JSON.parse(text) as unknown
    inspectJsonKeys(text)
    return parsed
  } catch (error) {
    if (error instanceof CloudServerError) {
      throw error
    }
    throw new CloudServerError('invalid-request', 'Invalid JSON body.', error)
  }
}

function sendJson(
  response: ServerResponse,
  status: number,
  result: OperationResult<unknown>,
  maxJsonBytes: number,
): void {
  if (response.destroyed) {
    return
  }
  const body = Buffer.from(JSON.stringify(result), 'utf8')
  if (body.length > maxJsonBytes) {
    throw new CloudServerError('resource-limit', 'JSON response exceeds limit.')
  }
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    [CLOUD_HEADERS.protocolVersion]: String(CLOUD_PROTOCOL_VERSION),
  })
  response.end(body)
}

function sendFailure(response: ServerResponse, error: unknown, maxJsonBytes: number): void {
  if (response.destroyed) {
    return
  }
  if (response.headersSent) {
    response.destroy()
    return
  }
  const failure = toCloudServerError(error).operationError
  response.setHeader('connection', 'close')
  sendJson(
    response,
    HTTP_ERROR_STATUS[failure.code] ?? 500,
    { status: 'error', error: failure },
    maxJsonBytes,
  )
}

async function sendBinaryDownloadStream(
  response: ServerResponse,
  accountStore: AccountStore,
  userId: string,
  opened: {
    readonly stream: NodeJS.ReadableStream & { destroy(): void }
    readonly sizeBytes: number
    readonly sha256: string
    readonly modifiedAt: number | null
    readonly revision?: number | null
  },
): Promise<void> {
  try {
    await accountStore.assertDownloadAllowed(userId, opened.sizeBytes)
    const headers: Record<string, string | number> = {
      'content-type': 'application/octet-stream',
      'content-length': opened.sizeBytes,
      'cache-control': 'no-store',
      [CLOUD_HEADERS.sha256]: opened.sha256,
      [CLOUD_HEADERS.protocolVersion]: String(CLOUD_PROTOCOL_VERSION),
    }
    if (opened.modifiedAt !== null) {
      headers[CLOUD_HEADERS.modifiedAt] = String(opened.modifiedAt)
    }
    if (opened.revision !== undefined && opened.revision !== null) {
      headers[CLOUD_HEADERS.revision] = String(opened.revision)
    }
    response.writeHead(200, headers)
    await pipeline(opened.stream, response)
    await accountStore.recordDownloadedBytes(userId, opened.sizeBytes)
  } finally {
    opened.stream.destroy()
  }
}

/** 创建自托管与官方多用户云同步 HTTP REST 服务，由调用方调用 start 和 stop 控制生命周期。 */
export function createCloudHttpServer(
  config: CloudServerConfig,
  storage: CloudStorage,
  options: CloudHttpServerOptions = {},
): CloudHttpServer {
  const authMode = config.authMode ?? 'token'
  const tokenAuthenticator =
    authMode === 'token' ? new TokenAuthenticator(config.apiToken, config.isTrustProxy) : null
  const accountStore = options.accountStore ?? new AccountStore(config, options.emailSender ?? null)
  const server: Server = createServer((request, response) => {
    void handleRequest(request, response).catch((error: unknown) => {
      sendFailure(response, error, config.limits.maxJsonBytes)
    })
  })

  async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    inspectHeaders(request)
    const route = parseRoute(request)

    if (route.kind === 'health') {
      sendJson(
        response,
        200,
        {
          status: 'success',
          value: {
            ...storage.health(),
            authMode,
            isEmailVerificationRequired: accountStore.isEmailVerificationRequired(),
          },
        },
        config.limits.maxJsonBytes,
      )
      return
    }

    if (
      route.kind === 'auth-send-code' ||
      route.kind === 'auth-register' ||
      route.kind === 'auth-login' ||
      route.kind === 'auth-reset-password'
    ) {
      if (authMode !== 'account') {
        invalidRequest('Account authentication is disabled in token mode.')
      }
      const clientIp = resolveClientIp(request, config.isTrustProxy)
      const body = await readJsonBody(request, config.limits.maxJsonBytes)
      if (route.kind === 'auth-send-code') {
        if (!isCloudSendCodeRequest(body)) {
          invalidRequest('Invalid send-code payload.')
        }
        await accountStore.sendVerificationCode(body.email, body.purpose, clientIp)
        sendJson(response, 200, { status: 'success', value: null }, config.limits.maxJsonBytes)
        return
      }
      if (route.kind === 'auth-register') {
        if (!isCloudRegisterRequest(body)) {
          invalidRequest('Invalid registration payload.')
        }
        const session = await accountStore.register(
          body.email,
          body.password,
          body.verificationCode,
          clientIp,
        )
        sendJson(response, 201, { status: 'success', value: session }, config.limits.maxJsonBytes)
        return
      }
      if (route.kind === 'auth-login') {
        if (!isCloudLoginRequest(body)) {
          invalidRequest('Invalid login payload.')
        }
        const session = await accountStore.login(body.email, body.password, clientIp)
        sendJson(response, 200, { status: 'success', value: session }, config.limits.maxJsonBytes)
        return
      }
      if (!isCloudResetPasswordRequest(body)) {
        invalidRequest('Invalid password reset payload.')
      }
      await accountStore.resetPassword(
        body.email,
        body.verificationCode,
        body.newPassword,
        clientIp,
      )
      sendJson(response, 200, { status: 'success', value: null }, config.limits.maxJsonBytes)
      return
    }

    const auth =
      authMode === 'account'
        ? await accountStore.authenticateSession(request)
        : (tokenAuthenticator as TokenAuthenticator).authenticate(request)
    const userId = auth.userId

    switch (route.kind) {
      case 'auth-logout': {
        if (authMode === 'account') {
          const token = extractBearerToken(request)
          if (token) {
            await accountStore.logout(token)
          }
        }
        sendJson(response, 200, { status: 'success', value: null }, config.limits.maxJsonBytes)
        return
      }
      case 'account-me': {
        const profile = await accountStore.getAccountProfile(userId)
        sendJson(response, 200, { status: 'success', value: profile }, config.limits.maxJsonBytes)
        return
      }
      case 'games': {
        if (request.method === 'GET') {
          const games = await storage.listGames(userId)
          sendJson(response, 200, { status: 'success', value: games }, config.limits.maxJsonBytes)
          return
        }
        const body = await readJsonBody(request, config.limits.maxJsonBytes)
        const created = await storage.createGame(userId, readNameBody(body))
        sendJson(response, 201, { status: 'success', value: created }, config.limits.maxJsonBytes)
        return
      }
      case 'game': {
        const gameId = route.gameId ?? ''
        if (request.method === 'PATCH') {
          const body = await readJsonBody(request, config.limits.maxJsonBytes)
          const updated = await storage.renameGame(userId, gameId, readNameBody(body))
          sendJson(response, 200, { status: 'success', value: updated }, config.limits.maxJsonBytes)
          return
        }
        await storage.deleteGame(userId, gameId)
        sendJson(response, 200, { status: 'success', value: null }, config.limits.maxJsonBytes)
        return
      }
      case 'poster': {
        const gameId = route.gameId ?? ''
        if (request.method === 'GET') {
          const poster = await storage.readPoster(userId, gameId)
          await accountStore.assertDownloadAllowed(userId, poster.bytes.length)
          response.writeHead(200, {
            'content-type': POSTER_MIME_TYPES[poster.format],
            'content-length': poster.bytes.length,
            'cache-control': 'no-store',
            [CLOUD_HEADERS.sha256]: poster.hash,
            [CLOUD_HEADERS.protocolVersion]: String(CLOUD_PROTOCOL_VERSION),
          })
          response.end(poster.bytes)
          await accountStore.recordDownloadedBytes(userId, poster.bytes.length)
          return
        }
        if (request.method === 'PUT') {
          const bytes = await readBinaryBody(request, config.limits.maxPosterBytes)
          const posterHash = await storage.savePoster(userId, gameId, bytes)
          sendJson(
            response,
            200,
            { status: 'success', value: { posterHash } },
            config.limits.maxJsonBytes,
          )
          return
        }
        await storage.deletePoster(userId, gameId)
        sendJson(response, 200, { status: 'success', value: null }, config.limits.maxJsonBytes)
        return
      }
      case 'snapshot': {
        const snapshot = await storage.scanGame(userId, route.gameId ?? '')
        sendJson(response, 200, { status: 'success', value: snapshot }, config.limits.maxJsonBytes)
        return
      }
      case 'transactions': {
        const body = await readJsonBody(request, config.limits.maxJsonBytes)
        if (!isCloudCreateTransactionRequest(body)) {
          invalidRequest('Invalid create transaction payload.')
        }
        const created = await storage.createTransaction(userId, route.gameId ?? '', body)
        sendJson(response, 201, { status: 'success', value: created }, config.limits.maxJsonBytes)
        return
      }
      case 'transaction-file': {
        const type = request.headers['content-type']
        if (typeof type !== 'string' || !/^application\/octet-stream$/i.test(type.trim())) {
          invalidRequest('Expected application/octet-stream content.')
        }
        await storage.uploadTransactionFile(
          userId,
          route.gameId ?? '',
          route.txId ?? '',
          route.fileIndex ?? -1,
          request as AsyncIterable<Buffer>,
        )
        sendJson(response, 200, { status: 'success', value: null }, config.limits.maxJsonBytes)
        return
      }
      case 'transaction-commit': {
        const result = await storage.commitTransaction(userId, route.gameId ?? '', route.txId ?? '')
        sendJson(response, 200, { status: 'success', value: result }, config.limits.maxJsonBytes)
        return
      }
      case 'transaction': {
        await storage.cancelTransaction(userId, route.gameId ?? '', route.txId ?? '')
        sendJson(response, 200, { status: 'success', value: null }, config.limits.maxJsonBytes)
        return
      }
      case 'files': {
        const opened = await storage.openGameFile(
          userId,
          route.gameId ?? '',
          route.path ?? [],
          route.revision ?? undefined,
        )
        await sendBinaryDownloadStream(response, accountStore, userId, opened)
        return
      }
      case 'backups': {
        const list = await storage.listBackups(userId, route.gameId ?? '')
        sendJson(response, 200, { status: 'success', value: list }, config.limits.maxJsonBytes)
        return
      }
      case 'backup': {
        if (request.method === 'GET') {
          const manifest = await storage.readBackupManifest(
            userId,
            route.gameId ?? '',
            route.backupId ?? '',
          )
          sendJson(
            response,
            200,
            { status: 'success', value: manifest },
            config.limits.maxJsonBytes,
          )
          return
        }
        await storage.deleteBackup(userId, route.gameId ?? '', route.backupId ?? '')
        sendJson(response, 200, { status: 'success', value: null }, config.limits.maxJsonBytes)
        return
      }
      case 'backup-files': {
        const opened = await storage.openBackupFile(
          userId,
          route.gameId ?? '',
          route.backupId ?? '',
          route.path ?? [],
        )
        await sendBinaryDownloadStream(response, accountStore, userId, opened)
        return
      }
      case 'backup-restore': {
        const body = await readJsonBody(request, config.limits.maxJsonBytes)
        if (!isCloudBackupRestoreRequest(body)) {
          invalidRequest('Invalid restore backup payload.')
        }
        const restored = await storage.restoreBackup(
          userId,
          route.gameId ?? '',
          route.backupId ?? '',
          body.expectedRevision,
        )
        sendJson(response, 200, { status: 'success', value: restored }, config.limits.maxJsonBytes)
        return
      }
    }
  }

  return {
    async start(): Promise<{ readonly host: string; readonly port: number }> {
      await accountStore.initialize()
      return await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(config.port, config.host, () => {
          server.off('error', reject)
          const address = server.address()
          if (address && typeof address !== 'string') {
            resolve({ host: address.address, port: address.port })
          } else {
            resolve({ host: config.host, port: config.port })
          }
        })
      })
    },
    stop(): Promise<void> {
      return new Promise((resolve, reject) => {
        server.closeAllConnections()
        server.close((error) => {
          if (error) {
            reject(error)
          } else {
            resolve()
          }
        })
      })
    },
  }
}
