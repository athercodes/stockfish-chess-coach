// 0.3.0: Lichess accuracy arithmetic, the collapse, rating properties, old reviews, one verdict per move,
// settings migration and the review pool's failure paths (mock engine). All data is invented.
import { describe, it, expect } from 'vitest'
import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import {
  estimateRating,
  gameAccuracy,
  moveAccuracy,
  volatilityWindows,
  winPercent,
  type AccuracyMove
} from '../../src/shared/chess/accuracy'
import {
  buildReviewMoves,
  classifiedReview,
  isOldReview,
  positionVerdict,
  REVIEW_FORMAT_VERSION,
  type PositionResult,
  worthKeeping
} from '../../src/shared/chess/review'
import { classifyLines, verdictClasses, type LineInput } from '../../src/shared/chess/lines'
import { mainLine, parseGames } from '../../src/shared/chess/game'
import { DEFAULT_THRESHOLDS } from '../../src/shared/chess/winning'
import { SettingsStore } from '../../src/main/storage/settings'
import { replay, ReviewService, reviewPoolSize } from '../../src/main/review'
import { UciProcess } from '../../src/main/engines/uci'
import type { ReviewData } from '../../src/shared/types'
import type { ReviewProgress } from '../../src/shared/engine-types'

/** Alternating moves from a list of position evaluations (White's POV), none marked as the best move. */
const fromEvals = (cps: number[]): AccuracyMove[] =>
  cps.slice(1).map((after, i) => ({
    color: i % 2 === 0 ? 'w' : 'b',
    evalBefore: { cp: cps[i] },
    evalAfter: { cp: after },
    playedBest: false
  }))

describe('accuracy: Lichess windows and weights', () => {
  it('has one window per move, the first repeated at the start', () => {
    for (const moves of [1, 2, 3, 4, 19, 20, 40, 80, 200]) {
      const wins = Array.from({ length: moves + 1 }, (_, i) => i)
      expect(volatilityWindows(wins)).toHaveLength(moves)
    }
    const w40 = volatilityWindows(Array.from({ length: 41 }, (_, i) => i))
    expect(w40.slice(0, 4)).toEqual([
      [0, 1, 2, 3],
      [0, 1, 2, 3],
      [0, 1, 2, 3],
      [1, 2, 3, 4]
    ])
    expect(w40.at(-1)).toEqual([37, 38, 39, 40])
  })

  it('matches a hand-computed four-move game', () => {
    // positions 0, -200, -200, -200, -200 cp: White's first move loses, everything else holds.
    // win% of -200 cp = 50 + 50 * (2 / (1 + e^0.736416) - 1) = 32.379
    expect(winPercent({ cp: -200 })).toBeCloseTo(32.379, 2)
    // windows of 2 -> stdev 8.8105 for move 1, then 0 (clamped to 0.5) for moves 2 to 4
    // White: move 1 = 103.1668 e^(-0.04354 * 17.621) - 2.1669 = 45.73, move 3 = 100
    //   weighted (45.73 * 8.8105 + 100 * 0.5) / 9.3105 = 48.65; harmonic 2 / (1/45.73 + 1/100) = 62.76
    expect(moveAccuracy(50, 32.379)).toBeCloseTo(45.73, 1)
    expect(gameAccuracy(fromEvals([0, -200, -200, -200, -200]))).toEqual({ w: 55.7, b: 100 })
  })

  it('floors a zero-scoring move at 10 in the harmonic mean: no collapse', () => {
    // a long, level game in which Black once drops from mate-for-Black to mate-for-White
    const cps = Array.from({ length: 81 }, () => 0)
    const moves = fromEvals(cps)
    moves[41] = { color: 'b', evalBefore: { mate: -2 }, evalAfter: { mate: 2 }, playedBest: false }
    moves[40] = { ...moves[40], evalAfter: { mate: -2 } }
    moves[42] = { ...moves[42], evalBefore: { mate: 2 } }
    expect(moveAccuracy(winPercent({ mate: 2 }), winPercent({ mate: -2 }))).toBe(0)
    const b = gameAccuracy(moves).b as number
    // a floor of 0.01 would give a harmonic mean of about 0.4 and a score near 45
    expect(b).toBeGreaterThan(70)
  })

  it('one plausible single blunder never takes a quarter off a long good game', () => {
    let seed = 7
    const rand = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647
    for (const plies of [50, 60, 80, 120]) {
      const cps = Array.from({ length: plies + 1 }, () => Math.round(rand() * 80 - 40))
      const good = gameAccuracy(fromEvals(cps))
      for (let at = 6; at < plies - 6; at += 7) {
        const moves = fromEvals(cps)
        const c = moves[at].color
        // the worst possible move: from a winning mate to being mated
        const win = { mate: c === 'w' ? 3 : -3 }
        const lost = { mate: c === 'w' ? -3 : 3 }
        moves[at] = { ...moves[at], evalBefore: win, evalAfter: lost }
        if (at > 0) moves[at - 1] = { ...moves[at - 1], evalAfter: win }
        moves[at + 1] = { ...moves[at + 1], evalBefore: lost }
        const after = gameAccuracy(moves)[c] as number
        expect(after).toBeGreaterThan((good[c] as number) * 0.75)
      }
    }
  })

  it('uses the given final evaluation for the last window', () => {
    const moves = fromEvals([0, 0, 0, 0, 0])
    moves[3] = { ...moves[3], evalAfter: { cp: 0 } }
    expect(gameAccuracy(moves, { cp: -900 })).toEqual({ w: 100, b: 100 })
  })
})

