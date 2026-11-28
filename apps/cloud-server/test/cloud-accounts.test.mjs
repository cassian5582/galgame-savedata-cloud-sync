import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  CLOUD_LIMITS,
  isCloudAccountProfile,
  isCloudAuthSessionResult,
  isCloudHealthInfo,
} from '@savedata-sync/shared'
import { createCloudHttpServer } from '../src/http.ts'
import { CloudStorage } from '../src/storage.ts'

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

async function startAccountServer(t, overrides = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'savedata-cloud-accounts-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const sentEmails = []
  const emailSender = {
    async sendVerificationCode(email, code, purpose) {
      sentEmails.push({ email, code, purpose })
    },
  }
  const config = {
    host: '127.0.0.1',
    port: 0,
    dataDir,
    apiToken: '',
    serverName: 'Official Account Server',
    backupKeepCount: 2,
    isTrustProxy: false,
    authMode: 'account',
    monthlyDownloadQuotaBytes: overrides.monthlyDownloadQuotaBytes ?? null,
    limits: {
      maxFiles: CLOUD_LIMITS.maxFiles,
      maxFileBytes: CLOUD_LIMITS.maxFileBytes,
      maxTotalFileBytes: CLOUD_LIMITS.maxTotalFileBytes,
      maxJsonBytes: CLOUD_LIMITS.maxJsonBytes,
      maxPosterBytes: CLOUD_LIMITS.maxPosterBytes,
      transactionLifetimeMs: CLOUD_LIMITS.transactionLifetimeMs,
      defaultBackupKeepCount: 2,
    },
  }
  const storage = new CloudStorage(config)
  await storage.initialize()
  const server = createCloudHttpServer(config, storage, { emailSender })
  const bound = await server.start()
  t.after(() => server.stop())
  return { baseUrl: `http://127.0.0.1:${bound.port}`, sentEmails }
}

