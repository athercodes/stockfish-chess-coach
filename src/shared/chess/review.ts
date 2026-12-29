// Pure game-review logic: turns per-position engine results into per-move classifications.
// All scores are from White's point of view.
import {
  gameStatus,
  mainLine,
  ROOT,
  sideToMove,
  uciLineToSan,
  uciToSan,
  type GameTree
} from './game'
import {
  classifyFull,
  isProblem,
  mateFor,
  SACRIFICE_MIN_MATERIAL,
  toPov,
  winningChanceDrop,
  winningChances,
  type MoveClass,
  type Score,
  type Thresholds
} from './winning'
import { Chess } from 'chess.js'
import { lineMaterial } from './material'
import { gameAccuracy, estimateRating, type RatingEstimate } from './accuracy'
import type { ReviewData, ReviewMove } from '../types'

export interface PositionResult {
  /** engine score of this position, White's POV */
  score: Score
  /** engine's best move in this position (null when there is none) */
  bestUci: string | null
  /** engine's principal variation from this position */
  pvUci: string[]
  /** engine's second-best move here (MultiPV 2), White's POV; absent for older / single-line results */
  second?: { uci: string; score: Score } | null
}

export interface ReviewInputMove {
  nodeId: string
  uci: string
}

/** Score for a position with no legal moves: decided by the rules, never by the engine. */
export function terminalResult(fen: string): PositionResult | null {
  const st = gameStatus(fen)
  if (!st.over) return null
  let score: Score = { cp: 0 }
  if (st.checkmate) score = { cp: sideToMove(fen) === 'w' ? -100000 : 100000 }
  return { score, bestUci: null, pvUci: [] }
}

/**
 * Build the per-move review. `results[k]` is the result of the position BEFORE move k (so results has
 * one more entry than moves when complete). A move is only reported when both its positions are known.
 */
export function buildReviewMoves(
  startFen: string,
  moves: ReviewInputMove[],
  results: (PositionResult | null | undefined)[],
  thresholds: Thresholds,
  fenAt: (k: number) => string
): ReviewMove[] {
  const out: ReviewMove[] = []
  void startFen
  for (let k = 0; k < moves.length; k++) {
    const before = results[k]
    const after = results[k + 1]
    if (!before || !after) continue
    const fen = fenAt(k)
    const mover = sideToMove(fen)
    const m = moves[k]
    const san = uciToSan(fen, m.uci) ?? m.uci
    const samAsBest = before.bestUci !== null && before.bestUci === m.uci
    // the played move IS the engine's best move: any difference is search noise, not a mistake
    const drop = samAsBest ? 0 : winningChanceDrop(before.score, after.score, mover)
    let forced = false
    let legalMoves: number | undefined
    let captures = false
    let recapture = false
    try {
      const c = new Chess(fen)
      const verbose = c.moves({ verbose: true })
      legalMoves = verbose.length
      forced = verbose.length === 1
      const mine = verbose.find((v) => v.from + v.to === m.uci.slice(0, 4))
      captures = !!mine?.captured
      if (captures && k > 0) {
        // did the opponent's last move capture on the square we now take on?
        const prevUci = moves[k - 1].uci
        const prev = new Chess(fenAt(k - 1))
          .moves({ verbose: true })
          .find((v) => v.from + v.to === prevUci.slice(0, 4))
        recapture = !!prev?.captured && prevUci.slice(2, 4) === m.uci.slice(2, 4)
      }
    } catch {
      /* keep the defaults */
    }
    let sacrifice = false
    const line = [m.uci, ...after.pvUci]
    if (!forced) {
      try {
        const lm = lineMaterial(fen, line, 7)
        sacrifice = !!lm && lm.swing <= -SACRIFICE_MIN_MATERIAL
      } catch {
        /* keep false */
      }
    }
    out.push({
      nodeId: m.nodeId,
      ply: k + 1,
      color: mover,
      san,
      uci: m.uci,
      bestUci: before.bestUci,
      bestSan: before.bestUci ? uciToSan(fen, before.bestUci) : null,
      bestPv: uciLineToSan(fen, before.pvUci),
      evalBefore: before.score,
      evalAfter: after.score,
      drop,
      cls: 'good',
      secondUci: before.second?.uci ?? null,
      secondScore: before.second?.score,
      forced,
      sacrifice,
      afterPv: after.pvUci,
      bestPvUci: before.pvUci,
      recapture,
      captures,
      legalMoves
    })
  }
  return reclassify(out, thresholds)
}

/**
 * The value of the move that was played (White's POV). When it was the engine's second choice, the second
 * line of the SAME search is used: comparing two lines of one search is far less noisy than comparing two
 * separate searches (before and after the move).
 */
export function playedScore(m: ReviewMove): Score {
  if (m.bestUci !== null && m.bestUci === m.uci) return m.evalBefore
  if (m.secondUci && m.secondUci === m.uci && m.secondScore) return m.secondScore
  return m.evalAfter
}

