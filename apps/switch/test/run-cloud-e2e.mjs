import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CLOUD_LIMITS } from '../../shared/src/index.ts'
import { createCloudHttpServer } from '../../cloud-server/src/http.ts'
import { CloudStorage } from '../../cloud-server/src/storage.ts'

const currentDir = dirname(fileURLToPath(import.meta.url))
const e2eBinary = resolve(currentDir, '../build-host/cloud_live_e2e')
const TOKEN = 'switch-live-e2e-synthetic-token'

function runBinary(binaryPath, args) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(binaryPath, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString()
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString()
    })
    child.on('error', rejectPromise)
    child.on('exit', (code, signal) => {
      resolvePromise({ code, signal, stdout, stderr })
    })
  })
}

async function main() {
  const rootDir = await mkdtemp(join(tmpdir(), 'savedata-switch-live-e2e-'))
  const dataDir = join(rootDir, 'cloud-data')
  const workDir = join(rootDir, 'switch-work')
  let server = null

  try {
    const config = {
      host: '127.0.0.1',
      port: 0,
      dataDir,
      apiToken: TOKEN,
      serverName: 'Switch Live E2E Server',
      backupKeepCount: 3,
      isTrustProxy: false,
      limits: {
        maxFiles: CLOUD_LIMITS.maxFiles,
        maxFileBytes: CLOUD_LIMITS.maxFileBytes,
        maxTotalFileBytes: CLOUD_LIMITS.maxTotalFileBytes,
        maxJsonBytes: CLOUD_LIMITS.maxJsonBytes,
        maxPosterBytes: CLOUD_LIMITS.maxPosterBytes,
        transactionLifetimeMs: CLOUD_LIMITS.transactionLifetimeMs,
        defaultBackupKeepCount: 3,
      },
    }
    const storage = new CloudStorage(config)
    await storage.initialize()
    server = createCloudHttpServer(config, storage)
    const bound = await server.start()
    const baseUrl = `http://127.0.0.1:${bound.port}`

    const result = await runBinary(e2eBinary, [baseUrl, TOKEN, workDir])
    if (result.stdout.trim()) {
      console.log(result.stdout.trim())
    }
    if (result.stderr.trim()) {
      console.error(result.stderr.trim())
    }
    assert.equal(result.code, 0, `cloud_live_e2e exited with code ${result.code}`)
  } finally {
    if (server !== null) {
      await server.stop()
    }
    await rm(rootDir, { recursive: true, force: true })
  }
}

await main()
