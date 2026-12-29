import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import {
  addMove,
  createTree,
  gameStatus,
  GameError,
  mainLine,
  parseGames,
  parseInput,
  pathTo,
  pgnUpTo,
  ROOT,
  toPgn,
  uciLineToSan,
  uciToSan,
  legalDests,
  START_FEN
} from '../../src/shared/chess/game'
import { PgnError } from '../../src/shared/chess/pgn'

const fx = (name: string): string => readFileSync(resolve(__dirname, '../fixtures', name), 'utf8')
const positions = JSON.parse(fx('positions.json'))

describe('fixtures load legally', () => {
  it('blunder fixture: 7 plies ending in mate', () => {
    const [g] = parseGames(fx('blunder.pgn'))
    const line = mainLine(g.tree)
    expect(line).toHaveLength(7)
    expect(g.tree.nodes[line[6]].san).toBe('Qxf7#')
    expect(g.tree.nodes[line[positions.blunder.blunderPly - 1]].san).toBe(
      positions.blunder.blunderSan
    )
    expect(gameStatus(g.tree.nodes[line[6]].fen).checkmate).toBe(true)
  })
  it('long game: 45 plies (Immortal Game) ending in mate', () => {
    const [g] = parseGames(fx('long-game.pgn'))
    const line = mainLine(g.tree)
    expect(line).toHaveLength(45)
    expect(g.headers.White).toBe('Adolf Anderssen')
    expect(gameStatus(g.tree.nodes[line[44]].fen).checkmate).toBe(true)
    expect(g.result).toBe('1-0')
  })
  it('variations fixture keeps the variation tree and comment', () => {
    const [g] = parseGames(fx('variations.pgn'))
    const e4 = g.tree.nodes[g.tree.nodes[ROOT].children[0]]
    expect(e4.san).toBe('e4')
    expect(e4.children.map((c) => g.tree.nodes[c].san)).toEqual(['e5', 'c5'])
    const c5 = g.tree.nodes[e4.children[1]]
    const nf3 = g.tree.nodes[c5.children[0]]
    expect(nf3.children.map((c) => g.tree.nodes[c].san)).toEqual(['d6', 'Nc6'])
    const mainSans = mainLine(g.tree).map((id) => g.tree.nodes[id].san)
    expect(mainSans).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6'])
    expect(g.tree.nodes[mainLine(g.tree)[2]].comment).toBe('develops and attacks e5')
  })
})

describe('PGN round trip', () => {
  it('write then parse yields the same tree (stable output)', () => {
    const [g] = parseGames(fx('variations.pgn'))
    const out1 = toPgn(g.tree, g.headers, g.result)
    const [g2] = parseGames(out1)
    const out2 = toPgn(g2.tree, g2.headers, g2.result)
    expect(out2).toBe(out1)
    expect(out1).toContain('(1... c5 2. Nf3 d6 (2... Nc6 3. d4))')
  })
  it('writes black-to-move numbering after a variation', () => {
    const t = createTree()
    const e4 = addMove(t, ROOT, 'e4')
    const e5 = addMove(t, e4, 'e5')
    addMove(t, e4, 'c5')
    addMove(t, e5, 'Nf3')
    expect(toPgn(t)).toContain('1. e4 e5 (1... c5) 2. Nf3 *')
  })
})

describe('addMove', () => {
  it('accepts SAN and UCI, de-duplicates and builds variations', () => {
    const t = createTree()
    const a = addMove(t, ROOT, 'e4')
    expect(addMove(t, ROOT, 'e2e4')).toBe(a)
    const b = addMove(t, ROOT, 'd4')
    expect(b).not.toBe(a)
    expect(t.nodes[ROOT].children).toEqual([a, b])
    expect(t.nodes[b].ply).toBe(1)
    expect(t.nodes[a].color).toBe('w')
  })
  it('handles promotion in UCI', () => {
    const t = createTree('8/P6k/8/8/8/8/8/K7 w - - 0 1')
    const id = addMove(t, ROOT, 'a7a8q')
    expect(t.nodes[id].san).toBe('a8=Q')
  })
  it('throws GameError for illegal moves', () => {
    const t = createTree()
    expect(() => addMove(t, ROOT, 'e5')).toThrow(GameError)
    expect(() => addMove(t, ROOT, 'e2e5')).toThrow(GameError)
  })
  it('pathTo and pgnUpTo follow the chosen branch', () => {
    const [g] = parseGames(fx('variations.pgn'))
    const e4 = g.tree.nodes[ROOT].children[0]
    const c5 = g.tree.nodes[e4].children[1]
    const nf3 = g.tree.nodes[c5].children[0]
    expect(pathTo(g.tree, nf3).map((id) => g.tree.nodes[id].san)).toEqual(['e4', 'c5', 'Nf3'])
    expect(pgnUpTo(g.tree, nf3)).toBe('1. e4 c5 2. Nf3')
    expect(pgnUpTo(g.tree, ROOT)).toBe('')
  })
})

