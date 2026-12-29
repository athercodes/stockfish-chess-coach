import { useEffect, useRef } from 'react'
import { setState, useAppState, type RightTab } from '../state/store'
import AnalysisPanel from './AnalysisPanel'
import ReviewPanel from './ReviewPanel'
import ChatPanel from './ChatPanel'

const TABS: { id: RightTab; label: string }[] = [
  { id: 'analysis', label: 'Analysis' },
  { id: 'review', label: 'Review' },
  { id: 'coach', label: 'Coach' }
]

export default function RightPanel(): React.JSX.Element {
  const tab = useAppState((s) => s.rightTab)
  const gameId = useAppState((s) => s.game?.id ?? null)
  const mine = useAppState((s) => (s.game ? s.reviewProgress[s.game.id] : undefined))
  const otherRunning = useAppState((s) =>
    Object.values(s.reviewProgress).some((p) => p.state === 'running' && p.gameId !== gameId)
  )
  // in the stacked (narrow) layout the panel is below the board: bring it into view when chosen
  const panel = useRef<HTMLDivElement>(null)
  const first = useRef(tab)
  const show = (): void => {
    if (window.matchMedia('(max-width: 1100px)').matches)
      requestAnimationFrame(() => panel.current?.scrollIntoView({ block: 'nearest' }))
  }
  useEffect(() => {
    if (first.current === tab) return
    first.current = tab
    show()
  }, [tab])
  return (
    <div className="right-panel" ref={panel}>
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            data-testid={`tab-${t.id}`}
            className={tab === t.id ? 'tab active' : 'tab'}
            onClick={() => {
              setState({ rightTab: t.id })
              show()
            }}
          >
            {t.label}
          </button>
        ))}
      </div>
      {mine?.state === 'running' ? (
        <div className="review-banner" data-testid="review-banner">
          Reviewing this game: position {mine.done} of {mine.total}
          <progress value={mine.done} max={mine.total} />
        </div>
      ) : otherRunning ? (
        <div className="review-banner">Another game is being reviewed; this one is next.</div>
      ) : null}
      <div className="tab-body">
        {tab === 'analysis' ? (
          <AnalysisPanel />
        ) : tab === 'review' ? (
          <ReviewPanel />
        ) : (
          <ChatPanel />
        )}
      </div>
    </div>
  )
}
