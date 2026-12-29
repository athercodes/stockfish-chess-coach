import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { CompatClient, rankModels } from '../../src/main/ai/openai-compat'
import { OllamaClient } from '../../src/main/ai/ollama'
import { AnthropicClient } from '../../src/main/ai/anthropic'
import {
  baseOverrides,
  baseUrl,
  checkCustomUrl,
  checkKeyShape,
  checkOllamaUrl,
  makeClient
} from '../../src/main/ai/registry'
import {
  AiError,
  CUT_OFF_NOTE,
  scrub,
  thinkFilter,
  type ChatRequest
} from '../../src/main/ai/types'
import { DEFAULT_SETTINGS } from '../../src/shared/types'
import { answer, fakeServer, sse, type FakeServer, type Reply } from '../helpers/fake-ai-server'

const KEY = 'AIza' + 'FAKEKEYFAKEKEYFAKEKEYFAKEKEY12345'
const ask: ChatRequest = {
  model: 'm-1',
  messages: [{ role: 'user', content: 'why?' }],
  maxTokens: 8192
}

let srv: FakeServer
let other: FakeServer
const logs: unknown[] = []
beforeAll(async () => {
  srv = await fakeServer()
  other = await fakeServer(() => answer('should never be asked'))
  for (const m of ['log', 'warn', 'error', 'info', 'debug'] as const)
    vi.spyOn(console, m).mockImplementation((...a) => void logs.push(a))
})
afterAll(async () => {
  await srv.close()
  await other.close()
  vi.restoreAllMocks()
  expect(JSON.stringify(logs)).not.toContain('FAKEKEY')
})
beforeEach(() => {
  srv.seen.length = 0
  other.seen.length = 0
})

const client = (
  kind: 'gemini' | 'openai' | 'openrouter' | 'custom',
  timeouts?: { first: number; idle: number }
): CompatClient => new CompatClient({ kind, name: 'Provider', base: srv.url, key: KEY, timeouts })

const error = async (p: Promise<unknown>): Promise<AiError> => {
  const e = await p.then(
    () => new Error('no error'),
    (x) => x
  )
  expect(e).toBeInstanceOf(AiError)
  expect(e.message).not.toContain('FAKEKEY')
  return e as AiError
}

