// Polite HTTP client for the public Chess.com / Lichess APIs:
// one request at a time, a generic User-Agent (no personal details), host allow-list, 429 back-off.

export const USER_AGENT = 'ChessCoach/0.1 (personal chess study tool)'
const ALLOWED_HOSTS = new Set(['api.chess.com', 'lichess.org'])

export class HttpError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message)
    this.name = 'HttpError'
  }
}

export interface PoliteHttpOptions {
  fetchFn?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  maxRetries?: number
  defaultWaitMs?: number
  timeoutMs?: number
  /** extra attempts after a dropped connection or truncated body (default 2) */
  networkRetries?: number
  /** base wait before such a retry, multiplied by the attempt number (default 1500 ms) */
  retryDelayMs?: number
  /** hosts this client may talk to (default: the Chess.com / Lichess APIs) */
  allowedHosts?: string[]
}

export class PoliteHttp {
  private chain: Promise<unknown> = Promise.resolve()
  private readonly fetchFn: typeof fetch
  private readonly sleep: (ms: number) => Promise<void>
  private readonly maxRetries: number
  private readonly defaultWaitMs: number
  private readonly timeoutMs: number
  private readonly allowed: Set<string>
  private readonly networkRetries: number
  private readonly retryDelayMs: number

  constructor(opts: PoliteHttpOptions = {}) {
    this.fetchFn = opts.fetchFn ?? ((input, init) => fetch(input, init))
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
    this.maxRetries = opts.maxRetries ?? 2
    this.defaultWaitMs = opts.defaultWaitMs ?? 60_000
    this.timeoutMs = opts.timeoutMs ?? 30_000
    this.allowed = new Set(opts.allowedHosts ?? [...ALLOWED_HOSTS])
    this.networkRetries = opts.networkRetries ?? 2
    this.retryDelayMs = opts.retryDelayMs ?? 1500
  }

  /** Requests are serialised: the next one starts only after the previous one has finished. */
  get(url: string, accept = 'application/json'): Promise<string> {
    const once = (): Promise<string> => this.withNetworkRetry(() => this.doGet(url, accept))
    const run = this.chain.then(once, once)
    this.chain = run.catch(() => undefined)
    return run
  }

  async getJson<T>(url: string): Promise<T> {
    const text = await this.get(url, 'application/json')
    try {
      return JSON.parse(text) as T
    } catch {
      throw new HttpError('The server sent a response that is not valid JSON.', 502)
    }
  }

  private async doGet(url: string, accept: string): Promise<string> {
    const u = new URL(url)
    if (u.protocol !== 'https:' || !this.allowed.has(u.hostname)) {
      throw new HttpError(`Blocked request to ${u.hostname}`, 0)
    }
    let redirects = 0
    for (let attempt = 0; ; attempt++) {
      const ctl = new AbortController()
      const timer = setTimeout(() => ctl.abort(), this.timeoutMs)
      let res: Response
      try {
        res = await this.fetchFn(url, {
          headers: { 'User-Agent': USER_AGENT, Accept: accept },
          signal: ctl.signal,
          redirect: 'manual'
        })
      } catch (e) {
        clearTimeout(timer)
        const aborted = (e as Error).name === 'AbortError'
        throw new HttpError(
          aborted
            ? 'The request timed out.'
            : 'Could not reach the server. Check your internet connection.',
          0
        )
      }
      clearTimeout(timer)
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers.get('location')
        if (!loc || redirects++ >= 3) throw new HttpError('Too many redirects.', 310)
        url = new URL(loc, url).toString()
        const nu = new URL(url)
        if (nu.protocol !== 'https:' || !this.allowed.has(nu.hostname)) {
          throw new HttpError(`Blocked redirect to ${nu.hostname}`, 0)
        }
        continue
      }
      if (res.status === 429) {
        if (attempt >= this.maxRetries) {
          throw new HttpError(
            'The site is rate-limiting requests. Wait a minute and try again.',
            429
          )
        }
        const ra = Number(res.headers.get('retry-after'))
        const wait =
          Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 120_000) : this.defaultWaitMs
        await this.sleep(wait)
        continue
      }
      if (res.status === 403 && new URL(url).hostname === 'api.github.com') {
        throw new HttpError(
          'GitHub is limiting requests from this network for now (it resets within an hour). If you installed Stockfish here before, the saved release list is used automatically.',
          403
        )
      }
      if (res.status === 404) throw new HttpError('Not found (check the username or game id).', 404)
      if (!res.ok)
        throw new HttpError(`The server answered with an error (${res.status}).`, res.status)
      try {
        return await res.text()
      } catch {
        // the connection dropped while the body was arriving
        throw new HttpError('Could not reach the server. Check your internet connection.', 0)
      }
    }
  }

  /** Retry a request whose connection dropped or timed out (slow or flaky networks); never a refusal. */
  private async withNetworkRetry(fn: () => Promise<string>): Promise<string> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn()
      } catch (e) {
        const transient =
          e instanceof HttpError && e.status === 0 && /Could not reach|timed out/.test(e.message)
        if (!transient || attempt >= this.networkRetries) throw e
        await this.sleep(this.retryDelayMs * (attempt + 1))
      }
    }
  }
}

/** Split a multi-game PGN string into one string per game. */
export function splitPgnGames(text: string): string[] {
  const t = text.replace(/\r\n/g, '\n').trim()
  if (!t) return []
  return t
    .split(/\n\s*\n(?=\[Event )/)
    .map((s) => s.trim())
    .filter(Boolean)
}
