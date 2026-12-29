import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { fakeServer, sse, type FakeServer, type Reply, type Seen } from '../helpers/fake-ai-server'
import {
  DescribeService,
  describeModel,
  movesToDescribe,
  parseDescriptions,
  type DescribeDeps,
  type DescribeModel,
  type DescribeQuestion
} from '../../src/main/ai/describe'
import type { AiDeps } from '../../src/main/ai/setup'
import { AiError } from '../../src/main/ai/types'
import { runPlainClaude } from '../../src/main/coach/claude-code'
import { mainLine, parseGames } from '../../src/shared/chess/game'
import { REVIEW_FORMAT_VERSION } from '../../src/shared/chess/review'
import { CONSENT_VERSION, autoDescribeAllowed } from '../../src/shared/ai-providers'
import {
  DEFAULT_SETTINGS,
  mergeSettings,
  type DescriptionItem,
  type GameRecord,
  type ReviewMove,
  type Settings
} from '../../src/shared/types'
import type { DescribeProgress } from '../../src/shared/ipc'

/** A reviewed game of `plies` knight shuffles, with no player names anywhere in the facts. */
function reviewed(plies = 4): GameRecord {
  const cycle = ['Nf3', 'Nf6', 'Ng1', 'Ng8']
  const text = Array.from({ length: plies }, (_, i) => cycle[i % 4]).join(' ')
  const game = parseGames(`[White "Secret Name"]\n[Black "Other Person"]\n\n${text} *`)[0]
  const moves: ReviewMove[] = mainLine(game.tree).map((id, i) => ({
    nodeId: id,
    ply: i + 1,
    color: i % 2 ? 'b' : 'w',
    san: game.tree.nodes[id].san,
    uci: game.tree.nodes[id].uci,
    bestUci: game.tree.nodes[id].uci,
    bestSan: game.tree.nodes[id].san,
    bestPv: [],
    evalBefore: { cp: 10 },
    evalAfter: { cp: 10 },
    drop: 0,
    cls: 'best'
  }))
  return {
    schemaVersion: 1,
    id: 'game-000001',
    headers: game.headers,
    result: '*',
    tree: game.tree,
    source: { type: 'paste' },
    createdAt: 'now',
    updatedAt: 'now',
    thread: { messages: [] },
    review: {
      formatVersion: REVIEW_FORMAT_VERSION,
      engineId: 'e',
      engineName: 'E',
      createdAt: 'now',
      complete: true,
      positionEvals: Array.from({ length: plies + 1 }, () => ({ cp: 10 })),
      moves
    }
  }
}

interface Rig {
  service: DescribeService
  game: GameRecord
  progress: DescribeProgress[]
  items: Record<string, DescriptionItem>
  waits: number[]
  last: () => DescribeProgress
  run: (retry?: string[]) => Promise<void>
}

function rig(
  connect: () => Promise<DescribeModel>,
  game = reviewed(),
  settings: Settings = DEFAULT_SETTINGS
): Rig {
  const progress: DescribeProgress[] = []
  const items: Record<string, DescriptionItem> = {}
  const waits: number[] = []
  const deps: DescribeDeps = {
    getGame: async () => game,
    getSettings: async () => settings,
    connect,
    onProgress: (p) => progress.push(p),
    onItems: (_id, more) => {
      Object.assign(items, more)
      game.descriptions = { promptVersion: '1', items: { ...items } }
    },
    sleep: async (ms) => void waits.push(ms)
  }
  const service = new DescribeService(deps)
  return {
    service,
    game,
    progress,
    items,
    waits,
    last: () => progress[progress.length - 1],
    run: async (retry) => {
      service.start(game.id, retry)
      await service.idle()
    }
  }
}

const plies = (q: DescribeQuestion): number[] =>
  (JSON.parse(q.user.split('\n\n')[0]) as { ply: number }[]).map((f) => f.ply)
const reply = (list: number[], text = 'A developing move.'): string =>
  JSON.stringify({ moves: list.map((ply) => ({ ply, text })) })

/** A model that answers from a script, one entry per question. */
function scripted(
  script: (q: DescribeQuestion, n: number) => string | Error,
  batch = 40,
  finish: 'stop' | 'length' = 'stop'
): { connect: () => Promise<DescribeModel>; asked: number[][]; users: string[] } {
  const asked: number[][] = []
  const users: string[] = []
  return {
    asked,
    users,
    connect: async () => ({
      provider: 'gemini',
      batch,
      ask: async (q) => {
        asked.push(plies(q))
        users.push(q.user)
        const r = script(q, asked.length)
        if (r instanceof Error) throw r
        q.onDelta(r)
        return { finish, model: 'fake-1' }
      }
    })
  }
}

