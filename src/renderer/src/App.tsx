import { useEffect } from 'react'
import { ROOT } from '@shared/chess/game'
import Board from './components/Board'
import MoveList from './components/MoveList'
import LoadDialog from './components/LoadDialog'
import LibraryDialog from './components/LibraryDialog'
import ImportDialog from './components/ImportDialog'
import RightPanel from './components/RightPanel'
import EnginesDialog from './components/EnginesDialog'
import SettingsDialog from './components/SettingsDialog'
import FirstRunDialog from './components/FirstRunDialog'
import ShortcutsDialog from './components/ShortcutsDialog'
import EvalBar from './components/EvalBar'
import Knight from './components/Knight'
import { applyTheme } from './state/theme'
import { playerName, readableDate } from '@shared/library'
import { setState, toast, useAppState } from './state/store'
import {
  deleteFrom,
  emptyBoard,
  errMsg,
  flipBoard,
  goFirst,
  goLast,
  goNext,
  goPrev,
  goTo,
  isSaved,
  playMove,
  promoteVariation,
  saveNow
} from './state/actions'
import { initApp } from './state/init'
import { useAutoReview, useClassifiedReview } from './state/review'
import { useAutoDescribe } from './state/describe'
import { engineArrows, useAnalysisController } from './state/analysis'
import { engineLineMarks, moveBadgeMarks } from './state/marks'

