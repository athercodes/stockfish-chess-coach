// "Save and test": one call that checks the key, lists the models, gets a small real answer and saves
// key, provider, model and consent together. Also the other things that need a ready client.
import {
  CONSENT_VERSION,
  PROVIDER_INFO,
  isKeyProvider,
  needsConsent,
  type AiKeyProvider
} from '../../shared/ai-providers'
import type { AiProviderId, AiSettings, DeepPartial, Settings } from '../../shared/types'
import type { AiTestResult } from '../../shared/ipc'
import {
  baseUrl,
  candidateModels,
  checkKeyShape,
  keyOrigin,
  makeClient,
  type BaseOverrides,
  type ClientOptions,
  type HttpProvider
} from './registry'
import { AiError, REMOTE_MAX_TOKENS, type AiClient, type ModelInfo } from './types'

export interface AiDeps {
  settings: {
    get(): Promise<Settings>
    set(patch: DeepPartial<Settings>): Promise<Settings>
  }
  secrets: {
    readonly encryptionAvailable: boolean
    get(p: AiKeyProvider, origin: string): Promise<string | null>
    set(p: AiKeyProvider, key: string, origin: string): Promise<void>
    has(p: AiKeyProvider, origin?: string): Promise<boolean>
  }
  overrides?: BaseOverrides
  client?: ClientOptions
  /** Claude Code: does it start? No question is sent. */
  probeClaude?: () => Promise<{ ok: boolean; detail: string }>
}

export interface AiTarget {
  provider: AiProviderId
  key?: string
  url?: string
}

export interface SaveAndTest extends AiTarget {
  model?: string
  consent: boolean
}

export const TEST_MESSAGES = [
  {
    role: 'system' as const,
    content: 'You are a chess coach. Answer in one short sentence of plain English.'
  },
  { role: 'user' as const, content: 'In one sentence: why is 1. e4 a good first move?' }
]

const withUrl = (ai: AiSettings, t: AiTarget): AiSettings => {
  const url = t.url?.trim()
  if (url && t.provider === 'custom') return { ...ai, customUrl: url }
  if (url && t.provider === 'ollama') return { ...ai, ollamaUrl: url }
  return ai
}

/** Client for a typed (not yet saved) or stored key. Throws AiError when the key is missing. */
async function prepare(
  d: AiDeps,
  t: AiTarget
): Promise<{
  p: HttpProvider
  ai: AiSettings
  client: AiClient
  typed: string | null
  origin: string
}> {
  const p = t.provider as HttpProvider
  const ai = withUrl((await d.settings.get()).ai, t)
  const origin = new URL(baseUrl(p, ai, d.overrides)).origin
  let typed: string | null = null
  let key: string | null = null
  if (isKeyProvider(p)) {
    typed = t.key?.trim() ? checkKeyShape(p, t.key) : null
    if (typed && !d.secrets.encryptionAvailable)
      throw new AiError(
        'Secure storage is not available on this system, so a key cannot be saved safely.',
        'config'
      )
    key = typed ?? (await d.secrets.get(p, origin))
    // a server of your own may need no key at all
    if (!key && p !== 'custom') throw new AiError('Paste your API key first.', 'auth')
  }
  return { p, ai, client: makeClient(p, ai, key, d.overrides, d.client), typed, origin }
}

export async function listProviderModels(d: AiDeps, t: AiTarget): Promise<ModelInfo[]> {
  if (t.provider === 'none' || t.provider === 'claude-code') return []
  return (await prepare(d, t)).client.listModels()
}

const failed = (
  stage: AiTestResult['stage'],
  message: string,
  over: Partial<AiTestResult> = {}
): AiTestResult => ({ ok: false, stage, model: '', models: [], message, saved: false, ...over })

/** errors after which another model may well answer */
const tryNext = (e: AiError): boolean =>
  ['model', 'empty', 'cutoff', 'quota', 'rate'].includes(e.kind) ||
  e.status === 403 ||
  e.status === 503

export const CANCELLED_TEST = 'Cancelled. Nothing was saved.'

