import { useSyncExternalStore } from 'react'
import type { GameRecord, GameSummary, Settings, AppInfo } from '@shared/types'
import { DEFAULT_SETTINGS } from '@shared/types'
import type { BoardArrow, DescribeProgress } from '@shared/ipc'
import type {
  AnalysisUpdate,
  EngineRecord,
  InstallProgress,
  ReviewProgress
} from '@shared/engine-types'
import type { Score } from '@shared/chess/winning'

export type ModalName =
  'load' | 'library' | 'import' | 'engines' | 'settings' | 'first-run' | 'shortcuts' | null
export type RightTab = 'analysis' | 'review' | 'coach'

export interface Toast {
  id: number
  text: string
  kind: 'info' | 'error' | 'ok'
}

export interface AppState {
  game: GameRecord | null
  currentId: string
  orientation: 'white' | 'black'
  /** true when the open game differs from the saved copy */
  dirty: boolean
  library: GameSummary[]
  settings: Settings
  engines: EngineRecord[]
  info: AppInfo | null
  modal: ModalName
  /** the step of the first run (1 to 3) while it is going on, so that Engines can return to it */
  firstRunStep: number | null
  rightTab: RightTab
  toasts: Toast[]
  /** arrows drawn on the board (engine best moves, Claude's show_arrows) */
  arrows: BoardArrow[]
  /** eval of the position on the board (White's POV) shown in the eval bar */
  evalScore: Score | null
  /** live analysis panels (each runs one engine) and their latest results */
  panels: { id: string; engineId: string; multipv: number }[]
  analysis: Record<string, AnalysisUpdate>
  analysisOn: boolean
  install: InstallProgress | null
  reviewProgress: Record<string, ReviewProgress>
  /** move description jobs, by game id */
  describe: Record<string, DescribeProgress>
  /** the answer currently being streamed from the coach */
  streaming: {
    gameId: string
    messageId: string
    text: string
    status: string
    tools: { name: string; summary: string; done: boolean }[]
    /** what the question was about, kept so the answer is tagged correctly even if the user switches games */
    about: { nodeId: string; ply: number; fen: string; moveLabel: string }
  } | null
  coachStatus: { ok: boolean; detail: string; backend: string } | null
  ready: boolean
}

const initial: AppState = {
  game: null,
  currentId: 'root',
  orientation: 'white',
  dirty: false,
  library: [],
  settings: DEFAULT_SETTINGS,
  engines: [],
  info: null,
  modal: null,
  firstRunStep: null,
  rightTab: 'analysis',
  toasts: [],
  arrows: [],
  evalScore: null,
  panels: [],
  analysis: {},
  analysisOn: true,
  install: null,
  reviewProgress: {},
  describe: {},
  streaming: null,
  coachStatus: null,
  ready: false
}

let state: AppState = initial
const listeners = new Set<() => void>()

export function getState(): AppState {
  return state
}

export function setState(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)): void {
  const p = typeof patch === 'function' ? patch(state) : patch
  state = { ...state, ...p }
  for (const l of listeners) l()
}

export function subscribe(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

export function useAppState<T>(selector: (s: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state))
}

let toastSeq = 0
export function toast(text: string, kind: Toast['kind'] = 'info', ms = 5000): void {
  const id = ++toastSeq
  setState((s) => ({ toasts: [...s.toasts, { id, text, kind }] }))
  setTimeout(() => setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), ms)
}
