// The provider-neutral AI layer: one client interface, one error type, plain error texts.

export type AiErrorKind =
  'auth' | 'rate' | 'quota' | 'model' | 'empty' | 'cutoff' | 'offline' | 'server' | 'config'

export class AiError extends Error {
  readonly status?: number
  readonly retryAfterMs?: number
  constructor(
    message: string,
    readonly kind: AiErrorKind = 'server',
    opts: { status?: number; retryAfterMs?: number } = {}
  ) {
    super(message)
    this.name = 'AiError'
    this.status = opts.status
    this.retryAfterMs = opts.retryAfterMs
  }
}

export interface ChatMsg {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface ChatRequest {
  model: string
  messages: ChatMsg[]
  maxTokens: number
  signal?: AbortSignal
  /** given: the reply is streamed where the provider allows it */
  onDelta?: (text: string) => void
}

export interface ChatResult {
  text: string
  finish: 'stop' | 'length'
}

export interface ModelInfo {
  id: string
  free?: boolean
  /** US dollars per million tokens, in / out (OpenRouter) */
  price?: string
}

export interface AiClient {
  /** also proves that the key is accepted (where the provider allows that) */
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>
  chat(req: ChatRequest): Promise<ChatResult>
}

/** Output limit for remote providers: thinking tokens count against it. */
export const REMOTE_MAX_TOKENS = 8192
export const CUT_OFF_NOTE = ' (the answer was cut off)'

/** Removes the key, and anything that looks like a key, from text shown to the user. */
export function scrub(text: string, key?: string | null): string {
  let s = key ? text.split(key).join('[key]') : text
  s = s
    .replace(/AIza[\w-]{8,}/g, '[key]')
    .replace(/\bsk-[\w-]{6,}/g, '[key]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [key]')
    .replace(/[\w-]{32,}/g, '[key]')
  return s
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim()
    .slice(0, 200)
}

/** The end of every answer, whoever gave it: cut-off and empty answers are handled in one place. */
export function finishAnswer(
  name: string,
  text: string,
  finish: 'stop' | 'length',
  onDelta?: (t: string) => void
): ChatResult {
  const clean = text.trim()
  if (finish === 'length') {
    if (!clean)
      throw new AiError(
        `${name} ran out of space before it wrote anything. Pick another model.`,
        'cutoff'
      )
    onDelta?.(CUT_OFF_NOTE)
    return { text: clean + CUT_OFF_NOTE, finish }
  }
  if (!clean)
    throw new AiError(
      `${name} returned an empty answer. Try again, or pick another model.`,
      'empty'
    )
  return { text: clean, finish }
}

/** Drops <think>…</think> blocks some models leak, also when the tags are split across stream chunks. */
export function thinkFilter(): { push(piece: string): string; end(): string } {
  let inside = false
  let held = ''
  const OPEN = '<think>'
  const CLOSE = '</think>'
  /** length of the longest tail of `s` that could be the start of `tag` */
  const partial = (s: string, tag: string): number => {
    for (let n = Math.min(s.length, tag.length - 1); n > 0; n--)
      if (tag.startsWith(s.slice(-n).toLowerCase())) return n
    return 0
  }
  return {
    push(piece) {
      let s = held + piece
      let out = ''
      for (;;) {
        const tag = inside ? CLOSE : OPEN
        const i = s.toLowerCase().indexOf(tag)
        if (i < 0) break
        if (!inside) out += s.slice(0, i)
        s = s.slice(i + tag.length)
        inside = !inside
      }
      const keep = partial(s, inside ? CLOSE : OPEN)
      held = keep ? s.slice(-keep) : ''
      if (!inside) out += s.slice(0, s.length - keep)
      return out
    },
    end() {
      const rest = inside ? '' : held
      held = ''
      return rest
    }
  }
}
