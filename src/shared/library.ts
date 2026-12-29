// Small pure rules about the library and what is shown: game dates, whose game it is, the profile
// rating, PGN comments, the eval bar label and which settings the user changed.
import { parseElo } from './chess/elo'
import type { Score } from './chess/winning'
import type { DeepPartial, GameSummary, Settings } from './types'

// ---------- dates ----------
/**
 * When a game was played, as "YYYY-MM-DD" or "YYYY-MM-DD HH:MM:SS" (UTC as written in the file), so that
 * text order is time order. Unknown month or day are 00. Null without a year. No time-zone arithmetic.
 */
export function playedAtOf(h: Record<string, string>): string | null {
  for (const key of ['UTCDate', 'Date']) {
    const m = /^\s*(\d{4})(?:[.\-/](\d{1,2}|\?\?))?(?:[.\-/](\d{1,2}|\?\?))?/.exec(h[key] ?? '')
    if (!m) continue
    const part = (v: string | undefined, max: number): string => {
      const n = Number(v)
      return Number.isInteger(n) && n >= 1 && n <= max ? String(n).padStart(2, '0') : '00'
    }
    const month = part(m[2], 12)
    const day = month === '00' ? '00' : part(m[3], 31)
    const date = `${m[1]}-${month}-${day}`
    if (day === '00') return date
    for (const t of ['UTCTime', 'StartTime', 'EndTime']) {
      const tm = /^\s*(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(h[t] ?? '')
      if (tm) return `${date} ${tm[1].padStart(2, '0')}:${tm[2]}:${tm[3] ?? '00'}`
    }
    return date
  }
  return null
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "24 Dec 2026", "Dec 2026" or "2026"; "" when there is no usable date. Takes a playedAt or a PGN date. */
export function readableDate(value: string | null | undefined): string {
  const at = value ? playedAtOf({ Date: value }) : null
  if (!at) return ''
  const [y, m, d] = at.slice(0, 10).split('-').map(Number)
  if (!m) return String(y)
  return d ? `${d} ${MONTHS[m - 1]} ${y}` : `${MONTHS[m - 1]} ${y}`
}

/** Newest game first; games without a date after the dated ones, by import time. */
export function comparePlayed(a: GameSummary, b: GameSummary): number {
  const x = a.playedAt ?? ''
  const y = b.playedAt ?? ''
  if (x !== y) return x < y ? 1 : -1
  return b.createdAt.localeCompare(a.createdAt)
}

// ---------- whose game ----------
type Names = Settings['import']

/** The colour of the configured user in a game, or null when neither name is theirs. */
export function userColor(white: string, black: string, names: Names): 'white' | 'black' | null {
  const mine = [names.chesscomUser, names.lichessUser]
    .map((n) => n.trim().toLowerCase())
    .filter(Boolean)
  if (mine.includes(white.trim().toLowerCase())) return 'white'
  if (mine.includes(black.trim().toLowerCase())) return 'black'
  return null
}

// ---------- profile rating ----------
export const RATING_GAMES = 20
export const UNKNOWN_RATING = 1200
/** how many of the newest dated games are looked at to find the player's usual speed */
export const SPEED_WINDOW = 100
export const SPEED_MIN_GAMES = 10

export type Speed = 'bullet' | 'blitz' | 'rapid' | 'daily' | 'unknown'

/** The speed of a TimeControl header, by base + 40 x increment seconds. */
export function speedOf(timeControl: string | undefined): Speed {
  const t = (timeControl ?? '').trim()
  if (/^1\/\d{5,}$/.test(t)) return 'daily'
  const m = /^(\d+)(?:\+(\d+(?:\.\d+)?))?$/.exec(t)
  if (!m || Number(m[1]) + Number(m[2] ?? 0) === 0) return 'unknown'
  const seconds = Number(m[1]) + 40 * Number(m[2] ?? 0)
  return seconds < 180 ? 'bullet' : seconds < 600 ? 'blitz' : 'rapid'
}

/** A player's name as shown: the side when the file names nobody. */
export const playerName = (name: string | undefined, side: 'White' | 'Black'): string => {
  const n = (name ?? '').trim()
  return !n || /^\?+$/.test(n) ? side : n
}

export interface ProfileRating {
  rating: number
  source: 'manual' | 'games' | 'unknown'
  /** how many games the figure comes from */
  games: number
  /** set when the games are all of one speed */
  speed?: Speed
}

/**
 * The rating the AI is told: the user's own number, or the median of their recent games. Ratings of
 * different speeds are not mixed when one speed has enough games: the slowest of rapid, blitz and
 * bullet with at least 10 games among the last 100 dated ones counts.
 */
export function profileRating(
  profile: Pick<Settings['profile'], 'rating' | 'ratingMode'>,
  names: Names,
  games: GameSummary[]
): ProfileRating {
  if (profile.ratingMode === 'manual') return { rating: profile.rating, source: 'manual', games: 0 }
  const mine: { elo: number; speed: Speed; dated: boolean }[] = []
  for (const g of [...games].sort(comparePlayed)) {
    const c = userColor(g.white, g.black, names)
    const elo = c === 'white' ? g.whiteElo : c === 'black' ? g.blackElo : null
    if (elo) mine.push({ elo, speed: g.speed, dated: !!g.playedAt })
  }
  const recent = mine.filter((g) => g.dated).slice(0, SPEED_WINDOW)
  const speed = (['rapid', 'blitz', 'bullet'] as const).find(
    (s) => recent.filter((g) => g.speed === s).length >= SPEED_MIN_GAMES
  )
  const elos = (speed ? recent.filter((g) => g.speed === speed) : mine)
    .slice(0, RATING_GAMES)
    .map((g) => g.elo)
  if (!elos.length) return { rating: UNKNOWN_RATING, source: 'unknown', games: 0 }
  elos.sort((a, b) => a - b)
  const mid = Math.floor(elos.length / 2)
  const median = elos.length % 2 ? elos[mid] : (elos[mid - 1] + elos[mid]) / 2
  return {
    rating: Math.round(median),
    source: 'games',
    games: elos.length,
    ...(speed ? { speed } : {})
  }
}

/** WhiteElo / BlackElo of a game's headers for its summary. */
export const eloOf = (h: string | undefined): number | null => parseElo(h)

// ---------- comments ----------
/** A PGN comment as shown: "[%clk ...]" and other commands are hidden ("" = nothing left to show). */
export function visibleComment(comment: string | undefined): string {
  return (comment ?? '')
    .replace(/\[%[^\]]*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

// ---------- eval bar ----------
/** Short enough for the narrow bar: "+0.4", "-12", "#3". */
export function evalBarLabel(s: Score): string {
  if (s.mate !== undefined && s.mate !== null) return `#${s.mate}`
  const cp = s.cp ?? 0
  if (cp >= 100000) return '1-0'
  if (cp <= -100000) return '0-1'
  const p = cp / 100
  return `${p >= 0 ? '+' : '-'}${Math.abs(p) < 9.95 ? Math.abs(p).toFixed(1) : Math.round(Math.abs(p))}`
}

/**
 * The label always sits at White's end of the bar: it is on the white part as long as that part is tall
 * enough to hold it, whoever is better.
 */
export function evalLabelBackdrop(whitePct: number): 'on-white' | 'on-black' {
  return whitePct >= 4 ? 'on-white' : 'on-black'
}

// ---------- settings ----------
/** Only what differs from `base`, so saving a dialog cannot undo something stored meanwhile. */
export function changedSettings(base: Settings, next: Settings): DeepPartial<Settings> {
  const walk = (
    a: Record<string, unknown>,
    b: Record<string, unknown>
  ): Record<string, unknown> => {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(b)) {
      const old = a[k]
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const inner = walk((old ?? {}) as Record<string, unknown>, v as Record<string, unknown>)
        if (Object.keys(inner).length) out[k] = inner
      } else if (v !== old) out[k] = v
    }
    return out
  }
  return walk(
    base as unknown as Record<string, unknown>,
    next as unknown as Record<string, unknown>
  ) as DeepPartial<Settings>
}
