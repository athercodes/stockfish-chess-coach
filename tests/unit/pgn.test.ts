import { describe, it, expect } from 'vitest'
import { parsePgn, PgnError } from '../../src/shared/chess/pgn'

describe('parsePgn', () => {
  it('parses headers, moves and result', () => {
    const [g] = parsePgn(
      '[Event "Test"]\n[White "A"]\n[Black "B"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 1-0'
    )
    expect(g.headers).toEqual({ Event: 'Test', White: 'A', Black: 'B', Result: '1-0' })
    expect(g.moves.map((m) => m.san)).toEqual(['e4', 'e5', 'Nf3', 'Nc6'])
    expect(g.result).toBe('1-0')
  })
  it('parses movetext without headers', () => {
    const [g] = parsePgn('1. d4 d5 2. c4 *')
    expect(g.moves).toHaveLength(3)
    expect(g.result).toBe('*')
  })
  it('handles {} and ; comments and NAGs / annotation glyphs', () => {
    const [g] = parsePgn('{opening} 1. e4! {best by test} e5?! $14 2. Nf3 ; rest of line\n Nc6')
    expect(g.initialComment).toBe('opening')
    expect(g.moves[0].comment).toBe('best by test')
    expect(g.moves[0].nags).toEqual([1])
    expect(g.moves[1].nags).toEqual([6, 14])
    expect(g.moves[2].comment).toBe('rest of line')
  })
  it('parses variations, including nested and multiple', () => {
    const [g] = parsePgn('1. e4 e5 (1... c5 2. Nf3 (2. c3 d5) 2... d6) (1... e6) 2. Nf3 Nc6')
    const e5 = g.moves[1]
    expect(e5.variations).toHaveLength(2)
    expect(e5.variations[0].map((m) => m.san)).toEqual(['c5', 'Nf3', 'd6'])
    expect(e5.variations[0][1].variations[0].map((m) => m.san)).toEqual(['c3', 'd5'])
    expect(e5.variations[1].map((m) => m.san)).toEqual(['e6'])
    expect(g.moves.map((m) => m.san)).toEqual(['e4', 'e5', 'Nf3', 'Nc6'])
  })
  it('normalises castling written with zeros', () => {
    const [g] = parsePgn('1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. 0-0 Nf6 5. O-O-O')
    expect(g.moves[6].san).toBe('O-O')
    expect(g.moves[8].san).toBe('O-O-O')
  })
  it('splits multiple games, with and without result tokens', () => {
    const gs = parsePgn(
      '[Event "1"]\n\n1. e4 e5 1-0\n\n[Event "2"]\n\n1. d4 d5\n\n[Event "3"]\n\n1. c4 *'
    )
    expect(gs.map((g) => g.headers.Event)).toEqual(['1', '2', '3'])
    expect(gs[1].moves).toHaveLength(2)
  })
  it('uses the Result header when movetext has no result', () => {
    expect(parsePgn('[Result "0-1"]\n\n1. f3 e5')[0].result).toBe('0-1')
  })
  it('handles CRLF, BOM, % lines and escaped quotes in headers', () => {
    const [g] = parsePgn(
      String.fromCharCode(0xfeff) +
        '%escape line\r\n[Event "A \\"quoted\\" game"]\r\n\r\n1. e4 e5\r\n'
    )
    expect(g.headers.Event).toBe('A "quoted" game')
    expect(g.moves).toHaveLength(2)
  })
  it('throws clear errors on bad input', () => {
    expect(() => parsePgn('1. e4 {unterminated')).toThrow(PgnError)
    expect(() => parsePgn('1. e4 e5 (1... c5')).toThrow(/Unclosed/)
    expect(() => parsePgn('1. e4 e5 )')).toThrow(/Unbalanced/)
    expect(() => parsePgn('(1. e4)')).toThrow(/without a preceding move/)
    expect(() => parsePgn('[Event "x"')).toThrow(/header/)
    expect(() => parsePgn('1. e4 e5 (1... c5 1-0)')).toThrow(/inside a variation/)
  })
  it('returns no games for empty input', () => {
    expect(parsePgn('   \n ')).toEqual([])
  })
})
