import { useEffect, useState } from 'react'
import { Button, Input } from 'antd-mobile'
import {
  CloudDownloadOutlined,
  CloudServerOutlined,
  CloudUploadOutlined,
  DeleteOutlined,
  DisconnectOutlined,
  EditOutlined,
  HistoryOutlined,
  LinkOutlined,
  PictureOutlined,
  PlusOutlined,
  SearchOutlined,
  SwapOutlined,
} from '@ant-design/icons'
import { formatShortDateTime } from '@savedata-sync/shared'
import type {
  CloudGameBinding,
  CloudServerView,
  CloudSyncDirection,
  DirectoryReference,
  LibraryGame,
  LibraryPeer,
  PosterAdapter,
  PosterImageCandidate,
} from '@savedata-sync/shared'
import {
  FolderRow,
  LinkedDeviceList,
  LinkPicker,
  linkedDevices,
  linkPickerDevices,
  linkPickerGames,
  PosterRow,
  useT,
} from '@savedata-sync/shared/ui'
import { ChoiceField } from '../../components/ChoiceField'
import { EmptyState } from '../../components/EmptyState'
import { Panel } from '../../components/Panel'
import { Sheet } from '../../components/Sheet'
import { SheetMenu } from '../../components/SheetMenu'
import type { SheetMenuItem } from '../../components/SheetMenu'
import { PosterSearchSheet } from './PosterSearchSheet'

/** 关联弹层的状态：link 先选设备再选游戏；relink 设备已定，只改对应的游戏。 */
interface LinkDraft {
  readonly mode: 'link' | 'relink'
  readonly deviceId: string | null
  readonly gameId: string | null
}