describe('rating properties', () => {
  it('same input same output; never lower for higher accuracy; rounded with a range', () => {
    for (const elo of [null, 400, 700, 900, 1000, 1600, 2400, 3500]) {
      for (const moves of [10, 14, 15, 29, 30, 60]) {
        let prev = 0
        for (let a = 0; a <= 100; a += 0.5) {
          const r = estimateRating(a, moves, elo)
          expect(estimateRating(a, moves, elo)).toEqual(r)
          const v = r.value as number
          expect(v).toBeGreaterThanOrEqual(prev)
          expect(v % 50).toBe(0)
          expect(r.low as number).toBeLessThanOrEqual(v)
          expect(r.high as number).toBeGreaterThanOrEqual(v)
          prev = v
        }
      }
    }
    expect(estimateRating(90, 9, 900).value).toBeNull()
  })
})

/** An invented 7-ply game with scripted engine results. */
const PGN = '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0'
const game = parseGames(PGN)[0]
const ids = mainLine(game.tree)
const fens = [game.tree.startFen, ...ids.map((id) => game.tree.nodes[id].fen)]
const R = (
  cp: number,
  bestUci: string | null,
  second?: { uci: string; cp: number }
): PositionResult => ({
  score: { cp },
  bestUci,
  pvUci: bestUci ? [bestUci] : [],
  second: second ? { uci: second.uci, score: { cp: second.cp } } : null
})
const results = [
  R(20, 'e2e4'),
  R(25, 'e7e5'),
  R(30, 'g1f3', { uci: 'b1c3', cp: 25 }),
  R(20, 'b8c6'),
  R(40, 'f1c4', { uci: 'h5f3', cp: -50 }),
  R(60, 'g7g6'),
  R(5000, 'h5f7'),
  R(100000, null)
]
const moves = buildReviewMoves(
  game.tree.startFen,
  ids.map((id) => ({ nodeId: id, uci: game.tree.nodes[id].uci })),
  results,
  DEFAULT_THRESHOLDS,
  (k) => fens[k]
)
const stored: ReviewData = {
  formatVersion: REVIEW_FORMAT_VERSION,
  engineId: 'e',
  engineName: 'E',
  createdAt: '',
  complete: true,
  positionEvals: results.map((r) => r.score),
  moves
}

