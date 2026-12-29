import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { addMove, mainLine, parseGames } from '../../src/shared/chess/game'
import {
  buildReviewMoves,
  reclassify,
  reviewMatchesMainLine,
  summarizeReview,
  terminalResult,
  type PositionResult
} from '../../src/shared/chess/review'
import { DEFAULT_THRESHOLDS, isProblem } from '../../src/shared/chess/winning'
import type { ReviewMove } from '../../src/shared/types'

const fx = (n: string): string => readFileSync(resolve(__dirname, '../fixtures', n), 'utf8')

function blunderGame(): {
  startFen: string
  moves: { nodeId: string; uci: string }[]
  fens: string[]
} {
  const [g] = parseGames(fx('blunder.pgn'))
  const ids = mainLine(g.tree)
  return {
    startFen: g.tree.startFen,
    moves: ids.map((id) => ({ nodeId: id, uci: g.tree.nodes[id].uci })),
    fens: [g.tree.startFen, ...ids.map((id) => g.tree.nodes[id].fen)]
  }
}

const R = (score: PositionResult['score'], bestUci: string | null = 'a2a3'): PositionResult => ({
  score,
  bestUci,
  pvUci: bestUci ? [bestUci] : []
})

describe('buildReviewMoves on the blunder fixture', () => {
  it('marks 3...Nf6?? as the blunder and nothing else', () => {
    const { startFen, moves, fens } = blunderGame()
    // scripted engine results (White POV): roughly equal, then Black's Nf6 allows mate in one
    const results: PositionResult[] = [
      R({ cp: 20 }, 'e2e4'), // start
      R({ cp: 25 }, 'e7e5'), // after 1.e4
      R({ cp: 30 }, 'g1f3'), // after 1...e5
      R({ cp: 20 }, 'b8c6'), // after 2.Qh5 (played, not best: fine)
      R({ cp: 40 }, 'f1c4'), // after 2...Nc6
      R({ cp: 60 }, 'g7g6'), // after 3.Bc4: best is g6 (stops Qxf7)
      R({ mate: 1 }, 'h5f7'), // after 3...Nf6: White mates
      R({ cp: 100000 }, null) // final position (checkmate)
    ]
    const rev = buildReviewMoves(startFen, moves, results, DEFAULT_THRESHOLDS, (k) => fens[k])
    expect(rev).toHaveLength(7)
    const bad = rev.filter((m) => isProblem(m.cls))
    expect(bad.map((m) => [m.ply, m.san, m.cls])).toEqual([[6, 'Nf6', 'blunder']])
    expect(bad[0].bestSan).toBe('g6')
    expect(bad[0].color).toBe('b')
    expect(bad[0].drop).toBeGreaterThan(0.5)
  })

  it('a played best move has zero drop even if the scores differ by search noise', () => {
    const { startFen, moves, fens } = blunderGame()
    const results: PositionResult[] = [
      R({ cp: 400 }, 'e2e4'), // best == played (e2e4) but the next search says +20 (noise)
      R({ cp: 20 }, 'e7e5')
    ]
    const rev = buildReviewMoves(
      startFen,
      moves.slice(0, 1),
      results,
      DEFAULT_THRESHOLDS,
      (k) => fens[k]
    )
    expect(rev[0].drop).toBe(0)
    expect(rev[0].cls).toBe('best')
  })

  it('only reports moves whose two positions are known (cancelled review)', () => {
    const { startFen, moves, fens } = blunderGame()
    const results = [R({ cp: 20 }, 'e2e4'), R({ cp: 25 }, 'e7e5'), R({ cp: 30 }, 'g1f3')]
    const rev = buildReviewMoves(startFen, moves, results, DEFAULT_THRESHOLDS, (k) => fens[k])
    expect(rev.map((m) => m.ply)).toEqual([1, 2])
  })

  it('stores best move, SAN and line for every move', () => {
    const { startFen, moves, fens } = blunderGame()
    const results = [
      { score: { cp: 20 }, bestUci: 'd2d4', pvUci: ['d2d4', 'd7d5', 'c2c4'] },
      R({ cp: 20 })
    ]
    const [m] = buildReviewMoves(startFen, moves, results, DEFAULT_THRESHOLDS, (k) => fens[k])
    expect(m.bestSan).toBe('d4')
    expect(m.bestPv).toEqual(['d4', 'd5', 'c4'])
    expect(m.san).toBe('e4')
  })
})

