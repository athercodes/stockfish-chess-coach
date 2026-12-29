// Material counting along an engine line (used for "sacrifice" detection and explanations).
import { Chess, type PieceSymbol, type Square } from 'chess.js'
import { parseUciMove } from './game'

const VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 }

/** Material (pawn = 1, N/B = 3, R = 5, Q = 9) of White minus Black. */
export function materialBalance(fen: string): number {
  const rows = fen.split(' ')[0]
  let total = 0
  for (const ch of rows) {
    const v = VALUE[ch.toLowerCase()]
    if (v === undefined) continue
    total += ch === ch.toLowerCase() ? -v : v
  }
  return total
}

export interface LineMaterial {
  /** FEN reached after the settled part of the line */
  fen: string
  /** number of plies actually played (the first one is the move being judged) */
  plies: number
  /** material change for the mover from before the move to the settled position (negative = lost) */
  swing: number
  /** the move sequence in SAN */
  san: string[]
  /** pieces the mover captured, and pieces the mover lost, along those moves */
  won: PieceSymbol[]
  lost: PieceSymbol[]
}

function nextIsCapture(chess: Chess, uci: string | undefined): boolean {
  if (!uci) return false
  const p = parseUciMove(uci)
  if (!p) return false
  return chess
    .moves({ square: p.from as Square, verbose: true })
    .some((mv) => mv.to === p.to && !!mv.captured)
}

/**
 * Play `ucis` from `fen` and measure the mover's net material change at a settled point: after an
 * odd number of plies (the mover has just moved, so recaptures are done), at most `maxPlies`.
 * `ucis[0]` is the move being judged; the rest is the engine's continuation.
 */
export function lineMaterial(fen: string, ucis: string[], maxPlies = 7): LineMaterial | null {
  let chess: Chess
  try {
    chess = new Chess(fen)
  } catch {
    return null
  }
  const mover = chess.turn()
  const sign = mover === 'w' ? 1 : -1
  const start = materialBalance(fen) * sign
  const played: string[] = []
  const captured: { by: 'w' | 'b'; piece: PieceSymbol }[] = []
  const snapshots: { fen: string; plies: number }[] = []
  for (let k = 0; k < Math.min(ucis.length, maxPlies); k++) {
    const p = parseUciMove(ucis[k])
    if (!p) break
    try {
      const mv = chess.move(p)
      played.push(mv.san)
      if (mv.captured) captured.push({ by: mv.color, piece: mv.captured })
      else captured.push({ by: mv.color, piece: 'k' }) // 'k' = nothing captured (kings are never captured)
    } catch {
      break
    }
    if (chess.isGameOver()) {
      snapshots.push({ fen: chess.fen(), plies: played.length })
      break
    }
    // odd number of plies (the mover has just moved), and the opponent's next move is not a capture:
    // otherwise the exchange is still going on
    if (played.length % 2 === 1 && !nextIsCapture(chess, ucis[k + 1]))
      snapshots.push({ fen: chess.fen(), plies: played.length })
  }
  // a line that ends right after the opponent's move: nothing answers it, so it stands
  if (played.length > 0 && played.length === ucis.length && played.length % 2 === 0)
    snapshots.push({ fen: chess.fen(), plies: played.length })
  const tally = (plies: number): { won: PieceSymbol[]; lost: PieceSymbol[] } => {
    const won: PieceSymbol[] = []
    const lost: PieceSymbol[] = []
    captured.slice(0, plies).forEach((c) => {
      if (c.piece === 'k') return
      if (c.by === mover) won.push(c.piece)
      else lost.push(c.piece)
    })
    return { won, lost }
  }
  const last = snapshots[snapshots.length - 1]
  if (!last) {
    if (played.length === 0) return null
    return {
      fen: chess.fen(),
      plies: played.length,
      swing: materialBalance(chess.fen()) * sign - start,
      san: played,
      ...tally(played.length)
    }
  }
  return {
    fen: last.fen,
    plies: last.plies,
    swing: materialBalance(last.fen) * sign - start,
    san: played.slice(0, last.plies),
    ...tally(last.plies)
  }
}
