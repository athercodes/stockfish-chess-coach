import { Chess } from 'chess.js'
import { ROOT } from '@shared/chess/game'
import { classifyLines, verdictClasses } from '@shared/chess/lines'
import { classifiedReview, positionVerdict } from '@shared/chess/review'
import { getState } from './store'
import type { BoardMark } from '../components/boardMarks'

/** One circle per distinct target square of the engine's top lines, coloured by how good that line is. */
export function engineLineMarks(): BoardMark[] {
  const s = getState()
  const node = s.game?.tree.nodes[s.currentId]
  if (!node || !s.settings.analysis.showArrows || !s.analysisOn) return []
  if (s.settings.analysis.lineStyle === 'arrows') return []
  const first = s.panels[0]
  const u = first ? s.analysis[first.id] : undefined
  if (!u || u.fen !== node.fen || u.lines.length === 0) return []
  const lines = u.lines.slice(0, 3)
  // was the opponent's last move a capture? then taking back on that square is a recapture
  let lastCaptureSquare: string | undefined
  const parent = node.parent ? s.game?.tree.nodes[node.parent] : undefined
  if (parent && node.uci.length >= 4) {
    try {
      const mv = new Chess(parent.fen)
        .moves({ verbose: true })
        .find((v) => v.from + v.to === node.uci.slice(0, 4))
      if (mv?.captured) lastCaptureSquare = node.uci.slice(2, 4)
    } catch {
      /* ignore */
    }
  }
  const t = s.settings.thresholds
  const review = s.game ? classifiedReview(s.game.review, s.game.tree, t) : undefined
  const classes = verdictClasses(
    classifyLines(node.fen, lines, t, lastCaptureSquare),
    lines,
    positionVerdict(review, node.id),
    t
  )
  const bySquare = new Map<string, BoardMark>()
  lines.forEach((l, i) => {
    const m = l.pvUci[0]
    if (!m || m.length < 4) return
    const sq = m.slice(2, 4)
    const prev = bySquare.get(sq)
    if (prev) prev.rank = `${prev.rank},${i + 1}`
    else bySquare.set(sq, { square: sq, cls: classes[i], kind: 'line', rank: String(i + 1) })
  })
  return [...bySquare.values()]
}

/** Class badge on the piece that just moved, from the stored review (main line only). */
export function moveBadgeMarks(): BoardMark[] {
  const s = getState()
  const g = s.game
  if (!g?.review || !s.settings.appearance.moveBadges || s.currentId === ROOT) return []
  const node = g.tree.nodes[s.currentId]
  const review = classifiedReview(g.review, g.tree, s.settings.thresholds)
  const cls = positionVerdict(review, s.currentId)?.played?.cls
  if (!node || !cls || node.uci.length < 4) return []
  return [{ square: node.uci.slice(2, 4), cls, kind: 'move' }]
}
