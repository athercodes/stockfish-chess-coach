// Google Gemini, OpenAI, OpenRouter and any other OpenAI-compatible address.
import {
  readLines,
  request,
  requestJson,
  httpError,
  type Call,
  type Fetch,
  type Timeouts
} from './http'
import {
  AiError,
  finishAnswer,
  thinkFilter,
  type AiClient,
  type ChatRequest,
  type ChatResult,
  type ModelInfo
} from './types'

export type CompatKind = 'gemini' | 'openai' | 'openrouter' | 'custom'

export interface CompatOptions {
  kind: CompatKind
  name: string
  /** API root without a trailing slash (Gemini: …/v1beta) */
  base: string
  key: string | null
  fetch?: Fetch
  timeouts?: Timeouts
}

const DEFAULT_TIMEOUTS: Timeouts = { first: 90_000, idle: 60_000 }

/** Gemini models that refused reasoning_effort, remembered for this run of the app. */
const noEffort = new Set<string>()

const NOT_CHAT =
  /embed|tts|whisper|audio|realtime|image|imagen|moderation|transcribe|search|dall-e|davinci|babbage|sora|veo|aqa|live|robotics|computer-use|guard/i

/** Filtering must never leave the picker empty. */
const keep = <T>(all: T[], ok: (x: T) => boolean): T[] => {
  const out = all.filter(ok)
  return out.length ? out : all
}

interface Chunk {
  error?: unknown
  choices?: {
    delta?: { content?: unknown }
    message?: { content?: unknown }
    finish_reason?: string | null
  }[]
}

const textOf = (c: unknown): string =>
  typeof c === 'string'
    ? c
    : Array.isArray(c)
      ? c.map((p) => String((p as { text?: unknown }).text ?? '')).join('')
      : ''

export class CompatClient implements AiClient {
  constructor(private readonly o: CompatOptions) {}

  private call(signal?: AbortSignal): Call {
    return {
      name: this.o.name,
      key: this.o.key,
      fetch: this.o.fetch ?? fetch,
      signal,
      timeouts: this.o.timeouts ?? DEFAULT_TIMEOUTS
    }
  }