describe('terminal positions', () => {
  it('are decided by the rules, never by the engine', () => {
    expect(terminalResult('R5k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 1')?.score).toEqual({ cp: 100000 }) // black mated
    expect(terminalResult('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1')?.score).toEqual({ cp: 0 }) // stalemate
    expect(terminalResult('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')).toBeNull()
    const mated = terminalResult('6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1')
    expect(mated).toBeNull()
  })
  it('white mated gives a score that is bad for White', () => {
    // fool's mate final position, white to move and checkmated
    const r = terminalResult('rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3')
    expect(r?.score).toEqual({ cp: -100000 })
  })
})

describe('reclassify and summary', () => {
  it('changing thresholds reclassifies without an engine', () => {
    const { startFen, moves, fens } = blunderGame()
    const results = [R({ cp: 0 }, 'e2e4'), R({ cp: -60 }, 'e7e5')] // White plays e4 (best) -> 0 drop
    const rev = buildReviewMoves(
      startFen,
      moves.slice(0, 1),
      results,
      DEFAULT_THRESHOLDS,
      (k) => fens[k]
    )
    expect(rev[0].cls).toBe('best')
    // Now a played non-best move with a modest drop
    const r2 = [R({ cp: 0 }, 'd2d4'), R({ cp: -120 }, 'e7e5')]
    const m2 = buildReviewMoves(startFen, moves.slice(0, 1), r2, DEFAULT_THRESHOLDS, (k) => fens[k])
    expect(m2[0].drop).toBeCloseTo(0.217, 2) // 0 -> -120 cp
    expect(m2[0].cls).toBe('mistake')
    const strict = reclassify(m2, { inaccuracy: 0.01, mistake: 0.05, blunder: 0.1 })
    expect(strict[0].cls).toBe('blunder')
    const lax = reclassify(m2, { inaccuracy: 0.5, mistake: 0.6, blunder: 0.9 })
    expect(lax[0].cls).toBe('good')
  })
  it('summarises counts per colour', () => {
    const base = {
      nodeId: 'n',
      ply: 1,
      san: 'x',
      uci: 'a2a3',
      bestUci: null,
      bestSan: null,
      bestPv: [],
      evalBefore: { cp: 0 },
      evalAfter: { cp: 0 },
      drop: 0
    }
    const s = summarizeReview([
      { ...base, color: 'w', cls: 'blunder' },
      { ...base, color: 'w', cls: 'best' },
      { ...base, color: 'b', cls: 'mistake' },
      { ...base, color: 'b', cls: 'mistake' },
      { ...base, color: 'b', cls: 'inaccuracy' }
    ])
    expect(s.w).toMatchObject({ inaccuracy: 0, mistake: 0, blunder: 1, best: 1 })
    expect(s.b).toMatchObject({ inaccuracy: 1, mistake: 2, blunder: 0, best: 0 })
    expect(s.accuracy.w).not.toBeNull()
  })
})

describe('reviewMatchesMainLine', () => {
  const setup = (): {
    tree: ReturnType<typeof parseGames>[0]['tree']
    moves: { nodeId: string; uci: string }[]
  } => {
    const [g] = parseGames(fx('variations.pgn'))
    return {
      tree: g.tree,
      moves: mainLine(g.tree).map((id) => ({ nodeId: id, uci: g.tree.nodes[id].uci }))
    }
  }
  it('accepts a complete review of the current main line and a partial prefix', () => {
    const { tree, moves } = setup()
    expect(reviewMatchesMainLine({ complete: true, moves }, tree)).toBe(true)
    expect(reviewMatchesMainLine({ complete: false, moves: moves.slice(0, 3) }, tree)).toBe(true)
  })
  it('rejects it once the main line was extended, shortened, promoted or replaced', () => {
    const { tree, moves } = setup()
    const extended = structuredClone(tree)
    addMove(extended, mainLine(extended).at(-1) as string, 'Ba4')
    expect(reviewMatchesMainLine({ complete: true, moves }, extended)).toBe(false)
    expect(reviewMatchesMainLine({ complete: false, moves: moves.slice(0, 3) }, extended)).toBe(
      true
    )

    const shorter = structuredClone(tree)
    const last = mainLine(shorter).at(-1) as string
    const parent = shorter.nodes[last].parent as string
    shorter.nodes[parent].children = []
    delete shorter.nodes[last]
    expect(reviewMatchesMainLine({ complete: true, moves }, shorter)).toBe(false)

    const promoted = structuredClone(tree)
    addMove(promoted, 'root', 'd4')
    promoted.nodes['root'].children.reverse() // d4 becomes the main line
    expect(reviewMatchesMainLine({ complete: false, moves: moves.slice(0, 3) }, promoted)).toBe(
      false
    )
  })
})

