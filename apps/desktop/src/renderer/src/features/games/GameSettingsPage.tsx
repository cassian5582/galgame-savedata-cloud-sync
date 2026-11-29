import { useState } from 'react'
import { Button, Card, Dropdown, Empty, Input, Modal, Select, Tag } from 'antd'
import {
  CaretRightOutlined,
  CloudDownloadOutlined,
  CloudServerOutlined,
  CloudUploadOutlined,
  EditOutlined,
  FolderOpenOutlined,
  HistoryOutlined,
  MoreOutlined,
  PictureOutlined,
  PlusOutlined,
  SearchOutlined,
} from '@ant-design/icons'
import { formatShortDateTime } from '@savedata-sync/shared'
import type {
  CloudGameBinding,
  CloudServerView,
  CloudSyncDirection,
  DirectoryReference,
  LibraryGame,
  LibraryPeer,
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

/** 关联对话框的状态：link 先选设备再选游戏；relink 设备已定，只改对应的游戏。 */
interface LinkDraft {
  readonly mode: 'link' | 'relink'
  readonly deviceId: string | null
  readonly gameId: string | null
}

/** 默认选中同名游戏。 */
function recommendedGame(game: LibraryGame, peer: LibraryPeer | undefined): string | null {
  const first = linkPickerGames(game, peer)[0]
  return first?.isRecommended ? first.id : null
}

/** 游戏设置：左栏名称、本机目录和封面，右栏关联设备与云服务器；备份设置只在“备份与恢复”。 */
export function GameSettingsPage({
  game,
  peers,
  cloudServers,
  cloudBindings,
  localRoot,
  executablePath,
  posterUrl,
  coverIndex,
  isDisabled,
  isActive,
  onRename,
  onChooseDirectory,
  onChooseExecutable,
  onSaveExecutable,
  onClearExecutable,
  onLaunchGame,
  onSearchPoster,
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
}: {
  readonly game: LibraryGame
  readonly peers: readonly LibraryPeer[]
  readonly cloudServers: readonly CloudServerView[]
  readonly cloudBindings: readonly CloudGameBinding[]
  readonly localRoot: DirectoryReference | null
  /** 已保存的本机可执行文件绝对路径；未配置时为 null。 */
  readonly executablePath: string | null
  /** 封面图地址；没有封面或还没读出时为 null。 */
  readonly posterUrl: string | null
  /** 占位封面的配色序号，和游戏卡片一致。 */
  readonly coverIndex: number
  readonly isDisabled: boolean
  readonly isActive: boolean
  readonly onRename: (value: string) => void
  readonly onChooseDirectory: () => void
  readonly onChooseExecutable: () => void
  readonly onSaveExecutable: (value: string) => void
  readonly onClearExecutable: () => void
  readonly onLaunchGame: () => void
  readonly onSearchPoster: () => void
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
  const [executableDraft, setExecutableDraft] = useState(executablePath ?? '')
  // 仅在已保存启动路径变化时重置输入草稿，校验失败时保留用户输入。
  const savedExecutableKey = `${game.id}
${executablePath ?? ''}`
  const [syncedExecutableKey, setSyncedExecutableKey] = useState(savedExecutableKey)
  if (syncedExecutableKey !== savedExecutableKey) {
    setSyncedExecutableKey(savedExecutableKey)
    setExecutableDraft(executablePath ?? '')
  }
  const [isLinking, setIsLinking] = useState(false)
  const [isQuickServerPickerOpen, setIsQuickServerPickerOpen] = useState(false)
  const [quickServerId, setQuickServerId] = useState<string | null>(null)
  const isLocked = isDisabled || isActive
  const draftPeer = peers.find((peer) => peer.device.id === draft?.deviceId)
  const unboundServers = cloudServers.filter(
    (server) =>
      server.hasToken && !cloudBindings.some((binding) => binding.serverConfigId === server.id),
  )
  function openQuickUpload(): void {
    if (unboundServers.length === 1 && unboundServers[0]) {
      onQuickUploadCloud(unboundServers[0].id)
      return
    }
    setQuickServerId(unboundServers[0]?.id ?? null)
    setIsQuickServerPickerOpen(true)
  }
  function openLink(): void {
    const available = linkPickerDevices(game, peers, 'mobile').filter(
      (item) => item.state === 'available',
    )
    const only = available.length === 1 ? available[0] : undefined
    const peer = peers.find((item) => item.device.id === only?.deviceId)
    setDraft({
      mode: 'link',
      deviceId: only?.deviceId ?? null,
      gameId: only ? recommendedGame(game, peer) : null,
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
  return (
    <div className="settings-columns">
      <div className="library-stack">
        <label className="name-edit">
          <Input
            variant="borderless"
            aria-label={t('game.name')}
            value={name}
            maxLength={128}
            disabled={isDisabled}
            onChange={(event) => setName(event.target.value)}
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
          <h3 className="group-title">{t('game.launcherSection')}</h3>
          <div className="game-launcher-settings">
            <Input
              aria-label={t('game.launcherSection')}
              placeholder={t('game.executablePlaceholder')}
              value={executableDraft}
              disabled={isDisabled}
              onChange={(event) => setExecutableDraft(event.target.value)}
              onPressEnter={() => onSaveExecutable(executableDraft)}
            />
            <div className="game-launcher-settings-actions">
              <Button
                size="small"
                icon={<FolderOpenOutlined />}
                disabled={isDisabled}
                onClick={onChooseExecutable}
              >
                {executablePath ? t('game.changeExecutable') : t('game.chooseExecutable')}
              </Button>
              <Button
                size="small"
                type="primary"
                disabled={
                  isDisabled ||
                  !executableDraft.trim() ||
                  executableDraft.trim() === (executablePath ?? '')
                }
                onClick={() => onSaveExecutable(executableDraft)}
              >
                {t('game.saveExecutable')}
              </Button>
              {executablePath ? (
                <>
                  <Button
                    size="small"
                    icon={<CaretRightOutlined />}
                    disabled={isDisabled}
                    onClick={onLaunchGame}
                  >
                    {t('game.launch')}
                  </Button>
                  <Button size="small" danger disabled={isDisabled} onClick={onClearExecutable}>
                    {t('game.clearExecutable')}
                  </Button>
                </>
              ) : null}
            </div>
            {!executablePath ? (
              <span className="game-launcher-empty">{t('game.noExecutable')}</span>
            ) : null}
          </div>
        </section>
        <section>
          <h3 className="group-title">{t('poster.section')}</h3>
          <PosterRow
            hasPoster={Boolean(game.posterHash)}
            posterSource={game.posterSource ?? null}
            posterUrl={posterUrl}
            coverIndex={coverIndex}
            actions={
              <>
                <Button
                  size="small"
                  icon={<SearchOutlined />}
                  disabled={isDisabled}
                  onClick={onSearchPoster}
                >
                  {t('poster.search')}
                </Button>
                <Button
                  size="small"
                  icon={<PictureOutlined />}
                  disabled={isDisabled}
                  onClick={onPickPoster}
                >
                  {t('poster.local')}
                </Button>
              </>
            }
            menu={
              game.posterHash ? (
                <Dropdown
                  trigger={['click']}
                  placement="bottomRight"
                  disabled={isDisabled}
                  menu={{
                    items: [{ key: 'remove', label: t('poster.remove'), danger: true }],
                    onClick: onRemovePoster,
                  }}
                >
                  <Button type="text" aria-label={t('poster.menu')} icon={<MoreOutlined />} />
                </Dropdown>
              ) : null
            }
          />
        </section>
      </div>
      <section>
        <h3 className="group-title">
          {t('game.linkedDevices')}
          <Button
            type="link"
            size="small"
            icon={<PlusOutlined />}
            disabled={isLocked}
            onClick={openLink}
          >
            {t('game.link')}
          </Button>
        </h3>
        <LinkedDeviceList
          items={linkedDevices(game, peers, 'mobile', t('game.deviceRemoved'))}
          actions={(item) => (
            <>
              {item.isConnected ? (
                <Button
                  size="small"
                  disabled={isActive || !localRoot}
                  onClick={() => onTransfer(item.deviceId)}
                >
                  {t('game.transfer')}
                </Button>
              ) : null}
              <Dropdown
                trigger={['click']}
                placement="bottomRight"
                menu={{
                  items: [
                    {
                      key: 'relink',
                      label: t('game.relink'),
                      disabled: isLocked || !item.isConnected,
                    },
                    { type: 'divider' },
                    {
                      key: 'unlink',
                      label: t('game.unlink'),
                      danger: true,
                      disabled: isLocked,
                    },
                  ],
                  onClick: ({ key }) => {
                    if (key === 'relink') {
                      const current = game.links.find((link) => link.deviceId === item.deviceId)
                      setDraft({
                        mode: 'relink',
                        deviceId: item.deviceId,
                        gameId: current?.gameId ?? null,
                      })
                    } else {
                      onUnlink(item.deviceId)
                    }
                  },
                }}
              >
                <Button type="text" aria-label={t('game.deviceMenu')} icon={<MoreOutlined />} />
              </Dropdown>
            </>
          )}
        />
        <h3 className="group-title cloud-settings-title">
          {t('cloud.servers')}
          <span className="group-title-end">
            {unboundServers.length > 0 && localRoot !== null ? (
              <Button
                type="link"
                size="small"
                icon={<CloudUploadOutlined />}
                disabled={isLocked}
                onClick={openQuickUpload}
              >
                {t('cloud.syncToCloud')}
              </Button>
            ) : null}
            <Button type="link" size="small" onClick={onManageCloud}>
              {t('cloud.manageCloud')}
            </Button>
          </span>
        </h3>
        <Card className="cloud-settings-card">
          {cloudBindings.length ? (
            <div className="cloud-binding-list">
              {cloudBindings.map((binding) => {
                const server = cloudServers.find((item) => item.id === binding.serverConfigId)
                const serverName = server?.name ?? t('common.unknown')
                return (
                  <div key={binding.serverConfigId} className="cloud-binding-row">
                    <div className="cloud-binding-info">
                      <div className="cloud-binding-name">
                        <CloudServerOutlined />
                        <strong>{serverName}</strong>
                        {binding.lastSyncedRevision !== null ? (
                          <Tag>{t('cloud.revision', { revision: binding.lastSyncedRevision })}</Tag>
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
                        type="primary"
                        icon={<CloudUploadOutlined />}
                        disabled={isActive || !localRoot || !server?.hasToken}
                        onClick={() =>
                          onOpenCloudSync(
                            binding.serverConfigId,
                            binding.cloudGameId,
                            'local-to-cloud',
                          )
                        }
                      >
                        {t('cloud.syncToCloud')}
                      </Button>
                      <Button
                        size="small"
                        icon={<CloudDownloadOutlined />}
                        disabled={isActive || !localRoot || !server?.hasToken}
                        onClick={() =>
                          onOpenCloudSync(
                            binding.serverConfigId,
                            binding.cloudGameId,
                            'cloud-to-local',
                          )
                        }
                      >
                        {t('cloud.syncFromCloud')}
                      </Button>
                      <Button
                        size="small"
                        icon={<HistoryOutlined />}
                        disabled={isDisabled || !server?.hasToken}
                        onClick={() =>
                          onOpenCloudBackups(binding.serverConfigId, binding.cloudGameId)
                        }
                      >
                        {t('cloud.backupsAction')}
                      </Button>
                      <Dropdown
                        trigger={['click']}
                        placement="bottomRight"
                        menu={{
                          items: [
                            {
                              key: 'uploadPoster',
                              label: t('cloud.uploadPoster'),
                              disabled: isDisabled || !game.posterHash || !server?.hasToken,
                            },
                            {
                              key: 'downloadPoster',
                              label: t('cloud.downloadPoster'),
                              disabled: isDisabled || !server?.hasToken,
                            },
                            { type: 'divider' },
                            {
                              key: 'unbind',
                              label: t('cloud.unbindGame'),
                              danger: true,
                              disabled: isLocked,
                            },
                          ],
                          onClick: ({ key }) => {
                            if (key === 'uploadPoster') {
                              onUploadCloudPoster(binding.serverConfigId, binding.cloudGameId)
                            } else if (key === 'downloadPoster') {
                              onDownloadCloudPoster(binding.serverConfigId, binding.cloudGameId)
                            } else {
                              onUnbindCloud(binding.serverConfigId)
                            }
                          },
                        }}
                      >
                        <Button
                          type="text"
                          aria-label={t('game.deviceMenu')}
                          icon={<MoreOutlined />}
                        />
                      </Dropdown>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <Empty description={t('cloud.noBindings')}>
              {unboundServers.length > 0 && localRoot !== null ? (
                <div className="cloud-empty-action">
                  <Button
                    type="primary"
                    icon={<CloudUploadOutlined />}
                    disabled={isLocked}
                    onClick={openQuickUpload}
                  >
                    {t('cloud.syncToCloud')}
                  </Button>
                </div>
              ) : null}
            </Empty>
          )}
        </Card>
      </section>
      <Modal
        open={isQuickServerPickerOpen}
        title={t('cloud.syncToCloud')}
        okText={t('cloud.syncToCloud')}
        cancelText={t('common.cancel')}
        okButtonProps={{ disabled: isLocked || !quickServerId }}
        destroyOnHidden
        onOk={() => {
          if (quickServerId) {
            setIsQuickServerPickerOpen(false)
            onQuickUploadCloud(quickServerId)
          }
        }}
        onCancel={() => setIsQuickServerPickerOpen(false)}
      >
        <label className="library-field">
          {t('cloud.selectServer')}
          <Select
            size="large"
            value={quickServerId}
            options={unboundServers.map((server) => ({
              value: server.id,
              label: server.name,
            }))}
            onChange={(value) => setQuickServerId(value)}
          />
        </label>
      </Modal>
      <Modal
        open={draft !== null}
        title={
          draft?.mode === 'relink' && draftPeer
            ? t('game.relinkTitle', { name: draftPeer.device.name })
            : t('game.linkTitle')
        }
        okText={t('game.link')}
        cancelText={t('common.cancel')}
        confirmLoading={isLinking}
        okButtonProps={{ disabled: isLocked || !draft?.deviceId || !draft.gameId }}
        mask={{ closable: !isLinking }}
        destroyOnHidden
        onOk={confirmLink}
        onCancel={() => setDraft(null)}
      >
        {draft ? (
          <LinkPicker
            devices={linkPickerDevices(game, peers, 'mobile')}
            isDeviceStepShown={draft.mode === 'link'}
            selectedDevice={
              draftPeer ? { deviceId: draftPeer.device.id, name: draftPeer.device.name } : null
            }
            games={linkPickerGames(game, draftPeer)}
            selectedGameId={draft.gameId}
            onSelectDevice={(deviceId) =>
              setDraft({
                mode: 'link',
                deviceId,
                gameId: recommendedGame(
                  game,
                  peers.find((peer) => peer.device.id === deviceId),
                ),
              })
            }
            onSelectGame={(gameId) => setDraft({ ...draft, gameId })}
            onConnect={() => {
              setDraft(null)
              onManageDevices()
            }}
          />
        ) : null}
      </Modal>
    </div>
  )
}