async function jsonReq(baseUrl, path, { method = 'GET', token = null, body } = {}) {
  const headers = {}
  if (token) {
    headers.authorization = `Bearer ${token}`
  }
  let payload
  if (body !== undefined) {
    headers['content-type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const response = await fetch(`${baseUrl}${path}`, { method, headers, body: payload })
  return { status: response.status, data: await response.json() }
}

test('account 模式支持邮箱验证码注册、登录、多用户隔离、密码重置与登出吊销', async (t) => {
  const { baseUrl, sentEmails } = await startAccountServer(t)

  const health = await jsonReq(baseUrl, '/api/v1/health')
  assert.equal(health.status, 200)
  assert.equal(isCloudHealthInfo(health.data.value), true)
  assert.equal(health.data.value.authMode, 'account')
  assert.equal(health.data.value.isEmailVerificationRequired, true)

  // 发送注册验证码并注册用户 A。
  const sendA = await jsonReq(baseUrl, '/api/v1/auth/send-code', {
    method: 'POST',
    body: { email: 'userA@example.com', purpose: 'register' },
  })
  assert.equal(sendA.status, 200)
  assert.equal(sentEmails.length, 1)
  const codeA = sentEmails[0].code

  const regA = await jsonReq(baseUrl, '/api/v1/auth/register', {
    method: 'POST',
    body: { email: 'userA@example.com', password: 'Password123', verificationCode: codeA },
  })
  assert.equal(regA.status, 201)
  assert.equal(isCloudAuthSessionResult(regA.data.value), true)
  const tokenA = regA.data.value.token

  // 同邮箱重复注册被拒绝；错误密码登录被拒绝。
  const dup = await jsonReq(baseUrl, '/api/v1/auth/send-code', {
    method: 'POST',
    body: { email: 'userA@example.com', purpose: 'register' },
  })
  assert.equal(dup.status, 409)
  const badLogin = await jsonReq(baseUrl, '/api/v1/auth/login', {
    method: 'POST',
    body: { email: 'userA@example.com', password: 'WrongPassword' },
  })
  assert.equal(badLogin.status, 401)

  // 注册用户 B，验证两账号的游戏目录完全隔离。
  await jsonReq(baseUrl, '/api/v1/auth/send-code', {
    method: 'POST',
    body: { email: 'userB@example.com', purpose: 'register' },
  })
  const regB = await jsonReq(baseUrl, '/api/v1/auth/register', {
    method: 'POST',
    body: {
      email: 'userB@example.com',
      password: 'Password456',
      verificationCode: sentEmails[1].code,
    },
  })
  assert.equal(regB.status, 201)
  const tokenB = regB.data.value.token

  const gameA = await jsonReq(baseUrl, '/api/v1/games', {
    method: 'POST',
    token: tokenA,
    body: { name: 'CLANNAD' },
  })
  assert.equal(gameA.status, 201)
  const listB = await jsonReq(baseUrl, '/api/v1/games', { token: tokenB })
  assert.equal(listB.status, 200)
  assert.deepEqual(listB.data.value, [])

  // 重置用户 A 密码后旧 Token 失效，新密码登录成功并支持登出吊销。
  await jsonReq(baseUrl, '/api/v1/auth/send-code', {
    method: 'POST',
    body: { email: 'userA@example.com', purpose: 'reset-password' },
  })
  const reset = await jsonReq(baseUrl, '/api/v1/auth/reset-password', {
    method: 'POST',
    body: {
      email: 'userA@example.com',
      verificationCode: sentEmails[2].code,
      newPassword: 'NewPassword789',
    },
  })
  assert.equal(reset.status, 200)

  const staleA = await jsonReq(baseUrl, '/api/v1/games', { token: tokenA })
  assert.equal(staleA.status, 401)

  const loginA = await jsonReq(baseUrl, '/api/v1/auth/login', {
    method: 'POST',
    body: { email: 'userA@example.com', password: 'NewPassword789' },
  })
  assert.equal(loginA.status, 200)
  const freshTokenA = loginA.data.value.token
  const logout = await jsonReq(baseUrl, '/api/v1/auth/logout', {
    method: 'POST',
    token: freshTokenA,
  })
  assert.equal(logout.status, 200)
  const afterLogout = await jsonReq(baseUrl, '/api/v1/account/me', { token: freshTokenA })
  assert.equal(afterLogout.status, 401)
})

test('下载文件精确累计服务器出网流量，超过月度配额返回 resource-limit', async (t) => {
  const payload = Buffer.from('0123456789abcdef', 'utf8')
  const { baseUrl, sentEmails } = await startAccountServer(t, {
    monthlyDownloadQuotaBytes: payload.length,
  })

  await jsonReq(baseUrl, '/api/v1/auth/send-code', {
    method: 'POST',
    body: { email: 'quota@example.com', purpose: 'register' },
  })
  const reg = await jsonReq(baseUrl, '/api/v1/auth/register', {
    method: 'POST',
    body: {
      email: 'quota@example.com',
      password: 'Password123',
      verificationCode: sentEmails[0].code,
    },
  })
  const token = reg.data.value.token

  const game = await jsonReq(baseUrl, '/api/v1/games', {
    method: 'POST',
    token,
    body: { name: 'AIR' },
  })
  const gameId = game.data.value.gameId
  const tx = await jsonReq(baseUrl, `/api/v1/games/${gameId}/transactions`, {
    method: 'POST',
    token,
    body: {
      expectedRevision: 0,
      shouldBackup: false,
      createDirectories: [],
      uploadFiles: [
        {
          path: ['save01.dat'],
          sizeBytes: payload.length,
          modifiedAt: 1_700_000_000_000,
          sha256: sha256(payload),
        },
      ],
      deleteFiles: [],
      deleteDirectories: [],
    },
  })
  const txId = tx.data.value.transactionId
  const putResp = await fetch(`${baseUrl}/api/v1/games/${gameId}/transactions/${txId}/files/0`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' },
    body: payload,
  })
  assert.equal(putResp.status, 200)
  const commit = await jsonReq(baseUrl, `/api/v1/games/${gameId}/transactions/${txId}/commit`, {
    method: 'POST',
    token,
    body: {},
  })
  assert.equal(commit.status, 200)

  // 第一次下载恰达 16 字节上限，随后 /account/me 可见精确统计，第二次下载被配额拦截。
  const dl1 = await fetch(`${baseUrl}/api/v1/games/${gameId}/files?path=save01.dat`, {
    headers: { authorization: `Bearer ${token}` },
  })
  assert.equal(dl1.status, 200)
  assert.equal((await dl1.arrayBuffer()).byteLength, payload.length)

  const me = await jsonReq(baseUrl, '/api/v1/account/me', { token })
  assert.equal(me.status, 200)
  assert.equal(isCloudAccountProfile(me.data.value), true)
  assert.equal(me.data.value.usage.monthlyDownloadedBytes, payload.length)
  assert.equal(me.data.value.usage.totalDownloadedBytes, payload.length)
  assert.equal(me.data.value.usage.monthlyQuotaBytes, payload.length)

  const dl2 = await fetch(`${baseUrl}/api/v1/games/${gameId}/files?path=save01.dat`, {
    headers: { authorization: `Bearer ${token}` },
  })
  assert.equal(dl2.status, 413)
  assert.equal((await dl2.json()).error.code, 'resource-limit')
})
