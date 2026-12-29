// Orchestrates one coach turn: freeze the position, build the context, run the chosen backend,
// stream events to the renderer, and clean up. The renderer owns the saved thread (single writer).
import { randomUUID } from 'crypto'
import type { ChatMessage, GameRecord, Settings, ViewState } from '../../shared/types'
import type { ChatEvent } from '../../shared/ipc'
import { buildContextBlock, buildPrompt } from './context'
import type { ChessTools, TurnContext } from './tools'
import type {
  CoachBackend,
  CoachRequest,
  CoachRun,
  CoachSink,
  InitSummary,
  RecentMessage
} from './types'

export interface SendRequest {
  gameId: string
  text: string
  nodeId: string
  ply: number
  fen: string
  moveLabel: string
  claudeSessionId?: string
  recent?: RecentMessage[]
}

export interface CoachServiceDeps {
  tools: Pick<ChessTools, 'beginTurn' | 'endTurn'>
  getSettings: () => Promise<Settings>
  getGame: (id: string) => Promise<GameRecord | null>
  getViewState: () => ViewState | null
  backendFor: (s: Settings) => Promise<CoachBackend>
  emit: (e: ChatEvent) => void
}

const SESSION_LOST =
  /no conversation found|session .*not found|could not find (the )?(session|conversation)|no such session/i
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s)

export class CoachService {
  private active: { gameId: string; run: CoachRun | null; cancelled: boolean } | null = null
  lastInit: InitSummary | null = null

  constructor(private readonly d: CoachServiceDeps) {}

  get busy(): boolean {
    return this.active !== null
  }

  async send(req: SendRequest): Promise<{ userMessage: ChatMessage; assistantId: string }> {
    if (this.active)
      throw new Error('The coach is still answering. Wait for it to finish, or cancel it.')
    const text = req.text.trim()
    if (!text) throw new Error('Type a question first.')
    // claim the coach synchronously: a second send() that arrives while we await below is refused
    const state = { gameId: req.gameId, run: null as CoachRun | null, cancelled: false }
    this.active = state
    try {
      const vs = this.d.getViewState()
      if (!vs || vs.gameId !== req.gameId || vs.nodeId !== req.nodeId) {
        throw new Error('The board changed while sending. Please ask again.')
      }
      const settings = await this.d.getSettings()
      const game = await this.d.getGame(req.gameId).catch(() => null)
      const turn: TurnContext = {
        turnId: randomUUID(),
        gameId: req.gameId,
        nodeId: vs.nodeId,
        fen: vs.fen,
        fenBefore: vs.fenBefore,
        ply: vs.ply,
        lastMoveSan: vs.lastMoveSan,
        sideToMove: vs.sideToMove,
        pgnSoFar: vs.pgnSoFar,
        startFen: vs.startFen,
        headers: vs.headers
      }
      const ctxBlock = buildContextBlock(turn, settings, game, req.moveLabel)
      const backend = await this.d.backendFor(settings)
      const provider = settings.ai.provider
      const model =
        provider === 'claude-code' || provider === 'none'
          ? settings.coach.claudeCodeModel
          : (settings.ai.models[provider] ?? '')
      const assistantId = randomUUID()
      const userMessage: ChatMessage = {
        id: randomUUID(),
        role: 'user',
        text: clip(text, 4000),
        ply: vs.ply,
        nodeId: vs.nodeId,
        fen: vs.fen,
        moveLabel: req.moveLabel,
        createdAt: new Date().toISOString()
      }

      this.d.tools.beginTurn(turn)

      const ev = (e: Omit<ChatEvent, 'gameId' | 'messageId'> & Record<string, unknown>): void =>
        this.d.emit({ gameId: req.gameId, messageId: assistantId, ...e } as ChatEvent)

      const finish = (): void => {
        this.d.tools.endTurn()
        if (this.active === state) this.active = null
      }

      const attempt = (sessionId: string | undefined, prompt: string): void => {
        let ended = false
        const sink: CoachSink = {
          status: (t) => ev({ kind: 'status', text: t }),
          delta: (t) => ev({ kind: 'delta', text: t }),
          tool: (name, summary, st) => ev({ kind: 'tool', name, summary, state: st }),
          done: (t, sid) => {
            if (ended) return
            ended = true
            ev({ kind: 'done', text: t, claudeSessionId: sid })
            finish()
          },
          error: (t) => {
            if (ended) return
            ended = true
            if (sessionId && !state.cancelled && SESSION_LOST.test(t)) {
              // the stored Claude Code conversation is gone: start a fresh one with a short recap
              ev({ kind: 'status', text: 'starting a fresh conversation…' })
              attempt(undefined, `${recap(req.recent ?? [])}${prompt}`)
              return
            }
            ev({ kind: 'error', text: t })
            finish()
          }
        }
        const cr: CoachRequest = {
          prompt,
          question: text,
          model,
          claudeSessionId: sessionId,
          recent: (req.recent ?? []).slice(-8)
        }
        state.run = backend.send(cr, sink)
      }

      attempt(req.claudeSessionId, buildPrompt(ctxBlock, text))
      return { userMessage, assistantId }
    } catch (e) {
      if (this.active === state) this.active = null
      throw e
    }
  }

  cancel(gameId: string): void {
    const a = this.active
    if (!a || a.gameId !== gameId) return
    a.cancelled = true
    a.run?.cancel()
  }

  cancelAll(): void {
    if (this.active) this.cancel(this.active.gameId)
  }
}

function recap(recent: RecentMessage[]): string {
  const last = recent.slice(-6)
  if (last.length === 0) return ''
  const lines = last.map(
    (m) => `${m.role === 'user' ? 'Student' : 'Coach'}: ${clip(m.text.replace(/\s+/g, ' '), 500)}`
  )
  return `<earlier_conversation>\n${lines.join('\n')}\n</earlier_conversation>\n\n`
}
