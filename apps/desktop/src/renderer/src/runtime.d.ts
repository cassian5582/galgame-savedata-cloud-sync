import type { DesktopDirectoryApi } from '../../bridge/directory-bridge'
import type { DesktopServiceApi } from '../../bridge/service-bridge'
import type { DesktopLibraryApi } from '../../bridge/library-bridge'
import type { DesktopLauncherApi } from '../../bridge/launcher-bridge'
import type { DesktopDialerApi } from '../../bridge/dialer-bridge'
import type { DesktopBackupApi } from '../../bridge/backup-bridge'
import type { DesktopSyncApi } from '../../bridge/sync-bridge'
import type { DesktopPreferencesApi } from '../../bridge/preferences-bridge'
import type { DesktopDataResetApi } from '../../bridge/data-reset-bridge'
import type { DesktopPosterApi } from '../../bridge/poster-bridge'
import type { DesktopCloudApi } from '../../bridge/cloud-bridge'

declare global {
  interface Window {
    readonly desktopDirectories?: DesktopDirectoryApi
    readonly desktopService?: DesktopServiceApi
    readonly desktopLibrary?: DesktopLibraryApi
    readonly desktopLauncher?: DesktopLauncherApi
    readonly desktopDialer?: DesktopDialerApi
    readonly desktopBackups?: DesktopBackupApi
    readonly desktopSync?: DesktopSyncApi
    readonly desktopPreferences?: DesktopPreferencesApi
    readonly desktopDataReset?: DesktopDataResetApi
    readonly desktopPoster?: DesktopPosterApi
    readonly desktopCloud?: DesktopCloudApi
  }
}