describe('parser', () => {
  it('copes with fences, chatter, a cut-off array, string plies, duplicates and junk', () => {
    const text =
      'Sure!\n```json\n{"moves":[{"ply":"1","text":"one {brace}"},{"ply":1,"text":"again"},' +
      '{"ply":2,"text":"two \\"q\\""},{"ply":99,"text":"x"},{"ply":3,"te'
    expect([...parseDescriptions(text)]).toEqual([
      [1, 'one {brace}'],
      [2, 'two "q"'],
      [99, 'x']
    ])
    expect(parseDescriptions('no json').size).toBe(0)
  })
})

describe('the describe job', () => {
  it('describes the whole game in one call and keeps what was written', async () => {
    const m = scripted((q) => reply(plies(q)))
    const r = rig(m.connect)
    await r.run()
    expect(m.asked).toEqual([[1, 2, 3, 4]])
    expect(Object.values(r.items)).toHaveLength(4)
    expect(Object.values(r.items)[0]).toMatchObject({ model: 'fake-1', provider: 'gemini' })
    expect(r.last()).toMatchObject({ state: 'done', nodeIds: [] })
    // never asked again for an unchanged move, whatever the provider
    await r.run()
    expect(m.asked).toHaveLength(1)
  })

  it('makes batches of at most the model batch size', async () => {
    const m = scripted((q) => reply(plies(q)), 6)
    await rig(m.connect, reviewed(14)).run()
    expect(m.asked.map((a) => a.length)).toEqual([6, 6, 2])
  })

  it('asks for missing moves again in halves, three calls at most', async () => {
    const m = scripted((q) => reply([plies(q)[0]]))
    const r = rig(m.connect, reviewed(9))
    await r.run()
    expect(m.asked.map((a) => a.length)).toEqual([9, 4, 4])
    expect(Object.keys(r.items)).toHaveLength(3)
    expect(r.last()).toMatchObject({ state: 'error', error: 'The AI sent no text for 6 moves.' })
    expect(r.last().nodeIds).toHaveLength(6)
  })

  it('treats an answer cut off before any text like missing items', async () => {
    const m = scripted((q, n) =>
      n === 1 ? new AiError('out of space', 'cutoff') : reply(plies(q))
    )
    const r = rig(m.connect)
    await r.run()
    expect(m.asked).toEqual([
      [1, 2, 3, 4],
      [1, 2],
      [3, 4]
    ])
    expect(r.last().state).toBe('done')
  })

  it('rejects an invented move, asks once more with the reason, then records the failure', async () => {
    const m = scripted((q) =>
      JSON.stringify({
        moves: plies(q).map((ply) => ({
          ply,
          text: ply === 2 ? 'Better was Qh5.' : 'A developing move.'
        }))
      })
    )
    const r = rig(m.connect)
    await r.run()
    expect(m.asked).toEqual([[1, 2, 3, 4], [2]])
    expect(m.users[1]).toContain('ply 2: it names the move Qh5')
    const failed = Object.values(r.items).filter((i) => i.failed)
    expect(failed).toHaveLength(1)
    expect(failed[0].text).toBe('')
    expect(r.last().state).toBe('done')
    // a failed move is not asked for again by itself, only by Retry
    await r.run()
    expect(m.asked).toHaveLength(2)
    await r.run([mainLine(r.game.tree)[1]])
    expect(m.asked[2]).toEqual([2])
  })

  it('a threshold change makes only that move out of date and asks nothing by itself', async () => {
    const game = reviewed()
    game.review!.moves[2] = {
      ...game.review!.moves[2],
      bestUci: 'b1c3',
      bestSan: 'Nc3',
      evalAfter: { cp: -80 }
    }
    const all = (await movesToDescribe(game, DEFAULT_SETTINGS))!
    game.descriptions = {
      promptVersion: '1',
      items: Object.fromEntries(
        all.map((m) => [
          m.nodeId,
          { key: m.key, text: 't', provider: 'gemini', model: 'm', at: '' } as DescriptionItem
        ])
      )
    }
    expect(await movesToDescribe(game, DEFAULT_SETTINGS)).toEqual([])
    const stricter = mergeSettings(DEFAULT_SETTINGS, {
      thresholds: { inaccuracy: 0.01, mistake: 0.02, blunder: 0.03 }
    })
    expect((await movesToDescribe(game, stricter))!.map((m) => m.facts.ply)).toEqual([3])
  })

  it('an unfinished review is not described', async () => {
    const game = reviewed()
    game.review!.complete = false
    const m = scripted((q) => reply(plies(q)))
    const r = rig(m.connect, game)
    await r.run()
    expect(m.asked).toHaveLength(0)
    expect(r.last()).toMatchObject({ state: 'error' })
  })

  it('a rate limit with a short delay is waited out once', async () => {
    const limit = (): AiError => new AiError('slow down', 'rate', { retryAfterMs: 5000 })
    const m = scripted((q, n) => (n === 1 ? limit() : reply(plies(q))))
    const r = rig(m.connect)
    await r.run()
    expect(r.waits).toEqual([5000])
    expect(r.last().state).toBe('done')
    const again = scripted(limit)
    const r2 = rig(again.connect)
    await r2.run()
    expect(again.asked).toHaveLength(2)
    expect(r2.last()).toMatchObject({ state: 'error', error: 'slow down' })
  })

  it('a long rate limit stops at once and keeps what arrived', async () => {
    const m = scripted((q, n) =>
      n === 1 ? reply(plies(q)) : new AiError('slow', 'rate', { retryAfterMs: 120_000 })
    )
    const connect = m.connect
    const small = rig(async () => ({ ...(await connect()), batch: 6 }), reviewed(10))
    await small.run()
    expect(small.waits).toEqual([])
    expect(Object.keys(small.items)).toHaveLength(6)
    expect(small.last()).toMatchObject({ state: 'error', error: 'slow' })
  })

  it('runs one game at a time and can drop a queued one', async () => {
    let release = (): void => undefined
    const gate = new Promise<void>((done) => (release = done))
    let calls = 0
    const r = rig(async () => ({
      provider: 'gemini',
      batch: 40,
      ask: async (q) => {
        calls++
        await gate
        q.onDelta(reply(plies(q)))
        return { finish: 'stop', model: 'm' }
      }
    }))
    r.service.start('game-aaaaaa')
    r.service.start('game-aaaaaa')
    r.service.start('game-bbbbbb')
    // the facts are now read between other events, so the first question takes a moment to leave
    await vi.waitFor(() => expect(calls).toBe(1))
    r.service.cancel('game-bbbbbb')
    release()
    await r.service.idle()
    expect(calls).toBe(1)
    expect(r.progress.filter((p) => p.state === 'cancelled').map((p) => p.gameId)).toEqual([
      'game-bbbbbb'
    ])
  })
})

