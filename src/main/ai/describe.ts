// AI-written move descriptions for a whole game: engine facts go in, strict JSON by ply comes out, every
// text is checked against its facts. One job at a time, in as few calls as possible.
import {
  gameFactsSteps,
  DESCRIBE_PROMPT_VERSION,
  type GameMoveFacts
} from '../../shared/chess/explain'
import { checkDescription } from '../../shared/chess/check-description'
import { classifiedReview } from '../../shared/chess/review'
import { PROVIDER_INFO } from '../../shared/ai-providers'
import type { AiProviderId, DescriptionItem, GameRecord, Settings } from '../../shared/types'
import type { DescribeProgress } from '../../shared/ipc'
import { ask } from './ask'
import { activeClient, type AiDeps } from './setup'
import { AiError, type ChatResult } from './types'

export const BATCH = 40
export const OLLAMA_BATCH = 6
/** thinking tokens count against it */
export const DESCRIBE_MAX_TOKENS = 16384
const OLLAMA_MAX_TOKENS = 2048
/** a whole batch is a long answer: more patience than for a chat reply */
const TIMEOUTS = { first: 180_000, idle: 90_000 }
const CALLS_PER_BATCH = 3
const MAX_WAIT_MS = 60_000

export interface DescribeQuestion {
  system: string
  user: string
  signal: AbortSignal
  onStatus: (text: string) => void
  onDelta: (text: string) => void
}

/** The chosen provider, ready to write descriptions. */
export interface DescribeModel {
  provider: AiProviderId
  batch: number
  ask(q: DescribeQuestion): Promise<{ finish: ChatResult['finish']; model: string }>
}

export type PlainClaude = (q: {
  system: string
  prompt: string
  model: string
  signal: AbortSignal
}) => Promise<string>

export function describeModel(d: AiDeps, claude: PlainClaude): () => Promise<DescribeModel> {
  return async () => {
    const s = await d.settings.get()
    if (s.ai.provider === 'claude-code') {
      const model = s.coach.claudeCodeModel
      return {
        provider: 'claude-code',
        batch: BATCH,
        ask: async (q) => {
          q.onDelta(await claude({ system: q.system, prompt: q.user, model, signal: q.signal }))
          return { finish: 'stop', model }
        }
      }
    }
    const a = await activeClient({ ...d, client: { timeouts: TIMEOUTS, ...d.client } })
    const local = a.provider === 'ollama'
    return {
      provider: a.provider,
      batch: local ? OLLAMA_BATCH : BATCH,
      ask: (q) =>
        ask(
          a.client,
          a.provider,
          {
            model: a.model,
            maxTokens: local ? OLLAMA_MAX_TOKENS : DESCRIBE_MAX_TOKENS,
            messages: [
              { role: 'system', content: q.system },
              { role: 'user', content: q.user }
            ],
            signal: q.signal,
            onDelta: q.onDelta
          },
          { onStatus: q.onStatus }
        )
    }
  }
}

export const describeSystemPrompt = (level: number): string =>
  `You describe the moves of a finished chess game for a club player rated about ${level}.\n` +
  'You get a JSON array with the engine facts of one move each. For every move write 1 to 3 short ' +
  'sentences in plain words: one sentence for an unremarkable good move. Say what matters most: ' +
  'check, a mate threat, a hanging piece, the idea behind the better move. When the facts have ' +
  '"inCheck", say first that the player was in check. Use only the given facts: never name a move, ' +
  "square, evaluation or tactic that is not listed. Evaluations are from White's side (positive is " +
  'good for White). No markdown, no lists, no links.\n' +
  'Each text is checked against its facts and thrown away when a sentence says something they do ' +
  'not show. So: say "in check" only with "inCheck", and "gives check" only for a move with "+" or ' +
  '"#". Mention castling, a fork, pin, sacrifice or other tactic only when the facts do. Say a ' +
  'piece is won, lost, taken or hanging only when "does", "reply", "hanging", "material", "threat" ' +
  'or "better" say so. Say who is winning, lost, better, worse or equal only as the evaluations ' +
  'show it, and name the side as White or Black.\n' +
  'Answer with strict JSON only, one entry for every move: {"moves":[{"ply":1,"text":"..."}]}'

export function describeUserPrompt(moves: GameMoveFacts[], rejected?: Map<number, string>): string {
  const facts = JSON.stringify(moves.map((m) => m.facts))
  if (!rejected?.size) return facts
  const why = moves
    .map((m) => `ply ${m.facts.ply}: ${rejected.get(m.facts.ply) ?? 'no text arrived'}`)
    .join('\n')
  return `${facts}\n\nYour earlier texts for these moves were rejected. Write them again and keep to the facts.\n${why}`
}

