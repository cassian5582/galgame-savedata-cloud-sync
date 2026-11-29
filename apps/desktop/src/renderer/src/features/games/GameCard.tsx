import { Button } from 'antd'
import { CaretRightOutlined } from '@ant-design/icons'
import type { LibraryGame } from '@savedata-sync/shared'
import { GameCard as SharedGameCard, useT } from '@savedata-sync/shared/ui'

/** 桌面端的游戏卡片；右键打开游戏菜单，已配置启动程序时封面居中提供快捷启动按钮。 */
export function GameCard({
  game,
  coverIndex,
  posterUrl,
  hasLauncher,
  onOpenGame,
  onLaunchGame,
}: {
  readonly game: LibraryGame
  readonly coverIndex: number
  /** 封面图地址；没有封面或还没读出时为 null。 */
  readonly posterUrl: string | null
  /** 是否已经配置本机启动程序。 */
  readonly hasLauncher: boolean
  readonly onOpenGame: (game: LibraryGame) => void
  readonly onLaunchGame: (game: LibraryGame) => void
}): React.JSX.Element {
  const t = useT()
  return (
    <div
      className="library-game-card"
      onContextMenu={(event) => {
        event.preventDefault()
        onOpenGame(game)
      }}
    >
      <SharedGameCard
        gameName={game.name}
        linkCount={game.links.length}
        coverIndex={coverIndex}
        posterUrl={posterUrl}
        onOpen={() => onOpenGame(game)}
      />
      {hasLauncher ? (
        <div className="library-game-card-launch-overlay">
          <Button
            type="primary"
            shape="circle"
            size="large"
            className="library-game-card-launch"
            icon={<CaretRightOutlined />}
            aria-label={`${t('game.launch')} ${game.name}`}
            title={t('game.launch')}
            onClick={(event) => {
              event.stopPropagation()
              onLaunchGame(game)
            }}
          />
        </div>
      ) : null}
      {game.rootId === null ? (
        <span className="library-game-card-unassigned">{t('game.noFolder')}</span>
      ) : null}
    </div>
  )
}
