import { describe, it, expect } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  changedSettings,
  comparePlayed,
  evalBarLabel,
  evalLabelBackdrop,
  playedAtOf,
  profileRating,
  readableDate,
  userColor,
  visibleComment
} from '../../src/shared/library'
import { DEFAULT_SETTINGS, mergeSettings, type GameSummary } from '../../src/shared/types'
import { autoDescribeAllowed } from '../../src/shared/ai-providers'
import { parseGames, toPgn } from '../../src/shared/chess/game'
import { GameStore, emptyGame } from '../../src/main/storage/games'
import { SettingsStore } from '../../src/main/storage/settings'

const names = { chesscomUser: 'Robin', lichessUser: 'robin_li' }
const summary = (p: Partial<GameSummary>): GameSummary => ({
  id: 'x',
  white: 'Robin',
  black: 'Sam',
  date: '',
  playedAt: null,
  whiteElo: null,
  blackElo: null,
  speed: 'unknown',
  event: '',
  result: '*',
  plyCount: 2,
  hasReview: false,
  source: 'paste',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...p
})

describe('date of play', () => {
  it('reads date and time headers and tolerates unknown parts', () => {
    expect(playedAtOf({ UTCDate: '2026.12.24', UTCTime: '9:05:07' })).toBe('2026-12-24 09:05:07')
    expect(playedAtOf({ Date: '2026.12.24', EndTime: '17:01:05 PST' })).toBe('2026-12-24 17:01:05')
    expect(playedAtOf({ Date: '2026.12.??' })).toBe('2026-12-00')
    expect(playedAtOf({ Date: '2026.??.??', UTCTime: '10:00:00' })).toBe('2026-00-00')
    expect(playedAtOf({ Date: '????.??.??' })).toBeNull()
    expect(playedAtOf({})).toBeNull()
    expect(playedAtOf({ UTCDate: '????.??.??', Date: '2025.01.02' })).toBe('2025-01-02')
  })
  it('is shown in words', () => {
    expect(readableDate('2026-12-24 09:05:07')).toBe('24 Dec 2026')
    expect(readableDate('2026.12.??')).toBe('Dec 2026')
    expect(readableDate('2026-00-00')).toBe('2026')
    expect(readableDate('????.??.??')).toBe('')
    expect(readableDate(undefined)).toBe('')
  })
  it('sorts newest first, undated last by import time', () => {
    const list = [
      summary({ id: 'undated-old' }),
      summary({ id: '23', playedAt: '2026-12-23 23:00:00', createdAt: '2026-12-30T00:00:00Z' }),
      summary({ id: 'undated-new', createdAt: '2026-05-01T00:00:00Z' }),
      summary({ id: '24', playedAt: '2026-12-24' })
    ]
    expect(list.sort(comparePlayed).map((g) => g.id)).toEqual([
      '24',
      '23',
      'undated-new',
      'undated-old'
    ])
  })
  it('is stored in the index, which is rebuilt once for an old one; order follows the play date', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cc-lib-'))
    const store = new GameStore(root)
    for (const [id, date] of [
      ['game-newer1', '2026.12.24'],
      ['game-older1', '2026.12.23']
    ]) {
      await store.save({ ...emptyGame(), id, headers: { Date: date, WhiteElo: '950' } })
    }
    expect((await store.list()).map((g) => g.id)).toEqual(['game-newer1', 'game-older1'])
    const index = join(root, 'games', 'index.json')
    const old = JSON.parse(readFileSync(index, 'utf8')).map((s: Record<string, unknown>) => {
      delete s['playedAt']
      delete s['whiteElo']
      return s
    })
    writeFileSync(index, JSON.stringify(old))
    const list = await new GameStore(root).list()
    expect(list[0].playedAt).toBe('2026-12-24')
    expect(list[0].whiteElo).toBe(950)
    expect(JSON.parse(readFileSync(index, 'utf8'))[0]).toHaveProperty('playedAt')
  })
})

