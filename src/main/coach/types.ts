// Backend-neutral coach interface: the chat UI does not care which backend answers.
export interface CoachSink {
  /** short state text such as "thinking…" */
  status(text: string): void
  /** a piece of the answer, as it is produced */
  delta(text: string): void
  tool(name: string, summary: string, state: 'start' | 'end'): void
  /** the turn finished: the whole answer, and the Claude Code session id when there is one */
  done(text: string, sessionId?: string): void
  error(text: string): void
}

export interface RecentMessage {
  role: 'user' | 'assistant'
  text: string
}

export interface CoachRequest {
  /** context block + the student's question (what the model reads) */
  prompt: string
  /** the student's question alone */
  question: string
  model: string
  /** Claude Code: continue this conversation */
  claudeSessionId?: string
  /** earlier messages of this game's thread, newest last (used by the API backend and to recover a lost session) */
  recent: RecentMessage[]
}

export interface CoachRun {
  cancel(): void
  finished: Promise<void>
}

export interface CoachBackend {
  readonly name: string
  send(req: CoachRequest, sink: CoachSink): CoachRun
}

export type { InitSummary } from '../../shared/types'
