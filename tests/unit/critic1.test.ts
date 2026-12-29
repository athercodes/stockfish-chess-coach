// The smaller fixes of critic round 1, one block per item.
import { describe, it, expect } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { classifyFull, mateFor, type ClassifyInput } from '../../src/shared/chess/winning'
import { classifyLines, verdictClasses, type LineInput } from '../../src/shared/chess/lines'
import { reclassify } from '../../src/shared/chess/review'
import { parseGames, parseInput, toPgn, pgnUpTo, mainLine } from '../../src/shared/chess/game'
import { parsePgn } from '../../src/shared/chess/pgn'
import { playerName, profileRating, speedOf } from '../../src/shared/library'
import { summarize, type GameSummary } from '../../src/shared/types'
import { toolSummary } from '../../src/shared/coach-tools'
import { PROVIDER_INFO } from '../../src/shared/ai-providers'
import { GameStore, emptyGame } from '../../src/main/storage/games'
import type { ReviewMove } from '../../src/shared/types'

const t = { inaccuracy: 0.1, mistake: 0.2, blunder: 0.4 }

describe('a missed short mate', () => {
  const base: ClassifyInput = {
    drop: 0.1,
    playedIsBest: false,
    chancesBefore: 1,
    chancesAfter: 0.89,
    forced: false,
    prevDrop: 0,
    sacrifice: false,
    mateBefore: 1
  }
  const C = (o: Partial<ClassifyInput>): string => classifyFull({ ...base, ...o }, t)
  it('is a miss instead of anything better than a mistake', () => {
    expect(C({})).toBe('miss')
    expect(C({ drop: 0 })).toBe('miss')
    expect(C({ mateBefore: 3, drop: 0.05 })).toBe('miss')
    expect(C({ drop: 0.3, chancesAfter: 0.7 })).toBe('mistake')
    expect(C({ drop: 1.5, chancesAfter: -0.5 })).toBe('blunder')
  })
  it('leaves kept mates, long mates, the best move and lost positions alone', () => {
    expect(C({ drop: 0, mateAfter: 7 })).toBe('best')
    expect(C({ drop: 0, mateAfter: 0 })).toBe('best')
    expect(C({ drop: 0, mateBefore: 4 })).toBe('best')
    expect(C({ drop: 0, playedIsBest: true })).toBe('best')
    expect(C({ drop: 0, mateBefore: undefined, chancesBefore: -1, chancesAfter: -1 })).toBe('best')
    expect(mateFor({ mate: -2 }, 'w')).toBeUndefined()
    expect(mateFor({ mate: -2 }, 'b')).toBe(2)
    expect(mateFor({ cp: -100000 }, 'b')).toBe(0)
  })
  it('reaches the review (Black too) and the live lines', () => {
    const m = {
      nodeId: 'n',
      ply: 64,
      color: 'b',
      san: 'Bf5',
      uci: 'c8f5',
      bestUci: 'e8e1',
      bestSan: 'Re1#',
      bestPv: [],
      evalBefore: { mate: -1 },
      evalAfter: { cp: -784 },
      drop: 0,
      cls: 'good'
    } as ReviewMove
    expect(reclassify([m], t)[0].cls).toBe('miss')
    expect(reclassify([{ ...m, evalAfter: { mate: -4 } }], t)[0].cls).not.toBe('miss')
    const fen = '6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1'
    const lines: LineInput[] = [
      { score: { mate: 1 }, pvUci: ['e1e8'] },
      { score: { cp: 700 }, pvUci: ['e1e4'] }
    ]
    expect(classifyLines(fen, lines, t)[1]).toBe('miss')
  })
})

describe('one Best star among the live lines', () => {
  const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
  const lines: LineInput[] = ['e2e4', 'd2d4', 'g1f3'].map((u) => ({
    score: { cp: 30 },
    pvUci: [u]
  }))
  it('without a review it is line 1', () => {
    expect(classifyLines(fen, lines, t)).toEqual(['best', 'excellent', 'excellent'])
  })
  it("on a reviewed position it is the review's best move, and the played move keeps its reviewed class", () => {
    const next = { uci: 'e2e4', cls: 'best', secondUci: null, evalBefore: { cp: 30 } }
    const got = verdictClasses(
      ['best', 'excellent', 'excellent'],
      lines,
      { score: { cp: 30 }, played: null, next: next as ReviewMove, bestUci: 'd2d4' },
      t
    )
    expect(got).toEqual(['best', 'best', 'excellent'])
  })
})

