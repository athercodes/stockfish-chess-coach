// The coach for providers without tools: engine facts gathered by the app, typed moves checked.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Chess } from 'chess.js'
import { FactsCoachBackend, type FactsCoachDeps } from '../../src/main/coach/facts'
import { findTypedMoves } from '../../src/main/coach/typed-moves'
import { COACH_SYSTEM_PROMPT_NO_TOOLS } from '../../src/main/coach/system-prompt'
import { CompatClient } from '../../src/main/ai/openai-compat'
import { AiError } from '../../src/main/ai/types'
import type { CoachRequest, CoachSink } from '../../src/main/coach/types'
import { fakeServer, sse, type FakeServer } from '../helpers/fake-ai-server'

const KEY = 'AIza' + 'FAKEKEYFAKEKEYFAKEKEYFAKEKEY12345'

const play = (moves: string): { fen: string; before: string | null } => {
  const c = new Chess()
  let before: string | null = null
  for (const m of moves.split(' ').filter(Boolean)) {
    before = c.fen()
    c.move(m)
  }
  return { fen: c.fen(), before }
}
const found = (q: string, p: { fen: string; before: string | null }): string[] =>
  findTypedMoves(q, p.fen, p.before).moves.map((m) => `${m.where}:${m.san}`)
const illegal = (q: string, p: { fen: string; before: string | null }): string[] =>
  findTypedMoves(q, p.fen, p.before).illegal

describe('moves typed in a question', () => {
  // after 1. d4 d5 2. c4 e6 3. e3 (Black to move; before that: White to move)
  const p = play('d4 d5 c4 e6 e3')
  it('finds SAN in the position before the last move and in the current one', () => {
    expect(found('what about Nc3?', p)).toEqual(['before:Nc3'])
    expect(found('Should Black play Nf6 now?', p)).toEqual(['current:Nf6'])
    expect(found('what about Nd5?', play('e4 e5 Nc3 Nf6'))).toEqual(['current:Nd5'])
  })
  it('accepts check and annotation marks, lower-case pieces, and coordinates', () => {
    expect(found('is nf6!? good? or Bb4+!', p)).toEqual(['current:Nf6', 'current:Bb4+'])
    expect(found('g8f6 or g8-f6', p)).toEqual(['current:Nf6'])
    expect(found('what about dxc4', p)).toEqual(['current:dxc4'])
  })
  it('reads castling written with zeros or small letters', () => {
    const c = play('e4 e5 Nf3 Nc6 Bc4 Bc5')
    for (const q of ['why not 0-0?', 'o-o?', 'O-O!']) expect(found(q, c)).toEqual(['current:O-O'])
  })
  it('a lower-case b is the pawn first, the bishop only when no pawn move fits', () => {
    const b = play('e4 b5 d4 a6')
    expect(found('b4?', b)).toEqual(['current:b4', 'before:b4'])
    expect(found('bxb5?', b)).toEqual(['current:Bxb5'])
  })
  it('says which clear moves are not legal, but not mere square names', () => {
    expect(illegal('what about Nd5?', p)).toEqual(['Nd5'])
    expect(illegal('and Qxh7', p)).toEqual(['Qxh7'])
    expect(illegal('is my d5 pawn weak, and the square f2?', p)).toEqual([])
    expect(illegal('what about e4?', play('e4 e5'))).toEqual(['e4'])
    expect(findTypedMoves('I had 2 ideas and was happy', p.fen, p.before).moves).toEqual([])
  })
  it('reads "e4 e5" as two moves, and ordinary questions about squares as squares', () => {
    const start = { fen: new Chess().fen(), before: null }
    expect(found('what about e4 d4?', start)).toEqual(['current:e4', 'current:d4'])
    expect(found('e2 - e4 or d2d4', start)).toEqual(['current:e4', 'current:d4'])
    for (const q of ['is d5 weak?', 'why d5?', 'it was not f5', 'what was on a6'])
      expect(illegal(q, start)).toEqual([])
    expect(illegal('why not e5?', start)).toEqual(['e5'])
  })
  it('a promotion written as two squares means the queen', () => {
    const q = { fen: '8/4P2k/8/8/8/8/8/4K3 w - - 0 1', before: null }
    expect(found('e7e8', q)).toEqual(['current:e8=Q'])
    expect(found('e7e8n', q)).toEqual(['current:e8=N'])
  })
  it('checks at most three', () => {
    expect(found('Nf6, Nc6, Bb4, a6 or h6?', p)).toHaveLength(3)
  })
})

let srv: FakeServer
beforeAll(async () => {
  srv = await fakeServer()
})
afterAll(() => srv.close())
beforeEach(() => {
  srv.seen.length = 0
  srv.handler = () => ({ chunks: sse(['Nf6 allowed ', 'Qxf7#.']) })
})

const pos = play('e4 e5 Bc4 Nc6 Qh5 Nf6')

function recorder(): { sink: CoachSink; log: string[] } {
  const log: string[] = []
  return {
    log,
    sink: {
      status: (t) => log.push(`status:${t}`),
      delta: (t) => log.push(`delta:${t}`),
      tool: (n, _s, st) => log.push(`tool:${n}:${st}`),
      done: (t) => log.push(`done:${t}`),
      error: (t) => log.push(`error:${t}`)
    }
  }
}