/** 游戏设置：名称就地编辑，本机目录和封面各一行，关联设备列表；关联、解除和搜索封面都在弹层里完成。 */
export function GameSettingsPage({
  game,
  peers,
  cloudServers,
  cloudBindings,
  localRoot,
  posterUrl,
  coverIndex,
  posters,
  isDisabled,
  isActive,
  onRename,
  onChooseDirectory,
  onPickSearchedPoster,
  onPickPoster,
  onRemovePoster,
  onLink,
  onUnlink,
  onTransfer,
  onManageDevices,
  onOpenCloudSync,
  onOpenCloudBackups,
  onQuickUploadCloud,
  onUnbindCloud,
  onUploadCloudPoster,
  onDownloadCloudPoster,
  onManageCloud,
  onOverlayChange,
}: {
  readonly game: LibraryGame
  readonly peers: readonly LibraryPeer[]
  readonly cloudServers: readonly CloudServerView[]
  readonly cloudBindings: readonly CloudGameBinding[]
  readonly localRoot: DirectoryReference | null
  /** 封面图地址；没有封面或还没读出时为 null。 */
  readonly posterUrl: string | null
  /** 占位封面的配色序号，和游戏卡片一致。 */
  readonly coverIndex: number
  /** 在线搜索封面用的适配器。 */
  readonly posters: PosterAdapter
  readonly isDisabled: boolean
  readonly isActive: boolean
  readonly onRename: (value: string) => void
  readonly onChooseDirectory: () => void
  /** 下载并保存搜索选中的图片，成功后 resolve，搜索弹层随之关闭。 */
  readonly onPickSearchedPoster: (candidate: PosterImageCandidate) => Promise<void>
  readonly onPickPoster: () => void
  readonly onRemovePoster: () => void
  /** 关联或更换关联游戏，成功后 resolve。 */
  readonly onLink: (deviceId: string, gameId: string) => Promise<void>
  readonly onUnlink: (deviceId: string) => void
  readonly onTransfer: (deviceId: string) => void
  readonly onManageDevices: () => void
  readonly onOpenCloudSync: (
    serverConfigId: string,
    cloudGameId: string,
    direction: CloudSyncDirection,
  ) => void
  readonly onOpenCloudBackups: (serverConfigId: string, cloudGameId: string) => void
  readonly onQuickUploadCloud: (serverConfigId: string) => void
  readonly onUnbindCloud: (serverConfigId: string) => void
  readonly onUploadCloudPoster: (serverConfigId: string, cloudGameId: string) => void
  readonly onDownloadCloudPoster: (serverConfigId: string, cloudGameId: string) => void
  readonly onManageCloud: () => void
  /** 打开弹层时交给应用一个关闭函数，供返回键使用；关闭后传 null。 */
  readonly onOverlayChange: (close: (() => void) | null) => void
}): React.JSX.Element {
  const t = useT()
  const [name, setName] = useState(game.name)
  // 只在已保存的名称变化后同步输入框；保存失败时保留输入草稿。
  const savedNameKey = `${game.id}
${game.name}`
  const [syncedNameKey, setSyncedNameKey] = useState(savedNameKey)
  if (syncedNameKey !== savedNameKey) {
    setSyncedNameKey(savedNameKey)
    setName(game.name)
  }
  const [draft, setDraft] = useState<LinkDraft | null>(null)
  const [menuDeviceId, setMenuDeviceId] = useState<string | null>(null)
  const [isDeviceMenuOpen, setIsDeviceMenuOpen] = useState(false)
  const [isLinking, setIsLinking] = useState(false)
  const [isPosterSearchOpen, setIsPosterSearchOpen] = useState(false)
  const [isPosterMenuOpen, setIsPosterMenuOpen] = useState(false)
  const [posterSavingId, setPosterSavingId] = useState<string | null>(null)
  const [isQuickServerPickerOpen, setIsQuickServerPickerOpen] = useState(false)
  const [quickServerId, setQuickServerId] = useState('')
  const isLocked = isDisabled || isActive
  const unboundServers = cloudServers.filter(
    (server) =>
      server.hasToken && !cloudBindings.some((binding) => binding.serverConfigId === server.id),
  )
  const items = linkedDevices(game, peers, 'pc', t('game.deviceRemoved'))
  const menuItem = items.find((item) => item.deviceId === menuDeviceId)
  const isDeviceSheetOpen = isDeviceMenuOpen && menuItem !== undefined
  const isOverlayOpen =
    draft !== null ||
    isDeviceSheetOpen ||
    isPosterSearchOpen ||
    isPosterMenuOpen ||
    isQuickServerPickerOpen
  useEffect(() => {
    if (!isOverlayOpen) {
      return
    }
    onOverlayChange(() => {
      setDraft(null)
      setIsDeviceMenuOpen(false)
      setIsPosterMenuOpen(false)
      setIsQuickServerPickerOpen(false)
      // 保存中关不掉搜索弹层，和点遮罩、关闭按钮一样。
      setIsPosterSearchOpen((isOpen) => isOpen && posterSavingId !== null)
    })
    return () => onOverlayChange(null)
  }, [isOverlayOpen, onOverlayChange, posterSavingId])
  function openQuickUpload(): void {
    if (unboundServers.length === 1 && unboundServers[0]) {
      onQuickUploadCloud(unboundServers[0].id)
      return
    }
    setQuickServerId(unboundServers[0]?.id ?? '')
    setIsQuickServerPickerOpen(true)
  }
  const draftPeer = peers.find((peer) => peer.device.id === draft?.deviceId)
  const devicePrimaryAction: SheetMenuItem | null = menuItem
    ? {
        key: 'transfer',
        label: t('game.transfer'),
        icon: <SwapOutlined />,
        isDisabled: isActive || !menuItem.isConnected || !localRoot,
        onSelect: () => onTransfer(menuItem.deviceId),
      }
    : null
  const deviceSecondaryActions: readonly SheetMenuItem[] = menuItem
    ? [
        {
          key: 'relink',
          label: t('game.relink'),
          icon: <LinkOutlined />,
          isDisabled: isLocked || !menuItem.isConnected,
          onSelect: () => {
            const current = game.links.find((link) => link.deviceId === menuItem.deviceId)
            setDraft({
              mode: 'relink',
              deviceId: menuItem.deviceId,
              gameId: current?.gameId ?? null,
            })
          },
        },
        {
          key: 'unlink',
          label: t('game.unlink'),
          icon: <DisconnectOutlined />,
          isDanger: true,
          isDisabled: isLocked,
          onSelect: () => onUnlink(menuItem.deviceId),
        },
      ]
    : []
  const posterPrimaryAction: SheetMenuItem = {
    key: 'search',
    label: t('poster.search'),
    icon: <SearchOutlined />,
    isDisabled,
    onSelect: () => setIsPosterSearchOpen(true),
  }
  const posterSecondaryActions: readonly SheetMenuItem[] = [
    {
      key: 'local',
      label: t('poster.local'),
      icon: <PictureOutlined />,
      isDisabled,
      onSelect: onPickPoster,
    },
    ...(game.posterHash
      ? [
          {
            key: 'remove',
            label: t('poster.remove'),
            icon: <DeleteOutlined />,
            isDanger: true,
            isDisabled,
            onSelect: onRemovePoster,
          },
        ]
      : []),
  ]
  function openLink(): void {
    const available = linkPickerDevices(game, peers, 'pc').filter(
      (item) => item.state === 'available',
    )
    const only = available.length === 1 ? available[0] : undefined
    const recommended = only
      ? linkPickerGames(
          game,
          peers.find((peer) => peer.device.id === only.deviceId),
        )[0]
      : undefined
    setDraft({
      mode: 'link',
      deviceId: only?.deviceId ?? null,
      gameId: recommended?.isRecommended ? recommended.id : null,
    })
  }
  function selectDevice(deviceId: string): void {
    const recommended = linkPickerGames(
      game,
      peers.find((peer) => peer.device.id === deviceId),
    )[0]
    setDraft({
      mode: 'link',
      deviceId,
      gameId: recommended?.isRecommended ? recommended.id : null,
    })
  }
  function confirmLink(): void {
    if (!draft?.deviceId || !draft.gameId || isLinking) {
      return
    }
    setIsLinking(true)
    onLink(draft.deviceId, draft.gameId)
      .then(() => setDraft(null))
      .catch(() => undefined)
      .finally(() => setIsLinking(false))
  }
  function pickSearchedPoster(candidate: PosterImageCandidate): void {
    if (posterSavingId !== null) {
      return
    }
    setPosterSavingId(candidate.id)
    onPickSearchedPoster(candidate)
      .then(() => setIsPosterSearchOpen(false))
      // 失败已由应用提示，弹层留着让用户换一张。
      .catch(() => undefined)
      .finally(() => setPosterSavingId(null))
  }
  return (
    <div className="page-stack">
      <label className="name-edit">
        <Input
          aria-label={t('game.name')}
          value={name}
          maxLength={128}
          disabled={isDisabled}
          onChange={setName}
          onBlur={() => onRename(name)}
        />
        <EditOutlined />
      </label>
      <section>
        <h3 className="group-title">{t('game.localFolder')}</h3>
        <FolderRow
          name={localRoot?.displayName ?? null}
          path={localRoot?.displayPath ?? null}
          isLost={localRoot !== null && localRoot.authorization !== 'granted'}
          onChange={isLocked ? null : onChooseDirectory}
        />
      </section>
      <section>
        <h3 className="group-title">{t('poster.section')}</h3>
        <PosterRow
          hasPoster={Boolean(game.posterHash)}
          posterSource={game.posterSource ?? null}
          posterUrl={posterUrl}
          coverIndex={coverIndex}
          actions={null}
          menu={null}
          isDisabled={isDisabled}
          onClick={() => setIsPosterMenuOpen(true)}
        />
      </section>
      <section>
        <h3 className="group-title">
          {t('game.linkedDevices')}
          <Button fill="none" size="small" color="primary" disabled={isLocked} onClick={openLink}>
            <PlusOutlined /> {t('game.link')}
          </Button>
        </h3>
        <LinkedDeviceList
          items={items}
          onSelect={(item) => {
            setMenuDeviceId(item.deviceId)
            setIsDeviceMenuOpen(true)
          }}
        />
      </section>
      <section>
        <h3 className="group-title">
          {t('cloud.servers')}
          <span className="cloud-inline-actions">
            {unboundServers.length > 0 && localRoot !== null ? (
              <Button
                fill="none"
                size="small"
                color="primary"
                disabled={isLocked}
                onClick={openQuickUpload}
              >
                <CloudUploadOutlined /> {t('cloud.syncToCloud')}
              </Button>
            ) : null}
            <Button fill="none" size="small" color="primary" onClick={onManageCloud}>
              {t('cloud.manageCloud')}
            </Button>
          </span>
        </h3>
        {cloudBindings.length ? (
          <div className="cloud-stack">
            {cloudBindings.map((binding) => {
              const server = cloudServers.find((item) => item.id === binding.serverConfigId)
              const serverName = server?.name ?? t('common.unknown')
              return (
                <div key={binding.serverConfigId} className="cloud-game-row">
                  <div className="cloud-game-meta">
                    <div className="cloud-card-title">
                      <CloudServerOutlined />
                      <strong>{serverName}</strong>
                      {binding.lastSyncedRevision !== null ? (
                        <span className="cloud-tag">
                          {t('cloud.revision', { revision: binding.lastSyncedRevision })}
                        </span>
                      ) : null}
                    </div>
                    {binding.lastSyncedRevision !== null && binding.lastSyncedAt !== null ? (
                      <small>
                        {t('cloud.lastSynced', {
                          revision: binding.lastSyncedRevision,
                          time: formatShortDateTime(binding.lastSyncedAt),
                        })}
                      </small>
                    ) : null}
                  </div>
                  <div className="cloud-inline-actions">
                    <Button
                      size="small"
                      color="primary"
                      disabled={isActive || !localRoot || !server?.hasToken}
                      onClick={() =>
                        onOpenCloudSync(
                          binding.serverConfigId,
                          binding.cloudGameId,
                          'local-to-cloud',
                        )
                      }
                    >
                      <CloudUploadOutlined /> {t('cloud.syncToCloud')}
                    </Button>
                    <Button
                      size="small"
                      disabled={isActive || !localRoot || !server?.hasToken}
                      onClick={() =>
                        onOpenCloudSync(
                          binding.serverConfigId,
                          binding.cloudGameId,
                          'cloud-to-local',
                        )
                      }
                    >
                      <CloudDownloadOutlined /> {t('cloud.syncFromCloud')}
                    </Button>
                    <Button
                      size="small"
                      disabled={isDisabled || !server?.hasToken}
                      onClick={() =>
                        onOpenCloudBackups(binding.serverConfigId, binding.cloudGameId)
                      }
                    >
                      <HistoryOutlined /> {t('cloud.backupsAction')}
                    </Button>
                    <Button
                      size="small"
                      disabled={isDisabled || !server?.hasToken || !game.posterHash}
                      onClick={() =>
                        onUploadCloudPoster(binding.serverConfigId, binding.cloudGameId)
                      }
                    >
                      {t('cloud.uploadPoster')}
                    </Button>
                    <Button
                      size="small"
                      disabled={isDisabled || !server?.hasToken}
                      onClick={() =>
                        onDownloadCloudPoster(binding.serverConfigId, binding.cloudGameId)
                      }
                    >
                      {t('cloud.downloadPoster')}
                    </Button>
                    <Button
                      size="small"
                      color="danger"
                      disabled={isLocked}
                      onClick={() => onUnbindCloud(binding.serverConfigId)}
                    >
                      {t('cloud.unbindGame')}
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <Panel>
            <EmptyState description={t('cloud.noBindings')} />
          </Panel>
        )}
      </section>
      <Sheet
        isOpen={isQuickServerPickerOpen}
        title={t('cloud.quickUploadLocal')}
        onClose={() => setIsQuickServerPickerOpen(false)}
      >
        <div className="cloud-stack">
          <ChoiceField
            label={t('cloud.selectServer')}
            value={quickServerId}
            options={unboundServers.map((item) => ({ value: item.id, label: item.name }))}
            onChange={setQuickServerId}
          />
          <div className="cloud-sheet-footer">
            <Button onClick={() => setIsQuickServerPickerOpen(false)}>{t('common.cancel')}</Button>
            <Button
              color="primary"
              disabled={!quickServerId}
              onClick={() => {
                if (!quickServerId) {
                  return
                }
                setIsQuickServerPickerOpen(false)
                onQuickUploadCloud(quickServerId)
              }}
            >
              {t('cloud.syncToCloud')}
            </Button>
          </div>
        </div>
      </Sheet>
      <Sheet
        isOpen={draft !== null}
        title={
          draft?.mode === 'relink' && draftPeer
            ? t('game.relinkTitle', { name: draftPeer.device.name })
            : t('game.linkTitle')
        }
        isBusy={isLinking}
        onClose={() => setDraft(null)}
      >
        {draft ? (
          <div className="page-stack">
            {draft.mode === 'link' && <p className="muted">{t('game.linkHint')}</p>}
            <LinkPicker
              devices={linkPickerDevices(game, peers, 'pc')}
              isDeviceStepShown={draft.mode === 'link'}
              selectedDevice={
                draftPeer ? { deviceId: draftPeer.device.id, name: draftPeer.device.name } : null
              }
              games={linkPickerGames(game, draftPeer)}
              selectedGameId={draft.gameId}
              onSelectDevice={selectDevice}
              onSelectGame={(gameId) => setDraft({ ...draft, gameId })}
              onConnect={() => {
                setDraft(null)
                onManageDevices()
              }}
            />
            <Button
              block
              color="primary"
              loading={isLinking}
              disabled={isLocked || !draft.deviceId || !draft.gameId}
              onClick={confirmLink}
            >
              {t('game.link')}
            </Button>
          </div>
        ) : null}
      </Sheet>
      <SheetMenu
        isOpen={isDeviceSheetOpen}
        title={menuItem?.name ?? t('game.deviceMenu')}
        caption={
          menuItem
            ? `${menuItem.isConnected ? t('transfer.connected') : t('transfer.disconnected')}${menuItem.gameName ? ` · ${menuItem.gameName}` : ''}`
            : null
        }
        primary={devicePrimaryAction}
        actions={deviceSecondaryActions}
        onClose={() => setIsDeviceMenuOpen(false)}
      />
      <PosterSearchSheet
        isOpen={isPosterSearchOpen}
        gameName={game.name}
        adapter={posters}
        savingId={posterSavingId}
        onPick={pickSearchedPoster}
        onClose={() => setIsPosterSearchOpen(false)}
      />
      <SheetMenu
        isOpen={isPosterMenuOpen}
        title={t('poster.section')}
        primary={posterPrimaryAction}
        actions={posterSecondaryActions}
        onClose={() => setIsPosterMenuOpen(false)}
      />
    </div>
  )
}
