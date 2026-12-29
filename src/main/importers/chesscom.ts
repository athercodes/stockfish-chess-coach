import { PoliteHttp, HttpError } from './http'
import { parsePgn } from '../../shared/chess/pgn'
import type { ImportCandidate } from '../../shared/types'

const USER_RE = /^[A-Za-z0-9_-]{2,40}$/

interface ArchivesResponse {
  archives?: string[]
}
interface MonthResponse {
  games?: { pgn?: string; url?: string; rules?: string; time_control?: string }[]
}

export function cleanUsername(u: string): string {
  const name = u.trim()
  if (!USER_RE.test(name)) throw new HttpError('That does not look like a valid username.', 400)
  return name.toLowerCase()
}

/**
 * Fetch finished games of a Chess.com user from the most recent `months` monthly archives
 * (public Published-Data API, no account needed). Archives only contain completed games.
 */
export async function fetchChesscomGames(
  http: PoliteHttp,
  username: string,
  months: number,
  maxGames = 300
): Promise<ImportCandidate[]> {
  const user = cleanUsername(username)
  const n = Math.max(1, Math.min(12, Math.floor(months) || 1))
  const archives = await http.getJson<ArchivesResponse>(
    `https://api.chess.com/pub/player/${encodeURIComponent(user)}/games/archives`
  )
  const urls = (archives.archives ?? []).slice(-n).reverse() // newest month first
  const out: ImportCandidate[] = []
  for (const url of urls) {
    if (!/^https:\/\/api\.chess\.com\/pub\/player\/[^/]+\/games\/\d{4}\/\d{2}$/.test(url)) continue
    const month = await http.getJson<MonthResponse>(url)
    const games = [...(month.games ?? [])].reverse() // newest game first
    for (const g of games) {
      if (!g.pgn || (g.rules && g.rules !== 'chess')) continue
      let parsed
      try {
        parsed = parsePgn(g.pgn)[0]
      } catch {
        continue
      }
      if (!parsed || parsed.moves.length === 0) continue
      const h = parsed.headers
      out.push({
        key: g.url ?? h['Link'] ?? `${url}#${out.length}`,
        pgn: g.pgn,
        white: h['White'] ?? '?',
        black: h['Black'] ?? '?',
        result: parsed.result,
        date: (h['Date'] ?? '').replace(/\./g, '-'),
        timeControl: g.time_control ?? h['TimeControl'],
        url: g.url ?? h['Link'],
        source: 'chesscom'
      })
      if (out.length >= maxGames) return out
    }
  }
  return out
}
