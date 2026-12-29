import { describe, it, expect } from 'vitest'
import {
  LineSplitter,
  parseInfo,
  parseOption,
  parseBestMove,
  parseId
} from '../../src/shared/chess/uci-parse'

describe('LineSplitter', () => {
  it('handles CRLF and chunks split mid-line', () => {
    const s = new LineSplitter()
    expect(s.push('uciok\r\nread')).toEqual(['uciok'])
    expect(s.push('yok\r\nbestmo')).toEqual(['readyok'])
    expect(s.push('ve e2e4\n')).toEqual(['bestmove e2e4'])
    expect(s.rest()).toBe('')
  })
  it('handles a CR split from its LF across chunks', () => {
    const s = new LineSplitter()
    expect(s.push('a\r')).toEqual(['a'])
    expect(s.push('\nb\n')).toEqual(['b'])
  })
})

describe('parseInfo', () => {
  it('parses a full cp line', () => {
    const i = parseInfo(
      'info depth 20 seldepth 28 multipv 2 score cp 34 nodes 1234567 nps 1500000 hashfull 12 tbhits 0 time 823 pv e2e4 e7e5 g1f3'
    )!
    expect(i.depth).toBe(20)
    expect(i.seldepth).toBe(28)
    expect(i.multipv).toBe(2)
    expect(i.score).toEqual({ cp: 34 })
    expect(i.nodes).toBe(1234567)
    expect(i.nps).toBe(1500000)
    expect(i.time).toBe(823)
    expect(i.pv).toEqual(['e2e4', 'e7e5', 'g1f3'])
  })
  it('parses mate scores, including negative', () => {
    expect(parseInfo('info depth 5 score mate 3 pv d1h5')!.score).toEqual({ mate: 3 })
    expect(parseInfo('info depth 5 score mate -2 pv a1a2')!.score).toEqual({ mate: -2 })
  })
  it('parses lowerbound and upperbound', () => {
    expect(parseInfo('info depth 9 score cp 55 lowerbound nodes 10 pv e2e4')!.score).toEqual({
      cp: 55,
      bound: 'lower'
    })
    expect(parseInfo('info depth 9 score cp -12 upperbound nodes 10 pv e2e4')!.score).toEqual({
      cp: -12,
      bound: 'upper'
    })
  })
  it('defaults multipv to 1 and handles info string / currmove', () => {
    expect(parseInfo('info depth 1 score cp 0 pv e2e4')!.multipv).toBe(1)
    expect(parseInfo('info string NNUE evaluation using nn-abc.nnue')!.string).toBe(
      'NNUE evaluation using nn-abc.nnue'
    )
    expect(parseInfo('info currmove e2e4 currmovenumber 1')!.currmove).toBe('e2e4')
  })
  it('returns null for non-info lines and tolerates garbage numbers', () => {
    expect(parseInfo('bestmove e2e4')).toBeNull()
    expect(parseInfo('info depth x score cp y')!.depth).toBeUndefined()
  })
})

describe('parseOption', () => {
  it('parses spin', () => {
    expect(parseOption('option name Threads type spin default 1 min 1 max 1024')).toEqual({
      name: 'Threads',
      type: 'spin',
      default: '1',
      min: 1,
      max: 1024,
      vars: []
    })
  })
  it('parses check, button and names with spaces', () => {
    expect(parseOption('option name Ponder type check default false')!.default).toBe('false')
    expect(parseOption('option name Clear Hash type button')!.type).toBe('button')
    expect(parseOption('option name Debug Log File type string default <empty>')).toMatchObject({
      name: 'Debug Log File',
      type: 'string',
      default: ''
    })
  })
  it('parses combo vars and file-path strings with spaces', () => {
    const c = parseOption(
      'option name Analysis Contempt type combo default Both var Off var White var Black var Both'
    )!
    expect(c.vars).toEqual(['Off', 'White', 'Black', 'Both'])
    expect(
      parseOption('option name WeightsFile type string default C:\\Program Files\\lc0\\net.pb.gz')!
        .default
    ).toBe('C:\\Program Files\\lc0\\net.pb.gz')
  })
  it('returns null for malformed lines', () => {
    expect(parseOption('option foo')).toBeNull()
    expect(parseOption('option name X type weird')).toBeNull()
  })
})

describe('bestmove and id', () => {
  it('parses bestmove with ponder, and (none)', () => {
    expect(parseBestMove('bestmove e2e4 ponder e7e5')).toEqual({ move: 'e2e4', ponder: 'e7e5' })
    expect(parseBestMove('bestmove (none)')).toEqual({ move: null, ponder: undefined })
    expect(parseBestMove('bestmove 0000')!.move).toBeNull()
    expect(parseBestMove('info depth 1')).toBeNull()
  })
  it('parses id lines', () => {
    expect(parseId('id name Stockfish 19')).toEqual({ key: 'name', value: 'Stockfish 19' })
    expect(parseId('id author the Stockfish developers')!.key).toBe('author')
  })
})