describe('error mapping', () => {
  const google = (status: number, st: string, message: string, details: unknown[] = []): Reply => ({
    status,
    json: [{ error: { code: status, status: st, message, details } }]
  })
  const cases: [string, Reply, AiError['kind'], RegExp][] = [
    [
      'wrong key (400, array body)',
      google(400, 'INVALID_ARGUMENT', 'API key not valid. Please pass a valid API key.', [
        { reason: 'API_KEY_INVALID' }
      ]),
      'auth',
      /did not accept the key/
    ],
    [
      'wrong key on the OpenAI path (object body)',
      { status: 400, json: { error: { message: 'Please pass a valid API key' } } },
      'auth',
      /did not accept the key/
    ],
    ['401', { status: 401, json: { error: { message: `bad ${KEY}` } } }, 'auth', /did not accept/],
    [
      '403 verification',
      google(403, 'PERMISSION_DENIED', 'Please verify your account to use the free tier.', [
        { reason: 'FREE_TIER_VERIFICATION_REQUIRED' }
      ]),
      'config',
      /refused this request: Please verify your account/
    ],
    [
      'rate limit with RetryInfo',
      google(429, 'RESOURCE_EXHAUSTED', 'Quota exceeded per minute', [{ retryDelay: '37s' }]),
      'rate',
      /about 37 seconds/
    ],
    [
      'rate limit with Retry-After',
      { status: 429, headers: { 'retry-after': '12' }, json: { error: { message: 'slow' } } },
      'rate',
      /about 12 seconds/
    ],
    [
      'daily quota',
      google(429, 'RESOURCE_EXHAUSTED', 'quota', [{ quotaId: 'RequestsPerDayPerModel' }]),
      'rate',
      /daily limit/
    ],
    [
      'no credit (429)',
      { status: 429, json: { error: { code: 'insufficient_quota', message: 'quota' } } },
      'quota',
      /no credit/
    ],
    [
      'no credit (429, balance)',
      { status: 429, json: { error: { type: 'credit_balance_exhausted', message: 'x' } } },
      'quota',
      /no credit/
    ],
    ['402', { status: 402, json: { error: { message: 'pay' } } }, 'quota', /no credit/],
    ['404', { status: 404, json: { error: { message: 'nope' } } }, 'model', /no such model/],
    [
      '400 invalid model id',
      { status: 400, json: { error: { message: 'foo/bar is not a valid model ID' } } },
      'model',
      /no such model/
    ],
    ['503', { status: 503, json: { error: { message: 'x' } } }, 'server', /overloaded/],
    ['500', { status: 500 }, 'server', /had a problem \(500\)/],
    ['empty', answer('   '), 'empty', /empty answer/],
    ['cut off with no text', answer('', 'length'), 'cutoff', /ran out of space/]
  ]
  it.each(cases)('%s', async (_n, reply, kind, re) => {
    srv.handler = () => reply
    const e = await error(client('openai').chat(ask))
    expect(e.kind).toBe(kind)
    expect(e.message).toMatch(re)
  })

  it('keeps the delay of a rate limit', async () => {
    srv.handler = () => ({ status: 429, headers: { 'retry-after': '5' } })
    expect((await error(client('openai').chat(ask))).retryAfterMs).toBe(5000)
  })

  it('scrubs a key a provider echoes back', async () => {
    srv.handler = () => ({ status: 418, json: { error: { message: `what is ${KEY}?` } } })
    expect((await error(client('custom').chat(ask))).message).toContain('[key]')
    expect(scrub('key sk-' + 'or-v1-abcdefghijk and Bearer zzz')).not.toMatch(/abcdef|zzz/)
  })

  it('offline: nothing is listening', async () => {
    const dead = await fakeServer()
    await dead.close()
    const c = new CompatClient({ kind: 'openai', name: 'OpenAI', base: dead.url, key: KEY })
    for (const p of [() => c.chat(ask), () => c.listModels()]) {
      const e = await error(p())
      expect(e.kind).toBe('offline')
      expect(e.message).toMatch(/Could not reach OpenAI/)
    }
  })

  it('a silent server times out', async () => {
    srv.handler = () => ({ hang: true })
    const e = await error(client('openai', { first: 100, idle: 100 }).chat(ask))
    expect(e.message).toMatch(/did not answer in time/)
  })

  it('refuses redirects: the other host is never asked', async () => {
    srv.handler = () => ({ status: 307, headers: { location: `${other.url}/x` } })
    for (const p of [() => client('openai').chat(ask), () => client('gemini').listModels()]) {
      const e = await error(p())
      expect(e.kind).toBe('config')
      expect(e.message).toMatch(/another address/)
    }
    expect(other.seen).toHaveLength(0)
  })

  it('refuses redirects for Anthropic and Ollama too', async () => {
    srv.handler = () => ({ status: 307, headers: { location: `${other.url}/x` } })
    await error(new AnthropicClient({ key: KEY, base: srv.url }).listModels())
    await error(new AnthropicClient({ key: KEY, base: srv.url }).chat(ask))
    await error(new OllamaClient({ base: srv.url }).chat(ask))
    expect(other.seen).toHaveLength(0)
  })
})

