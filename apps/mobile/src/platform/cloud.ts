import { Capacitor, registerPlugin } from '@capacitor/core'
import { createAndroidCloudBridge } from './cloud-bridge'
import type { CloudSyncNativePlugin } from './cloud-bridge'

function browserUnsupported(): Promise<never> {
  return Promise.reject(new Error('unsupported-operation'))
}

const native = Capacitor.isNativePlatform()
  ? registerPlugin<CloudSyncNativePlugin>('CloudSync')
  : ({
      read: browserUnsupported,
      addServer: browserUnsupported,
      updateServer: browserUnsupported,
      removeServer: browserUnsupported,
      testServer: browserUnsupported,
      listConverters: browserUnsupported,
      updateConverters: browserUnsupported,
      listGames: browserUnsupported,
      createGame: browserUnsupported,
      renameGame: browserUnsupported,
      setGameConverter: browserUnsupported,
      deleteGame: browserUnsupported,
      bindGame: browserUnsupported,
      unbindGame: browserUnsupported,
      pruneGames: browserUnsupported,
      uploadPoster: browserUnsupported,
      downloadPoster: browserUnsupported,
      prepareSync: browserUnsupported,
      executeSync: browserUnsupported,
      jobs: browserUnsupported,
      job: browserUnsupported,
      cancelJob: browserUnsupported,
      listBackups: browserUnsupported,
      backupManifest: browserUnsupported,
      deleteBackup: browserUnsupported,
      restoreBackupOnCloud: browserUnsupported,
      prepareRestoreBackup: browserUnsupported,
      executeRestoreBackup: browserUnsupported,
    } satisfies CloudSyncNativePlugin)

/** 运行在 Android 原生层上的自托管云同步接口。 */
export const androidCloud = createAndroidCloudBridge(native)