describe('parseInput', () => {
  it('detects a FEN', () => {
    const r = parseInput(START_FEN)
    expect(r.kind).toBe('fen')
  })
  it('rejects invalid FEN and empty input with readable errors', () => {
    expect(() => parseInput('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR x KQkq - 0 1')).toThrow()
    expect(() => parseInput('   ')).toThrow(/paste a PGN or a FEN/)
    expect(() => parseInput('8/8/8/8/8/8/8/8 w - - 0 1')).toThrow(/not valid/)
  })
  it('reports the illegal move with its move number', () => {
    expect(() => parseInput('1. e4 e5 2. Ke3 Nc6')).toThrow(/move 2\./)
    expect(() => parseInput('1. e4 e5 2. Nf3 Qxx')).toThrow(/Qxx/)
  })
  it('surfaces PGN syntax errors as PgnError', () => {
    expect(() => parseInput('1. e4 {open')).toThrow(PgnError)
  })
  it('parses PGN with headers', () => {
    const r = parseInput(fx('blunder.pgn'))
    expect(r.kind).toBe('pgn')
    if (r.kind === 'pgn') expect(r.games[0].headers.White).toBe('Fixture White')
  })
  it('honours a FEN header as the start position', () => {
    const r = parseInput('[FEN "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1"]\n[SetUp "1"]\n\n1. Ra8# 1-0')
    expect(r.kind).toBe('pgn')
    if (r.kind === 'pgn') {
      const t = r.games[0].tree
      expect(gameStatus(t.nodes[mainLine(t)[0]].fen).checkmate).toBe(true)
    }
  })
})

describe('position helpers', () => {
  it('mate-in-1 fixture: best move converts to SAN with mate', () => {
    expect(uciToSan(positions.mateIn1.fen, positions.mateIn1.best)).toBe(positions.mateIn1.san)
  })
  it('detects stalemate and checkmate fixtures', () => {
    expect(gameStatus(positions.stalemate.fen).stalemate).toBe(true)
    expect(legalDests(positions.stalemate.fen).size).toBe(0)
    expect(gameStatus(positions.checkmated.fen).checkmate).toBe(true)
  })
  it('uciLineToSan stops at the first illegal move', () => {
    expect(uciLineToSan(START_FEN, ['e2e4', 'e7e5', 'g1f3'])).toEqual(['e4', 'e5', 'Nf3'])
    expect(uciLineToSan(START_FEN, ['e2e4', 'e2e4', 'g1f3'])).toEqual(['e4'])
  })
})

describe('validateTree', () => {
  it('accepts real trees and rejects tampered ones', async () => {
    const { validateTree } = await import('../../src/shared/chess/game')
    const [g] = parseGames(fx('variations.pgn'))
    expect(() => validateTree(g.tree)).not.toThrow()
    const t1 = structuredClone(g.tree)
    t1.nodes['n2'].children.push('missing')
    expect(() => validateTree(t1)).toThrow(/missing child/)
    const t2 = structuredClone(g.tree)
    t2.nodes['n1'].fen = 'x'.repeat(500)
    expect(() => validateTree(t2)).toThrow(/bad position/)
    const t3 = structuredClone(g.tree)
    t3.nodes['n1'].children.push('root')
    expect(() => validateTree(t3)).toThrow()
    const t4 = structuredClone(g.tree)
    delete (t4.nodes as Record<string, unknown>)['root']
    expect(() => validateTree(t4)).toThrow(/no root/)
    const t5 = structuredClone(g.tree)
    t5.nodes['zzz'] = { ...t5.nodes['n1'], id: 'zzz', parent: 'n1', children: [] }
    expect(() => validateTree(t5)).toThrow(/not connected/)
  })
  it('numbers moves correctly when the game starts from a FEN with black to move at move 30', async () => {
    const r = parseInput(
      '[FEN "6k1/5ppp/8/8/8/8/5PPP/R5K1 b - - 0 30"]\n[SetUp "1"]\n\n30... h6 31. Ra8+ Kh7 32. Rb8 *'
    )
    if (r.kind !== 'pgn') throw new Error('expected pgn')
    const t = r.games[0].tree
    const text = toPgn(t, r.games[0].headers, '*')
    expect(text).toContain('30... h6 31. Ra8+ Kh7 32. Rb8')
    expect(pgnUpTo(t, mainLine(t)[1])).toBe('30... h6 31. Ra8+')
  })
})

describe('PGN comments in variations', () => {
  it('keeps a comment that precedes the first move of a variation', () => {
    const [g] = parseGames('1. e4 e5 ({a sharper try} 1... c5) 2. Nf3 *')
    const e4 = g.tree.nodes[g.tree.nodes[ROOT].children[0]]
    const c5 = g.tree.nodes[e4.children[1]]
    expect(c5.comment).toBe('a sharper try')
  })
})