/** The index of the brace that closes the one at `start`, or -1. */
function closing(s: string, start: number): number {
  let depth = 0
  let quoted = false
  for (let i = start; i < s.length; i++) {
    const c = s[i]
    if (quoted) {
      if (c === '\\') i++
      else if (c === '"') quoted = false
    } else if (c === '"') quoted = true
    else if (c === '{') depth++
    else if (c === '}' && --depth === 0) return i
  }
  return -1
}

/**
 * Every complete {ply, text} object in the reply, whatever is around it (code fences, chatter, a cut-off
 * array). The first entry for a ply wins.
 */
export function parseDescriptions(reply: string): Map<number, string> {
  const out = new Map<number, string>()
  for (let i = reply.indexOf('{'); i >= 0; i = reply.indexOf('{', i + 1)) {
    const end = closing(reply, i)
    if (end < 0) continue
    let o: { ply?: unknown; text?: unknown }
    try {
      o = JSON.parse(reply.slice(i, end + 1))
    } catch {
      continue
    }
    if (typeof o?.text !== 'string') continue
    const ply = Number(o.ply)
    if (Number.isInteger(ply) && !out.has(ply)) out.set(ply, o.text.trim())
    i = end
  }
  return out
}

export interface DescribeDeps {
  getGame: (id: string) => Promise<GameRecord | null>
  getSettings: () => Promise<Settings>
  connect: () => Promise<DescribeModel>
  onProgress: (p: DescribeProgress) => void
  onItems: (gameId: string, items: Record<string, DescriptionItem>) => void
  /** waiting for a rate limit (tests shorten it) */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const end = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', end)
      resolve()
    }
    const timer = setTimeout(end, ms)
    signal.addEventListener('abort', end)
  })

interface Job {
  gameId: string
  retry: string[]
  ctl: AbortController
}

class Cancelled extends Error {}

/**
 * The moves of a stored game that need a description: none yet, out of date, or asked for again. Yields to
 * the event loop between moves, so the app stays responsive.
 */
export async function movesToDescribe(
  game: GameRecord,
  settings: Settings,
  retry: string[] = [],
  signal?: AbortSignal
): Promise<GameMoveFacts[] | null> {
  const review = classifiedReview(game.review, game.tree, settings.thresholds)
  if (!review?.complete) return null
  const out: GameMoveFacts[] = []
  for (const m of gameFactsSteps(game.tree, review.moves)) {
    const d = game.descriptions?.items[m.nodeId]
    if (!d || d.key !== m.key || (!!d.failed && retry.includes(m.nodeId))) out.push(m)
    await new Promise((resolve) => setImmediate(resolve))
    if (signal?.aborted) break
  }
  return out
}

export class DescribeService {
  private queue: Job[] = []
  private current: Job | null = null
  private running: Promise<void> = Promise.resolve()

  constructor(private readonly d: DescribeDeps) {}

  start(gameId: string, retry: string[] = []): void {
    const known =
      this.queue.some((j) => j.gameId === gameId) ||
      (this.current?.gameId === gameId && !this.current.ctl.signal.aborted)
    if (known) return
    this.queue.push({ gameId, retry, ctl: new AbortController() })
    this.d.onProgress({ gameId, state: 'queued', nodeIds: [] })
    if (!this.current) this.next()
  }

  cancel(gameId: string): void {
    if (this.current?.gameId === gameId) this.current.ctl.abort()
    const before = this.queue.length
    this.queue = this.queue.filter((j) => j.gameId !== gameId)
    if (this.queue.length < before) this.d.onProgress({ gameId, state: 'cancelled', nodeIds: [] })
  }

  cancelAll(): void {
    this.queue = []
    this.current?.ctl.abort()
  }

  /** Resolves when nothing is queued or running (for tests). */
  async idle(): Promise<void> {
    while (this.current) await this.running
  }

  private next(): void {
    const job = this.queue.shift()
    this.current = job ?? null
    if (!job) return
    this.running = this.run(job).finally(() => this.next())
  }