function tools(fail = false): FactsCoachDeps['tools'] & { calls: [string, unknown][] } {
  const calls: [string, unknown][] = []
  return {
    calls,
    run: async (name: string, args: unknown) => {
      calls.push([name, args])
      if (fail) throw new Error('engine is busy')
      if (name === 'get_current_position')
        return { fen: pos.fen, fenBeforeLastMove: pos.before, lastMove: '3... Nf6', ply: 6 }
      if (name === 'analyze_position') return { lines: [{ san: 'Qxf7#', eval: '#1' }] }
      if (name === 'evaluate_move') return { classification: 'blunder', bestMove: 'g6' }
      return { available: true, classification: 'blunder' }
    }
  }
}

const req = (question: string): CoachRequest => ({
  prompt: `<app_context>facts</app_context>\n\nStudent's question: ${question}`,
  question,
  model: 'x',
  recent: [
    { role: 'user', text: 'hello' },
    { role: 'assistant', text: 'hi' }
  ]
})

const connect: FactsCoachDeps['connect'] = async () => ({
  client: new CompatClient({ kind: 'gemini', name: 'Gemini', base: srv.url, key: KEY }),
  model: 'gemini-test-flash',
  name: 'Gemini',
  provider: 'gemini'
})

describe('facts coach', () => {
  it('runs the engine first, then streams one answer with the facts and no tools', async () => {
    const t = tools()
    const { sink, log } = recorder()
    await new FactsCoachBackend({ connect, tools: t }).send(req('why?'), sink).finished
    expect(t.calls.map((c) => c[0])).toEqual([
      'get_current_position',
      'analyze_position',
      'evaluate_move',
      'get_game_review'
    ])
    expect(log.filter((l) => l.startsWith('delta'))).toEqual(['delta:Nf6 allowed ', 'delta:Qxf7#.'])
    expect(log).toContain('done:Nf6 allowed Qxf7#.')
    expect(srv.seen).toHaveLength(1)
    expect(srv.seen[0].headers.authorization).toBe(`Bearer ${KEY}`)
    const body = JSON.parse(srv.seen[0].body)
    expect(body.model).toBe('gemini-test-flash')
    expect(body.tools).toBeUndefined()
    expect(body.messages[0]).toEqual({ role: 'system', content: COACH_SYSTEM_PROMPT_NO_TOOLS })
    const last = body.messages.at(-1)
    expect(last.content).toMatch(/<engine_facts>[\s\S]*Qxf7#[\s\S]*<\/engine_facts>/)
    expect(last.content).toMatch(/Student's question: why\?/)
    expect(body.messages.map((m: { role: string }) => m.role)).toEqual([
      'system',
      'user',
      'assistant',
      'user'
    ])
    expect(srv.seen[0].body).not.toContain(KEY)
  })

  it('checks the moves the student typed, and says when one is not legal', async () => {
    const t = tools()
    await new FactsCoachBackend({ connect, tools: t }).send(
      req('what about g6 instead, or Qh4? And Nxa8?'),
      recorder().sink
    ).finished
    const checked = t.calls.filter((c) => c[0] === 'evaluate_move').map((c) => c[1])
    expect(checked).toContainEqual({ fen: pos.before, move: 'g7g6' })
    const sent = JSON.parse(srv.seen[0].body).messages.at(-1).content
    expect(sent).toContain('move the student mentioned: g6 for Black')
    expect(sent).toContain('Nxa8: it is not a legal move')
  })

  it('still answers when an engine tool fails, and says the facts were not available', async () => {
    const { sink, log } = recorder()
    await new FactsCoachBackend({ connect, tools: tools(true) }).send(req('why?'), sink).finished
    expect(JSON.parse(srv.seen[0].body).messages.at(-1).content).toMatch(
      /not available \(engine is busy\)/
    )
    expect(log).toContain('done:Nf6 allowed Qxf7#.')
  })

  it('says what is missing without running the engine or calling anyone', async () => {
    const t = tools()
    const { sink, log } = recorder()
    await new FactsCoachBackend({
      connect: async () => {
        throw new AiError('No Gemini key is stored.', 'config')
      },
      tools: t
    }).send(req('why?'), sink).finished
    expect(log).toContain('error:No Gemini key is stored.')
    expect(t.calls).toHaveLength(0)
    expect(srv.seen).toHaveLength(0)
  })

  it('shows plain errors for a rate limit and a rejected key, never the key', async () => {
    for (const [status, re] of [
      [429, /rate limiting/],
      [401, /did not accept the key/]
    ] as const) {
      srv.handler = () => ({ status, json: { error: { message: `bad ${KEY}` } } })
      const { sink, log } = recorder()
      await new FactsCoachBackend({ connect, tools: tools() }).send(req('why?'), sink).finished
      const err = log.find((l) => l.startsWith('error:')) ?? ''
      expect(err).toMatch(re)
      expect(err).not.toContain(KEY)
    }
  })

  it('cancelling stops before the request is sent', async () => {
    const { sink, log } = recorder()
    const run = new FactsCoachBackend({ connect, tools: tools() }).send(req('why?'), sink)
    run.cancel()
    await run.finished
    expect(log).toContain('error:Cancelled.')
    expect(log.some((l) => l.startsWith('done:'))).toBe(false)
    expect(srv.seen).toHaveLength(0)
  })
})