describe('old reviews', () => {
  it('are flagged, and nothing of them is classified', () => {
    for (const formatVersion of [undefined, 1, 2]) {
      const old = { ...stored, formatVersion }
      expect(isOldReview(old)).toBe(true)
      expect(classifiedReview(old, game.tree, DEFAULT_THRESHOLDS)).toBeUndefined()
      expect(positionVerdict(old, ids[0])).toBeNull()
    }
    expect(isOldReview(stored)).toBe(false)
  })
})

describe('one verdict per move', () => {
  const review = classifiedReview(stored, game.tree, DEFAULT_THRESHOLDS) as ReviewData
  const t = DEFAULT_THRESHOLDS
  const lineClassesAt = (nodeId: string, lines: LineInput[]): string[] => {
    const fen = nodeId === 'root' ? game.tree.startFen : game.tree.nodes[nodeId].fen
    return verdictClasses(classifyLines(fen, lines, t), lines, positionVerdict(review, nodeId), t)
  }
  const L = (cp: number, uci: string): LineInput => ({ score: { cp }, pvUci: [uci] })

  it('gives the position, the move that led there and the move played next', () => {
    const v = positionVerdict(review, ids[3])
    expect(v?.score).toEqual({ cp: 40 })
    expect(v?.played?.san).toBe('Nc6')
    expect(v?.next?.san).toBe('Bc4')
    expect(v?.bestUci).toBe('f1c4')
    expect(positionVerdict(review, 'root')?.played).toBeNull()
    expect(positionVerdict(review, ids[6])?.next).toBeNull()
    expect(positionVerdict(review, 'nowhere')).toBeNull()
  })

  it('a live line with the played move takes its reviewed class', () => {
    // live search disagrees wildly: it thinks ...Nf6 (the reviewed blunder) is fine and best
    const nf6 = review.moves[5]
    expect(nf6.cls).toBe('blunder')
    expect(lineClassesAt(ids[4], [L(60, nf6.uci), L(60, 'g7g6')])).toEqual(['blunder', 'best'])
  })

  it('second move takes the class of its drop; other lines are at most Excellent', () => {
    // at 3. Bc4 the review's second move is Qf3, 90 cp worse
    const classes = lineClassesAt(ids[3], [L(500, 'd2d4'), L(40, 'h5f3'), L(30, 'f1c4')])
    expect(classes[0]).toBe('excellent') // the live favourite is not the review's: capped
    expect(classes[1]).toBe('inaccuracy')
    expect(classes[2]).toBe(review.moves[4].cls)
  })

  it('off the reviewed line everything stays live', () => {
    const lines = [L(20, 'e2e4')]
    expect(verdictClasses(classifyLines(game.tree.startFen, lines, t), lines, null, t)).toEqual([
      'best'
    ])
  })
})

describe('settings migration to node budgets', () => {
  const load = async (review: unknown): Promise<{ mode: string; depth: number; nodes: number }> => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-set-'))
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ review }))
    return (await new SettingsStore(dir).get()).review
  }
  it('moves only the old default to nodes', async () => {
    expect(await load({ mode: 'depth', depth: 16 })).toMatchObject({
      mode: 'nodes',
      nodes: 1_000_000
    })
    expect((await load({ auto: false })).mode).toBe('nodes')
    expect(await load({ mode: 'depth', depth: 20 })).toMatchObject({ mode: 'depth', depth: 20 })
    expect((await load({ depth: 12 })).mode).toBe('depth')
    expect((await load({ mode: 'time', movetimeMs: 900 })).mode).toBe('time')
  })
  it('does not undo a depth 16 chosen in 0.3.0', async () => {
    expect(await load({ mode: 'depth', depth: 16, nodes: 1_000_000 })).toMatchObject({
      mode: 'depth'
    })
  })
})

