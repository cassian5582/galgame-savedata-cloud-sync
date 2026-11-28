import { fileURLToPath } from 'node:url'
import { AccountStore } from './accounts.ts'
import { loadCloudServerConfig } from './config.ts'
import { createCloudHttpServer } from './http.ts'
import { SmtpsMailer } from './mailer.ts'
import { CloudStorage } from './storage.ts'

const SWEEP_INTERVAL_MS = 5 * 60 * 1000

/** 启动云同步服务端并监听退出信号。 */
export async function runCloudServer(): Promise<void> {
  const config = loadCloudServerConfig(process.env)
  const storage = new CloudStorage(config)
  await storage.initialize()
  const emailSender = config.smtp ? new SmtpsMailer(config.smtp) : null
  const accountStore = new AccountStore(config, emailSender)
  await accountStore.initialize()
  const health = storage.health()
  const httpServer = createCloudHttpServer(config, storage, { accountStore })
  const bound = await httpServer.start()

  const sweepTimer = setInterval(() => {
    void storage.cleanupExpiredTransactions().catch((error: unknown) => {
      console.error('Failed to clean expired cloud transactions:', error)
    })
  }, SWEEP_INTERVAL_MS)
  sweepTimer.unref()

  let isStopping = false
  const shutdown = async (): Promise<void> => {
    if (isStopping) {
      return
    }
    isStopping = true
    clearInterval(sweepTimer)
    await httpServer.stop()
  }

  process.once('SIGINT', () => {
    void shutdown().then(
      () => process.exit(0),
      () => process.exit(1),
    )
  })
  process.once('SIGTERM', () => {
    void shutdown().then(
      () => process.exit(0),
      () => process.exit(1),
    )
  })

  console.log(
    `Cloud sync server listening on http://${bound.host}:${bound.port} (serverId=${health.serverId}, dataDir=${config.dataDir})`,
  )
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  (fileURLToPath(import.meta.url) === process.argv[1] ||
    process.argv[1].endsWith('/dist/index.mjs') ||
    process.argv[1].endsWith('\\dist\\index.mjs'))

if (isEntrypoint) {
  void runCloudServer().catch((error: unknown) => {
    console.error('Cloud sync server failed to start:', error)
    process.exit(1)
  })
}
