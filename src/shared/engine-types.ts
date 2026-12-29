import type { Score } from './chess/winning'
import type { UciOption } from './chess/uci-parse'

export interface EngineRecord {
  id: string
  /** display name (user-editable) */
  name: string
  /** absolute path to the executable */
  path: string
  kind: 'stockfish' | 'uci'
  /** release tag for managed Stockfish installs, e.g. sf_19 */
  version?: string
  /** `id name` reported by the engine */
  idName?: string
  enabled: boolean
  /** installed by the app into userData/engines/<id>/ (only these folders may be deleted) */
  managed: boolean
  /** option overrides (name -> value) applied after `uciok` */
  options: Record<string, string>
  installedAt: string
  lastError?: string
}

export interface EngineOptionsInfo {
  idName: string
  options: UciOption[]
  values: Record<string, string>
}

export interface StockfishRelease {
  tag: string
  name: string
  date: string
  prerelease: boolean
}

export interface InstallProgress {
  phase: 'query' | 'download' | 'verify' | 'extract' | 'handshake' | 'done' | 'error'
  received?: number
  total?: number
  message: string
}

export interface AnalysisLine {
  multipv: number
  /** White's point of view */
  score: Score
  depth: number
  pvUci: string[]
  pvSan: string[]
}

export interface AnalysisUpdate {
  panelId: string
  searchId: number
  fen: string
  engineId: string
  lines: AnalysisLine[]
  depth: number
  nps: number
  nodes: number
  timeMs: number
  /** true when the engine has sent bestmove for this search */
  done: boolean
  /** set when the position has no legal moves */
  terminal?: 'checkmate' | 'stalemate' | 'draw'
  error?: string
}

export interface ReviewProgress {
  gameId: string
  done: number
  total: number
  state: 'running' | 'complete' | 'cancelled' | 'error'
  error?: string
}