// ---- the real clients against a fake server ----

const KEY = 'AIza' + 'FAKEKEYFAKEKEYFAKEKEYFAKEKEY12345'
let srv: FakeServer
beforeAll(async () => {
  srv = await fakeServer()
})
afterAll(() => srv.close())
beforeEach(() => {
  srv.seen.length = 0
})

const list = {
  json: { models: [{ name: 'models/g-flash', supportedGenerationMethods: ['generateContent'] }] }
}
const gemini = (chat: (r: Seen) => Reply) => (r: Seen) => (r.method === 'GET' ? list : chat(r))
const settings = mergeSettings(DEFAULT_SETTINGS, {
  ai: { provider: 'gemini', models: { gemini: 'g-flash' }, consent: { gemini: CONSENT_VERSION } },
  profile: { rating: 900, goals: 'beat Secret Rival' }
})
const ai: AiDeps = {
  settings: { get: async () => settings, set: async () => settings },
  secrets: {
    encryptionAvailable: true,
    get: async () => KEY,
    set: async () => undefined,
    has: async () => true
  },
  get overrides() {
    return { gemini: `${srv.url}/v1beta` }
  }
}
const real = describeModel(ai, async () => '')
const sent = (): { messages: { content: string }[]; max_tokens: number; stream: boolean } =>
  JSON.parse(srv.seen.filter((r) => r.method === 'POST').at(-1)!.body)
const asked = (r: Seen): number[] =>
  (JSON.parse(JSON.parse(r.body).messages[1].content.split('\n\n')[0]) as { ply: number }[]).map(
    (f) => f.ply
  )

