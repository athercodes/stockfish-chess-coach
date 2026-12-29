// The Anthropic API through its SDK: model list and plain chat. The coach's tool loop is in
// coach/anthropic-api.ts and uses the same client settings.
import Anthropic from '@anthropic-ai/sdk'
import type { Fetch } from './http'
import {
  AiError,
  finishAnswer,
  scrub,
  type AiClient,
  type ChatRequest,
  type ChatResult,
  type ModelInfo
} from './types'

/**
 * The SDK would otherwise read ANTHROPIC_BASE_URL and ANTHROPIC_AUTH_TOKEN from the environment and
 * follow redirects: the address is always given, and redirects are refused.
 */
export function anthropicSdk(apiKey: string, baseURL: string, doFetch: Fetch = fetch): Anthropic {
  return new Anthropic({
    apiKey,
    authToken: null,
    baseURL,
    maxRetries: 1,
    timeout: 120_000,
    fetch: ((url: Parameters<Fetch>[0], init?: RequestInit) =>
      doFetch(url, { ...init, redirect: 'error' })) as Fetch
  })
}

export function anthropicError(e: unknown, key: string): AiError {
  if (e instanceof AiError) return e
  const status = (e as { status?: number })?.status
  const cause = (e as { cause?: unknown })?.cause
  const deeper = (cause as { cause?: unknown })?.cause
  const raw = [e, cause, deeper].map((x) => (x instanceof Error ? x.message : '')).join(' ')
  const mk = (m: string, k: AiError['kind']): AiError => new AiError(m, k, { status })
  // the SDK's own message holds the raw response body: show only the provider's sentence
  const body = (e as { error?: { error?: { message?: unknown }; message?: unknown } })?.error
  const said = String(body?.error?.message ?? body?.message ?? '')
  const detail = scrub(said || (status === undefined && e instanceof Error ? e.message : ''), key)
  if (status === 401)
    return mk(
      'The API key was rejected. Check the key in Settings (it must be an Anthropic API key with billing set up).',
      'auth'
    )
  if (status === 403)
    return mk(
      `Anthropic refused this request${detail ? `: ${detail}` : ''}. Check the account in the Anthropic Console.`,
      'config'
    )
  if (status === 404)
    return mk('The model was not found. Check the model name in Settings.', 'model')
  if (status === 402 || (status === 400 && /credit|balance|billing/i.test(raw)))
    return mk('The API account has no credit left. Add credit in the Anthropic Console.', 'quota')
  if (status === 429)
    return mk('The API is rate-limiting this key right now. Wait a little and try again.', 'rate')
  if (status !== undefined && status >= 500)
    return mk('The Anthropic API had a problem. Try again in a moment.', 'server')
  if (/redirect/i.test(raw))
    return mk('Anthropic answered with a redirect, which is refused to protect your key.', 'config')
  if (
    status === undefined &&
    /ENOTFOUND|ECONNREFUSED|ETIMEDOUT|fetch failed|connection|network|timed out/i.test(raw)
  )
    return mk('Could not reach the Anthropic API. Check your internet connection.', 'offline')
  if (status !== undefined)
    return mk(`Anthropic returned an error (${status})${detail ? `: ${detail}` : ''}.`, 'config')
  return mk(detail || 'Anthropic did not answer. Please try again.', 'server')
}

export class AnthropicClient implements AiClient {
  constructor(private readonly o: { key: string; base: string; fetch?: Fetch }) {}

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    try {
      const page = await anthropicSdk(this.o.key, this.o.base, this.o.fetch).models.list(
        { limit: 100 },
        { signal }
      )
      return page.data.map((m) => ({ id: m.id }))
    } catch (e) {
      throw anthropicError(e, this.o.key)
    }
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    try {
      const system = req.messages
        .filter((m) => m.role === 'system')
        .map((m) => m.content)
        .join('\n\n')
      const stream = anthropicSdk(this.o.key, this.o.base, this.o.fetch).messages.stream(
        {
          model: req.model,
          max_tokens: req.maxTokens,
          ...(system ? { system } : {}),
          messages: req.messages
            .filter((m) => m.role !== 'system')
            .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }))
        },
        { signal: req.signal }
      )
      let text = ''
      stream.on('text', (d) => {
        text += d
        req.onDelta?.(d)
      })
      const msg = await stream.finalMessage()
      if (!text) text = msg.content.map((b) => (b.type === 'text' ? b.text : '')).join('')
      return finishAnswer(
        'Anthropic',
        text,
        msg.stop_reason === 'max_tokens' ? 'length' : 'stop',
        req.onDelta
      )
    } catch (e) {
      throw anthropicError(e, this.o.key)
    }
  }
}

/** Sonnet first, then Haiku, then the rest; the API lists the newest first. */
export function rankAnthropic(models: ModelInfo[]): string[] {
  const rank = (id: string): number => (/sonnet/i.test(id) ? 0 : /haiku/i.test(id) ? 1 : 2)
  return models.map((m) => m.id).sort((a, b) => rank(a) - rank(b))
}