describe('request shapes', () => {
  it('OpenAI: max_completion_tokens, no temperature, bearer key, cut-off note', async () => {
    srv.handler = () => answer('half an', 'length')
    const r = await client('openai').chat(ask)
    expect(r).toEqual({ text: `half an${CUT_OFF_NOTE}`, finish: 'length' })
    const body = JSON.parse(srv.seen[0].body)
    expect(body.max_completion_tokens).toBe(8192)
    expect(body.max_tokens).toBeUndefined()
    expect(body.temperature).toBeUndefined()
    expect(srv.seen[0].url).toBe('/chat/completions')
    expect(srv.seen[0].headers.authorization).toBe(`Bearer ${KEY}`)
    expect(srv.seen[0].body).not.toContain(KEY)
  })

  it('Gemini: reasoning_effort low, dropped once when refused and remembered', async () => {
    srv.handler = (r) =>
      JSON.parse(r.body).reasoning_effort
        ? { status: 400, json: [{ error: { message: 'Unknown name reasoning_effort' } }] }
        : answer('ok')
    const c = client('gemini')
    expect((await c.chat({ ...ask, model: 'effort-test' })).text).toBe('ok')
    expect(srv.seen.map((s) => JSON.parse(s.body).reasoning_effort)).toEqual(['low', undefined])
    expect(srv.seen[0].url).toBe('/openai/chat/completions')
    expect(JSON.parse(srv.seen[0].body).max_tokens).toBe(8192)
    srv.seen.length = 0
    await c.chat({ ...ask, model: 'effort-test' })
    expect(srv.seen).toHaveLength(1)
    expect(JSON.parse(srv.seen[0].body).reasoning_effort).toBeUndefined()
  })

  it('Gemini: lists models with the key header over pages, text models only', async () => {
    const m = (name: string, gen = true): unknown => ({
      name: `models/${name}`,
      supportedGenerationMethods: gen ? ['generateContent'] : ['embedContent']
    })
    srv.handler = (r) =>
      r.url.includes('pageToken=p2')
        ? { json: { models: [m('gemini-9-flash-lite'), m('gemini-9-flash-preview-tts')] } }
        : {
            json: {
              models: [m('gemini-9-pro'), m('gemini-9-flash'), m('text-embedding-9', false)],
              nextPageToken: 'p2'
            }
          }
    const models = await client('gemini').listModels()
    expect(models.map((x) => x.id)).toEqual([
      'gemini-9-flash',
      'gemini-9-flash-lite',
      'gemini-9-pro'
    ])
    expect(srv.seen[0].headers['x-goog-api-key']).toBe(KEY)
    expect(srv.seen[0].url).not.toContain(KEY)
  })

  it('never filters the model list to nothing', async () => {
    srv.handler = () => ({ json: { models: [{ name: 'models/mystery-tts' }] } })
    expect(await client('gemini').listModels()).toEqual([{ id: 'mystery-tts' }])
    srv.handler = () => ({ json: { data: [{ id: 'whisper-1' }] } })
    expect(await client('openai').listModels()).toEqual([{ id: 'whisper-1' }])
  })

  it('OpenAI drops obvious non-chat models', async () => {
    srv.handler = () => ({
      json: {
        data: ['gpt-9', 'gpt-9-mini', 'tts-1', 'text-embedding-9', 'gpt-9-audio'].map((id) => ({
          id
        }))
      }
    })
    expect((await client('openai').listModels()).map((m) => m.id)).toEqual(['gpt-9', 'gpt-9-mini'])
  })

  it('OpenRouter checks the key at /key and marks free models', async () => {
    srv.handler = (r) =>
      r.url === '/key'
        ? { json: { data: {} } }
        : {
            json: {
              data: [
                { id: 'a/paid', pricing: { prompt: '0.1', completion: '0.2' } },
                { id: 'a/free:free', pricing: { prompt: '0', completion: '0' } },
                { id: 'a/draw', architecture: { output_modalities: ['image'] } }
              ]
            }
          }
    const models = await client('openrouter').listModels()
    expect(models).toEqual([
      { id: 'a/paid', free: false, price: '$100000 in, $200000 out per million' },
      { id: 'a/free:free', free: true }
    ])
    expect(rankModels('openrouter', models)[0]).toBe('a/free:free')
    srv.handler = () => ({ status: 401, json: { error: { message: 'no' } } })
    expect((await error(client('openrouter').listModels())).kind).toBe('auth')
  })

  it('a custom server without /models is not an error', async () => {
    srv.handler = () => ({ status: 404 })
    expect(await client('custom').listModels()).toEqual([])
    await expect(client('openai').listModels()).rejects.toThrow(AiError)
  })

  it('ranks models without built-in names: stable, newest, Flash before Flash-Lite, Pro last', () => {
    const ids = [
      'gemini-8-flash',
      'gemini-9-flash-lite',
      'gemini-9-pro',
      'gemini-9-flash',
      'gemini-10-flash-preview',
      'gemma-9',
      'gemini-nova'
    ].map((id) => ({ id }))
    expect(rankModels('gemini', ids)).toEqual([
      'gemini-9-flash',
      'gemini-9-flash-lite',
      'gemini-8-flash',
      'gemini-nova',
      'gemini-9-pro',
      'gemini-10-flash-preview',
      'gemma-9'
    ])
  })
})

