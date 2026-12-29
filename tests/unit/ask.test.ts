// A busy provider: waits and retries, then (Gemini only) other models; never after text has arrived.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ask } from '../../src/main/ai/ask'
import { CompatClient } from '../../src/main/ai/openai-compat'
import { AiError, type AiClient, type ChatRequest } from '../../src/main/ai/types'
import { FactsCoachBackend } from '../../src/main/coach/facts'
import { answer, fakeServer, sse, type FakeServer, type Reply } from '../helpers/fake-ai-server'

let srv: FakeServer
beforeAll(async () => {
  srv = await fakeServer()
})
afterAll(() => srv.close())
beforeEach(() => {
  srv.seen.length = 0
})

const list: Reply = {
  json: {
    models: ['gemini-9-pro', 'gemini-9-flash', 'gemini-9-flash-lite', 'gemini-8-flash'].map(
      (n) => ({
        name: `models/${n}`,
        supportedGenerationMethods: ['generateContent']
      })
    )
  }
}
/** GET lists the models; each POST is answered by `chat` (given the model and how many came before) */
const serve = (chat: (model: string, n: number) => Reply): void => {
  let n = 0
  srv.handler = (s) => (s.method === 'GET' ? list : chat(JSON.parse(s.body).model, n++))
}
const posted = (): string[] =>
  srv.seen.filter((s) => s.method === 'POST').map((s) => JSON.parse(s.body).model)

const client = (kind: 'gemini' | 'openai' = 'gemini'): CompatClient =>
  new CompatClient({
    kind,
    name: kind === 'gemini' ? 'Gemini' : 'OpenAI',
    base: srv.url,
    key: 'k'
  })
const req = (over: Partial<ChatRequest> = {}): ChatRequest => ({
  model: 'gemini-9-flash',
  messages: [{ role: 'user', content: 'why?' }],
  maxTokens: 100,
  ...over
})
const run = (
  over: Partial<ChatRequest> = {},
  kind: 'gemini' | 'openai' = 'gemini'
): { result: ReturnType<typeof ask>; status: string[] } => {
  const status: string[] = []
  return {
    status,
    result: ask(client(kind), kind, req(over), {
      delays: [1, 1],
      onStatus: (t) => status.push(t)
    })
  }
}