describe('v2 review data (MultiPV 2 and old stored reviews)', () => {
  it('uses the second line for "great" and stores the post-move line', () => {
    const { startFen, moves, fens } = blunderGame()
    const results: PositionResult[] = [
      {
        score: { cp: 60 },
        bestUci: 'e2e4',
        pvUci: ['e2e4'],
        second: { uci: 'd2d4', score: { cp: -300 } }
      },
      { score: { cp: 60 }, bestUci: 'e7e5', pvUci: ['e7e5', 'g1f3'] }
    ]
    const rev = buildReviewMoves(
      startFen,
      moves.slice(0, 1),
      results,
      DEFAULT_THRESHOLDS,
      (k) => fens[k]
    )
    expect(rev[0].cls).toBe('great')
    expect(rev[0].secondUci).toBe('d2d4')
    expect(rev[0].afterPv).toEqual(['e7e5', 'g1f3'])
    expect(rev[0].forced).toBe(false)
  })
  it('an old stored review (no v2 fields, class "ok") reclassifies without crashing', () => {
    const old = [
      {
        nodeId: 'a',
        ply: 1,
        color: 'w',
        san: 'e4',
        uci: 'e2e4',
        bestUci: 'e2e4',
        bestSan: 'e4',
        bestPv: ['e4'],
        evalBefore: { cp: 20 },
        evalAfter: { cp: 25 },
        drop: 0,
        cls: 'ok'
      },
      {
        nodeId: 'b',
        ply: 2,
        color: 'b',
        san: 'e5',
        uci: 'e7e5',
        bestUci: 'c7c5',
        bestSan: 'c5',
        bestPv: ['c5'],
        evalBefore: { cp: 25 },
        evalAfter: { cp: 150 },
        drop: 0.2,
        cls: 'mistake'
      }
    ] as unknown as Parameters<typeof reclassify>[0]
    const rc = reclassify(old, DEFAULT_THRESHOLDS)
    expect(rc.map((m) => m.cls)).toEqual(['best', 'mistake'])
  })
})

describe('rating needs enough moves', () => {
  it('shows no rating for fewer than 10 moves a side, but still an accuracy', () => {
    const mv = (ply: number): ReviewMove =>
      ({
        nodeId: `n${ply}`,
        ply,
        color: ply % 2 ? 'w' : 'b',
        san: 'x',
        uci: 'a2a3',
        bestUci: 'a2a3',
        bestSan: 'a3',
        bestPv: [],
        evalBefore: { cp: 0 },
        evalAfter: { cp: 0 },
        drop: 0,
        cls: 'best'
      }) as ReviewMove
    const short = summarizeReview(Array.from({ length: 8 }, (_, i) => mv(i + 1)))
    expect(short.accuracy.w).toBe(100)
    expect(short.rating).toEqual({ w: null, b: null })
    const long = summarizeReview(
      Array.from({ length: 60 }, (_, i) => mv(i + 1)),
      { w: 940, b: null }
    )
    expect(long.rating.w).toBe(1050) // 940 + the 200 cap, shrunk by 30/45
    expect(long.ratingBasis.w).toBe('elo')
    expect(long.ratingBasis.b).toBe('accuracy') // no Elo for Black: a guess from accuracy alone
  })
})
