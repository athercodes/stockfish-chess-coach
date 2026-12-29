// Class of each live engine line, judged against the best line with the same classifier as the review.
import { Chess } from 'chess.js'
import { sideToMove } from './game'
import type { PositionVerdict } from './review'
import { lineMaterial } from './material'
import {
  classifyFull,
  mateFor,
  SACRIFICE_MIN_MATERIAL,
  toPov,
  winningChanceDrop,
  winningChances,
  type MoveClass,
  type Score,
  type Thresholds
} from './winning'

export interface LineInput {
  score: Score // White's point of view
  pvUci: string[]
}

/** Class of every line when each is "played" in the position `fen`. Line 0 must be the best line. */
export function classifyLines(
  fen: string,
  lines: LineInput[],
  t: Thresholds,
  /** destination square of the opponent's last move when it was a capture (to spot recaptures) */
  lastCaptureSquare?: string
): MoveClass[] {
  if (lines.length === 0) return []
  const mover = sideToMove(fen)
  const best = lines[0]
  let forced = false
  let legalMoves: number | undefined
  let capturing = new Set<string>()
  try {
    const verbose = new Chess(fen).moves({ verbose: true })
    legalMoves = verbose.length
    forced = verbose.length === 1
    capturing = new Set(verbose.filter((v) => v.captured).map((v) => v.from + v.to))
  } catch {
    /* keep the defaults */
  }
  const before = winningChances(toPov(best.score, mover))
  return lines.map((l, k) => {
    const drop = k === 0 ? 0 : winningChanceDrop(best.score, l.score, mover)
    let sacrifice = false
    if (!forced && l.pvUci.length > 0) {
      try {
        const lm = lineMaterial(fen, l.pvUci, 7)
        sacrifice = !!lm && lm.swing <= -SACRIFICE_MIN_MATERIAL
      } catch {
        /* keep false */
      }
    }
    const second = lines[1]
    const cls = classifyFull(
      {
        mateBefore: mateFor(best.score, mover),
        mateAfter: mateFor(l.score, mover),
        drop,
        playedIsBest: k === 0,
        chancesBefore: before,
        chancesAfter: winningChances(toPov(l.score, mover)),
        chancesSecond: second && k === 0 ? winningChances(toPov(second.score, mover)) : undefined,
        forced,
        prevDrop: 0,
        sacrifice,
        recapture:
          !!lastCaptureSquare &&
          l.pvUci[0]?.slice(2, 4) === lastCaptureSquare &&
          capturing.has(l.pvUci[0].slice(0, 4)),
        legalMoves
      },
      t
    )
    // one line at most carries the Best star: the first one
    return k > 0 ? capped(cls) : cls
  })
}

const capped = (c: MoveClass): MoveClass =>
  c === 'brilliant' || c === 'great' || c === 'best' ? 'excellent' : c

/**
 * On a reviewed main-line position the live lines must agree with the review: the move that was played
 * keeps its reviewed class and the review's best move is Best (or what the review called it). No other
 * line may be shown as better than Excellent, so only one line can carry the Best star.
 */
export function verdictClasses(
  classes: MoveClass[],
  lines: LineInput[],
  verdict: PositionVerdict | null,
  t: Thresholds
): MoveClass[] {
  if (!verdict) return classes
  const { next, played, bestUci } = verdict
  return lines.map((l, i) => {
    const uci = l.pvUci[0]
    // the move that was played always shows its reviewed class, so board, list and summary agree
    if (next && uci === next.uci) return next.cls
    if (uci === bestUci) return 'best'
    if (next && uci === next.secondUci && next.secondScore) {
      return capped(
        classifyFull(
          {
            drop: winningChanceDrop(next.evalBefore, next.secondScore, next.color),
            playedIsBest: false,
            chancesBefore: winningChances(toPov(next.evalBefore, next.color)),
            chancesAfter: winningChances(toPov(next.secondScore, next.color)),
            forced: false,
            prevDrop: played?.drop ?? 0,
            sacrifice: false,
            mateBefore: mateFor(next.evalBefore, next.color),
            mateAfter: mateFor(next.secondScore, next.color)
          },
          t
        )
      )
    }
    return capped(classes[i])
  })
}
