import { playerName } from '@shared/library'
import { useEffect, useRef, useState } from 'react'
import { mainLine, ROOT } from '@shared/chess/game'
import { isOldReview, summarizeReview } from '@shared/chess/review'
import type { RatingEstimate } from '@shared/chess/accuracy'
import { parseElo } from '@shared/chess/elo'
import { CLASS_META, CLASS_ORDER, formatScore, isNotable, isProblem } from '@shared/chess/winning'
import ClassBadge from './ClassBadge'
import { qualityLabel, REVIEW_QUALITIES, type ReviewMove } from '@shared/types'
import EvalGraph from './EvalGraph'
import { setState, useAppState } from '../state/store'
import { goTo } from '../state/actions'
import { cancelReview, nodeForIndex, startReview, useClassifiedReview } from '../state/review'
import MoveDescription from './MoveDescription'

function ratingTitle(e: RatingEstimate, elo: number | null): string {
  if (e.value === null) return 'Not enough moves for an estimate (at least 10 a side are needed).'
  const short = e.reliable ? '' : ' Short game, unreliable.'
  if (e.basis === 'accuracy')
    return `No rating in the game file, very rough: guessed from accuracy alone.${short}`
  return `Based on the player's rating of ${elo}, moved up or down by how accurately they played in this game.${short}`
}

function RatingCell({
  e,
  elo,
  dark
}: {
  e: RatingEstimate
  elo: number | null
  dark?: boolean
}): React.JSX.Element {
  return (
    <td className={`num score-box rating${dark ? ' dark' : ''}`} title={ratingTitle(e, elo)}>
      {e.value === null ? (
        '-'
      ) : (
        <>
          about {e.value}{' '}
          <span className="rating-note">
            ({e.low} to {e.high})
          </span>
          {e.basis === 'accuracy' && (
            <span className="rating-note">no rating in file, very rough</span>
          )}
          {!e.reliable && <span className="rating-note">short game, unreliable</span>}
        </>
      )}
    </td>
  )
}

const fmtAcc = (a: number | null): string => (a === null ? '-' : `${a.toFixed(1)}`)

function moveLabel(m: ReviewMove): string {
  const n = Math.ceil(m.ply / 2)
  return m.color === 'w' ? `${n}. ${m.san}` : `${n}... ${m.san}`
}

/** Re-created when the review settings change, so the controls always show the current defaults. */
export default function ReviewPanel(): React.JSX.Element {
  const r = useAppState((s) => s.settings.review)
  return <ReviewPanelInner key={`${r.mode}-${r.nodes}-${r.depth}-${r.movetimeMs}`} />
}

