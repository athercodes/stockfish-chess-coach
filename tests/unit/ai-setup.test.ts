import { CONSENT_VERSION } from '../../src/shared/ai-providers'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { providerStatus, saveAndTest, type AiDeps } from '../../src/main/ai/setup'
import { SettingsStore } from '../../src/main/storage/settings'
import type { AiKeyProvider } from '../../src/shared/ai-providers'
import {
  answer,
  fakeServer,
  type FakeServer,
  type Seen,
  type Reply
} from '../helpers/fake-ai-server'

const KEY = 'AIza' + 'FAKEKEYFAKEKEYFAKEKEYFAKEKEY12345'
const gm = (name: string): unknown => ({
  name: `models/${name}`,
  supportedGenerationMethods: ['generateContent']
})
const list: Reply = {
  json: {
    models: ['gemini-9-pro', 'gemini-9-flash', 'gemini-9-flash-lite', 'gemini-8-flash'].map(gm)
  }
}

let srv: FakeServer
beforeAll(async () => {
  srv = await fakeServer()
})
afterAll(() => srv.close())
beforeEach(() => {
  srv.seen.length = 0
})

function deps(): AiDeps & {
  keys: Map<AiKeyProvider, { key: string; origin: string }>
  dir: string
} {
  const dir = mkdtempSync(join(tmpdir(), 'cc-ai-'))
  const keys = new Map<AiKeyProvider, { key: string; origin: string }>()
  return {
    dir,
    keys,
    settings: new SettingsStore(dir),
    secrets: {
      encryptionAvailable: true,
      get: async (p, o) => (keys.get(p)?.origin === o ? keys.get(p)!.key : null),
      set: async (p, key, origin) => void keys.set(p, { key, origin }),
      has: async (p, o) => !!keys.get(p) && (!o || keys.get(p)!.origin === o)
    },
    overrides: { gemini: `${srv.url}/v1beta`, openai: `${srv.url}/v1` }
  }
}

const chatModels = (): string[] =>
  srv.seen.filter((s) => s.method === 'POST').map((s) => JSON.parse(s.body).model)
const gemini = (chat: (s: Seen) => Reply) => (s: Seen) => (s.method === 'GET' ? list : chat(s))
const req = { provider: 'gemini' as const, key: KEY, consent: true }

