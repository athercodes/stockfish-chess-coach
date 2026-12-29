import { describe, it, expect, vi } from 'vitest'
import { PoliteHttp, HttpError, splitPgnGames, USER_AGENT } from '../../src/main/importers/http'
import { fetchChesscomGames } from '../../src/main/importers/chesscom'
import {
  fetchLichessGames,
  parseLichessGameId,
  fetchLichessGame
} from '../../src/main/importers/lichess'

function resp(body: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers })
}

const PGN1 =
  '[Event "Live Chess"]\n[Site "Chess.com"]\n[Date "2026.12.01"]\n[White "alice"]\n[Black "bob"]\n[Result "1-0"]\n[TimeControl "600"]\n[Link "https://www.chess.com/game/live/1"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0'

describe('PoliteHttp', () => {
  it('sends a generic User-Agent and no personal data', async () => {
    const fetchFn = vi.fn(async () => resp('{}'))
    const http = new PoliteHttp({ fetchFn: fetchFn as unknown as typeof fetch })
    await http.get('https://api.chess.com/pub/player/x/games/archives')
    const init = (fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1]
    expect((init.headers as Record<string, string>)['User-Agent']).toBe(USER_AGENT)
    expect(USER_AGENT).not.toMatch(/@/)
  })
  it('blocks other hosts and non-https', async () => {
    const http = new PoliteHttp({ fetchFn: vi.fn() as unknown as typeof fetch })
    await expect(http.get('https://example.com/x')).rejects.toThrow(/Blocked/)
    await expect(http.get('http://lichess.org/x')).rejects.toThrow(/Blocked/)
  })
  it('runs requests one at a time', async () => {
    let active = 0
    let maxActive = 0
    const fetchFn = vi.fn(async () => {
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise((r) => setTimeout(r, 5))
      active--
      return resp('ok')
    })
    const http = new PoliteHttp({ fetchFn: fetchFn as unknown as typeof fetch })
    await Promise.all([1, 2, 3].map(() => http.get('https://lichess.org/a')))
    expect(maxActive).toBe(1)
  })
  it('waits and retries on 429, then gives up with a clear message', async () => {
    const sleep = vi.fn(async () => undefined)
    let calls = 0
    const fetchFn = vi.fn(async () =>
      ++calls < 2 ? resp('', 429, { 'retry-after': '7' }) : resp('fine')
    )
    const http = new PoliteHttp({ fetchFn: fetchFn as unknown as typeof fetch, sleep })
    expect(await http.get('https://lichess.org/a')).toBe('fine')
    expect(sleep).toHaveBeenCalledWith(7000)

    const always = new PoliteHttp({
      fetchFn: (async () => resp('', 429)) as unknown as typeof fetch,
      sleep,
      maxRetries: 1
    })
    await expect(always.get('https://lichess.org/a')).rejects.toThrow(/rate-limiting/)
  })
  it('maps 404 and network failures to readable errors', async () => {
    const h404 = new PoliteHttp({ fetchFn: (async () => resp('', 404)) as unknown as typeof fetch })
    await expect(h404.get('https://lichess.org/a')).rejects.toBeInstanceOf(HttpError)
    const down = new PoliteHttp({
      fetchFn: (async () => {
        throw new TypeError('fetch failed')
      }) as unknown as typeof fetch,
      sleep: async () => undefined
    })
    await expect(down.get('https://lichess.org/a')).rejects.toThrow(/internet/)
  })
})

describe('splitPgnGames', () => {
  it('splits on blank line before [Event, CRLF safe', () => {
    const t = '[Event "a"]\r\n\r\n1. e4 *\r\n\r\n[Event "b"]\r\n\r\n1. d4 *\r\n'
    expect(splitPgnGames(t)).toHaveLength(2)
    expect(splitPgnGames('')).toEqual([])
  })
})

describe('Chess.com importer', () => {
  it('reads the newest months, skips variants and unparsable games', async () => {
    const urls: string[] = []
    const fetchFn = vi.fn(async (u: string) => {
      urls.push(u)
      if (u.endsWith('/games/archives'))
        return resp(
          JSON.stringify({
            archives: [
              'https://api.chess.com/pub/player/alice/games/2026/10',
              'https://api.chess.com/pub/player/alice/games/2026/11',
              'https://api.chess.com/pub/player/alice/games/2026/12'
            ]
          })
        )
      return resp(
        JSON.stringify({
          games: [
            {
              pgn: PGN1,
              url: 'https://www.chess.com/game/live/1',
              rules: 'chess',
              time_control: '600'
            },
            { pgn: PGN1, url: 'https://www.chess.com/game/live/2', rules: 'chess960' },
            { pgn: '[Event "x"', url: 'https://www.chess.com/game/live/3', rules: 'chess' },
            { url: 'https://www.chess.com/game/live/4', rules: 'chess' }
          ]
        })
      )
    })
    const http = new PoliteHttp({ fetchFn: fetchFn as unknown as typeof fetch })
    const res = await fetchChesscomGames(http, ' Alice ', 2)
    expect(urls[0]).toContain('/player/alice/games/archives')
    expect(urls.slice(1)).toEqual([
      'https://api.chess.com/pub/player/alice/games/2026/12',
      'https://api.chess.com/pub/player/alice/games/2026/11'
    ])
    expect(res).toHaveLength(2) // one valid game per month
    expect(res[0]).toMatchObject({
      white: 'alice',
      black: 'bob',
      result: '1-0',
      date: '2026-12-01',
      source: 'chesscom'
    })
  })
  it('rejects bad usernames before any request', async () => {
    const fetchFn = vi.fn()
    const http = new PoliteHttp({ fetchFn: fetchFn as unknown as typeof fetch })
    await expect(fetchChesscomGames(http, '../etc', 1)).rejects.toThrow(/username/)
    expect(fetchFn).not.toHaveBeenCalled()
  })
})