describe('streaming', () => {
  const run = async (
    chunks: (string | Buffer)[],
    timeouts?: { first: number; idle: number }
  ): Promise<{ text: string; deltas: string }> => {
    srv.handler = () => ({ chunks })
    let deltas = ''
    const r = await client('openai', timeouts).chat({ ...ask, onDelta: (t) => (deltas += t) })
    return { text: r.text, deltas }
  }

  it('reads split chunks, CRLF, comments and a split UTF-8 character', async () => {
    const all = Buffer.from(
      `: ping\r\n\r\ndata: ${JSON.stringify({ choices: [{ delta: { content: 'Nd5 é' } }] })}\r\n\r\n` +
        `data: ${JSON.stringify({ choices: [{ delta: { content: ' wins' }, finish_reason: 'stop' }] })}\r\n\r\ndata: [DONE]\r\n\r\n`
    )
    const cut = all.indexOf(Buffer.from('é')) + 1
    const r = await run([all.subarray(0, 3), all.subarray(3, cut), all.subarray(cut)])
    expect(r).toEqual({ text: 'Nd5 é wins', deltas: 'Nd5 é wins' })
    expect(JSON.parse(srv.seen[0].body).stream).toBe(true)
  })

  it('accepts a last line without a newline and a server that ignores stream', async () => {
    const last = `data: ${JSON.stringify({ choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }] })}`
    expect((await run([last])).text).toBe('hi')
    srv.handler = () => answer('plain')
    let got = ''
    const r = await client('custom').chat({ ...ask, onDelta: (t) => (got += t) })
    expect([r.text, got]).toEqual(['plain', 'plain'])
  })

  it('reports an error sent mid-stream', async () => {
    const chunks = [
      sse(['part'], null)[0],
      `data: ${JSON.stringify({ error: { code: 429, message: 'slow down' } })}\n\n`
    ]
    srv.handler = () => ({ chunks })
    const e = await error(client('openai').chat({ ...ask, onDelta: () => undefined }))
    expect(e.kind).toBe('rate')
  })

  it('cut off: keeps the text and says so; a dropped connection counts as cut off', async () => {
    expect((await run(sse(['half'], 'length'))).deltas).toBe(`half${CUT_OFF_NOTE}`)
    expect((await run([sse(['dropped'], null)[0]])).text).toBe(`dropped${CUT_OFF_NOTE}`)
    srv.handler = () => ({ chunks: sse([], 'length') })
    expect((await error(client('openai').chat({ ...ask, onDelta: () => {} }))).kind).toBe('cutoff')
  })

  it('hides think blocks split across chunks', async () => {
    const r = await run(sse(['<thi', 'nk>secret</th', 'ink>\nAnswer <b', ' fine']))
    expect(r.text).toBe('Answer <b fine')
    expect(r.deltas).not.toContain('secret')
    const f = thinkFilter()
    expect(f.push('a<') + f.end()).toBe('a<')
  })

  it('an idle stream times out', async () => {
    srv.handler = () => ({ hang: true })
    await error(
      client('openai', { first: 80, idle: 80 }).chat({ ...ask, onDelta: () => undefined })
    )
  })
})

