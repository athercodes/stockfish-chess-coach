// The coach for providers without tool calling. The app runs the engine itself, in main, before the
// question is sent, and puts the results in an <engine_facts> block, so the answer is still grounded in
// Stockfish and only one request is needed per question.
import { toolSummary } from '../../shared/coach-tools'
import { ask } from '../ai/ask'
import type { HttpProvider } from '../ai/registry'
import { AiError, REMOTE_MAX_TOKENS, type AiClient, type ChatMsg } from '../ai/types'
import { normalizeHistory } from './anthropic-api'
import { COACH_SYSTEM_PROMPT_NO_TOOLS } from './system-prompt'
import type { ChessTools } from './tools'
import { findTypedMoves } from './typed-moves'
import type { CoachBackend, CoachRequest, CoachRun, CoachSink } from './types'

export interface FactsCoachDeps {
  /** the chosen provider, ready to ask; throws AiError saying what is missing */
  connect: () => Promise<{
    client: AiClient
    model: string
    name: string
    provider: HttpProvider
  }>
  tools: Pick<ChessTools, 'run'>
  engineName?: () => Promise<string | undefined>
  /** waits before asking a busy server again (tests shorten them) */
  delays?: number[]
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s)

/** Runs the engine tools the question needs and returns them as one text block (never throws). */
export async function gatherEngineFacts(
  tools: Pick<ChessTools, 'run'>,
  sink: CoachSink,
  question: string,
  engineName?: string,
  isCancelled: () => boolean = () => false
): Promise<string> {
  const parts: string[] = []
  const call = async (name: string, args: unknown, title: string): Promise<unknown> => {
    if (isCancelled()) return null
    sink.tool(name, toolSummary(name, args, engineName), 'start')
    try {
      const r = await tools.run(name, args)
      parts.push(`${title}:\n${clip(JSON.stringify(r), 3500)}`)
      return r
    } catch (e) {
      parts.push(`${title}: not available (${e instanceof Error ? e.message : 'failed'})`)
      return null
    } finally {
      sink.tool(name, '', 'end')
    }
  }
  const pos = (await call('get_current_position', {}, 'The position')) as {
    fen?: string
    fenBeforeLastMove?: string | null
    lastMove?: string | null
    ply?: number
  } | null
  if (pos?.fen) {
    await call(
      'analyze_position',
      { fen: pos.fen, multipv: 3 },
      "The engine's best lines from the current position (White's point of view)"
    )
    const san = pos.lastMove?.trim().split(/\s+/).pop()
    if (pos.fenBeforeLastMove && san)
      await call(
        'evaluate_move',
        { fen: pos.fenBeforeLastMove, move: san },
        `The engine's check of the move just played (${pos.lastMove})`
      )
    if (typeof pos.ply === 'number' && pos.ply > 0)
      await call('get_game_review', { ply: pos.ply }, 'The stored review of that move')
    let typed
    try {
      typed = findTypedMoves(question, pos.fen, pos.fenBeforeLastMove ?? null)
    } catch {
      typed = null
    }
    for (const m of typed?.moves ?? []) {
      // the move just played has been checked above
      if (m.where === 'before' && san && m.san.replace(/[+#]/g, '') === san.replace(/[+#!?]/g, ''))
        continue
      const side = m.color === 'w' ? 'White' : 'Black'
      const where =
        m.where === 'current'
          ? 'in the current position'
          : 'in the position before the last move (instead of the move just played)'
      await call(
        'evaluate_move',
        { fen: m.fen, move: m.uci },
        `The engine's check of the move the student mentioned: ${m.san} for ${side} ${where}`
      )
    }
    for (const t of typed?.illegal ?? [])
      parts.push(
        `The student mentioned ${t}: it is not a legal move in the current position or in the position before the last move, so the engine did not check it.`
      )
  }
  return parts.join('\n\n')
}

export class FactsCoachBackend implements CoachBackend {
  readonly name = 'Coach'
  constructor(private readonly d: FactsCoachDeps) {}

  send(req: CoachRequest, sink: CoachSink): CoachRun {
    const ctl = new AbortController()
    let cancelled = false
    const finished = this.run(req, sink, ctl, () => cancelled).catch((e) => {
      if (cancelled) return
      sink.error(
        e instanceof AiError ? e.message : 'The coach hit an unexpected problem. Please try again.'
      )
    })
    return {
      cancel: () => {
        if (cancelled) return
        cancelled = true
        ctl.abort()
        sink.error('Cancelled.')
      },
      finished
    }
  }

  private async run(
    req: CoachRequest,
    sink: CoachSink,
    ctl: AbortController,
    isCancelled: () => boolean
  ): Promise<void> {
    sink.status('thinking…')
    // fail before the engine runs when nothing can be asked
    const ai = await this.d.connect()
    const facts = await gatherEngineFacts(
      this.d.tools,
      sink,
      req.question,
      await this.d.engineName?.().catch(() => undefined),
      isCancelled
    )
    if (isCancelled()) return
    sink.status(`asking ${ai.name}…`)
    const user = `<engine_facts>\nComputed by the chess engine just now for this question.\n${facts}\n</engine_facts>\n\n${req.prompt}`
    const messages: ChatMsg[] = [
      { role: 'system', content: COACH_SYSTEM_PROMPT_NO_TOOLS },
      ...normalizeHistory(req.recent, user).map((m) => ({
        role: m.role,
        content: m.content as string
      }))
    ]
    const r = await ask(
      ai.client,
      ai.provider,
      {
        model: ai.model,
        messages,
        maxTokens: REMOTE_MAX_TOKENS,
        signal: ctl.signal,
        onDelta: (t) => {
          if (!isCancelled()) sink.delta(t)
        }
      },
      {
        delays: this.d.delays,
        onStatus: (t) => {
          if (!isCancelled()) sink.status(t)
        }
      }
    )
    if (!isCancelled()) sink.done(r.text)
  }
}
