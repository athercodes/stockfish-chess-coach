// One way to put a question to a provider: a busy server is asked again, and Gemini can fall back to
// another of its models. Nothing is ever repeated once text has reached the user.
import { PROVIDER_INFO } from '../../shared/ai-providers'
import { candidateModels, type HttpProvider } from './registry'
import { AiError, type AiClient, type ChatRequest, type ChatResult } from './types'

export interface AskOptions {
  onStatus?: (text: string) => void
  /** waits before asking a busy server again, in milliseconds */
  delays?: number[]
}

export type AskResult = ChatResult & {
  /** the model that answered (not always the one asked for) */
  model: string
}

const DELAYS = [2000, 5000]

const busyServer = (e: AiError): boolean => [500, 502, 503, 504].includes(e.status ?? 0)
/** the full waiting time has already passed: asking the same model again would only double it */
const timedOut = (e: AiError): boolean => e.status === 408
const busy = (e: AiError): boolean => busyServer(e) || (e.kind === 'offline' && !timedOut(e))

/** Resolves after `ms`, or at once when the signal aborts. */
const wait = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const end = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', end)
      resolve()
    }
    const timer = setTimeout(end, ms)
    signal?.addEventListener('abort', end)
  })

const withHint = (e: AiError): AiError =>
  busyServer(e)
    ? new AiError(
        `${e.message.replace(/\.? ?Try again in a moment\.$/, '')}. Try again in a moment, or pick another model in Settings.`,
        e.kind,
        { status: e.status, retryAfterMs: e.retryAfterMs }
      )
    : e

export async function ask(
  client: AiClient,
  provider: HttpProvider,
  request: ChatRequest,
  o: AskOptions = {}
): Promise<AskResult> {
  const { signal, onDelta } = request
  const name = PROVIDER_INFO[provider].name
  let delivered = false
  // without onDelta the reply is not streamed, so none is added
  const watched = onDelta
    ? (t: string): void => {
        delivered = true
        onDelta(t)
      }
    : undefined

  /** the answer, or the error when something else may still be tried */
  const attempt = async (model: string): Promise<AskResult | AiError> => {
    try {
      const r = await client.chat({ ...request, model, ...(watched ? { onDelta: watched } : {}) })
      return { ...r, model }
    } catch (e) {
      if (!(e instanceof AiError) || delivered || signal?.aborted) throw e
      return e
    }
  }

  let last = await attempt(request.model)
  if (!(last instanceof AiError)) return last
  const first = last

  for (const ms of o.delays ?? DELAYS) {
    if (!busy(last)) break
    o.onStatus?.(
      busyServer(last) ? `${name} is busy, trying again…` : `Could not reach ${name}, trying again…`
    )
    await wait(ms, signal)
    if (signal?.aborted) throw first
    const r = await attempt(request.model)
    if (!(r instanceof AiError)) return r
    last = r
  }

  const limited = (e: AiError): boolean =>
    provider === 'gemini' && (e.status === 429 || timedOut(e))
  // a different kind of failure (key, consent, missing model) is shown as it is
  if (!busy(last) && !limited(last)) throw last
  if (provider !== 'gemini') throw withHint(first)

  let others: string[] = []
  try {
    others = candidateModels(provider, await client.listModels(signal))
      .filter((m) => m !== request.model)
      .slice(0, 2)
  } catch (e) {
    if (!(e instanceof AiError)) throw e
  }
  let from = request.model
  for (const model of others) {
    if (signal?.aborted) break
    o.onStatus?.(`${name}'s ${from} is busy, trying ${model}…`)
    const r = await attempt(model)
    if (!(r instanceof AiError)) return r
    if (r.kind === 'auth') break
    from = model
  }
  throw withHint(first)
}