/** `signal`: the user's Cancel. After it nothing is saved, whatever still arrives. */
export async function saveAndTest(
  d: AiDeps,
  req: SaveAndTest,
  signal?: AbortSignal
): Promise<AiTestResult> {
  const cancelled = (): AiTestResult => failed('answer', CANCELLED_TEST)
  const provider = req.provider
  if (provider === 'none') {
    await d.settings.set({ ai: { provider } })
    return {
      ok: true,
      stage: 'done',
      model: '',
      models: [],
      message: 'AI is switched off.',
      saved: true
    }
  }
  if (provider === 'claude-code') {
    const r = (await d.probeClaude?.()) ?? { ok: false, detail: 'Claude Code cannot be checked.' }
    if (signal?.aborted) return cancelled()
    if (!r.ok) return failed('key', r.detail)
    await d.settings.set({ ai: { provider } })
    return {
      ok: true,
      stage: 'done',
      model: '',
      models: [],
      saved: true,
      message: `Saved. ${r.detail} No question was sent to test it.`
    }
  }
  if (needsConsent(provider) && !req.consent)
    return failed('key', 'Tick the box that says what is sent, then press “Save and test”.')

  let ready: Awaited<ReturnType<typeof prepare>>
  let models: ModelInfo[]
  try {
    ready = await prepare(d, req)
    models = await ready.client.listModels(signal)
  } catch (e) {
    if (signal?.aborted) return cancelled()
    if (!(e instanceof AiError)) throw e
    return failed('key', e.message)
  }
  const { p, ai, client, typed, origin } = ready
  const chosen = req.model?.trim()
  let candidates = chosen ? [chosen] : []
  if (!chosen) {
    // the model used so far first (if it still exists), then the ranked ones
    const stored = ai.models[p]
    const usable = stored && (models.length === 0 || models.some((m) => m.id === stored))
    candidates = [...new Set([...(usable ? [stored] : []), ...candidateModels(p, models)])].slice(
      0,
      3
    )
  }
  if (signal?.aborted) return cancelled()
  // a custom server without a model list has not seen the key yet: the answer decides
  const listed = !(p === 'custom' && models.length === 0)

  const save = async (model: string): Promise<void> => {
    if (typed && isKeyProvider(p)) await d.secrets.set(p, typed, origin)
    await d.settings.set({
      ai: {
        provider: p,
        models: { [p]: model },
        ...(p === 'custom' ? { customUrl: ai.customUrl.trim() } : {}),
        ...(p === 'ollama' ? { ollamaUrl: ai.ollamaUrl.trim() } : {}),
        ...(needsConsent(p) ? { consent: { [p]: CONSENT_VERSION } } : {})
      }
    })
  }

  if (candidates.length === 0) {
    if (listed) await save(ai.models[p] ?? '')
    return failed(
      'models',
      p === 'ollama'
        ? 'Ollama is running but has no models. Download one with “ollama pull”, then test again.'
        : p === 'custom'
          ? 'This server has no model list. Type the model name and press “Save and test” again.'
          : `${PROVIDER_INFO[p].name} offered no models for this key. Try again later.`,
      { models, saved: listed }
    )
  }

  let error: AiError | null = null
  /** a model that exists, though it gave no answer */
  let existing = ''
  let allBusy = true
  for (const model of candidates) {
    try {
      const r = await client.chat({
        model,
        messages: TEST_MESSAGES,
        maxTokens: p === 'ollama' ? 1024 : REMOTE_MAX_TOKENS,
        signal
      })
      if (signal?.aborted) return cancelled()
      await save(model)
      return {
        ok: true,
        stage: 'done',
        model,
        models,
        sample: r.text,
        saved: true,
        message: 'It works. Saved.'
      }
    } catch (e) {
      if (signal?.aborted) return cancelled()
      if (!(e instanceof AiError)) throw e
      error = e
      allBusy &&= e.status === 503
      if (e.kind !== 'model') existing ||= model
      if (!tryNext(e)) break
    }
  }
  const e = error as AiError
  const accepted = listed
    ? e.kind !== 'auth'
    : ['model', 'empty', 'cutoff', 'quota', 'rate'].includes(e.kind) && e.status !== 404
  // never remember a model the provider says it does not have
  const model = existing
  if (!accepted) return failed(e.kind === 'auth' ? 'key' : 'answer', e.message, { models, model })
  await save(model)
  const kept = typed ? 'The key was accepted and saved' : 'The settings were saved'
  const who = p === 'gemini' ? 'Google' : PROVIDER_INFO[p].name
  return failed(
    'answer',
    allBusy
      ? `${typed ? 'Your key is saved' : 'The settings were saved'}, but ${who} is busy right now. ${e.message}`
      : `${kept}, but the test question got no answer. ${e.message}`,
    { models, model, saved: true }
  )
}

export interface AiStatus {
  ok: boolean
  detail: string
}

/** Is the chosen provider ready to answer? (Nothing is sent.) */
export async function providerStatus(d: AiDeps): Promise<AiStatus> {
  const { ai } = await d.settings.get()
  const p = ai.provider
  if (p === 'none' || p === 'claude-code')
    return { ok: false, detail: 'No AI is set up yet. Choose one in Settings, under “Your AI”.' }
  const name = PROVIDER_INFO[p].name
  const again = (why: string): AiStatus => ({
    ok: false,
    detail: `${why} Open Settings and press “Save and test”.`
  })
  try {
    if (needsConsent(p) && ai.consent[p] && ai.consent[p] !== CONSENT_VERSION)
      return {
        ok: false,
        detail: `The agreement text for ${name} has changed. Open Settings, tick the box again and press Save and test.`
      }
    if (needsConsent(p) && ai.consent[p] !== CONSENT_VERSION)
      return again(`${name} is not set up yet.`)
    if (
      isKeyProvider(p) &&
      p !== 'custom' &&
      !(await d.secrets.has(p, keyOrigin(p, ai, d.overrides)))
    )
      return again(`No ${name} key is stored.`)
    baseUrl(p, ai, d.overrides)
  } catch (e) {
    if (e instanceof AiError) return again(e.message)
    throw e
  }
  if (!ai.models[p]) return again('No model is chosen yet.')
  return {
    ok: true,
    detail: `${p === 'custom' ? 'Your server' : name} (${ai.models[p]}) answers, using facts the engine computes first.`
  }
}

/** The chosen provider, ready for a question. Throws AiError with what is missing. */
export async function activeClient(
  d: AiDeps
): Promise<{ client: AiClient; model: string; provider: HttpProvider }> {
  const status = await providerStatus(d)
  if (!status.ok) throw new AiError(status.detail, 'config')
  const { ai } = await d.settings.get()
  const p = ai.provider as HttpProvider
  const key = isKeyProvider(p) ? await d.secrets.get(p, keyOrigin(p, ai, d.overrides)) : null
  return {
    client: makeClient(p, ai, key, d.overrides, d.client),
    model: ai.models[p] as string,
    provider: p
  }
}
