// Per-move and per-game accuracy (Lichess's open formulas) and an estimated game rating.
import { winningChances, toPov, type Score } from './winning'

/** Evaluations are capped at this many centipawns for accuracy (Lichess's cap); a mate counts as the cap. */
export const ACCURACY_CP_CAP = 1000

/**
 * Win percentage 0..100 as used for ACCURACY only (move classes use `winningChances` uncapped):
 * centipawns are clamped to +-1000 and a mate counts as +-1000.
 */
export function winPercent(score: Score): number {
  const cp =
    score.mate !== undefined && score.mate !== null
      ? score.mate > 0
        ? ACCURACY_CP_CAP
        : -ACCURACY_CP_CAP
      : Math.max(-ACCURACY_CP_CAP, Math.min(ACCURACY_CP_CAP, score.cp ?? 0))
  return 50 + 50 * winningChances({ cp })
}

/** Accuracy 0..100 of one move from the mover's win percentage before and after it. */
export function moveAccuracy(winBefore: number, winAfter: number, playedBest = false): number {
  if (playedBest || winAfter >= winBefore) return 100
  const raw = 103.1668 * Math.exp(-0.04354 * (winBefore - winAfter)) - 3.1669 + 1 // +1 uncertainty bonus
  return Math.max(0, Math.min(100, raw))
}

export interface AccuracyMove {
  color: 'w' | 'b'
  evalBefore: Score
  evalAfter: Score
  playedBest: boolean
}

/** Population standard deviation. */
function stdev(xs: number[]): number {
  if (xs.length === 0) return 0
  const m = xs.reduce((a, b) => a + b, 0) / xs.length
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length)
}

/**
 * Lichess's volatility windows over the win percentages of all positions (moves + 1 of them): the first
 * window repeated (size - 2) times, then every sliding window. There is exactly one window per move.
 */
export function volatilityWindows(wins: number[]): number[][] {
  const moves = wins.length - 1
  const size = Math.max(2, Math.min(8, Math.floor(moves / 10)))
  const out: number[][] = []
  for (let i = 0; i < Math.min(size, wins.length) - 2; i++) out.push(wins.slice(0, size))
  for (let i = 0; i + size <= wins.length; i++) out.push(wins.slice(i, i + size))
  return out
}

/**
 * Lowest value one move can contribute to the harmonic mean. Lichess uses 1; we use 10, because with 1 a
 * single move scoring 0 still takes about 20 points off a long game, which says little about how well the
 * rest of it was played.
 */
export const HARMONIC_FLOOR = 10

/**
 * Game accuracy per side: the mean of the volatility-weighted mean and the harmonic mean of the
 * per-move accuracies (Lichess's AccuracyPercent, apart from the harmonic floor). `null` when a side made
 * no move. `finalEval` is the evaluation of the last position (when a move's `evalAfter` was read from
 * somewhere else, e.g. the second engine line).
 */