describe('profile rating by speed', () => {
  const names = { chesscomUser: 'Robin', lichessUser: '' }
  const auto = { rating: 1200, ratingMode: 'auto' as const }
  let n = 0
  const games = (count: number, elo: number, timeControl: string, day: number): GameSummary[] =>
    Array.from({ length: count }, () => {
      const g = emptyGame()
      g.id = `game-${n++}`
      g.headers = {
        White: 'Robin',
        Black: 'Sam',
        WhiteElo: String(elo),
        TimeControl: timeControl,
        Date: `2026.11.${String(day).padStart(2, '0')}`
      }
      return summarize(g)
    })
  it('reads the TimeControl header', () => {
    const got = ['60', '120+1', '180', '180+2', '600', '300+8', '1/86400', '-', '?', '', undefined]
    expect(got.map(speedOf)).toEqual([
      'bullet',
      'bullet',
      'blitz',
      'blitz',
      'rapid',
      'rapid',
      'daily',
      'unknown',
      'unknown',
      'unknown',
      'unknown'
    ])
  })
  it('takes the slowest speed with 10 games, else all games together', () => {
    const mixed = [...games(30, 760, '60', 28), ...games(12, 940, '300', 10)]
    expect(profileRating(auto, names, mixed)).toEqual({
      rating: 940,
      source: 'games',
      games: 12,
      speed: 'blitz'
    })
    const rapid = [...mixed, ...games(10, 1100, '600', 1)]
    expect(profileRating(auto, names, rapid)).toMatchObject({ rating: 1100, speed: 'rapid' })
    const few = [...games(9, 760, '60', 28), ...games(9, 940, '300', 10)]
    expect(profileRating(auto, names, few)).toEqual({ rating: 850, source: 'games', games: 18 })
  })
  it('rebuilds an index without the speed once', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cc-speed-'))
    const g = emptyGame()
    g.headers = { White: 'Robin', Black: 'Sam', TimeControl: '600' }
    await new GameStore(root).save(g)
    const index = join(root, 'games', 'index.json')
    const old = JSON.parse(readFileSync(index, 'utf8')) as { speed?: string }[]
    for (const row of old) delete row.speed
    writeFileSync(index, JSON.stringify(old))
    expect((await new GameStore(root).list())[0].speed).toBe('rapid')
    expect(JSON.parse(readFileSync(index, 'utf8'))[0].speed).toBe('rapid')
  })
})

describe('odd games', () => {
  it('shortens overlong headers and drops those beyond a sensible count', () => {
    const many = Array.from({ length: 300 }, (_, i) => `[X${i} "v"]`).join('\n')
    const [g] = parsePgn(`${many}\n[White "${'a'.repeat(5000)}"]\n\n1. e4 *`)
    expect(g.headers['White']).toHaveLength(2000)
    expect(Object.keys(g.headers).length).toBeLessThanOrEqual(101)
  })
  it('says plainly that a variant is not supported, and what a bad start position is', () => {
    const e = /This variant is not supported/
    expect(() => parseGames('[Variant "Chess960"]\n\n1. e4 *')).toThrow(e)
    expect(() => parseGames('[Variant "Crazyhouse"]\n\n1. e4 *')).toThrow(e)
    const shuffled = 'bqnbrkrn/pppppppp/8/8/8/8/PPPPPPPP/BQNBRKRN w KQkq - 0 1'
    expect(() => parseInput(shuffled)).toThrow(e)
    expect(() => parseGames(`[SetUp "1"]\n[FEN "${shuffled}"]\n\n1. e4 *`)).toThrow(e)
    expect(() => parseGames('[SetUp "1"]\n[FEN "nonsense"]\n\n1. e4 *')).toThrow(
      /starting position in this game/
    )
    expect(parseGames('[Variant "Standard"]\n\n1. e4 *')).toHaveLength(1)
  })
  it('names an unnamed player by the side', () => {
    expect([
      playerName('?', 'White'),
      playerName(undefined, 'Black'),
      playerName('Sam', 'White')
    ]).toEqual(['White', 'Black', 'Sam'])
  })
  it('writes the moves so far as a PGN export would', () => {
    const [g] = parseGames(
      '[SetUp "1"]\n[FEN "4k3/4p3/8/8/8/8/4P3/4K3 b - - 0 7"]\n\n7... e6 8. e3 e5 *'
    )
    const ids = mainLine(g.tree)
    expect(pgnUpTo(g.tree, ids[2])).toBe('7... e6 8. e3 e5')
    expect(toPgn(g.tree, g.headers)).toContain('7... e6 8. e3 e5')
    expect(pgnUpTo(g.tree, 'root')).toBe('')
  })
})

describe('smaller wording', () => {
  it('marks an old review in the summary', () => {
    const g = emptyGame()
    g.review = { formatVersion: 2, moves: [] } as never
    expect(summarize(g).oldReview).toBe(true)
  })
  it('shows a checked move in SAN', () => {
    const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
    expect(toolSummary('evaluate_move', { fen, move: 'g1f3' })).toBe(
      'checking Nf3 with the engine…'
    )
    expect(toolSummary('evaluate_move', { fen, move: 'Nf3' })).toBe('checking Nf3 with the engine…')
  })
  it('asks for consent in one person', () => {
    for (const p of Object.values(PROVIDER_INFO))
      if (p.consent) expect(p.consent).not.toMatch(/\byour (questions|rating)\b/)
  })
})