describe('Lichess importer', () => {
  const two =
    '[Event "Rated Blitz game"]\n[Site "https://lichess.org/AbCd1234"]\n[Date "2026.12.02"]\n[White "carol"]\n[Black "dave"]\n[Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1\n\n[Event "Rated Rapid game"]\n[Site "https://lichess.org/ZyXw9876"]\n[Date "2026.12.01"]\n[White "dave"]\n[Black "carol"]\n[Result "1/2-1/2"]\n\n1. e4 e5 1/2-1/2\n'
  it('asks only for finished games and parses the PGN stream', async () => {
    const fetchFn = vi.fn(async () => resp(two))
    const http = new PoliteHttp({ fetchFn: fetchFn as unknown as typeof fetch })
    const res = await fetchLichessGames(http, 'carol', 50)
    const url = (fetchFn.mock.calls[0] as unknown as [string])[0]
    expect(url).toContain('/api/games/user/carol?')
    expect(url).toContain('finished=true')
    expect(url).toContain('ongoing=false')
    expect(url).toContain('max=50')
    expect(res.map((r) => r.url)).toEqual([
      'https://lichess.org/AbCd1234',
      'https://lichess.org/ZyXw9876'
    ])
    expect(res[0].result).toBe('0-1')
  })
  it('extracts a game id from ids and URLs', () => {
    expect(parseLichessGameId('AbCd1234')).toBe('AbCd1234')
    expect(parseLichessGameId('https://lichess.org/AbCd1234')).toBe('AbCd1234')
    expect(parseLichessGameId('https://lichess.org/AbCd1234/black')).toBe('AbCd1234')
    expect(parseLichessGameId('https://lichess.org/AbCd1234wxyz')).toBe('AbCd1234')
    expect(() => parseLichessGameId('https://evil.example/AbCd1234')).toThrow(/Only lichess/)
    expect(() => parseLichessGameId('nope')).toThrow(/game id/)
  })
  it('fetches a single game by id', async () => {
    const http = new PoliteHttp({
      fetchFn: (async () => resp(two.split('\n\n[Event')[0])) as unknown as typeof fetch
    })
    const g = await fetchLichessGame(http, 'https://lichess.org/AbCd1234')
    expect(g.white).toBe('carol')
  })
})

describe('PoliteHttp network retries', () => {
  it('retries a dropped connection and then succeeds', async () => {
    let calls = 0
    const waits: number[] = []
    const fetchFn = vi.fn(async () => {
      if (++calls < 3) throw new TypeError('fetch failed')
      return resp('finally')
    })
    const http = new PoliteHttp({
      fetchFn: fetchFn as unknown as typeof fetch,
      sleep: async (ms) => void waits.push(ms)
    })
    expect(await http.get('https://lichess.org/a')).toBe('finally')
    expect(calls).toBe(3)
    expect(waits).toEqual([1500, 3000])
  })

  it('retries when the body is cut off mid-transfer', async () => {
    let calls = 0
    const fetchFn = vi.fn(async () => {
      if (++calls === 1) {
        const r = resp('x')
        r.text = async () => {
          throw new Error('UND_ERR_RES_CONTENT_LENGTH_MISMATCH')
        }
        return r
      }
      return resp('{"ok":true}')
    })
    const http = new PoliteHttp({
      fetchFn: fetchFn as unknown as typeof fetch,
      sleep: async () => undefined
    })
    expect(await http.get('https://lichess.org/a')).toBe('{"ok":true}')
    expect(calls).toBe(2)
  })

  it('gives up after the configured retries, and never retries a refusal', async () => {
    let calls = 0
    const down = new PoliteHttp({
      fetchFn: (async () => {
        calls++
        throw new TypeError('fetch failed')
      }) as unknown as typeof fetch,
      sleep: async () => undefined,
      networkRetries: 1
    })
    await expect(down.get('https://lichess.org/a')).rejects.toThrow(/Could not reach/)
    expect(calls).toBe(2)
    const blocked = vi.fn()
    await expect(
      new PoliteHttp({ fetchFn: blocked as unknown as typeof fetch }).get('https://example.com/x')
    ).rejects.toThrow(/Blocked/)
    expect(blocked).not.toHaveBeenCalled()
    const notFound = vi.fn(async () => resp('', 404))
    await expect(
      new PoliteHttp({ fetchFn: notFound as unknown as typeof fetch }).get('https://lichess.org/a')
    ).rejects.toThrow(/Not found/)
    expect(notFound).toHaveBeenCalledTimes(1)
  })
})