export function gameAccuracy(
  moves: AccuracyMove[],
  finalEval?: Score
): { w: number | null; b: number | null } {
  if (moves.length === 0) return { w: null, b: null }
  // White's win% before every move, then after the last one
  const wins = moves.map((m) => winPercent(m.evalBefore))
  wins.push(winPercent(finalEval ?? moves[moves.length - 1].evalAfter))
  const weights = volatilityWindows(wins).map((w) => Math.max(0.5, Math.min(12, stdev(w))))
  const out: { w: number | null; b: number | null } = { w: null, b: null }
  for (const c of ['w', 'b'] as const) {
    const accs: number[] = []
    const ws: number[] = []
    moves.forEach((m, i) => {
      if (m.color !== c) return
      const b = winPercent(toPov(m.evalBefore, c))
      const a = winPercent(toPov(m.evalAfter, c))
      accs.push(moveAccuracy(b, a, m.playedBest))
      ws.push(weights[i])
    })
    if (accs.length === 0) continue
    const wsum = ws.reduce((x, y) => x + y, 0)
    const weighted = accs.reduce((x, y, i) => x + y * ws[i], 0) / wsum
    const harmonic = accs.length / accs.reduce((x, y) => x + 1 / Math.max(y, HARMONIC_FLOOR), 0)
    out[c] = Math.round(((weighted + harmonic) / 2) * 10) / 10
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Estimated game rating
//
// There is no public formula for Chess.com's "Game Rating", and accuracy alone says little about rating.
// So the estimate is ANCHORED to the player's Elo from the PGN headers and moved by how far the accuracy
// was above or below what is typical at that Elo (at most +-200, less for short games). Without an Elo it
// is a much rougher guess from accuracy alone. Always shown as an approximate figure with a range.
//
// "Typical accuracy at an Elo" is a straight line: TYPICAL_ACCURACY_AT_900 (baseline of one user's
// 700 to 1000 rating band, docs/METHODS.md) plus ACCURACY_PER_100_ELO per 100 points (ASSUMED).
// ---------------------------------------------------------------------------------------------
/** B: typical accuracy of a 900-rated player, measured with the 0.3.0 formula (docs/METHODS.md section 5). */
export const TYPICAL_ACCURACY_AT_900 = 75
/** ASSUMED slope (accuracy points per 100 rating points): our games cannot measure it. */
export const ACCURACY_PER_100_ELO = 1.8
/** rating points per accuracy point above or below typical, before capping (with Elo) */
export const ADJUSTMENT_GAIN = 8
export const MAX_ADJUSTMENT = 200
/** the adjustment is scaled by moves / (moves + this) */
export const SHRINK_MOVES = 15
/** rating points per accuracy point without any Elo */
export const NO_ELO_GAIN = 15
export const NO_ELO_MIN = 400
export const NO_ELO_MAX = 1800
export const NO_ELO_RANGE = 400
export const MIN_MOVES = 10
/** games shorter than this many moves a side are marked unreliable */
export const RELIABLE_MOVES = 15
/** from this many moves a side the range is at its narrowest */
export const FULL_CONFIDENCE_MOVES = 30

const round50 = (n: number): number => Math.round(n / 50) * 50

/** Typical accuracy (percent) of a player with this Elo. */
export function typicalAccuracy(elo: number): number {
  const a = TYPICAL_ACCURACY_AT_900 + (ACCURACY_PER_100_ELO * (elo - 900)) / 100
  return Math.max(25, Math.min(97, a))
}

export interface RatingEstimate {
  value: number | null
  low: number | null
  high: number | null
  /** what the estimate rests on, or null when there is no estimate */
  basis: 'elo' | 'accuracy' | null
  /** false for short games */
  reliable: boolean
}

const NO_ESTIMATE: RatingEstimate = {
  value: null,
  low: null,
  high: null,
  basis: null,
  reliable: false
}

function withRange(
  value: number,
  range: number,
  basis: 'elo' | 'accuracy',
  moves: number
): RatingEstimate {
  return {
    value,
    low: Math.max(100, value - range),
    high: value + range,
    basis,
    reliable: moves >= RELIABLE_MOVES
  }
}

/**
 * Estimate one player's rating for a game. `moves` is how many moves that player made; `elo` their Elo
 * from the game's headers when known.
 */
export function estimateRating(
  accuracy: number | null,
  moves: number,
  elo?: number | null
): RatingEstimate {
  if (accuracy === null || moves < MIN_MOVES) return NO_ESTIMATE
  if (elo && elo >= 100 && elo <= 3500) {
    const raw = ADJUSTMENT_GAIN * (accuracy - typicalAccuracy(elo))
    const capped = Math.max(-MAX_ADJUSTMENT, Math.min(MAX_ADJUSTMENT, raw))
    const value = round50(elo + (capped * moves) / (moves + SHRINK_MOVES))
    const range = moves >= FULL_CONFIDENCE_MOVES ? 200 : moves >= RELIABLE_MOVES ? 300 : 400
    return withRange(value, range, 'elo', moves)
  }
  const raw = 900 + NO_ELO_GAIN * (accuracy - TYPICAL_ACCURACY_AT_900)
  const value = round50(Math.max(NO_ELO_MIN, Math.min(NO_ELO_MAX, raw)))
  return withRange(value, NO_ELO_RANGE, 'accuracy', moves)
}

/** "about 950 (750 to 1150)", or null when there is no estimate. */
export function formatRating(e: RatingEstimate): string | null {
  return e.value === null ? null : `about ${e.value} (${e.low} to ${e.high})`
}