describe('a busy provider', () => {
  it.each([500, 502, 503, 504])(
    '%i then an answer: waits, says so and asks again',
    async (code) => {
      serve((_m, n) => (n === 0 ? { status: code } : answer('fine')))
      const r = run()
      expect(await r.result).toMatchObject({ text: 'fine', model: 'gemini-9-flash' })
      expect(r.status).toEqual(['Gemini is busy, trying again…'])
      expect(posted()).toHaveLength(2)
    }
  )

  it('always 503: after two retries another Gemini model answers', async () => {
    serve((m) => (m === 'gemini-9-flash' ? { status: 503 } : answer('fine')))
    const r = run()
    expect(await r.result).toMatchObject({ text: 'fine', model: 'gemini-9-flash-lite' })
    expect(posted()).toEqual([...Array(3).fill('gemini-9-flash'), 'gemini-9-flash-lite'])
    expect(r.status.at(-1)).toBe("Gemini's gemini-9-flash is busy, trying gemini-9-flash-lite…")
  })

  it('everything busy: two other models once each, then the first error with advice', async () => {
    serve(() => ({ status: 503 }))
    await expect(run().result).rejects.toMatchObject({
      status: 503,
      message:
        'Gemini is overloaded right now. Try again in a moment, or pick another model in Settings.'
    })
    expect(posted()).toEqual([
      ...Array(3).fill('gemini-9-flash'),
      'gemini-9-flash-lite',
      'gemini-8-flash'
    ])
  })

  it('429 on Gemini goes straight to another model, without waiting', async () => {
    serve((m) => (m === 'gemini-9-flash' ? { status: 429 } : answer('fine')))
    const r = run()
    expect(await r.result).toMatchObject({ model: 'gemini-9-flash-lite' })
    expect(posted()).toEqual(['gemini-9-flash', 'gemini-9-flash-lite'])
    expect(r.status).toEqual(["Gemini's gemini-9-flash is busy, trying gemini-9-flash-lite…"])
  })

  it('a paid provider retries a busy server but never changes the model, nor repeats a 429', async () => {
    serve(() => ({ status: 503 }))
    await expect(run({ model: 'gpt-9' }, 'openai').result).rejects.toThrow(/another model/)
    expect(posted()).toEqual(Array(3).fill('gpt-9'))
    expect(srv.seen.every((s) => s.method === 'POST')).toBe(true)
    srv.seen.length = 0
    serve(() => ({ status: 429 }))
    await expect(run({ model: 'gpt-9' }, 'openai').result).rejects.toThrow(/rate limiting/)
    expect(posted()).toHaveLength(1)
  })

  it.each([401, 403, 404])('%i is not retried', async (code) => {
    serve(() => ({ status: code }))
    await expect(run().result).rejects.toMatchObject({ status: code })
    expect(srv.seen).toHaveLength(1)
  })

  it('never repeats after text has been delivered', async () => {
    serve(() => ({
      chunks: [
        'data: {"choices":[{"delta":{"content":"Black "}}]}\n\n',
        'data: {"error":{"code":503,"message":"busy"}}\n\n'
      ]
    }))
    const got: string[] = []
    await expect(run({ onDelta: (t) => got.push(t) }).result).rejects.toMatchObject({ status: 503 })
    expect(got).toEqual(['Black '])
    expect(srv.seen).toHaveLength(1)
  })

  it('a streamed answer works after a retry', async () => {
    serve((_m, n) => (n === 0 ? { status: 503 } : { chunks: sse(['ok']) }))
    const got: string[] = []
    await run({ onDelta: (t) => got.push(t) }).result
    expect(got).toEqual(['ok'])
  })

  it('cancel during the wait stops at once', async () => {
    serve(() => ({ status: 503 }))
    const ctl = new AbortController()
    const started = Date.now()
    await expect(
      ask(client(), 'gemini', req({ signal: ctl.signal }), {
        delays: [60_000],
        onStatus: () => setTimeout(() => ctl.abort(), 5)
      })
    ).rejects.toMatchObject({ status: 503 })
    expect(Date.now() - started).toBeLessThan(3000)
    expect(srv.seen).toHaveLength(1)
  })

  it('the coach shows the waiting message, and no status follows Stop', async () => {
    serve(() => ({ status: 503 }))
    const log: string[] = []
    let stop = (): void => undefined
    const coach = new FactsCoachBackend({
      connect: async () => ({
        client: client(),
        model: 'gemini-9-flash',
        name: 'Gemini',
        provider: 'gemini'
      }),
      tools: { run: async () => ({}) },
      delays: [60_000]
    })
    const running = coach.send(
      { prompt: 'p', question: 'why?', model: 'x', recent: [] },
      {
        status: (t) => {
          log.push(t)
          if (t.includes('busy')) setTimeout(() => stop(), 5)
        },
        delta: () => undefined,
        tool: () => undefined,
        done: () => log.push('done'),
        error: (t) => log.push(`error:${t}`)
      }
    )
    stop = running.cancel
    await running.finished
    expect(log.slice(-2)).toEqual(['Gemini is busy, trying again…', 'error:Cancelled.'])
    expect(srv.seen).toHaveLength(1)
  })
})

describe('no answer at all', () => {
  const stub = (chat: (model: string) => Promise<never>): { asked: string[]; c: AiClient } => {
    const asked: string[] = []
    return {
      asked,
      c: {
        listModels: async () => [{ id: 'gemini-9-flash' }, { id: 'gemini-8-flash' }],
        chat: (r) => {
          asked.push(r.model)
          return chat(r.model)
        }
      }
    }
  }
  it('a timeout is not repeated on the same model, only on another Gemini one', async () => {
    const { asked, c } = stub(async () => {
      throw new AiError('late', 'offline', { status: 408 })
    })
    await expect(ask(c, 'gemini', req(), { delays: [1, 1] })).rejects.toThrow('late')
    expect(asked).toEqual(['gemini-9-flash', 'gemini-8-flash'])
  })
  it('a failed connection is tried again and says so', async () => {
    const status: string[] = []
    const { asked, c } = stub(async () => {
      throw new AiError('offline', 'offline')
    })
    await expect(
      ask(c, 'openai', req(), { delays: [1, 1], onStatus: (t) => status.push(t) })
    ).rejects.toThrow('offline')
    expect(asked).toHaveLength(3)
    expect(status[0]).toContain('Could not reach')
  })
})
