import { PoliteHttp, HttpError, splitPgnGames } from './http'
import { parsePgn } from '../../shared/chess/pgn'
import type { ImportCandidate } from '../../shared/types'

const USER_RE = /^[A-Za-z0-9_-]{2,30}$/
const PGN = 'application/x-chess-pgn'

function toCandidate(pgn: string): ImportCandidate | null {
  let parsed
  try {
    parsed = parsePgn(pgn)[0]
  } catch {
    return null
  }
  if (!parsed || parsed.moves.length === 0) return null
  const h = parsed.headers
  const site = h['Site'] ?? ''
  return {
    key: site || `${h['Date']}-${h['White']}-${h['Black']}`,
    pgn,
    white: h['White'] ?? '?',
    black: h['Black'] ?? '?',
    result: parsed.result,
    date: (h['UTCDate'] ?? h['Date'] ?? '').replace(/\./g, '-'),
    timeControl: h['TimeControl'],
    url: site.startsWith('https://lichess.org/') ? site : undefined,
    source: 'lichess'
  }
}

/**
 * Fetch the most recent finished games of a Lichess user (public API, no token).
 * `ongoing=false` and `finished=true` are sent explicitly: live games are never requested.
 */
export async function fetchLichessGames(
  http: PoliteHttp,
  username: string,
  max: number
): Promise<ImportCandidate[]> {
  const name = username.trim()
  if (!USER_RE.test(name)) throw new HttpError('That does not look like a valid username.', 400)
  const n = Math.max(1, Math.min(200, Math.floor(max) || 20))
  const url =
    `https://lichess.org/api/games/user/${encodeURIComponent(name)}` +
    `?max=${n}&finished=true&ongoing=false&opening=true&clocks=false&evals=false`
  const text = await http.get(url, PGN)
  return splitPgnGames(text)
    .map(toCandidate)
    .filter((c): c is ImportCandidate => c !== null)
}

/** Accepts a game id or a lichess.org URL (with optional /white|/black suffix or 12-char id). */
export function parseLichessGameId(input: string): string {
  const s = input.trim()
  let seg = s
  try {
    const u = new URL(s)
    if (u.hostname !== 'lichess.org' && u.hostname !== 'www.lichess.org') {
      throw new HttpError('Only lichess.org links are supported.', 400)
    }
    seg = u.pathname.split('/').filter(Boolean)[0] ?? ''
  } catch (e) {
    if (e instanceof HttpError) throw e
  }
  const id = seg.slice(0, 8)
  if (!/^[A-Za-z0-9]{8}$/.test(id) || (seg.length !== 8 && seg.length !== 12)) {
    throw new HttpError('Could not read a Lichess game id from that text.', 400)
  }
  return id
}

export async function fetchLichessGame(
  http: PoliteHttp,
  idOrUrl: string
): Promise<ImportCandidate> {
  const id = parseLichessGameId(idOrUrl)
  const text = await http.get(
    `https://lichess.org/game/export/${id}?clocks=false&evals=false&opening=true`,
    PGN
  )
  const c = toCandidate(text.trim())
  if (!c) throw new HttpError('That game could not be read (it may be unfinished or empty).', 422)
  return c
}