describe('save and test', () => {
  it('saves nothing once it was cancelled, even if the answer still arrives', async () => {
    const d = deps()
    const ctl = new AbortController()
    srv.handler = gemini(() => {
      ctl.abort()
      return answer('Too late.')
    })
    const r = await saveAndTest(d, req, ctl.signal)
    expect(r).toMatchObject({ ok: false, saved: false, message: 'Cancelled. Nothing was saved.' })
    expect(d.keys.size).toBe(0)
    expect((await d.settings.get()).ai.provider).toBe('none')
  })

  it('saves key, provider, model and consent in one go, and is then ready', async () => {
    const d = deps()
    srv.handler = gemini(() => answer('It takes the centre.'))
    const r = await saveAndTest(d, req)
    expect(r).toMatchObject({
      ok: true,
      stage: 'done',
      saved: true,
      model: 'gemini-9-flash',
      sample: 'It takes the centre.'
    })
    expect(r.models).toHaveLength(4)
    expect(JSON.stringify(r)).not.toContain(KEY)
    const ai = (await new SettingsStore(d.dir).get()).ai
    expect(ai).toMatchObject({
      provider: 'gemini',
      models: { gemini: 'gemini-9-flash' },
      consent: { gemini: CONSENT_VERSION }
    })
    expect(d.keys.get('gemini')).toEqual({ key: KEY, origin: new URL(srv.url).origin })
    expect(readFileSync(join(d.dir, 'settings.json'), 'utf8')).not.toContain(KEY)
    expect((await providerStatus(d)).ok).toBe(true)
  })

  it('says that the agreement text changed when consent is outdated', async () => {
    const d = deps()
    await saveAndTest(d, req)
    await d.settings.set({ ai: { consent: { gemini: '1' } } })
    expect(await providerStatus(d)).toEqual({
      ok: false,
      detail:
        'The agreement text for Gemini has changed. Open Settings, tick the box again and press Save and test.'
    })
  })

  it('does nothing at all without consent', async () => {
    const d = deps()
    srv.handler = gemini(() => answer('x'))
    const r = await saveAndTest(d, { ...req, consent: false })
    expect(r).toMatchObject({ ok: false, saved: false, stage: 'key' })
    expect(srv.seen).toHaveLength(0)
    expect(d.keys.size).toBe(0)
  })

  it.each([
    ['wrong key', { status: 400, json: [{ error: { message: 'API key not valid' } }] }],
    ['403 at the list', { status: 403, json: { error: { message: 'Verify your account' } } }],
    ['rate limit at the list', { status: 429 }]
  ] as [string, Reply][])('%s: nothing is stored', async (_n, reply) => {
    const d = deps()
    d.keys.set('gemini', { key: 'old', origin: 'o' })
    srv.handler = () => reply
    const r = await saveAndTest(d, req)
    expect(r).toMatchObject({ ok: false, stage: 'key', saved: false })
    expect(d.keys.get('gemini')).toEqual({ key: 'old', origin: 'o' })
    expect((await d.settings.get()).ai.provider).toBe('none')
  })

  it.each([
    ['no such model', { status: 404 }],
    ['empty', answer('')],
    ['cut off', answer('', 'length')],
    ['403', { status: 403 }],
    ['quota', { status: 429 }]
  ] as [string, Reply][])('%s: goes on to the next candidate', async (_n, reply) => {
    const d = deps()
    srv.handler = gemini((s) =>
      JSON.parse(s.body).model === 'gemini-9-flash' ? reply : answer('fine')
    )
    const r = await saveAndTest(d, req)
    expect(r).toMatchObject({ ok: true, model: 'gemini-9-flash-lite' })
    expect(chatModels()).toEqual(['gemini-9-flash', 'gemini-9-flash-lite'])
  })

  it('tries at most three, keeps an accepted key and says which part failed', async () => {
    const d = deps()
    srv.handler = gemini(() => answer(''))
    const r = await saveAndTest(d, req)
    expect(r).toMatchObject({ ok: false, stage: 'answer', saved: true })
    expect(r.message).toMatch(/key was accepted and saved.*empty answer/)
    expect(chatModels()).toHaveLength(3)
    expect(d.keys.get('gemini')?.key).toBe(KEY)
    expect((await d.settings.get()).ai.provider).toBe('gemini')
  })

  it('pressing again after a failure still falls through to a working model', async () => {
    const d = deps()
    let working = ''
    srv.handler = gemini((s) =>
      JSON.parse(s.body).model === working ? answer('fine') : { status: 404 }
    )
    await saveAndTest(d, req)
    // nothing the provider does not have is remembered
    expect((await d.settings.get()).ai.models.gemini).toBe('')
    working = 'gemini-9-flash-lite'
    expect(await saveAndTest(d, req)).toMatchObject({ ok: true, model: working })
    // the model in use is tried first; when it is gone the others still are
    srv.seen.length = 0
    working = 'gemini-9-flash'
    expect(await saveAndTest(d, req)).toMatchObject({ ok: true, model: working })
    expect(chatModels()).toEqual(['gemini-9-flash-lite', 'gemini-9-flash'])
  })

  it('a chosen model is the only one tried, and a server error stops at once', async () => {
    const d = deps()
    srv.handler = gemini(() => ({ status: 503 }))
    expect((await saveAndTest(d, { ...req, model: 'mine' })).message).toMatch(/overloaded/)
    expect(chatModels()).toEqual(['mine'])
    srv.seen.length = 0
    srv.handler = gemini(() => ({ status: 500 }))
    await saveAndTest(d, req)
    expect(chatModels()).toHaveLength(1)
  })

  it('a busy model (503): goes on to the next candidate', async () => {
    const d = deps()
    srv.handler = gemini((s) =>
      JSON.parse(s.body).model === 'gemini-9-flash' ? { status: 503 } : answer('fine')
    )
    expect(await saveAndTest(d, req)).toMatchObject({ ok: true, model: 'gemini-9-flash-lite' })
  })

  it('every candidate busy: says the key is saved and Google is busy', async () => {
    const d = deps()
    srv.handler = gemini(() => ({ status: 503 }))
    const r = await saveAndTest(d, req)
    expect(r).toMatchObject({ ok: false, stage: 'answer', saved: true })
    expect(r.message).toMatch(/key is saved, but Google is busy/)
    expect(chatModels()).toHaveLength(3)
    expect(d.keys.get('gemini')?.key).toBe(KEY)
  })

  it('custom: the stored key is not sent to a changed address', async () => {
    const d = deps()
    const second = await fakeServer((s) =>
      s.method === 'GET' ? { status: 404 } : answer('second')
    )
    srv.handler = (s) => (s.method === 'GET' ? { json: { data: [{ id: 'm' }] } } : answer('first'))
    const base = { provider: 'custom' as const, consent: true }
    await saveAndTest(d, { ...base, key: 'custom-secret', url: `${srv.url}/v1` })
    srv.seen.length = 0
    const r = await saveAndTest(d, { ...base, url: `${second.url}/v1`, model: 'typed' })
    expect(r).toMatchObject({ ok: true, sample: 'second', saved: true })
    for (const s of second.seen) expect(s.headers.authorization).toBeUndefined()
    expect(srv.seen).toHaveLength(0)
    await second.close()
  })

  it('custom without a model list: asks for a name; a refused key saves nothing', async () => {
    const d = deps()
    srv.handler = (s) => (s.method === 'GET' ? { status: 404 } : { status: 401 })
    const base = { provider: 'custom' as const, consent: true, key: 'k', url: `${srv.url}/v1` }
    const none = await saveAndTest(d, base)
    expect(none).toMatchObject({ stage: 'models', saved: false })
    expect(none.message).toMatch(/Type the model name/)
    const bad = await saveAndTest(d, { ...base, model: 'm' })
    expect(bad).toMatchObject({ ok: false, stage: 'key', saved: false })
    expect(d.keys.size).toBe(0)
  })

  it('custom: a plain-http remote address is refused before anything is sent', async () => {
    const r = await saveAndTest(deps(), {
      provider: 'custom',
      consent: true,
      url: 'http://example.com/v1'
    })
    expect(r).toMatchObject({ ok: false, saved: false })
    expect(r.message).toMatch(/https/)
  })

  it('Claude Code is only probed; none switches off', async () => {
    const d = deps()
    d.probeClaude = async () => ({ ok: true, detail: 'Claude Code 2.0 found.' })
    const r = await saveAndTest(d, { provider: 'claude-code', consent: false })
    expect(r.message).toMatch(/No question was sent/)
    expect((await d.settings.get()).ai.provider).toBe('claude-code')
    await saveAndTest(d, { provider: 'none', consent: false })
    expect((await d.settings.get()).ai.provider).toBe('none')
    expect(srv.seen).toHaveLength(0)
  })
})