describe('review pool', () => {
  const MOCK = resolve(__dirname, '../fixtures/mock-engine.js')

  async function reviewWithMock(
    env: Record<string, string>,
    poolSize = 3
  ): Promise<{ review?: ReviewData; progress: ReviewProgress[]; procs: UciProcess[] }> {
    const procs: UciProcess[] = []
    const progress: ReviewProgress[] = []
    let review: ReviewData | undefined
    let end: () => void = () => undefined
    const ended = new Promise<void>((r) => (end = r))
    const service = new ReviewService(
      {
        get: async () => ({
          id: 'm',
          name: 'MockFish',
          path: MOCK,
          kind: 'uci',
          enabled: true,
          managed: false,
          options: {},
          installedAt: ''
        }),
        spawnFor: async () => {
          const p = new UciProcess({ command: process.execPath, args: [MOCK], env })
          await p.start()
          procs.push(p)
          return p
        },
        releaseProcess: (p) => p.quit(500)
      },
      async () => DEFAULT_THRESHOLDS,
      (p) => {
        progress.push(p)
        if (p.state !== 'running') end()
      },
      (_id, r) => (review = r),
      poolSize
    )
    const line = ids.map((id) => ({ nodeId: id, uci: game.tree.nodes[id].uci }))
    await service.start({
      gameId: 'game-1',
      engineId: 'm',
      mode: 'nodes',
      nodes: 1000,
      depth: 16,
      movetimeMs: 500,
      startFen: game.tree.startFen,
      moves: line
    })
    await ended
    await service.cancel('game-1') // waits for anything still being released
    return { review, progress, procs }
  }

  it('has a pool size of half the processors, 1 to 4', () => {
    expect([1, 2, 4, 6, 8, 32].map(reviewPoolSize)).toEqual([1, 1, 2, 3, 4, 4])
  })

  it('counts finished positions and releases every process', async () => {
    const { review, progress, procs } = await reviewWithMock({ MOCK_DELAY: '5' })
    expect(review?.complete).toBe(true)
    expect(review).toMatchObject({ formatVersion: 3, nodes: 1000 })
    expect(review?.positionEvals).toHaveLength(8)
    expect(progress.at(-1)).toMatchObject({ done: 8, total: 8, state: 'complete' })
    const counts = progress.map((p) => p.done)
    expect(counts).toEqual([...counts].sort((a, b) => a - b))
    expect(procs).toHaveLength(3)
    expect(procs.every((p) => !p.isAlive)).toBe(true)
  })

  it('when one process dies, fails, keeps the unbroken start and leaves nothing running', async () => {
    const fens = replay(
      game.tree.startFen,
      ids.map((id) => ({ nodeId: id, uci: game.tree.nodes[id].uci }))
    )
    const { review, progress, procs } = await reviewWithMock(
      { MOCK_CRASH_ON_FEN: fens[5].split(' ')[0], MOCK_DELAY: '5' },
      2
    )
    expect(progress.at(-1)?.state).toBe('error')
    expect(review?.complete).toBe(false)
    expect(review?.positionEvals.length).toBeGreaterThan(1)
    expect(review?.positionEvals.length).toBeLessThanOrEqual(5)
    expect(review?.moves.length).toBe((review?.positionEvals.length ?? 0) - 1)
    expect(procs.every((p) => !p.isAlive)).toBe(true)
  })
})

describe('worthKeeping', () => {
  const rv = (
    complete: boolean,
    moves: number,
    formatVersion: number | undefined = 3
  ): ReviewData =>
    ({ complete, formatVersion, moves: Array.from({ length: moves }, () => ({})) }) as ReviewData
  it('a cancelled review never replaces a complete current one, and an empty one replaces nothing', () => {
    expect(worthKeeping(rv(true, 40), rv(true, 40))).toBe(true)
    expect(worthKeeping(rv(false, 5), rv(true, 40))).toBe(false)
    expect(worthKeeping(rv(false, 0), undefined)).toBe(false)
    expect(worthKeeping(rv(false, 5), undefined)).toBe(true)
    expect(worthKeeping(rv(false, 5), { ...rv(true, 40), formatVersion: undefined })).toBe(true)
  })
})