function ReviewPanelInner(): React.JSX.Element {
  const game = useAppState((s) => s.game)
  const currentId = useAppState((s) => s.currentId)
  const engines = useAppState((s) => s.engines)
  const settings = useAppState((s) => s.settings)
  const progress = useAppState((s) => (s.game ? s.reviewProgress[s.game.id] : undefined))
  const review = useClassifiedReview()
  const enabled = engines.filter((e) => e.enabled)
  const [engineId, setEngineId] = useState('')
  // 'depth' / 'time' only when that is the saved setting; otherwise a node budget
  const [choice, setChoice] = useState(
    settings.review.mode === 'nodes' ? String(settings.review.nodes) : settings.review.mode
  )
  const [depth, setDepth] = useState(settings.review.depth)
  const [ms, setMs] = useState(settings.review.movetimeMs)

  const running = progress?.state === 'running'
  const chosen =
    enabled.find((e) => e.id === engineId)?.id ??
    enabled.find((e) => e.id === settings.defaultEngineId)?.id ??
    enabled[0]?.id ??
    ''
  const hasMoves = !!game && mainLine(game.tree).length > 0
  const old = !!game?.review && isOldReview(game.review)
  const savedNodes = settings.review.nodes
  const customNodes =
    settings.review.mode === 'nodes' && !REVIEW_QUALITIES.some((q) => q.nodes === savedNodes)
  const run = (): void => {
    const nodes = Number(choice)
    void startReview({
      engineId: chosen,
      mode: nodes ? 'nodes' : (choice as 'depth' | 'time'),
      nodes: nodes || savedNodes,
      depth,
      movetimeMs: ms
    })
  }

  if (!game) {
    return (
      <div className="empty">
        <p className="muted">Open a game to review it with an engine.</p>
      </div>
    )
  }

  const line = mainLine(game.tree)
  const idx = currentId === ROOT ? 0 : line.indexOf(currentId) + 1 || null
  const cur = review?.moves.find((m) => m.nodeId === currentId)
  const elos = { w: parseElo(game.headers['WhiteElo']), b: parseElo(game.headers['BlackElo']) }
  const summary = review ? summarizeReview(review.moves, elos) : null
  const key = (review?.moves ?? []).filter((m) => isNotable(m.cls))

  return (
    <div className="review" data-testid="review-panel">
      <section className="review-controls pad">
        {enabled.length === 0 ? (
          <p className="muted small">
            A review needs an engine.{' '}
            <button type="button" onClick={() => setState({ modal: 'engines' })}>
              Set up an engine
            </button>
          </p>
        ) : (
          <>
            <div className="row wrap">
              <label className="grow">
                Engine
                <select
                  value={chosen}
                  onChange={(e) => setEngineId(e.target.value)}
                  data-testid="review-engine"
                >
                  {enabled.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Quality
                <select
                  value={choice}
                  data-testid="review-quality"
                  onChange={(e) => setChoice(e.target.value)}
                >
                  {REVIEW_QUALITIES.map((q) => (
                    <option key={q.nodes} value={q.nodes}>
                      {q.name}
                    </option>
                  ))}
                  {customNodes && <option value={savedNodes}>{qualityLabel(savedNodes)}</option>}
                  {settings.review.mode === 'depth' && <option value="depth">Depth</option>}
                  {settings.review.mode === 'time' && <option value="time">Time per move</option>}
                </select>
              </label>
              {choice === 'depth' && (
                <label>
                  Depth
                  <input
                    type="number"
                    min={1}
                    max={60}
                    value={depth}
                    data-testid="review-depth"
                    onChange={(e) =>
                      setDepth(Math.max(1, Math.min(60, Number(e.target.value) || 1)))
                    }
                  />
                </label>
              )}
              {choice === 'time' && (
                <label>
                  ms
                  <input
                    type="number"
                    min={50}
                    step={50}
                    value={ms}
                    onChange={(e) => setMs(Math.max(50, Number(e.target.value) || 50))}
                  />
                </label>
              )}
            </div>
            <div className="row">
              {running ? (
                <button
                  type="button"
                  data-testid="review-cancel"
                  onClick={() => void cancelReview()}
                >
                  Cancel review
                </button>
              ) : (
                <button
                  type="button"
                  className="primary"
                  data-testid="review-run"
                  disabled={!hasMoves || !chosen}
                  onClick={run}
                >
                  {game.review ? 'Review again' : 'Review game'}
                </button>
              )}
              {running && progress && (
                <span className="muted small" data-testid="review-progress">
                  Position {progress.done} of {progress.total}
                </span>
              )}
            </div>
            {running && progress && <progress value={progress.done} max={progress.total} />}
            {progress?.state === 'cancelled' && <p className="muted small">Review cancelled.</p>}
            {progress?.state === 'error' && <div className="error small">{progress.error}</div>}
          </>
        )}
      </section>

      {old && !running && (
        <section className="pad" data-testid="old-review">
          <p>
            This review was made by an older version. Review the game again to see classes, accuracy
            and rating.
          </p>
          <button type="button" className="primary" disabled={!hasMoves || !chosen} onClick={run}>
            Review game again
          </button>
        </section>
      )}

      {review && (
        <>
          <section className="pad">
            <div className="muted small" data-testid="review-meta">
              {review.engineName} ·{' '}
              {review.nodes
                ? qualityLabel(review.nodes)
                : review.depth
                  ? `depth ${review.depth}`
                  : `${review.movetimeMs} ms per move`}
              {review.complete ? '' : ' · partial (cancelled)'}
            </div>
            <EvalGraph
              evals={review.positionEvals}
              moves={review.moves}
              current={idx}
              onSelect={(i) => {
                const id = nodeForIndex(i)
                if (id) goTo(id)
              }}
            />
          </section>

          {cur && (
            <MoveCard
              key={cur.nodeId}
              cur={cur}
              complete={review.complete}
              parentId={game.tree.nodes[cur.nodeId].parent}
            />
          )}

          <section className="pad">
            {summary && (
              <table className="summary" data-testid="review-summary">
                <thead>
                  <tr>
                    <th />
                    <th className="num">{playerName(game.headers['White'], 'White')}</th>
                    <th />
                    <th className="num">{playerName(game.headers['Black'], 'Black')}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr data-testid="review-accuracy">
                    <th>Accuracy</th>
                    <td className="num score-box">{fmtAcc(summary.accuracy.w)}</td>
                    <td />
                    <td className="num score-box dark">{fmtAcc(summary.accuracy.b)}</td>
                  </tr>
                  {CLASS_ORDER.map((c) => (
                    <tr key={c} data-testid={`count-${c}`}>
                      <td className="num" style={{ color: CLASS_META[c].color }}>
                        {summary.w[c]}
                      </td>
                      <th className="lbl">
                        <ClassBadge cls={c} size={16} /> {CLASS_META[c].label}
                      </th>
                      <td />
                      <td className="num" style={{ color: CLASS_META[c].color }}>
                        {summary.b[c]}
                      </td>
                    </tr>
                  ))}
                  <tr data-testid="review-rating">
                    <th title="A rough estimate, not an official rating. It starts from the player's rating in the game file and moves by how accurately they played (at most 200 points, less in short games). How accuracy changes with rating is an assumption.">
                      Est. rating
                    </th>
                    <RatingCell e={summary.estimate.w} elo={elos.w} />
                    <td />
                    <RatingCell e={summary.estimate.b} elo={elos.b} dark />
                  </tr>
                </tbody>
              </table>
            )}
          </section>

          <section className="pad">
            <h3 className="h3">Key moments</h3>
            {key.length === 0 ? (
              <p className="muted small">No notable moves at these thresholds.</p>
            ) : (
              <ul className="moments" data-testid="key-moments">
                {key.map((m) => (
                  <li key={m.nodeId}>
                    <button
                      type="button"
                      className={`moment ${m.cls}`}
                      onClick={() => goTo(m.nodeId)}
                    >
                      <span className="mv-ply">{moveLabel(m)}</span>
                      <ClassBadge cls={m.cls} size={16} />
                      <span className="muted small">
                        {formatScore(m.evalBefore)} → {formatScore(m.evalAfter)}
                        {m.bestSan ? ` · best ${m.bestSan}` : ''}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  )
}

function MoveCard(props: {
  cur: ReviewMove
  complete: boolean
  parentId: string | null
}): React.JSX.Element {
  const { cur, complete, parentId } = props
  const box = useRef<HTMLElement>(null)
  // keep the card in view when a move is picked from the key moments further down the panel
  useEffect(() => {
    box.current?.scrollIntoView?.({ block: 'nearest' })
  }, [cur.nodeId])
  const meta = CLASS_META[cur.cls]
  const headline = `${moveLabel(cur)} ${cur.cls === 'excellent' ? '' : meta.glyph} ${meta.label}`
    .replace(/\s+/g, ' ')
    .trim()
  const best = cur.bestSan && cur.bestUci !== cur.uci ? cur.bestSan : null
  const bestLine = cur.bestPv.slice(0, 5).join(' ')
  return (
    <section
      ref={box}
      className={`move-detail pad ${cur.cls}`}
      data-testid="move-detail"
      style={{ borderLeftColor: meta.color }}
    >
      <div className="row">
        <ClassBadge cls={cur.cls} />
        <b>{headline}</b>
      </div>
      <div className="small muted">
        Eval {formatScore(cur.evalBefore)} → {formatScore(cur.evalAfter)}
      </div>
      {best && (
        <div className="small" data-testid="best-move">
          Best was <b>{best}</b>
          {bestLine && bestLine !== best && <span className="muted"> ({bestLine})</span>}
        </div>
      )}
      <MoveDescription nodeId={cur.nodeId} complete={complete} />
      {isProblem(cur.cls) && parentId && (
        <div className="row">
          <button type="button" className="small-btn" onClick={() => goTo(parentId)}>
            Show the position before
          </button>
        </div>
      )}
    </section>
  )
}
