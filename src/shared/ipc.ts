// The single IPC contract between renderer and main. Both sides import these types.
// Adding a channel: add it to IpcInvokeMap/IpcEventMap AND to the registries below
// (the `satisfies` clauses make a missing entry a compile error).
import type {
  AiProviderId,
  AppInfo,
  ChatMessage,
  DeepPartial,
  DescriptionItem,
  GameRecord,
  GameSummary,
  ImportCandidate,
  InitSummary,
  ReviewData,
  Settings,
  ViewState
} from './types'
import type {
  AnalysisUpdate,
  EngineOptionsInfo,
  EngineRecord,
  InstallProgress,
  ReviewProgress,
  StockfishRelease
} from './engine-types'
import type { AiKeyProvider } from './ai-providers'

export interface AiTestResult {
  ok: boolean
  /** how far the test got */
  stage: 'key' | 'models' | 'answer' | 'done'
  model: string
  models: { id: string; free?: boolean; price?: string }[]
  sample?: string
  message: string
  /** key and settings were stored */
  saved: boolean
}

export interface IpcInvokeMap {
  'app:info': { req: void; res: AppInfo }
  'app:open-external': { req: { url: string }; res: void }
  'app:push-state': { req: ViewState; res: void }
  /** the renderer's answer to the 'app:flush' event: is a changed game still unsaved? */
  'app:flush-done': { req: { unsaved: boolean }; res: void }

  'games:list': { req: void; res: GameSummary[] }
  'games:get': { req: { id: string }; res: GameRecord | null }
  'games:save': { req: { game: GameRecord }; res: GameSummary }
  'games:delete': { req: { id: string }; res: void }

  'import:chesscom': { req: { username: string; months: number }; res: ImportCandidate[] }
  'import:lichess': { req: { username: string; max: number }; res: ImportCandidate[] }
  'import:lichess-game': { req: { idOrUrl: string }; res: ImportCandidate }

  'settings:get': { req: void; res: Settings }
  'settings:set': { req: DeepPartial<Settings>; res: Settings }

  'engines:list': { req: void; res: EngineRecord[] }
  'engines:releases': { req: void; res: StockfishRelease[] }
  'engines:install-stockfish': { req: { tag?: string }; res: EngineRecord }
  'engines:add': { req: { path: string; name?: string }; res: EngineRecord }
  'engines:pick-file': { req: void; res: string | null }
  'engines:set-enabled': { req: { id: string; enabled: boolean }; res: EngineRecord }
  'engines:rename': { req: { id: string; name: string }; res: EngineRecord }
  'engines:remove': { req: { id: string }; res: void }
  'engines:get-options': { req: { id: string }; res: EngineOptionsInfo }
  'engines:set-option': { req: { id: string; name: string; value: string }; res: EngineRecord }

  'analysis:start': {
    req: { panelId: string; engineId: string; fen: string; multipv: number; depth?: number }
    res: void
  }
  'analysis:stop': { req: { panelId: string }; res: void }

  'review:start': {
    req: {
      gameId: string
      engineId: string
      mode: 'nodes' | 'depth' | 'time'
      nodes: number
      depth: number
      movetimeMs: number
      startFen: string
      moves: { nodeId: string; uci: string }[]
    }
    res: void
  }
  'review:cancel': { req: { gameId: string }; res: void }

  'chat:send': {
    req: {
      gameId: string
      text: string
      nodeId: string
      ply: number
      fen: string
      moveLabel: string
      claudeSessionId?: string
      recent?: { role: 'user' | 'assistant'; text: string }[]
    }
    res: { userMessage: ChatMessage; assistantId: string }
  }
  'chat:cancel': { req: { gameId: string }; res: void }
  'coach:status': {
    req: void
    res: {
      backend: string
      ok: boolean
      detail: string
      resolvedPath?: string
      init?: InitSummary
    }
  }