describe('settings from 0.2.x', () => {
  const load = async (old: unknown): Promise<{ dir: string; store: SettingsStore }> => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-mig-'))
    writeFileSync(join(dir, 'settings.json'), JSON.stringify(old))
    return { dir, store: new SettingsStore(dir) }
  }
  const oldAi = (over: object = {}): object => ({
    provider: 'none',
    ollamaUrl: 'http://127.0.0.1:11434',
    ollamaModel: 'qwen4b-local',
    geminiModel: '',
    geminiNoticeAccepted: false,
    ...over
  })
  const coach = (backend: string): object => ({
    backend,
    claudeCodeModel: 'claude-a',
    apiModel: 'claude-api-model',
    claudePath: ''
  })

  it('the old default coach becomes none', async () => {
    const { store } = await load({ coach: coach('claude-code'), ai: oldAi() })
    const s = await store.get()
    expect(s.ai.provider).toBe('none')
    expect(s.ai.consent).toEqual({})
    expect(s.coach).toEqual({ claudeCodeModel: 'claude-a', claudePath: '' })
  })
  it('a chosen explainer is kept, with its model; the old notice said less, so consent is asked again', async () => {
    const { store } = await load({
      coach: coach('api'),
      ai: oldAi({ provider: 'gemini', geminiModel: 'g-1', geminiNoticeAccepted: true })
    })
    const s = await store.get()
    expect(s.ai.provider).toBe('gemini')
    expect(s.ai.models.gemini).toBe('g-1')
    expect(s.ai.consent).toEqual({})
  })
  it('coach backends api and gemini map across, without inventing consent', async () => {
    const api = await (await load({ coach: coach('api'), ai: oldAi() })).store.get()
    expect(api.ai.provider).toBe('anthropic')
    expect(api.ai.models.anthropic).toBe('claude-api-model')
    expect(api.ai.consent).toEqual({})
    const g = await (await load({ coach: coach('gemini') })).store.get()
    expect(g.ai.provider).toBe('gemini')
  })
  it('runs once: a later choice survives a restart', async () => {
    const { dir, store } = await load({ coach: coach('gemini'), ai: oldAi() })
    await store.set({ ai: { provider: 'none' } })
    expect((await new SettingsStore(dir).get()).ai.provider).toBe('none')
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).not.toMatch(/backend|geminiNotice/)
  })
})
