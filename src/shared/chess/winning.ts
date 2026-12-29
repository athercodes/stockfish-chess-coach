// Winning chances and move classification (Lichess-style).
// All "White" evals are from White's point of view; UCI scores are from the side to move.

export interface Score {
  /** centipawns */
  cp?: number
  /** moves to mate; positive = side concerned delivers mate, negative = gets mated, 0 = already mated */
  mate?: number
}

export type MoveClass =
  | 'brilliant'
  | 'great'
  | 'best'
  | 'excellent'
  | 'good'
  | 'inaccuracy'
  | 'mistake'
  | 'miss'
  | 'blunder'

/** Display order, best to worst. */
export const CLASS_ORDER: MoveClass[] = [
  'brilliant',
  'great',
  'best',
  'excellent',
  'good',
  'inaccuracy',
  'mistake',
  'miss',
  'blunder'
]

/** Classes that are shown as problems (key moments, red/orange marks, "show the position before"). */
export const PROBLEM_CLASSES: ReadonlySet<MoveClass> = new Set([
  'inaccuracy',
  'mistake',
  'miss',
  'blunder'
])
export const isProblem = (c: MoveClass): boolean => PROBLEM_CLASSES.has(c)
/** Classes that are worth a mark on the board and in the key moments list. */
export const isNotable = (c: MoveClass): boolean =>
  c === 'brilliant' || c === 'great' || isProblem(c)

export const CLASS_META: Record<MoveClass, { label: string; glyph: string; color: string }> = {
  brilliant: { label: 'Brilliant', glyph: '!!', color: '#1baca6' },
  great: { label: 'Great', glyph: '!', color: '#5c8bb0' },
  best: { label: 'Best', glyph: '★', color: '#81b64c' },
  excellent: { label: 'Excellent', glyph: '+', color: '#81b64c' },
  good: { label: 'Good', glyph: '✓', color: '#95b776' },
  inaccuracy: { label: 'Inaccuracy', glyph: '?!', color: '#f7c631' },
  mistake: { label: 'Mistake', glyph: '?', color: '#e58f2a' },
  miss: { label: 'Miss', glyph: '✕', color: '#e0555a' },
  blunder: { label: 'Blunder', glyph: '??', color: '#ca3431' }
}

/**
 * Classes drawn with a flat white icon instead of text: a 24x24 path (Material Design "thumb up",
 * Apache-2.0), used by the badges and board circles.
 */
export const CLASS_ICON_PATH: Partial<Record<MoveClass, string>> = {
  excellent:
    'M1 21h4V9H1v12zm22-11c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.59 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-2z'
}

/**
 * Loss boundaries for the "no problem" classes. Same scale as `Thresholds`: a difference of winning
 * chances on [-1, 1] (so 0.04 is 2 points of expected score).
 */
export const BEST_MAX_DROP = 0.01
export const EXCELLENT_MAX_DROP = 0.04
/** A "great" move beats the next-best move by at least this much (winning-chance difference). */
export const GREAT_MIN_GAP = 0.25
/** ...and is not played in a position that is already decided either way. */
export const GREAT_MAX_ABS_BEFORE = 0.8
/**
 * A big loss is a blunder only if it is a U-turn: the mover is no longer clearly winning afterwards and
 * was not already clearly lost before. Anything bigger than twice the blunder limit is a blunder anyway.
 */
export const BLUNDER_MAX_AFTER = 0.5
export const BLUNDER_MIN_BEFORE = -0.6
/** A brilliant move is not played from a position that is already this winning for the mover... */
export const BRILLIANT_MAX_BEFORE = 0.7
/** ...and leaves the mover no worse than this. */
export const BRILLIANT_MIN_AFTER = -0.1
/** Material (pawn = 1) that must be given up, net, along the engine's line for a sacrifice. */
export const SACRIFICE_MIN_MATERIAL = 3

export interface Thresholds {
  inaccuracy: number
  mistake: number
  blunder: number
}

/**
 * Limits on the loss of winning chances (a difference of `winningChances`, so on a -1..1 scale: 0.1 is 5
 * points of expected score). They are twice Chess.com's published expected-points limits for inaccuracy
 * (0.05), mistake (0.10) and blunder (0.20). Version 0.2.0 used a blunder limit of 0.3 (Lichess's).
 */