/** Re-apply thresholds (and the context rules) to stored raw evals: no engine needed. */
export function reclassify(moves: ReviewMove[], thresholds: Thresholds): ReviewMove[] {
  const out: ReviewMove[] = []
  let prevDrop = 0
  for (const m of moves) {
    const same = m.bestUci !== null && m.bestUci === m.uci
    const played = playedScore(m)
    const drop = same ? 0 : winningChanceDrop(m.evalBefore, played, m.color)
    const chancesBefore = winningChances(toPov(m.evalBefore, m.color))
    const chancesSecond = m.secondScore ? winningChances(toPov(m.secondScore, m.color)) : undefined
    const cls: MoveClass = classifyFull(
      {
        drop,
        playedIsBest: same,
        chancesBefore,
        chancesAfter: winningChances(toPov(played, m.color)),
        chancesSecond,
        forced: m.forced ?? false,
        prevDrop,
        sacrifice: m.sacrifice ?? false,
        recapture: m.recapture,
        legalMoves: m.legalMoves,
        mateBefore: mateFor(m.evalBefore, m.color),
        // the mate is kept if either reading of the played move still shows it
        mateAfter: mateFor(played, m.color) ?? mateFor(m.evalAfter, m.color)
      },
      thresholds
    )
    out.push({ ...m, drop, cls })
    prevDrop = drop
  }
  return out
}

export type ClassCounts = Record<MoveClass, number>

export interface ReviewSummary {
  w: ClassCounts
  b: ClassCounts
  accuracy: { w: number | null; b: number | null }
  /** estimated, not an official rating (see accuracy.ts for the method) */
  rating: { w: number | null; b: number | null }
  ratingBasis: { w: 'elo' | 'accuracy' | null; b: 'elo' | 'accuracy' | null }
  /** the full estimate: range and reliability */
  estimate: { w: RatingEstimate; b: RatingEstimate }
}

const zeroCounts = (): ClassCounts => ({
  brilliant: 0,
  great: 0,
  best: 0,
  excellent: 0,
  good: 0,
  inaccuracy: 0,
  mistake: 0,
  miss: 0,
  blunder: 0
})

export function summarizeReview(
  moves: ReviewMove[],
  /** the players' Elo from the PGN headers, when known */
  elos: { w?: number | null; b?: number | null } = {}
): ReviewSummary {
  const res: ReviewSummary = {
    w: zeroCounts(),
    b: zeroCounts(),
    accuracy: { w: null, b: null },
    rating: { w: null, b: null },
    ratingBasis: { w: null, b: null },
    estimate: { w: estimateRating(null, 0), b: estimateRating(null, 0) }
  }
  const played = { w: 0, b: 0 }
  for (const m of moves) {
    res[m.color][m.cls]++
    played[m.color]++
  }
  res.accuracy = gameAccuracy(
    moves.map((m) => ({
      color: m.color,
      evalBefore: m.evalBefore,
      evalAfter: playedScore(m),
      playedBest: m.bestUci !== null && m.bestUci === m.uci
    })),
    moves[moves.length - 1]?.evalAfter
  )
  for (const c of ['w', 'b'] as const) {
    const a = res.accuracy[c]
    const est = estimateRating(a, played[c], elos[c])
    res.rating[c] = est.value
    res.ratingBasis[c] = est.basis
    res.estimate[c] = est
  }
  return res
}

/** Moves that are problems (inaccuracy, mistake, miss, blunder). */
export const problemMoves = (moves: ReviewMove[]): ReviewMove[] =>
  moves.filter((m) => isProblem(m.cls))

/**
 * True when a stored review still describes the game's main line: every reviewed move matches the
 * current main line (same node, same move), and a complete review covers the whole line.
 */
export function reviewMatchesMainLine(
  review: { complete: boolean; moves: { nodeId: string; uci: string }[] },
  tree: GameTree
): boolean {
  const line = mainLine(tree)
  if (review.moves.length > line.length) return false
  if (review.complete && review.moves.length !== line.length) return false
  return review.moves.every((m, k) => line[k] === m.nodeId && tree.nodes[m.nodeId]?.uci === m.uci)
}

/** Version of the stored review data. Older reviews must be redone before any of their numbers are shown. */
export const REVIEW_FORMAT_VERSION = 3

export const isOldReview = (r: { formatVersion?: number }): boolean =>
  (r.formatVersion ?? 0) < REVIEW_FORMAT_VERSION

/** A cancelled review never replaces a complete, current one, and an empty result replaces nothing. */
export const worthKeeping = (next: ReviewData, old: ReviewData | undefined): boolean =>
  next.complete || (next.moves.length > 0 && !(old?.complete && !isOldReview(old)))

/**
 * The review every screen works from: moves classified with the CURRENT thresholds, or undefined when the
 * review is old or no longer describes the game.
 */
export function classifiedReview(
  review: ReviewData | undefined,
  tree: GameTree,
  thresholds: Thresholds
): ReviewData | undefined {
  if (!review || isOldReview(review) || !reviewMatchesMainLine(review, tree)) return undefined
  return { ...review, moves: reclassify(review.moves, thresholds) }
}

export interface PositionVerdict {
  /** the review's value of this position (White's POV) */
  score: Score
  /** the reviewed move that led here (null at the start) */
  played: ReviewMove | null
  /** the reviewed move played from here (null after the last one) */
  next: ReviewMove | null
  /** the review's best move in this position */
  bestUci: string | null
}

/**
 * What the review says about the position after `nodeId` ('root' = the start), or null when that position
 * is not on the reviewed main line. Pass a review from `classifiedReview`.
 */
export function positionVerdict(
  review: ReviewData | undefined,
  nodeId: string
): PositionVerdict | null {
  if (!review || isOldReview(review)) return null
  let index = 0
  if (nodeId !== ROOT) {
    index = review.moves.findIndex((m) => m.nodeId === nodeId) + 1
    if (index === 0) return null
  }
  const score = review.positionEvals[index]
  if (!score) return null
  const played = review.moves[index - 1] ?? null
  const next = review.moves[index] ?? null
  return {
    score,
    played,
    next,
    bestUci: next ? next.bestUci : (played?.afterPv?.[0] ?? null)
  }
}
