import { describe, it, expect } from 'vitest'
import {
  classifyDrop,
  classifyFull,
  CLASS_META,
  CLASS_ORDER,
  DEFAULT_THRESHOLDS,
  isNotable,
  isProblem,
  type ClassifyInput
} from '../../src/shared/chess/winning'
import { parseElo } from '../../src/shared/chess/elo'
import { lineMaterial, materialBalance } from '../../src/shared/chess/material'
import {
  type AccuracyMove,
  estimateRating,
  formatRating,
  typicalAccuracy,
  gameAccuracy,
  moveAccuracy,
  winPercent
} from '../../src/shared/chess/accuracy'

const base: ClassifyInput = {
  drop: 0,
  playedIsBest: true,
  chancesBefore: 0.1,
  chancesAfter: 0.1,
  chancesSecond: undefined,
  forced: false,
  prevDrop: 0,
  sacrifice: false
}
const C = (o: Partial<ClassifyInput>): string => classifyFull({ ...base, ...o }, DEFAULT_THRESHOLDS)

describe('class boundaries (winning-chance scale, -1..1)', () => {
  it('splits the no-problem range into best / excellent / good', () => {
    expect(classifyDrop(0)).toBe('best')
    expect(classifyDrop(0.01)).toBe('best')
    expect(classifyDrop(0.0101)).toBe('excellent')
    expect(classifyDrop(0.04)).toBe('excellent')
    expect(classifyDrop(0.0401)).toBe('good')
    expect(classifyDrop(0.0999)).toBe('good')
    expect(classifyDrop(0.1)).toBe('inaccuracy')
    expect(classifyDrop(0.2)).toBe('mistake')
    expect(classifyDrop(0.3999)).toBe('mistake')
    expect(classifyDrop(0.4)).toBe('blunder')
  })
  it('has a label, glyph and colour for every class', () => {
    for (const c of CLASS_ORDER) {
      expect(CLASS_META[c].label.length).toBeGreaterThan(0)
      expect(CLASS_META[c].glyph.length).toBeGreaterThan(0)
      expect(CLASS_META[c].color).toMatch(/^#[0-9a-f]{6}$/)
    }
    expect(CLASS_ORDER.filter(isProblem)).toEqual(['inaccuracy', 'mistake', 'miss', 'blunder'])
    expect(CLASS_ORDER.filter(isNotable)).toEqual([
      'brilliant',
      'great',
      'inaccuracy',
      'mistake',
      'miss',
      'blunder'
    ])
  })
})

describe('classifyFull (context rules)', () => {
  it('a played engine move is best, a near-best move is excellent', () => {
    expect(C({})).toBe('best')
    expect(C({ playedIsBest: false, drop: 0.03 })).toBe('excellent')
    expect(C({ playedIsBest: false, drop: 0.06 })).toBe('good')
  })
  it('a forced move is never great or brilliant', () => {
    expect(C({ forced: true, chancesSecond: -0.9, sacrifice: true, chancesBefore: 0 })).toBe('best')
  })
  it('great: the best move when the next-best is much worse', () => {
    expect(C({ chancesBefore: 0.1, chancesSecond: -0.2 })).toBe('great') // gap 0.3
    expect(C({ chancesBefore: 0.1, chancesSecond: 0.0 })).toBe('best') // gap 0.1
    expect(C({ playedIsBest: false, drop: 0.08, chancesBefore: 0.1, chancesSecond: -0.4 })).toBe(
      'good'
    )
  })
  it('brilliant: a sound sacrifice, not from a won position, not worse after', () => {
    expect(C({ sacrifice: true, chancesBefore: 0.2, chancesAfter: 0.2 })).toBe('brilliant')
    expect(C({ sacrifice: true, chancesBefore: 0.9, chancesAfter: 0.9 })).toBe('best')
    expect(C({ sacrifice: true, chancesBefore: 0.2, chancesAfter: -0.3, drop: 0.03 })).not.toBe(
      'brilliant'
    )
    expect(C({ sacrifice: true, drop: 0.15, playedIsBest: false })).toBe('inaccuracy')
  })
  it('miss: failing to punish a blunder with a mistake-sized slip', () => {
    const miss = { playedIsBest: false, drop: 0.25, prevDrop: 0.5, chancesBefore: 0.5 }
    expect(C(miss)).toBe('miss')
    expect(C({ ...miss, prevDrop: 0.3 })).toBe('mistake') // the opponent's slip was not a blunder
    expect(C({ ...miss, drop: 0.15 })).toBe('inaccuracy') // a small slip is no miss, even after a blunder
    expect(C({ ...miss, chancesBefore: 0.0 })).toBe('mistake') // nothing to punish with
  })
  it('blunder needs a U-turn: a big loss that leaves you clearly winning is only a mistake', () => {
    // from +6 to +2.5: drop 0.45 (>= 0.4) but still clearly better afterwards
    expect(C({ playedIsBest: false, drop: 0.45, chancesBefore: 0.97, chancesAfter: 0.52 })).toBe(
      'mistake'
    )
    // equal to clearly worse: a U-turn
    expect(C({ playedIsBest: false, drop: 0.45, chancesBefore: 0.0, chancesAfter: -0.45 })).toBe(
      'blunder'
    )
    // winning to equal
    expect(C({ playedIsBest: false, drop: 0.5, chancesBefore: 0.6, chancesAfter: 0.1 })).toBe(
      'blunder'
    )
    // already clearly lost: getting more lost is a mistake unless it is huge
    expect(C({ playedIsBest: false, drop: 0.45, chancesBefore: -0.7, chancesAfter: -0.97 })).toBe(
      'mistake'
    )
    expect(C({ playedIsBest: false, drop: 0.85, chancesBefore: -0.1, chancesAfter: -0.95 })).toBe(
      'blunder'
    )
    // 0.3-0.4 is a mistake now (it used to be a blunder)
    expect(C({ playedIsBest: false, drop: 0.35, chancesBefore: 0.1, chancesAfter: -0.25 })).toBe(
      'mistake'
    )
  })
  it('great is rare: not for recaptures, forced replies, or decided positions', () => {
    const g = { chancesBefore: 0.1, chancesSecond: -0.3 }
    expect(C(g)).toBe('great')
    expect(C({ ...g, recapture: true })).toBe('best')
    expect(C({ ...g, legalMoves: 2 })).toBe('best')
    expect(C({ ...g, chancesBefore: 0.9, chancesSecond: 0.5 })).toBe('best')
    expect(C({ ...g, chancesSecond: -0.1 })).toBe('best') // gap 0.2 < 0.25
  })
})

describe('material along a line', () => {
  it('counts material', () => {
    expect(materialBalance('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')).toBe(0)
    expect(materialBalance('4k3/8/8/8/8/8/8/4KQ2 w - - 0 1')).toBe(9)
  })
  it('measures the settled swing for the mover', () => {
    const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
    expect(lineMaterial(start, ['e2e4', 'd7d5', 'e4d5'])?.swing).toBe(1)
    // knight takes a pawn, queen takes the knight, then a quiet move: down 2 net
    expect(lineMaterial(start, ['b1c3', 'd7d5', 'c3d5', 'd8d5', 'd2d4'])?.swing).toBe(-2)
  })
  it('stops at an illegal move without throwing', () => {
    const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
    expect(lineMaterial(start, ['e2e4', 'e2e4'])?.plies).toBe(1)
    expect(lineMaterial(start, ['zzzz'])).toBeNull()
  })
})

describe('accuracy and rating', () => {
  it('a best move scores 100 and accuracy falls as the loss grows', () => {
    expect(moveAccuracy(50, 50)).toBe(100)
    expect(moveAccuracy(50, 20, true)).toBe(100)
    const a = moveAccuracy(50, 45)
    const b = moveAccuracy(50, 30)
    const c = moveAccuracy(50, 5)
    expect(a).toBeGreaterThan(b)
    expect(b).toBeGreaterThan(c)
    expect(c).toBeGreaterThanOrEqual(0)
  })
  it('win percent is 50 for equal, and capped at +-1000 cp (mate counts as the cap)', () => {
    expect(winPercent({ cp: 0 })).toBeCloseTo(50, 5)
    expect(winPercent({ mate: 2 })).toBeCloseTo(97.54, 2)
    expect(winPercent({ mate: -2 })).toBeCloseTo(2.46, 2)
    expect(winPercent({ cp: 100000 })).toBe(winPercent({ cp: 1000 }))
  })
  it('perfect play is 100, a blunderer is far lower, and each side is scored separately', () => {
    const mv = (color: 'w' | 'b', b: number, a: number, best: boolean): AccuracyMove => ({
      color,
      evalBefore: { cp: b },
      evalAfter: { cp: a },
      playedBest: best
    })
    const perfect = gameAccuracy([mv('w', 20, 20, true), mv('b', 20, 20, true)])
    expect(perfect).toEqual({ w: 100, b: 100 })
    const mixed = gameAccuracy([
      mv('w', 20, 20, true),
      mv('b', 20, 600, false), // Black blunders (eval goes up for White)
      mv('w', 600, 600, true),
      mv('b', 600, 600, true)
    ])
    expect(mixed.w).toBe(100)
    expect(mixed.b as number).toBeLessThan(90)
    expect(gameAccuracy([])).toEqual({ w: null, b: null })
  })
  it("rating estimate is anchored to the players' Elo, bounded and monotone", () => {
    // a 940-rated player with a near-perfect long game is NOT shown as a 2500 player
    const hi = estimateRating(95, 40, 940)
    expect(hi.basis).toBe('elo')
    expect(hi).toMatchObject({ value: 1050, low: 850, high: 1250 }) // 940 + 178 * 40/55
    // typical accuracy at that Elo gives about the Elo itself
    const typical = estimateRating(typicalAccuracy(940), 40, 940)
    expect(typical.value).toBe(950)
    expect(estimateRating(10, 40, 940).value).toBe(800) // capped at -200, shrunk
    // monotone in accuracy, rounded to 50
    let prev = 0
    for (let a = 0; a <= 100; a += 5) {
      const r = estimateRating(a, 40, 1200).value as number
      expect(r).toBeGreaterThanOrEqual(prev)
      expect(r % 50).toBe(0)
      prev = r
    }
  })
  it('short games pull towards the Elo, are marked unreliable, and very short games get nothing', () => {
    expect(estimateRating(95, 15, 940)).toMatchObject({ value: 1000, low: 700, reliable: true })
    expect(estimateRating(95, 12, 940)).toMatchObject({ low: 600, high: 1400, reliable: false })
    expect(estimateRating(95, 9, 940)).toMatchObject({ value: null, basis: null })
    expect(estimateRating(null, 40, 940)).toMatchObject({ value: null, basis: null })
  })
  it('without Elo it is a rough, clamped guess from accuracy with a wide range', () => {
    expect(estimateRating(75, 30)).toMatchObject({
      value: 900,
      low: 500,
      high: 1300,
      basis: 'accuracy'
    })
    expect(estimateRating(100, 30).value).toBe(1300)
    expect(estimateRating(5, 30).value).toBe(400)
    expect(estimateRating(80, 14).reliable).toBe(false)
    expect(estimateRating(80, 9).value).toBeNull()
    // an unusable Elo header is ignored
    expect(estimateRating(75, 30, 20).basis).toBe('accuracy')
  })
  it('the range is written as "about X (low to high)"', () => {
    expect(formatRating(estimateRating(typicalAccuracy(940), 40, 940))).toBe(
      'about 950 (750 to 1150)'
    )
    expect(formatRating(estimateRating(80, 5, 940))).toBeNull()
  })
  it('parseElo reads header values', () => {
    expect(parseElo('963')).toBe(963)
    expect(parseElo('?')).toBeNull()
    expect(parseElo('')).toBeNull()
    expect(parseElo(undefined)).toBeNull()
    expect(parseElo('99999')).toBeNull()
  })
})
