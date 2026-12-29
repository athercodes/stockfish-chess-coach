import { describe, it, expect } from 'vitest'
import {
  winningChances,
  classifyDrop,
  classifyMove,
  toPov,
  winningChanceDrop,
  formatScore,
  DEFAULT_THRESHOLDS
} from '../../src/shared/chess/winning'

describe('winningChances', () => {
  it('is 0 at cp 0 and symmetric', () => {
    expect(winningChances({ cp: 0 })).toBeCloseTo(0, 10)
    expect(winningChances({ cp: 250 })).toBeCloseTo(-winningChances({ cp: -250 }), 10)
  })
  it('matches the Lichess formula', () => {
    expect(winningChances({ cp: 100 })).toBeCloseTo(0.182, 2)
    expect(winningChances({ cp: 1000 })).toBeCloseTo(0.9509, 3)
  })
  it('treats mate as +/-1, and mate 0 as being mated', () => {
    expect(winningChances({ mate: 3 })).toBe(1)
    expect(winningChances({ mate: -2 })).toBe(-1)
    expect(winningChances({ mate: 0 })).toBe(-1)
  })
})

describe('perspective', () => {
  it('flips scores for black', () => {
    expect(toPov({ cp: 120 }, 'b')).toEqual({ cp: -120, mate: undefined })
    expect(toPov({ mate: 2 }, 'b')).toEqual({ cp: undefined, mate: -2 })
  })
  it('drop is measured for the side that moved', () => {
    // White at +300 plays a blunder leaving -300: drop for white is large
    expect(winningChanceDrop({ cp: 300 }, { cp: -300 }, 'w')).toBeGreaterThan(0.6)
    // Black at -300 (good for black) blunders to +300: large drop for black
    expect(winningChanceDrop({ cp: -300 }, { cp: 300 }, 'b')).toBeGreaterThan(0.6)
    // An improving move never has a negative drop
    expect(winningChanceDrop({ cp: 0 }, { cp: 200 }, 'w')).toBe(0)
  })
})

describe('classification boundaries', () => {
  it('uses >= on the default thresholds 0.1 / 0.2 / 0.4', () => {
    expect(classifyDrop(0.0999)).toBe('good') // spec v2: 'ok' became best/excellent/good
    expect(classifyDrop(0.1)).toBe('inaccuracy')
    expect(classifyDrop(0.1999)).toBe('inaccuracy')
    expect(classifyDrop(0.2)).toBe('mistake')
    expect(classifyDrop(0.2999)).toBe('mistake')
    expect(classifyDrop(0.3999)).toBe('mistake')
    expect(classifyDrop(0.4)).toBe('blunder')
    expect(classifyDrop(1)).toBe('blunder')
  })
  it('honours custom thresholds', () => {
    const t = { inaccuracy: 0.05, mistake: 0.1, blunder: 0.15 }
    expect(classifyDrop(0.05, t)).toBe('inaccuracy')
    expect(classifyDrop(0.15, t)).toBe('blunder')
  })
  it('throwing away a mate is a blunder', () => {
    expect(classifyMove({ mate: 3 }, { cp: 0 }, 'w').cls).toBe('blunder')
  })
  it('keeps default thresholds stable', () => {
    expect(DEFAULT_THRESHOLDS).toEqual({ inaccuracy: 0.1, mistake: 0.2, blunder: 0.4 })
  })
})

describe('formatScore', () => {
  it('formats cp and mate', () => {
    expect(formatScore({ cp: 35 })).toBe('+0.35')
    expect(formatScore({ cp: -120 })).toBe('-1.20')
    expect(formatScore({ mate: 3 })).toBe('#3')
    expect(formatScore({ mate: -2 })).toBe('#-2')
  })
})