export const DEFAULT_THRESHOLDS: Thresholds = { inaccuracy: 0.1, mistake: 0.2, blunder: 0.4 }
/** The thresholds shipped before 0.2.2: a stored copy of exactly these is replaced by the new defaults. */
export const OLD_DEFAULT_THRESHOLDS: Thresholds = { inaccuracy: 0.1, mistake: 0.2, blunder: 0.3 }

const K = 0.00368208

/** Winning chances in [-1, 1] for the side the score is expressed for. Mate counts as +/-1. */
export function winningChances(score: Score): number {
  if (score.mate !== undefined && score.mate !== null) {
    // mate > 0: we mate them; mate < 0 or 0: we are mated (UCI "mate 0" = side to move is checkmated)
    return score.mate > 0 ? 1 : -1
  }
  const cp = score.cp ?? 0
  return 2 / (1 + Math.exp(-K * cp)) - 1
}

/** Convert a score from White's point of view to the point of view of `color`. */
export function toPov(whiteScore: Score, color: 'w' | 'b'): Score {
  if (color === 'w') return whiteScore
  return {
    cp: whiteScore.cp !== undefined ? -whiteScore.cp : undefined,
    mate: whiteScore.mate !== undefined ? -whiteScore.mate : undefined
  }
}

/** Convert a UCI score (side to move's POV) to White's POV. */
export function uciToWhite(score: Score, sideToMove: 'w' | 'b'): Score {
  return toPov(score, sideToMove) // the flip is symmetric
}

/**
 * Drop in winning chances for the side that moved, given evals before and after the move
 * (both from White's point of view). Never negative.
 */
export function winningChanceDrop(before: Score, after: Score, mover: 'w' | 'b'): number {
  const b = winningChances(toPov(before, mover))
  const a = winningChances(toPov(after, mover))
  return Math.max(0, b - a)
}

/** Context-free class of a loss: never brilliant, great or miss (those need more than the drop). */
export function classifyDrop(drop: number, t: Thresholds = DEFAULT_THRESHOLDS): MoveClass {
  // small epsilon so that exact boundary values compare as intended despite float noise
  const e = 1e-9
  if (drop + e >= t.blunder) return 'blunder'
  if (drop + e >= t.mistake) return 'mistake'
  if (drop + e >= t.inaccuracy) return 'inaccuracy'
  if (drop <= BEST_MAX_DROP + e) return 'best'
  if (drop <= EXCELLENT_MAX_DROP + e) return 'excellent'
  return 'good'
}

export interface ClassifyInput {
  /** loss in winning chances for the mover (0 when the played move is the engine's best) */
  drop: number
  playedIsBest: boolean
  /** winning chances of the mover before the move (value of the best move) */
  chancesBefore: number
  /** winning chances of the mover after the move */
  chancesAfter: number
  /** winning chances of the mover for the engine's second-best move, when known */
  chancesSecond?: number
  /** the position had a single legal move */
  forced: boolean
  /** the loss of the opponent's previous move (0 when unknown or none) */
  prevDrop: number
  /** the move gives up real material along the engine's line */
  sacrifice: boolean
  /** the move takes back on the square where the opponent has just captured */
  recapture?: boolean
  /** number of legal moves in the position (a move with one or two choices is never "great") */
  legalMoves?: number
  /** the best move forces mate in this many moves for the mover (absent: no forced mate) */
  mateBefore?: number
  /** the mover's forced mate after the move played (0 = mate delivered; absent: no forced mate) */
  mateAfter?: number
}

/** A forced mate this short that is let go is a "miss". */
export const MISSED_MATE_MAX = 3

/** How many moves until `color` mates, 0 when they have already, undefined when there is no forced mate. */
export function mateFor(whiteScore: Score, color: 'w' | 'b'): number | undefined {
  const s = toPov(whiteScore, color)
  // a delivered mate is stored as a decisive score, not as a mate distance
  if ((s.cp ?? 0) >= 100000) return 0
  return s.mate !== undefined && s.mate !== null && s.mate > 0 ? s.mate : undefined
}

/** A short forced mate was on the board and the move played gave it up. Mating by a longer route is not. */
export const letsMateGo = (
  i: Pick<ClassifyInput, 'playedIsBest' | 'mateBefore' | 'mateAfter'>
): boolean =>
  !i.playedIsBest &&
  i.mateBefore !== undefined &&
  i.mateBefore >= 1 &&
  i.mateBefore <= MISSED_MATE_MAX &&
  i.mateAfter === undefined