  private headers(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      ...(this.o.key ? { Authorization: `Bearer ${this.o.key}` } : {})
    }
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    if (this.o.kind === 'gemini') return this.listGemini(signal)
    // OpenRouter's model list needs no key, so it does not prove the key: ask about the key itself
    if (this.o.kind === 'openrouter')
      await requestJson(this.call(signal), `${this.o.base}/key`, { headers: this.headers() })
    let j: {
      data?: {
        id?: string
        pricing?: { prompt?: string; completion?: string }
        architecture?: { output_modalities?: string[] }
      }[]
    }
    try {
      j = await requestJson(
        this.call(signal),
        `${this.o.base}/models`,
        { headers: this.headers() },
        () => ({
          notFound: new AiError('No model list at this address.', 'config', { status: 404 })
        })
      )
    } catch (e) {
      // a custom server without /models is fine: the user types the model name
      if (this.o.kind === 'custom' && e instanceof AiError && [404, 405].includes(e.status ?? 0))
        return []
      throw e
    }
    const all = (j.data ?? []).filter((m) => typeof m.id === 'string' && m.id)
    if (this.o.kind === 'openrouter') {
      const perMillion = (v?: string): string => `$${Number((Number(v) * 1e6).toPrecision(3))}`
      return keep(all, (m) => m.architecture?.output_modalities?.includes('text') ?? true).map(
        (m) => {
          const { prompt, completion } = m.pricing ?? {}
          const free = (m.id as string).endsWith(':free') || (prompt === '0' && completion === '0')
          const priced = !free && Number(prompt) >= 0 && Number(completion) >= 0
          return {
            id: m.id as string,
            free,
            ...(priced
              ? { price: `${perMillion(prompt)} in, ${perMillion(completion)} out per million` }
              : {})
          }
        }
      )
    }
    const list = this.o.kind === 'openai' ? keep(all, (m) => !NOT_CHAT.test(m.id as string)) : all
    return list.map((m) => ({ id: m.id as string })).sort((a, b) => a.id.localeCompare(b.id))
  }

  private async listGemini(signal?: AbortSignal): Promise<ModelInfo[]> {
    const all: { name?: string; supportedGenerationMethods?: string[] }[] = []
    let page = ''
    for (let i = 0; i < 20; i++) {
      const j = await requestJson<{ models?: typeof all; nextPageToken?: string }>(
        this.call(signal),
        `${this.o.base}/models?pageSize=1000${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`,
        { headers: { 'x-goog-api-key': this.o.key ?? '' } }
      )
      all.push(...(j.models ?? []))
      page = j.nextPageToken ?? ''
      if (!page) break
    }
    const named = all.filter((m) => m.name)
    const chat = keep(named, (m) => !!m.supportedGenerationMethods?.includes('generateContent'))
    const ids = chat.map((m) => (m.name as string).replace(/^models\//, ''))
    return keep(ids, (id) => !NOT_CHAT.test(id))
      .sort()
      .map((id) => ({ id }))
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const effortKey = `${this.o.base} ${req.model}`
    const effort = this.o.kind === 'gemini' && !noEffort.has(effortKey)
    try {
      return await this.send(req, effort)
    } catch (e) {
      if (!effort || !(e instanceof EffortRefused)) throw e
      noEffort.add(effortKey)
      return this.send(req, false)
    }
  }

  private async send(req: ChatRequest, effort: boolean): Promise<ChatResult> {
    const stream = !!req.onDelta
    const body = {
      model: req.model,
      messages: req.messages,
      stream,
      // reasoning models of OpenAI reject max_tokens; no temperature for anyone
      [this.o.kind === 'openai' ? 'max_completion_tokens' : 'max_tokens']: req.maxTokens,
      ...(effort ? { reasoning_effort: 'low' } : {})
    }
    const call = this.call(req.signal)
    // the raw error body is needed once, to see whether it is reasoning_effort that was refused
    let refused = false
    const spy: Fetch = async (url, init) => {
      const res = await call.fetch(url, init)
      if (res.status === 400 && effort) {
        const t = await res
          .clone()
          .text()
          .catch(() => '')
        refused = /reasoning.?effort|thinking/i.test(t)
      }
      return res
    }
    let r
    try {
      r = await request({ ...call, fetch: spy }, `${this.o.base}${this.chatPath()}`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(body)
      })
    } catch (e) {
      if (refused) throw new EffortRefused()
      throw e
    }

    const think = thinkFilter()
    let text = ''
    let finish: string | null | undefined
    let ended = false
    const add = (piece: string): void => {
      // leading blank space (left over from a think block) is not part of the answer
      const out = text ? think.push(piece) : think.push(piece).replace(/^\s+/, '')
      if (!out) return
      text += out
      req.onDelta?.(out)
    }
    const take = (j: Chunk): void => {
      if (Array.isArray(j)) j = j[0] as Chunk
      if (j.error) {
        const e = j.error as { code?: unknown }
        const code = typeof e.code === 'number' && e.code >= 400 ? e.code : 500
        throw httpError(call, code, JSON.stringify({ error: j.error }))
      }
      const c = j.choices?.[0]
      if (!c) return
      add(textOf(c.delta?.content ?? c.message?.content))
      if (c.finish_reason) finish = c.finish_reason
    }

    try {
      const type = r.res.headers.get('content-type') ?? ''
      if (stream && !/application\/json/i.test(type)) {
        let data: string[] = []
        const flush = (): boolean => {
          const d = data.join('\n').trim()
          data = []
          if (d === '[DONE]') {
            ended = true
            return false
          }
          if (!d) return true
          let j: Chunk
          try {
            j = JSON.parse(d) as Chunk
          } catch {
            return true
          }
          take(j)
          return true
        }
        await readLines(r, (line) => {
          if (line === '') return flush()
          if (line.startsWith(':')) return true
          if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
          return true
        })
        flush()
        // the connection closed without a finish reason: what arrived is incomplete
        if (!finish && !ended && text) finish = 'length'
      } else {
        let j: Chunk
        try {
          j = JSON.parse(await r.res.text()) as Chunk
        } catch (e) {
          if (e instanceof SyntaxError)
            throw new AiError(
              `${this.o.name} sent an answer that could not be read. Check the address.`
            )
          throw e
        }
        take(j)
      }
    } catch (e) {
      throw r.fail(e)
    } finally {
      r.done()
    }
    const rest = think.end()
    if (rest) {
      text += rest
      req.onDelta?.(rest)
    }
    if (finish === 'content_filter' && !text.trim())
      throw new AiError(`${this.o.name} blocked the answer. Ask in another way.`, 'empty')
    return finishAnswer(this.o.name, text, finish === 'length' ? 'length' : 'stop', req.onDelta)
  }

  private chatPath(): string {
    return this.o.kind === 'gemini' ? '/openai/chat/completions' : '/chat/completions'
  }
}

class EffortRefused extends Error {}

// ---------- choosing a model when the user has not ----------

const version = (id: string): number => {
  const m = /(?:gemini|gemma|gpt|o)-?(\d+(?:\.\d+)?)/i.exec(id)
  return m ? Number(m[1]) : 0
}
const unstable = (id: string): number => (/preview|exp|beta|\d{4}-\d{2}-\d{2}/i.test(id) ? 1 : 0)

/**
 * Model ids in the order in which "Save and test" tries them. No names are built in: only family words.
 * Gemini: stable first, Flash family before others before Pro, newest version first, Flash before Flash-Lite.
 */
export function rankModels(kind: CompatKind, models: ModelInfo[]): string[] {
  const ids = models.map((m) => m.id)
  const by = (score: (id: string) => number[]): string[] =>
    [...ids].sort((a, b) => {
      const x = score(a)
      const y = score(b)
      for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i]
      return a.length - b.length || a.localeCompare(b)
    })
  if (kind === 'gemini')
    return by((id) => [
      /gemini/i.test(id) ? 0 : 1,
      unstable(id),
      /flash/i.test(id) ? 0 : /pro/i.test(id) ? 2 : 1,
      -version(id),
      /lite/i.test(id) ? 1 : 0
    ])
  if (kind === 'openai')
    return by((id) => [
      /^(gpt|o\d)/i.test(id) ? 0 : 1,
      /codex|instruct|chat-latest|-pro\b|deep-research/i.test(id) ? 1 : 0,
      unstable(id),
      -version(id),
      /mini/i.test(id) ? 0 : /nano/i.test(id) ? 2 : 1
    ])
  const usable = ids.filter((id) => !NOT_CHAT.test(id))
  const pool = usable.length ? usable : ids
  if (kind === 'openrouter') {
    const free = new Set(models.filter((m) => m.free).map((m) => m.id))
    return [...pool].sort((a, b) => (free.has(a) ? 0 : 1) - (free.has(b) ? 0 : 1))
  }
  return pool
}