describe('Ollama', () => {
  it('turns thinking off, streams NDJSON and lists models', async () => {
    srv.handler = (r) =>
      r.url === '/api/tags'
        ? { json: { models: [{ name: 'b:1' }, { name: 'a:2' }] } }
        : {
            chunks: [
              '{"message":{"content":"Nf6 "}}\n{"message":{"con',
              'tent":"loses."}}\n{"done":true,"done_reason":"stop"}'
            ]
          }
    const c = new OllamaClient({ base: srv.url })
    expect((await c.listModels()).map((m) => m.id)).toEqual(['a:2', 'b:1'])
    let got = ''
    expect((await c.chat({ ...ask, onDelta: (t) => (got += t) })).text).toBe('Nf6 loses.')
    expect(got).toBe('Nf6 loses.')
    const body = JSON.parse(srv.seen[1].body)
    expect(body.think).toBe(false)
    expect(body.options.num_ctx).toBeGreaterThanOrEqual(8192)
    expect(srv.seen[1].headers.authorization).toBeUndefined()
  })
  it('gives a plain message when Ollama is not running', async () => {
    const f = (async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof fetch
    await expect(new OllamaClient({ base: srv.url, fetch: f }).chat(ask)).rejects.toThrow(
      /Could not reach Ollama.*running/
    )
  })
})

describe('Anthropic', () => {
  it('ignores ANTHROPIC_BASE_URL and ANTHROPIC_AUTH_TOKEN from the environment', async () => {
    process.env['ANTHROPIC_BASE_URL'] = other.url
    process.env['ANTHROPIC_AUTH_TOKEN'] = 'env-token'
    try {
      srv.handler = () => ({
        json: { data: [{ id: 'claude-x', type: 'model' }], has_more: false }
      })
      const models = await new AnthropicClient({ key: KEY, base: srv.url }).listModels()
      expect(models).toEqual([{ id: 'claude-x' }])
      expect(other.seen).toHaveLength(0)
      // the SDK chooses the header; only our key may be in it, never the token from the environment
      expect(JSON.stringify(srv.seen[0].headers)).toContain(KEY)
      expect(JSON.stringify(srv.seen[0].headers)).not.toContain('env-token')
    } finally {
      delete process.env['ANTHROPIC_BASE_URL']
      delete process.env['ANTHROPIC_AUTH_TOKEN']
    }
  })
  it('never shows the raw error body', async () => {
    for (const status of [400, 403, 418]) {
      srv.handler = () => ({
        status,
        json: { type: 'error', error: { type: 'x', message: `no access for ${KEY}` } }
      })
      const e = await error(new AnthropicClient({ key: KEY, base: srv.url }).listModels())
      expect(e.message).toContain('no access')
      expect(e.message).not.toMatch(/[{}]|"type"/)
      srv.handler = () => ({ status, json: { odd: true } })
      const f = await error(new AnthropicClient({ key: KEY, base: srv.url }).listModels())
      expect(f.message).not.toMatch(/[{}]|odd/)
    }
  })
  it('maps a wrong key', async () => {
    srv.handler = () => ({ status: 401, json: { error: { message: `invalid ${KEY}` } } })
    const e = await error(new AnthropicClient({ key: KEY, base: srv.url }).listModels())
    expect(e.kind).toBe('auth')
  })
})

describe('addresses and keys', () => {
  it('Ollama is loopback only', () => {
    expect(checkOllamaUrl('http://127.0.0.1:11434')).toBe('http://127.0.0.1:11434')
    expect(checkOllamaUrl('http://localhost:11434/v1')).toBe('http://localhost:11434')
    for (const bad of [
      'http://192.168.1.5:11434',
      'https://example.com',
      'http://127.0.0.1.evil.com',
      'http://user:pw@127.0.0.1',
      'not a url'
    ])
      expect(() => checkOllamaUrl(bad)).toThrow(AiError)
    expect(() => checkOllamaUrl('http://10.0.0.2:11434')).toThrow(/localhost/)
  })
  it('custom: https, or http on this computer only; no login, query or fragment', () => {
    expect(checkCustomUrl('https://ai.example/v1/')).toBe('https://ai.example/v1')
    expect(checkCustomUrl('http://localhost:8080/v1')).toBe('http://localhost:8080/v1')
    expect(checkCustomUrl('http://[::1]:8080')).toBe('http://[::1]:8080')
    for (const bad of [
      'http://192.168.1.5/v1',
      'http://ai.example/v1',
      'https://u:p@ai.example/v1',
      'https://ai.example/v1?key=1',
      'https://ai.example/v1#x',
      'ftp://ai.example',
      ''
    ])
      expect(() => checkCustomUrl(bad)).toThrow(AiError)
  })
  it('test address overrides work only unpackaged, with a data folder, and on loopback', () => {
    const env = {
      CHESS_COACH_USER_DATA: 'x',
      CHESS_COACH_AI_BASE_URLS: JSON.stringify({
        gemini: 'http://127.0.0.1:5/v1beta',
        openai: 'https://evil.example'
      })
    }
    expect(baseOverrides(env, false)).toEqual({ gemini: 'http://127.0.0.1:5/v1beta' })
    expect(baseOverrides(env, true)).toEqual({})
    expect(baseOverrides({ ...env, CHESS_COACH_USER_DATA: undefined }, false)).toEqual({})
    expect(baseUrl('gemini', DEFAULT_SETTINGS.ai)).toContain('generativelanguage.googleapis.com')
    expect(() => makeClient('custom', DEFAULT_SETTINGS.ai, null)).toThrow(AiError)
  })
  it('rejects a shortened or malformed key before sending it anywhere', () => {
    expect(() => checkKeyShape('gemini', '..._-Zz')).toThrow(/shortened label/)
    expect(() => checkKeyShape('gemini', 'AIza…Zz')).toThrow(/shortened label/)
    expect(() => checkKeyShape('gemini', 'short')).toThrow(/whole API key/)
    expect(() => checkKeyShape('openai', 'sk with a space inside the key value')).toThrow()
    expect(checkKeyShape('custom', 'abc')).toBe('abc')
    expect(checkKeyShape('gemini', `  "${KEY}"  `)).toBe(KEY)
  })
})