export default function App(): React.JSX.Element {
  const game = useAppState((s) => s.game)
  const currentId = useAppState((s) => s.currentId)
  const orientation = useAppState((s) => s.orientation)
  const dirty = useAppState((s) => s.dirty)
  const modal = useAppState((s) => s.modal)
  const toasts = useAppState((s) => s.toasts)
  const arrows = useAppState((s) => s.arrows)
  const settings = useAppState((s) => s.settings)
  const library = useAppState((s) => s.library)
  const ready = useAppState((s) => s.ready)
  // re-render when engine results change so the engine arrows follow them
  useAppState((s) => s.analysis)
  useAppState((s) => s.panels)
  useAppState((s) => s.analysisOn)
  useAnalysisController()
  useAutoReview()
  useAutoDescribe()
  const classified = useClassifiedReview()

  useEffect(() => {
    void initApp().catch((e) => toast(`Start-up problem: ${errMsg(e)}`, 'error', 10000))
  }, [])

  useEffect(() => {
    applyTheme(settings.appearance.mode, settings.appearance.boardTheme)
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const h = (): void => applyTheme(settings.appearance.mode, settings.appearance.boardTheme)
    mq.addEventListener('change', h)
    return () => mq.removeEventListener('change', h)
  }, [settings.appearance.mode, settings.appearance.boardTheme])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement | null
      if (
        t &&
        (t.tagName === 'INPUT' ||
          t.tagName === 'TEXTAREA' ||
          t.tagName === 'SELECT' ||
          t.isContentEditable)
      )
        return
      if (document.querySelector('.modal')) return
      if (e.altKey) return
      if (e.ctrlKey || e.metaKey) {
        // application shortcuts
        const k = e.key.toLowerCase()
        if (k === 'o') setState({ modal: 'load' })
        else if (k === 'l') setState({ modal: 'library' })
        else if (k === 'i') setState({ modal: 'import' })
        else if (k === ',') setState({ modal: 'settings' })
        else if (k === 's') void saveNow()
        else return
        e.preventDefault()
        return
      }
      switch (e.key) {
        case 'ArrowLeft':
          goPrev()
          break
        case 'ArrowRight':
          goNext()
          break
        case 'Home':
          goFirst()
          break
        case 'End':
          goLast()
          break
        case 'f':
        case 'F':
          flipBoard()
          break
        case '?':
          setState({ modal: 'shortcuts' })
          break
        case '1':
          setState({ rightTab: 'analysis' })
          break
        case '2':
          setState({ rightTab: 'review' })
          break
        case '3':
          setState({ rightTab: 'coach' })
          break
        default:
          return
      }
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const node = game?.tree.nodes[currentId]
  const fen = node?.fen ?? 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
  const h = game?.headers ?? {}
  const title = game
    ? `${playerName(h['White'], 'White')} – ${playerName(h['Black'], 'Black')}`
    : 'No game open'
  const saved = game ? isSaved(game.id) : false
  const parentOfCurrent = node?.parent ? game?.tree.nodes[node.parent] : undefined
  const isVariation = !!parentOfCurrent && parentOfCurrent.children[0] !== currentId

  return (
    <div className="app" data-ready={ready ? '1' : '0'}>
      <header className="topbar">
        <div className="brand">
          <Knight />
          Chess Coach
        </div>
        <button type="button" data-testid="open-load" onClick={() => setState({ modal: 'load' })}>
          Load PGN / FEN
        </button>
        <button
          type="button"
          data-testid="open-library"
          onClick={() => setState({ modal: 'library' })}
        >
          Library{library.length ? ` (${library.length})` : ''}
        </button>
        <button
          type="button"
          data-testid="open-import"
          onClick={() => setState({ modal: 'import' })}
        >
          Import
        </button>
        <span className="spacer" />
        <button
          type="button"
          data-testid="open-engines"
          onClick={() => setState({ modal: 'engines' })}
        >
          Engines
        </button>
        <button
          type="button"
          data-testid="open-shortcuts"
          title="Keyboard shortcuts (?)"
          onClick={() => setState({ modal: 'shortcuts' })}
        >
          ?
        </button>
        <button
          type="button"
          data-testid="open-settings"
          onClick={() => setState({ modal: 'settings' })}
        >
          Settings
        </button>
      </header>

      <main className="layout">
        <section className="col-board" aria-label="Board">
          <div className="board-row">
            <EvalBar orientation={orientation} />
            <Board
              fen={fen}
              orientation={orientation}
              lastMoveUci={node && node.id !== ROOT ? node.uci : ''}
              arrows={[...engineArrows(), ...arrows]}
              marks={[...engineLineMarks(), ...moveBadgeMarks()]}
              onMove={playMove}
            />
          </div>
          <div className="controls" role="toolbar" aria-label="Navigation">
            <button
              type="button"
              title="Start (Home)"
              aria-label="Start"
              data-testid="nav-first"
              onClick={goFirst}
            >
              ⏮
            </button>
            <button
              type="button"
              title="Previous (←)"
              aria-label="Previous"
              data-testid="nav-prev"
              onClick={goPrev}
            >
              ◀
            </button>
            <button
              type="button"
              title="Next (→)"
              aria-label="Next"
              data-testid="nav-next"
              onClick={goNext}
            >
              ▶
            </button>
            <button
              type="button"
              title="End (End)"
              aria-label="End"
              data-testid="nav-last"
              onClick={goLast}
            >
              ⏭
            </button>
            <button
              type="button"
              title="Flip board (F)"
              aria-label="Flip board"
              data-testid="flip"
              onClick={flipBoard}
            >
              ⇅ Flip
            </button>
          </div>
        </section>

        <section className="col-moves" aria-label="Moves">
          <div className="game-head">
            <div className="game-title" data-testid="game-title">
              {title}
            </div>
            <div className="muted small">
              {[
                readableDate(h['Date']),
                h['Event'],
                game?.result && game.result !== '*' ? game.result : ''
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
            <div className="row">
              <button
                type="button"
                className="primary"
                data-testid="save"
                disabled={!game || (saved && !dirty)}
                onClick={() => void saveNow()}
              >
                {saved ? (dirty ? 'Save changes' : 'Saved') : 'Save to library'}
              </button>
              <button type="button" onClick={emptyBoard}>
                New board
              </button>
            </div>
          </div>
          {game ? (
            <MoveList tree={game.tree} currentId={currentId} review={classified} onSelect={goTo} />
          ) : (
            <div className="empty">
              <p>
                <b>Welcome.</b> Load a finished game to study it.
              </p>
              <p className="muted small">
                Paste a PGN or FEN, open your library, or import games from Chess.com / Lichess.
              </p>
              <div className="row">
                <button
                  type="button"
                  className="primary"
                  onClick={() => setState({ modal: 'load' })}
                >
                  Load PGN / FEN
                </button>
                <button type="button" onClick={() => setState({ modal: 'import' })}>
                  Import games
                </button>
              </div>
            </div>
          )}
          {game && node && node.id !== ROOT && (
            <div className="row small-actions">
              {isVariation && (
                <button type="button" onClick={() => promoteVariation(currentId)}>
                  Make main line
                </button>
              )}
              <button type="button" onClick={() => deleteFrom(currentId)}>
                Delete from here
              </button>
            </div>
          )}
        </section>

        <section className="col-right" aria-label="Analysis and coach">
          <RightPanel />
        </section>
      </main>

      {modal === 'load' && <LoadDialog />}
      {modal === 'library' && <LibraryDialog />}
      {modal === 'import' && <ImportDialog />}
      {modal === 'engines' && <EnginesDialog />}
      {modal === 'settings' && <SettingsDialog />}
      {modal === 'first-run' && <FirstRunDialog />}
      {modal === 'shortcuts' && <ShortcutsDialog />}

      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`toast ${t.kind}`}
            role={t.kind === 'error' ? 'alert' : 'status'}
          >
            {t.text}
          </div>
        ))}
      </div>
    </div>
  )
}