  private async run(job: Job): Promise<void> {
    const { gameId } = job
    const signal = job.ctl.signal
    const open = new Set<string>()
    let status: string | undefined
    const report = (state: DescribeProgress['state'], error?: string): void =>
      this.d.onProgress({
        gameId,
        state,
        nodeIds: [...open],
        ...(status && state === 'running' ? { status } : {}),
        ...(error ? { error } : {})
      })
    try {
      const game = await this.d.getGame(gameId)
      const settings = await this.d.getSettings()
      const moves = game ? await movesToDescribe(game, settings, job.retry, signal) : null
      if (signal.aborted) throw new Cancelled()
      if (!moves) return report('error', 'Review the game first.')
      if (!moves.length) return report('done')
      moves.forEach((m) => open.add(m.nodeId))
      report('running')
      const model = await this.d.connect()
      if (signal.aborted) throw new Cancelled()

      let waited = false
      const rejected = new Map<number, { move: GameMoveFacts; reason: string }>()

      const store = (items: [GameMoveFacts, string, string, string?][]): void => {
        if (!items.length) return
        const out: Record<string, DescriptionItem> = {}
        for (const [move, text, used, failed] of items) {
          out[move.nodeId] = {
            key: move.key,
            text,
            ...(failed ? { failed } : {}),
            provider: model.provider,
            model: used,
            at: new Date().toISOString()
          }
          open.delete(move.nodeId)
        }
        this.d.onItems(gameId, out)
      }

      /**
       * One question. Good texts are stored, bad ones noted in `rejected` (or stored as failed when this
       * was already the repeat). Returns the moves that got no text at all.
       */
      const request = async (batch: GameMoveFacts[], repeat: boolean): Promise<GameMoveFacts[]> => {
        const reasons = repeat
          ? new Map([...rejected].map(([ply, r]) => [ply, r.reason]))
          : undefined
        let reply = ''
        let used = ''
        const take = (): GameMoveFacts[] => {
          const texts = parseDescriptions(reply)
          const good: [GameMoveFacts, string, string, string?][] = []
          const missing: GameMoveFacts[] = []
          for (const m of batch) {
            const text = texts.get(m.facts.ply)
            if (text === undefined) {
              missing.push(m)
              continue
            }
            const reason = checkDescription(text, m.facts)
            if (!reason) good.push([m, text, used || 'AI'])
            else if (repeat) good.push([m, '', used || 'AI', reason])
            else rejected.set(m.facts.ply, { move: m, reason })
          }
          store(good)
          return missing
        }
        for (;;) {
          reply = ''
          try {
            const r = await model.ask({
              system: describeSystemPrompt(settings.profile.rating),
              user: describeUserPrompt(batch, reasons),
              signal,
              onStatus: (text) => {
                status = text
                report('running')
              },
              onDelta: (t) => (reply += t)
            })
            used = r.model
            if (signal.aborted) throw new Cancelled()
            status = undefined
            const missing = take()
            report('running')
            return missing
          } catch (e) {
            if (signal.aborted || e instanceof Cancelled) {
              take() // what had arrived is kept
              throw new Cancelled()
            }
            if (!(e instanceof AiError)) throw e
            // cut off before the end, or nothing at all: the rest is asked for again
            if (e.kind === 'cutoff' || e.kind === 'empty') return take()
            const wait = e.retryAfterMs
            if (e.kind === 'rate' && wait !== undefined && wait <= MAX_WAIT_MS && !waited) {
              waited = true
              status = `${PROVIDER_INFO[model.provider].name} asks to wait ${Math.ceil(wait / 1000)} seconds…`
              report('running')
              await (this.d.sleep ?? sleep)(wait, signal)
              if (signal.aborted) throw new Cancelled()
              status = undefined
              continue
            }
            take()
            throw e
          }
        }
      }

      let unanswered = 0
      for (let i = 0; i < moves.length; i += model.batch) {
        let missing = await request(moves.slice(i, i + model.batch), false)
        let calls = 1
        // what is missing is asked for again in halves
        const half = Math.ceil(missing.length / 2)
        const parts = [missing.slice(0, half), missing.slice(half)].filter((p) => p.length)
        missing = []
        for (const part of parts) {
          if (calls++ >= CALLS_PER_BATCH) missing.push(...part)
          else missing.push(...(await request(part, false)))
        }
        unanswered += missing.length
      }
      // everything that was rejected is asked for once more, together
      const again = [...rejected.values()].map((r) => r.move)
      for (let i = 0; i < again.length; i += model.batch) {
        const missing = await request(again.slice(i, i + model.batch), true)
        store(missing.map((m) => [m, '', 'AI', rejected.get(m.facts.ply)!.reason]))
      }
      if (unanswered)
        report(
          'error',
          `The AI sent no text for ${unanswered} ${unanswered === 1 ? 'move' : 'moves'}.`
        )
      else report('done')
    } catch (e) {
      if (e instanceof Cancelled || signal.aborted) report('cancelled')
      else report('error', e instanceof Error ? e.message : String(e))
    }
  }
}

export { DESCRIBE_PROMPT_VERSION }