describe('profile rating', () => {
  const auto = { rating: 1200, ratingMode: 'auto' as const }
  const game = (day: number, elo: number | null, extra: Partial<GameSummary> = {}): GameSummary =>
    summary({ playedAt: `2026-11-${String(day).padStart(2, '0')}`, whiteElo: elo, ...extra })

  it('is the median of the user in the 20 newest games with their name', () => {
    const games = [
      ...Array.from({ length: 20 }, (_, i) => game(i + 5, 900 + i * 4)),
      game(1, 2000), // older than the newest 20
      game(28, 3000, { white: 'Someone', black: 'Else' }),
      game(27, null)
    ]
    expect(profileRating(auto, names, games)).toEqual({ rating: 938, source: 'games', games: 20 })
    const black = game(2, 100, { white: 'Sam', black: ' ROBIN_LI ', blackElo: 1000 })
    expect(profileRating(auto, names, [black]).rating).toBe(1000)
  })
  it('is 1200 and unknown without a usable game, and a typed number wins', () => {
    const none = { chesscomUser: '', lichessUser: '' }
    expect(profileRating(auto, none, [game(1, 900, { white: '' })])).toEqual({
      rating: 1200,
      source: 'unknown',
      games: 0
    })
    expect(
      profileRating({ rating: 1500, ratingMode: 'manual' }, names, [game(1, 900)]).rating
    ).toBe(1500)
  })
  it('a stored 1200 without a mode becomes automatic, another number stays the own one', async () => {
    for (const [stored, mode] of [
      [1200, 'auto'],
      [1350, 'manual']
    ] as const) {
      const root = mkdtempSync(join(tmpdir(), 'cc-set-'))
      mkdirSync(root, { recursive: true })
      writeFileSync(join(root, 'settings.json'), JSON.stringify({ profile: { rating: stored } }))
      expect((await new SettingsStore(root).get()).profile.ratingMode).toBe(mode)
    }
    const fresh = await new SettingsStore(mkdtempSync(join(tmpdir(), 'cc-set-'))).get()
    expect(fresh.profile.ratingMode).toBe('auto')
  })
})

describe('the user colour', () => {
  it('follows a configured name in the headers, ignoring case; unknown gives null', () => {
    expect(userColor('sam', 'ROBIN', names)).toBe('black')
    expect(userColor('Robin_Li', 'Sam', names)).toBe('white')
    expect(userColor('Ann', 'Sam', names)).toBeNull()
    expect(userColor('', '', { chesscomUser: '', lichessUser: '' })).toBeNull()
  })
})

describe('PGN comments', () => {
  it('hides commands, drops an empty comment and keeps them in the stored and exported game', () => {
    expect(visibleComment('[%clk 0:09:58]')).toBe('')
    expect(visibleComment('[%eval 0.3] [%clk 0:01:00] a good move')).toBe('a good move')
    expect(visibleComment(undefined)).toBe('')
    const g = parseGames('1. e4 {[%clk 0:09:58]} e5 *')[0]
    expect(Object.values(g.tree.nodes).some((n) => n.comment === '[%clk 0:09:58]')).toBe(true)
    expect(toPgn(g.tree, g.headers, g.result)).toContain('[%clk 0:09:58]')
  })
})

describe('eval bar', () => {
  it('keeps the label short', () => {
    expect(evalBarLabel({ cp: 35 })).toBe('+0.3')
    expect(evalBarLabel({ cp: -1234 })).toBe('-12')
    expect(evalBarLabel({ mate: -3 })).toBe('#-3')
    expect(evalBarLabel({ cp: 100000 })).toBe('1-0')
  })
  it('colours the label by what is behind it, at White’s end', () => {
    expect(evalLabelBackdrop(100)).toBe('on-white')
    expect(evalLabelBackdrop(30)).toBe('on-white') // Black is better, the label is still on white
    expect(evalLabelBackdrop(0)).toBe('on-black')
  })
})

describe('settings changes', () => {
  it('sends only what differs', () => {
    const next = mergeSettings(DEFAULT_SETTINGS, { appearance: { mode: 'dark' } })
    expect(changedSettings(DEFAULT_SETTINGS, next)).toEqual({ appearance: { mode: 'dark' } })
    expect(changedSettings(next, next)).toEqual({})
  })
  it('automatic descriptions can be switched off for a free provider', () => {
    const ai = {
      ...DEFAULT_SETTINGS.ai,
      provider: 'ollama' as const,
      models: { ollama: 'm' }
    }
    expect(autoDescribeAllowed(ai)).toBe(true)
    expect(autoDescribeAllowed({ ...ai, autoDescribe: { ollama: false } })).toBe(false)
  })
})
