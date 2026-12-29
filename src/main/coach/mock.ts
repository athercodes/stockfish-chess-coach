// A scripted coach for UI tests (enabled only with CHESS_COACH_COACH_BACKEND=mock). It uses the REAL chess
// tools, so the engine, bridge-side validation and board events are exercised without any Claude usage.
import { randomUUID } from 'crypto'
import { toolSummary } from '../../shared/coach-tools'
import type { ChessTools } from './tools'
import type { CoachBackend, CoachRequest, CoachRun, CoachSink } from './types'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export class MockBackend implements CoachBackend {
  readonly name = 'Mock coach'
  constructor(
    private readonly tools: Pick<ChessTools, 'run' | 'activeTurn'>,
    private readonly engineName: () => Promise<string | undefined> = async () => undefined
  ) {}

  send(req: CoachRequest, sink: CoachSink): CoachRun {
    let cancelled = false
    const finished = (async () => {
      sink.status('thinking…')
      await sleep(80)
      const q = req.question.toLowerCase()
      if (q.includes('error-test')) return sink.error('Mock error: the coach failed on purpose.')
      if (q.includes('lost-session-test') && req.claudeSessionId)
        return sink.error('No conversation found with session ID')
      const turn = this.tools.activeTurn
      let engineText = 'No engine was available to check the position.'
      if (turn) {
        sink.tool(
          'analyze_position',
          toolSummary('analyze_position', { depth: 12 }, await this.engineName()),
          'start'
        )
        try {
          const a = (await this.tools.run('analyze_position', {
            fen: turn.fen,
            depth: 12,
            multipv: 2
          })) as {
            engine: string
            bestMove?: { san: string; uci: string } | null
            lines: { eval: string; line: string }[]
            terminal?: string
          }
          sink.tool('analyze_position', '', 'end')
          engineText = a.terminal
            ? `The position is ${a.terminal}.`
            : `${a.engine} prefers ${a.bestMove?.san ?? '?'} (${a.lines[0]?.eval ?? ''}). Line: ${a.lines[0]?.line ?? ''}.`
          if (a.bestMove) {
            sink.tool('show_arrows', 'drawing on the board…', 'start')
            await this.tools.run('show_arrows', {
              arrows: [{ from: a.bestMove.uci.slice(0, 2), to: a.bestMove.uci.slice(2, 4) }]
            })
            sink.tool('show_arrows', '', 'end')
          }
        } catch (e) {
          sink.tool('analyze_position', '', 'end')
          engineText = e instanceof Error ? e.message : String(e)
        }
      }
      const hasCtx =
        req.prompt.includes('<app_context>') && req.prompt.includes('Student: rating about')
      const answer = [
        `Mock coach here. You asked: "${req.question}".`,
        engineText,
        `(context ${hasCtx ? 'received' : 'MISSING'}; session ${req.claudeSessionId ? 'continued' : 'new'}; ${req.recent.length} earlier messages)`
      ].join('\n\n')
      const slow = q.includes('slow-test')
      for (const word of answer.split(/(\s+)/)) {
        if (cancelled) return
        sink.delta(word)
        await sleep(slow ? 150 : 4)
      }
      if (!cancelled) sink.done(answer, req.claudeSessionId ?? randomUUID())
    })().catch((e) => sink.error(e instanceof Error ? e.message : String(e)))
    return {
      cancel: () => {
        cancelled = true
        sink.error('Cancelled.')
      },
      finished
    }
  }
}