describe('with a real client', () => {
  it('sends the facts once, streamed, with no names, comments or goals', async () => {
    srv.handler = gemini((r) => ({ chunks: sse([reply(asked(r))]) }))
    const r = rig(real, reviewed(), settings)
    await r.run()
    expect(r.last().state).toBe('done')
    expect(srv.seen.filter((s) => s.method === 'POST')).toHaveLength(1)
    expect(sent()).toMatchObject({ max_tokens: 16384, stream: true })
    const body = JSON.stringify(sent())
    expect(body).toContain('rated about 900')
    expect(body).not.toMatch(/Secret|Other Person|goals/)
  })

  it('a cut-off stream keeps its complete items and asks for the rest', async () => {
    let n = 0
    srv.handler = gemini((r) => {
      const want = asked(r)
      return ++n === 1
        ? { chunks: sse(['{"moves":[{"ply":1,"text":"One."},{"ply":2,"te'], 'length') }
        : { chunks: sse([reply(want)]) }
    })
    const r = rig(real, reviewed(), settings)
    await r.run()
    expect(r.last().state).toBe('done')
    expect(Object.values(r.items).map((i) => i.text)).toContain('One.')
    expect(Object.keys(r.items)).toHaveLength(4)
  })

  it('a long rate limit ends with the provider message', async () => {
    srv.handler = gemini(() => ({ status: 429, headers: { 'retry-after': '120' }, json: {} }))
    const r = rig(real, reviewed(), settings)
    await r.run()
    expect(r.waits).toEqual([])
    expect(r.last().state).toBe('error')
    expect(r.last().error).toContain('rate limiting')
  })

  it('cancel keeps what had arrived', async () => {
    srv.handler = gemini(() => ({
      chunks: sse(['{"moves":[{"ply":1,"text":"One."},'], null).slice(0, 1),
      stall: true
    }))
    const r = rig(real, reviewed(), settings)
    r.service.start(r.game.id)
    await new Promise((done) => setTimeout(done, 300))
    r.service.cancel(r.game.id)
    await r.service.idle()
    expect(r.last().state).toBe('cancelled')
    expect(Object.values(r.items).map((i) => i.text)).toEqual(['One.'])
  })
})

describe('automatic runs', () => {
  const on = (patch: Parameters<typeof mergeSettings>[1]): boolean =>
    autoDescribeAllowed(mergeSettings(DEFAULT_SETTINGS, patch).ai)
  it('only Gemini and Ollama start by themselves; the others need the opt-in', () => {
    expect(on({})).toBe(false)
    expect(
      on({
        ai: { provider: 'gemini', models: { gemini: 'm' }, consent: { gemini: CONSENT_VERSION } }
      })
    ).toBe(true)
    expect(on({ ai: { provider: 'ollama', models: { ollama: 'm' } } })).toBe(true)
    expect(on({ ai: { provider: 'ollama' } })).toBe(false)
    const paid = {
      provider: 'openai' as const,
      models: { openai: 'm' },
      consent: { openai: CONSENT_VERSION }
    }
    expect(on({ ai: paid })).toBe(false)
    expect(on({ ai: { ...paid, autoDescribe: { openai: true } } })).toBe(true)
    expect(on({ ai: { provider: 'claude-code' } })).toBe(false)
    expect(on({ ai: { provider: 'claude-code', autoDescribe: { 'claude-code': true } } })).toBe(
      true
    )
  })
})

describe('Claude Code: one plain prompt without tools', () => {
  const MOCK = resolve(__dirname, '../fixtures/mock-claude.js')
  const run = async (mode: string): Promise<{ text: string; record: string; dir: string }> => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-plain-'))
    const record = join(dir, 'record.json')
    const text = await runPlainClaude(
      {
        userData: dir,
        resolve: async () => ({
          command: process.execPath,
          prefixArgs: [MOCK],
          env: {},
          source: 'test'
        }),
        parentEnv: () => ({
          ...process.env,
          ANTHROPIC_API_KEY: 'x',
          MOCK_CLAUDE_MODE: mode,
          MOCK_CLAUDE_RECORD: record
        })
      },
      {
        system: 'sys',
        prompt: '[{"ply":1}]',
        model: 'sonnet',
        signal: new AbortController().signal
      }
    )
    return { text, record: readFileSync(record, 'utf8'), dir }
  }
  it('runs isolated: no tools, an empty MCP config that is removed, no API key', async () => {
    const r = await run('normal')
    expect(parseDescriptions(r.text).get(1)).toBe('A move from the facts.')
    const { argv, env } = JSON.parse(r.record)
    expect(argv).toContain('--strict-mcp-config')
    expect(argv[argv.indexOf('--tools') + 1]).toBe('')
    expect(argv).not.toContain('--allowedTools')
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(readdirSync(join(r.dir, 'coach'))).toEqual([])
  })
  it('fails closed on a tool, a server or a missing init event', async () => {
    await expect(run('extra-tool')).rejects.toThrow(/tools were available/)
    await expect(run('extra-server')).rejects.toThrow(/MCP servers were loaded/)
    await expect(run('no-init')).rejects.toThrow(/did not report what it loaded/)
  })
})