/**
 * The one classifier used by the review, the move badge and the live engine-line circles.
 * Order: blunder > miss > mistake > inaccuracy > brilliant > great > best > excellent > good.
 * On top of that, letting a short forced mate go is at least a "miss".
 */
export function classifyFull(i: ClassifyInput, t: Thresholds = DEFAULT_THRESHOLDS): MoveClass {
  const cls = classifyByLoss(i, t)
  return letsMateGo(i) && cls !== 'blunder' && cls !== 'mistake' ? 'miss' : cls
}

function classifyByLoss(i: ClassifyInput, t: Thresholds = DEFAULT_THRESHOLDS): MoveClass {
  const e = 1e-9
  let sev = classifyDrop(i.drop, t)
  if (sev === 'blunder') {
    const uTurn = i.chancesAfter < BLUNDER_MAX_AFTER && i.chancesBefore > BLUNDER_MIN_BEFORE
    const huge = i.drop + e >= 2 * t.blunder
    // a big loss that leaves the mover still clearly winning (or that happens in a lost game) is a mistake
    if (!uTurn && !huge) sev = 'mistake'
  }
  if (sev === 'blunder') return 'blunder'
  if (i.forced) return i.drop + e >= t.inaccuracy ? sev : 'best'
  if (
    (sev === 'mistake' || sev === 'inaccuracy') &&
    i.drop + e >= t.mistake &&
    i.prevDrop + e >= t.blunder &&
    i.chancesBefore >= 0.15
  )
    return 'miss'
  if (sev === 'mistake' || sev === 'inaccuracy') return sev
  // from here on the move lost (almost) nothing
  if (
    i.sacrifice &&
    i.drop <= EXCELLENT_MAX_DROP + e &&
    i.chancesBefore <= BRILLIANT_MAX_BEFORE &&
    i.chancesAfter >= BRILLIANT_MIN_AFTER
  )
    return 'brilliant'
  if (
    (i.playedIsBest || i.drop <= BEST_MAX_DROP + e) &&
    i.chancesSecond !== undefined &&
    !i.recapture &&
    (i.legalMoves === undefined || i.legalMoves > 2) &&
    Math.abs(i.chancesBefore) <= GREAT_MAX_ABS_BEFORE &&
    i.chancesBefore - i.chancesSecond + e >= GREAT_MIN_GAP
  )
    return 'great'
  if (i.playedIsBest) return 'best'
  return sev
}

export function classifyMove(
  before: Score,
  after: Score,
  mover: 'w' | 'b',
  t: Thresholds = DEFAULT_THRESHOLDS
): { drop: number; cls: MoveClass } {
  const drop = winningChanceDrop(before, after, mover)
  return { drop, cls: classifyDrop(drop, t) }
}

/** Human-readable eval: "+0.35", "-1.20", "#3", "#-2". `score` is from White's POV. */
export function formatScore(score: Score): string {
  if (score.mate !== undefined && score.mate !== null) {
    return score.mate === 0 ? '#0' : `#${score.mate}`
  }
  const cp = score.cp ?? 0
  if (cp >= 100000) return '1-0'
  if (cp <= -100000) return '0-1'
  const pawns = cp / 100
  return (pawns >= 0 ? '+' : '') + pawns.toFixed(2)
}

/** Short eval for sentences: "+0.35", "#3", "-1.20". */
export const describeScoreShort = (s: Score): string => formatScore(s)

/** Evaluation in words for the coach: "+0.35 (White slightly better; positive = good for White)", "#3 (White mates in 3)". */
export function describeScore(s: Score): string {
  const t = formatScore(s)
  if (s.mate !== undefined && s.mate !== null) {
    if (s.mate === 0) return t
    return `${t} (${s.mate > 0 ? 'White' : 'Black'} mates in ${Math.abs(s.mate)})`
  }
  const cp = s.cp ?? 0
  if (cp >= 100000) return '1-0 (White has won)'
  if (cp <= -100000) return '0-1 (Black has won)'
  const a = Math.abs(cp)
  const who = cp > 0 ? 'White' : 'Black'
  const how =
    a < 25
      ? 'about equal'
      : a < 100
        ? `${who} slightly better`
        : a < 250
          ? `${who} clearly better`
          : `${who} winning`
  return `${t} (${how}; positive = good for White)`
}
