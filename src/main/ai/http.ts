// HTTP for the AI providers: no redirects, idle timeouts, one mapping from failures to plain messages.
import { AiError, scrub } from './types'

export type Fetch = typeof fetch

export interface Timeouts {
  /** until the first byte of the answer */
  first: number
  /** between pieces of a streamed answer */
  idle: number
}

export interface Call {
  /** short provider name used in messages */
  name: string
  key?: string | null
  fetch: Fetch
  signal?: AbortSignal
  timeouts: Timeouts
}

export interface Reply {
  res: Response
  /** call on every piece received: restarts the idle timer */
  touch(): void
  done(): void
  /** turns anything thrown while reading into an AiError */
  fail(e: unknown): AiError
}

export async function request(
  c: Call,
  url: string,
  init: RequestInit,
  /** shapes the error for a non-2xx reply */
  onError?: (status: number) => Partial<{ notFound: AiError }>
): Promise<Reply> {
  const ctl = new AbortController()
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = (ms: number): void => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      timedOut = true
      ctl.abort()
    }, ms)
  }
  const abort = (): void => ctl.abort()
  c.signal?.addEventListener('abort', abort)
  if (c.signal?.aborted) ctl.abort()
  const done = (): void => {
    clearTimeout(timer)
    c.signal?.removeEventListener('abort', abort)
  }
  const fail = (e: unknown): AiError => {
    if (e instanceof AiError) return e
    if (timedOut)
      return new AiError(`${c.name} did not answer in time. Try again in a moment.`, 'offline', {
        status: 408
      })
    const cause = (e as { cause?: unknown })?.cause
    const why = `${e instanceof Error ? e.message : ''} ${cause instanceof Error ? cause.message : ''}`
    if (/redirect/i.test(why))
      return new AiError(
        `${c.name} tried to send the request to another address, which is refused to protect your key. Check the address.`,
        'config'
      )
    return new AiError(
      `Could not reach ${c.name}. Check your internet connection${c.name === 'Ollama' ? ' and that Ollama is running' : ''}.`,
      'offline'
    )
  }
  arm(c.timeouts.first)
  try {
    const res = await c.fetch(url, { ...init, signal: ctl.signal, redirect: 'error' })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      const e = httpError(c, res.status, body, res.headers.get('retry-after'))
      const special = onError?.(res.status)
      throw res.status === 404 && special?.notFound ? special.notFound : e
    }
    return { res, touch: () => arm(c.timeouts.idle), done, fail }
  } catch (e) {
    done()
    throw fail(e)
  }
}

/** One request whose answer is one JSON value. */
export async function requestJson<T>(
  c: Call,
  url: string,
  init: RequestInit,
  onError?: Parameters<typeof request>[3]
): Promise<T> {
  const r = await request(c, url, init, onError)
  try {
    return JSON.parse(await r.res.text()) as T
  } catch (e) {
    if (e instanceof SyntaxError)
      throw new AiError(`${c.name} sent an answer that could not be read. Check the address.`)
    throw r.fail(e)
  } finally {
    r.done()
  }
}

/** Calls `onLine` for every line of a streamed body (SSE or NDJSON), including a last unterminated one. */
export async function readLines(r: Reply, onLine: (line: string) => boolean | void): Promise<void> {
  const reader = r.res.body?.getReader()
  if (!reader) return
  const dec = new TextDecoder()
  let buf = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      r.touch()
      buf += done ? dec.decode() : dec.decode(value, { stream: true })
      const lines = buf.split('\n')
      buf = done ? '' : (lines.pop() as string)
      for (const l of lines) if (onLine(l.replace(/\r$/, '')) === false) return
      if (done) return
    }
  } finally {
    void reader.cancel().catch(() => undefined)
  }
}

interface ErrorBody {
  message: string
  status: string
  code: string
  reasons: string
  retryDelayMs?: number
}

/** Accepts {error:{…}}, {error:"…"}, {message:"…"} and an array holding one of those. */
function parseErrorBody(text: string): ErrorBody {
  const out: ErrorBody = { message: '', status: '', code: '', reasons: '' }
  try {
    let j = JSON.parse(text) as unknown
    if (Array.isArray(j)) j = j[0]
    const top = j as { error?: unknown; message?: unknown }
    const e = (typeof top.error === 'object' && top.error ? top.error : top) as Record<
      string,
      unknown
    >
    out.message = String(typeof top.error === 'string' ? top.error : (e['message'] ?? ''))
    out.status = String(e['status'] ?? '')
    out.code = `${String(e['code'] ?? '')} ${String(e['type'] ?? '')}`
    const details = Array.isArray(e['details']) ? (e['details'] as Record<string, unknown>[]) : []
    out.reasons = JSON.stringify(details)
    const delay = details.map((d) => String(d['retryDelay'] ?? '')).find(Boolean)
    if (delay && /^[\d.]+s$/.test(delay)) out.retryDelayMs = parseFloat(delay) * 1000
  } catch {
    /* not JSON: the status code alone decides */
  }
  return out
}

export function httpError(
  c: Pick<Call, 'name' | 'key'>,
  status: number,
  body: string,
  retryAfter: string | null = null
): AiError {
  const b = parseErrorBody(body)
  const detail = scrub(b.message, c.key)
  const all = `${b.message} ${b.status} ${b.code} ${b.reasons}`
  const n = c.name
  const mk = (msg: string, kind: AiError['kind'], extra: { retryAfterMs?: number } = {}): AiError =>
    new AiError(msg, kind, { status, ...extra })
  if (
    status === 401 ||
    (status === 400 && /API_KEY_INVALID|api key not valid|valid api key/i.test(all))
  )
    return mk(
      `${n} did not accept the key. Copy the whole key again and press “Save and test”.`,
      'auth'
    )
  if (status === 403)
    return mk(
      `${n} refused this request${detail ? `: ${detail}` : ''}. Check your account with the provider, or pick another model.`,
      'config'
    )
  if (status === 402)
    return mk(`${n}: there is no credit left. Add credit, or pick a free model.`, 'quota')
  if (status === 429) {
    if (/insufficient_quota|credit_balance_exhausted|no credit|insufficient credit/i.test(all))
      return mk(`${n}: there is no credit left on the account. Add credit to it.`, 'quota')
    const header = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : undefined
    const wait = header ?? b.retryDelayMs
    const when = /per ?day|PerDay|daily/i.test(all)
      ? 'The daily limit is used up: try again tomorrow or pick another model.'
      : wait
        ? `Try again in about ${Math.max(1, Math.ceil(wait / 1000))} seconds.`
        : 'Wait a minute and try again.'
    return mk(`${n} is rate limiting you. ${when}`, 'rate', { retryAfterMs: wait })
  }
  if (
    status === 404 ||
    (status === 400 &&
      /model.{0,80}(not found|does not exist|invalid)|not a valid model/i.test(all))
  )
    return mk(`${n} has no such model. Pick another model in Settings.`, 'model')
  if (status === 503) return mk(`${n} is overloaded right now. Try again in a moment.`, 'server')
  if (status >= 500) return mk(`${n} had a problem (${status}). Try again in a moment.`, 'server')
  return mk(`${n} returned an error (${status})${detail ? `: ${detail}` : ''}.`, 'config')
}
