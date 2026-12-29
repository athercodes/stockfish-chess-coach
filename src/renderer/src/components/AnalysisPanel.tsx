import { fullMoveNumber, sideToMove } from '@shared/chess/game'
import { formatScore } from '@shared/chess/winning'
import type { AnalysisLine } from '@shared/engine-types'
import InstallProgressBar from './InstallProgress'
import { setState, useAppState } from '../state/store'
import { addPanel, removePanel, updatePanel } from '../state/analysis'
import { playMove } from '../state/actions'

function pvText(fen: string, sans: string[], max = 10): string {
  let n = fullMoveNumber(fen)
  let white = sideToMove(fen) === 'w'
  const out: string[] = []
  sans.slice(0, max).forEach((san, i) => {
    if (white) out.push(`${n}.`)
    else if (i === 0) out.push(`${n}...`)
    out.push(san)
    if (!white) n++
    white = !white
  })
  return out.join(' ')
}

function LineRow({ line, fen }: { line: AnalysisLine; fen: string }): React.JSX.Element {
  const label = formatScore(line.score)
  const m = line.pvUci[0]
  return (
    <li>
      <button
        type="button"
        className="eng-line"
        data-testid="eng-line"
        title="Play this move on the board"
        onClick={() => m && playMove(m.slice(0, 2), m.slice(2, 4), m[4])}
      >
        <span
          className={`score ${line.score.mate !== undefined ? 'mate' : (line.score.cp ?? 0) >= 0 ? 'pos' : 'neg'}`}
        >
          {label}
        </span>
        <span className="pv">{pvText(fen, line.pvSan)}</span>
      </button>
    </li>
  )
}

export default function AnalysisPanel(): React.JSX.Element {
  const engines = useAppState((s) => s.engines)
  const panels = useAppState((s) => s.panels)
  const analysis = useAppState((s) => s.analysis)
  const analysisOn = useAppState((s) => s.analysisOn)
  const game = useAppState((s) => s.game)
  const currentId = useAppState((s) => s.currentId)
  const fen = game?.tree.nodes[currentId]?.fen
  const enabled = engines.filter((e) => e.enabled)

  if (engines.length === 0) {
    return (
      <div className="empty" data-testid="no-engine">
        <p>
          <b>No chess engine yet.</b>
        </p>
        <p className="muted small">
          Install Stockfish from inside the app: it is downloaded from the official releases page
          and set up for you, no terminal needed.
        </p>
        <button
          type="button"
          className="primary"
          data-testid="open-engines-cta"
          onClick={() => setState({ modal: 'engines' })}
        >
          Set up an engine
        </button>
        <InstallProgressBar />
      </div>
    )
  }

  return (
    <div className="analysis">
      <div className="row pad">
        <label className="check">
          <input
            type="checkbox"
            data-testid="analysis-toggle"
            checked={analysisOn}
            onChange={(e) => setState({ analysisOn: e.target.checked })}
          />
          Live analysis
        </label>
        <span className="spacer" />
        <button type="button" disabled={enabled.length === 0} onClick={() => addPanel()}>
          + Engine panel
        </button>
      </div>
      {enabled.length === 0 && (
        <p className="muted small pad">All engines are disabled. Enable one in Engines.</p>
      )}
      {!game && <p className="muted small pad">Open a game or a position to analyse it.</p>}
      {panels.map((p) => {
        const u = analysis[p.id]
        const fresh = u && fen && u.fen === fen
        return (
          <section key={p.id} className="eng-card" data-testid="eng-panel">
            <header className="row">
              <select
                aria-label="Engine"
                value={p.engineId}
                onChange={(e) => updatePanel(p.id, { engineId: e.target.value })}
              >
                {enabled.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
              </select>
              <label className="inline">
                Lines
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={p.multipv}
                  onChange={(e) =>
                    updatePanel(p.id, {
                      multipv: Math.max(1, Math.min(10, Number(e.target.value) || 1))
                    })
                  }
                />
              </label>
              <button
                type="button"
                className="icon-btn"
                aria-label="Remove panel"
                onClick={() => removePanel(p.id)}
              >
                ✕
              </button>
            </header>
            {!fen ? null : !analysisOn ? (
              <p className="muted small">Analysis is paused.</p>
            ) : !u || !fresh ? (
              <p className="muted small" data-testid="eng-thinking">
                Thinking…
              </p>
            ) : u.error ? (
              <div className="error" role="alert">
                {u.error}
              </div>
            ) : u.terminal ? (
              <p data-testid="eng-terminal">
                <b>
                  {u.terminal === 'checkmate'
                    ? 'Checkmate'
                    : u.terminal === 'stalemate'
                      ? 'Stalemate'
                      : 'Draw'}
                </b>
              </p>
            ) : (
              <>
                <div className="muted small" data-testid="eng-stats">
                  depth {u.depth} · {u.nps >= 1000 ? `${(u.nps / 1000).toFixed(0)}k` : u.nps} n/s ·{' '}
                  {u.nodes >= 1e6
                    ? `${(u.nodes / 1e6).toFixed(1)}M`
                    : `${Math.round(u.nodes / 1000)}k`}{' '}
                  nodes
                  {u.done ? ' · done' : ''}
                </div>
                <ul className="eng-lines">
                  {u.lines.map((l) => (
                    <LineRow key={l.multipv} line={l} fen={u.fen} />
                  ))}
                </ul>
              </>
            )}
          </section>
        )
      })}
    </div>
  )
}
