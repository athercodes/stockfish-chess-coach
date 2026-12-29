// Where each provider lives, which address a key may be used with, and how to build its client.
import { PROVIDER_INFO, type AiKeyProvider } from '../../shared/ai-providers'
import type { AiProviderId, AiSettings } from '../../shared/types'
import { AnthropicClient, rankAnthropic } from './anthropic'
import type { Fetch, Timeouts } from './http'
import { OllamaClient } from './ollama'
import { CompatClient, rankModels } from './openai-compat'
import { AiError, type AiClient, type ModelInfo } from './types'

export type HttpProvider = Exclude<AiProviderId, 'none' | 'claude-code'>

const HOSTS = {
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  openrouter: 'https://openrouter.ai/api/v1'
} as const

export type BaseOverrides = Partial<Record<keyof typeof HOSTS, string>>

const LOOPBACK = ['127.0.0.1', 'localhost', '::1']

function parseAddress(raw: string, what: string): URL {
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    throw new AiError(`${what} is not a valid web address.`, 'config')
  }
  if (u.username || u.password)
    throw new AiError(`${what} must not contain a user name or password.`, 'config')
  return u
}

const isLoopback = (u: URL): boolean => LOOPBACK.includes(u.hostname.replace(/^\[|\]$/g, ''))

/** Ollama may only be reached on this computer. Returns its origin. */
export function checkOllamaUrl(raw: string): string {
  const u = parseAddress(raw, 'The Ollama address')
  if (u.protocol !== 'http:' || !isLoopback(u))
    throw new AiError(
      'For privacy the Ollama address must be http://127.0.0.1 or localhost.',
      'config'
    )
  return u.origin
}

/** A custom address: https, or http on this computer; no login, query or fragment. */
export function checkCustomUrl(raw: string): string {
  const u = parseAddress(raw, 'The address')
  if (u.search || u.hash || /[?#]/.test(raw))
    throw new AiError('The address must not contain “?” or “#”.', 'config')
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopback(u)))
    throw new AiError(
      'The address must start with https:// unless it is on this computer.',
      'config'
    )
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`
}

/**
 * Test servers: honoured only in an unpackaged app that was given its own data folder, and only
 * for addresses on this computer.
 */
export function baseOverrides(
  env: Record<string, string | undefined>,
  isPackaged: boolean
): BaseOverrides {
  if (isPackaged || !env['CHESS_COACH_USER_DATA']) return {}
  try {
    const j = JSON.parse(env['CHESS_COACH_AI_BASE_URLS'] ?? '{}') as Record<string, unknown>
    const out: BaseOverrides = {}
    for (const k of Object.keys(HOSTS) as (keyof typeof HOSTS)[]) {
      const v = j[k]
      if (typeof v === 'string' && isLoopback(new URL(v))) out[k] = v.replace(/\/+$/, '')
    }
    return out
  } catch {
    return {}
  }
}

export function baseUrl(p: HttpProvider, ai: AiSettings, over: BaseOverrides = {}): string {
  if (p === 'custom') return checkCustomUrl(ai.customUrl)
  if (p === 'ollama') return checkOllamaUrl(ai.ollamaUrl)
  return over[p] ?? HOSTS[p]
}

/** A stored key is only ever used with the origin it was saved for. */
export function keyOrigin(p: AiKeyProvider, ai: AiSettings, over: BaseOverrides = {}): string {
  return new URL(baseUrl(p, ai, over)).origin
}

export interface ClientOptions {
  fetch?: Fetch
  timeouts?: Timeouts
}

export function makeClient(
  p: HttpProvider,
  ai: AiSettings,
  key: string | null,
  over: BaseOverrides = {},
  o: ClientOptions = {}
): AiClient {
  const base = baseUrl(p, ai, over)
  if (p === 'ollama') return new OllamaClient({ base, ...o })
  if (p === 'anthropic') return new AnthropicClient({ key: key ?? '', base, fetch: o.fetch })
  return new CompatClient({ kind: p, name: PROVIDER_INFO[p].name, base, key, ...o })
}

export function candidateModels(p: HttpProvider, models: ModelInfo[]): string[] {
  if (p === 'anthropic') return rankAnthropic(models)
  if (p === 'ollama') return models.map((m) => m.id)
  return rankModels(p, models)
}

/** Catches the usual copy mistakes before the key is sent anywhere. */
export function checkKeyShape(p: AiKeyProvider, raw: string): string {
  const key = raw.trim().replace(/^["']|["']$/g, '')
  if (/…|\.\.\./.test(key))
    throw new AiError(
      'That is the shortened label from the key list. Use the copy icon to copy the whole key.',
      'auth'
    )
  const min = p === 'custom' ? 1 : 20
  if (/[^\x21-\x7e]/.test(key) || key.length < min || key.length > 400)
    throw new AiError(
      'That does not look like a whole API key (no spaces, nothing cut off).',
      'auth'
    )
  return key
}
