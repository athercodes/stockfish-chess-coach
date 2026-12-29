import type { BrowserWindow } from 'electron'
import type { GameStore } from './storage/games'
import type { SettingsStore } from './storage/settings'
import type { PoliteHttp } from './importers/http'
import type { EngineManager } from './engines/manager'
import type { ReviewService } from './review'
import type { CoachService } from './coach/service'
import type { ChessTools } from './coach/tools'
import type { McpBridge } from './coach/bridge'
import type { SecretStore } from './secrets'
import type { AiDeps } from './ai/setup'
import type { DescribeService } from './ai/describe'
import type { EventChannel, IpcEventMap } from '../shared/ipc'
import type { ViewState } from '../shared/types'

/** Everything the IPC handlers and services share. Built once in index.ts. */
export interface AppContext {
  userData: string
  games: GameStore
  settings: SettingsStore
  http: PoliteHttp
  engines: EngineManager
  reviews: ReviewService
  coach: CoachService
  tools: ChessTools
  bridge: McpBridge
  secrets: SecretStore
  /** what the AI layer needs (built with the coach) */
  ai: AiDeps
  /** AI move descriptions (built with the coach) */
  describe: DescribeService
  /** latest view state mirrored from the renderer (for Claude's tools) */
  viewState: ViewState | null
  getWindow: () => BrowserWindow | null
  emit: <C extends EventChannel>(channel: C, payload: IpcEventMap[C]) => void
  /** run on app quit (engine shutdown etc.) */
  onQuit: (fn: () => Promise<void> | void) => void
}