  /** "Your AI". Keys are sent to main and never come back. */
  'ai:status': {
    req: void
    res: { keys: Record<AiKeyProvider, boolean>; encryptionAvailable: boolean }
  }
  'ai:models': {
    req: { provider: AiProviderId; key?: string; url?: string }
    res: { models: { id: string; free?: boolean; price?: string }[] }
  }
  /** stops the running test; nothing is saved after it */
  'ai:cancel-test': { req: void; res: void }
  'ai:save-and-test': {
    req: {
      provider: AiProviderId
      key?: string
      model?: string
      url?: string
      consent: boolean
    }
    res: AiTestResult
  }
  'ai:clear-key': { req: { provider: AiKeyProvider }; res: void }
  /** describe the moves of a stored, reviewed game that have no current description */
  'describe:start': { req: { gameId: string; retry?: string[] }; res: void }
  'describe:cancel': { req: { gameId: string }; res: void }
}

export interface DescribeProgress {
  gameId: string
  state: 'queued' | 'running' | 'done' | 'cancelled' | 'error'
  /** moves still being waited for */
  nodeIds: string[]
  /** e.g. "Gemini is busy, trying again…" */
  status?: string
  error?: string
}

export type ChatEvent = { gameId: string; messageId: string } & (
  | { kind: 'status'; text: string }
  | { kind: 'delta'; text: string }
  | { kind: 'tool'; name: string; summary: string; state: 'start' | 'end' }
  | { kind: 'done'; text: string; claudeSessionId?: string }
  | { kind: 'error'; text: string }
)

export interface BoardArrow {
  from: string
  to: string
  color: 'green' | 'red' | 'blue' | 'yellow'
}

export interface IpcEventMap {
  'engines:install-progress': InstallProgress
  'analysis:update': AnalysisUpdate
  'review:progress': ReviewProgress
  'review:done': { gameId: string; review: ReviewData }
  'describe:progress': DescribeProgress
  'describe:items': { gameId: string; items: Record<string, DescriptionItem> }
  'chat:event': ChatEvent
  /** the window is closing: write pending saves (and the unsaved game too when saveUnsaved is true) */
  'app:flush': { saveUnsaved: boolean }
  'board:arrows': { arrows: BoardArrow[] }
  'board:set-position': { fen: string }
}

type Registry<T> = { [K in keyof T]: true }

export const INVOKE_CHANNELS = {
  'app:info': true,
  'app:open-external': true,
  'app:push-state': true,
  'app:flush-done': true,
  'games:list': true,
  'games:get': true,
  'games:save': true,
  'games:delete': true,
  'import:chesscom': true,
  'import:lichess': true,
  'import:lichess-game': true,
  'settings:get': true,
  'settings:set': true,
  'engines:list': true,
  'engines:releases': true,
  'engines:install-stockfish': true,
  'engines:add': true,
  'engines:pick-file': true,
  'engines:set-enabled': true,
  'engines:rename': true,
  'engines:remove': true,
  'engines:get-options': true,
  'engines:set-option': true,
  'analysis:start': true,
  'analysis:stop': true,
  'review:start': true,
  'review:cancel': true,
  'chat:send': true,
  'chat:cancel': true,
  'coach:status': true,
  'ai:status': true,
  'ai:models': true,
  'ai:cancel-test': true,
  'ai:save-and-test': true,
  'ai:clear-key': true,
  'describe:start': true,
  'describe:cancel': true
} as const satisfies Registry<IpcInvokeMap>

export const EVENT_CHANNELS = {
  'engines:install-progress': true,
  'analysis:update': true,
  'review:progress': true,
  'review:done': true,
  'describe:progress': true,
  'describe:items': true,
  'chat:event': true,
  'app:flush': true,
  'board:arrows': true,
  'board:set-position': true
} as const satisfies Registry<IpcEventMap>

export type InvokeChannel = keyof IpcInvokeMap
export type EventChannel = keyof IpcEventMap

/** The API exposed on window.api by the preload script. */
export interface ChessApi {
  invoke<C extends InvokeChannel>(
    channel: C,
    ...args: IpcInvokeMap[C]['req'] extends void ? [] : [IpcInvokeMap[C]['req']]
  ): Promise<IpcInvokeMap[C]['res']>
  on<C extends EventChannel>(channel: C, cb: (payload: IpcEventMap[C]) => void): () => void
}
