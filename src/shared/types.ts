import { isOldReview } from './chess/review'
// Data types shared by main, preload and renderer. All JSON-serialisable.
import type { GameTree } from './chess/game'
import { eloOf, playedAtOf, speedOf, type Speed } from './library'
import type { Score, MoveClass, Thresholds } from './chess/winning'

export const SCHEMA_VERSION = 1

// ---------- games ----------
export type GameSource =
  | { type: 'paste' }
  | { type: 'file' }
  | { type: 'chesscom'; url?: string }
  | { type: 'lichess'; url?: string }

export interface ReviewMove {
  nodeId: string
  ply: number
  color: 'w' | 'b'
  san: string
  uci: string
  /** engine's best move in the position before this move */
  bestUci: string | null
  bestSan: string | null
  /** engine's principal variation from the position before this move, in SAN */
  bestPv: string[]
  /** eval (White's POV) of the position before the move (= value of the best move) */
  evalBefore: Score
  /** eval (White's POV) of the position after the move was played */
  evalAfter: Score
  /** drop in winning chances for the mover (0..2) */
  drop: number
  cls: MoveClass
  // ---- added in v2 (all optional: older stored reviews do not have them) ----
  /** engine's second-best move in the position before this move (null when there is none) */
  secondUci?: string | null
  /** eval (White's POV) of that second-best move */
  secondScore?: Score
  /** the position before the move had exactly one legal move */
  forced?: boolean
  /** the move gives up real material along the engine's line */
  sacrifice?: boolean
  /** engine's line from the position AFTER the move (UCI), i.e. the opponent's best reply and on */
  afterPv?: string[]
  /** engine's best line from the position BEFORE the move, in UCI */
  bestPvUci?: string[]
  /** the move captures on the square where the opponent's last move captured */
  recapture?: boolean
  /** the move captures something */
  captures?: boolean
  /** number of legal moves in the position before the move */
  legalMoves?: number
}

export interface ReviewData {
  /** 3 from 0.3.0 on; missing or lower means the review is old and must be redone */
  formatVersion?: number
  /** node budget per position (node-limited reviews) */
  nodes?: number
  engineId: string
  engineName: string
  depth?: number
  movetimeMs?: number
  createdAt: string
  /** false if the run was cancelled part-way */
  complete: boolean
  /** eval (White's POV) of every position along the main line: index 0 = start position */
  positionEvals: Score[]
  moves: ReviewMove[]
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  /** the ply (move) the board was on when the message was sent; 0 = start */
  ply: number
  nodeId: string
  fen: string
  /** SAN label of that move for display, e.g. "12. Nxe5" */
  moveLabel: string
  createdAt: string
  /** compact tool-call summaries shown under assistant messages */
  tools?: { name: string; summary: string }[]
  error?: boolean
}

export interface ChatThread {
  messages: ChatMessage[]
  /** Claude Code session id so follow-ups continue the same conversation */
  claudeSessionId?: string
}

/** An AI-written description of one move. `failed` holds why none could be shown (then `text` is ''). */
export interface DescriptionItem {
  /** hash of the facts it was written from and the prompt version */
  key: string
  text: string
  failed?: string
  provider: AiProviderId
  model: string
  at: string
}

export interface GameDescriptions {
  promptVersion: string
  /** by node id */
  items: Record<string, DescriptionItem>
}

export interface GameRecord {
  schemaVersion: number
  id: string
  headers: Record<string, string>
  result: string
  tree: GameTree
  source: GameSource
  createdAt: string
  updatedAt: string
  review?: ReviewData
  descriptions?: GameDescriptions
  thread: ChatThread
}

export interface GameSummary {
  id: string
  white: string
  black: string
  date: string
  /** sortable date and time of play (see playedAtOf); null when the file has none */
  playedAt: string | null
  whiteElo: number | null
  blackElo: number | null
  speed: Speed
  /** the stored review was made by an older version and has to be redone */
  oldReview?: boolean
  event: string
  result: string
  plyCount: number
  hasReview: boolean
  source: GameSource['type']
  /** original game URL for imported games (used to avoid duplicates) */
  url?: string
  createdAt: string
}

export function summarize(g: GameRecord): GameSummary {
  let plyCount = 0
  let cur = g.tree.nodes['root']
  while (cur && cur.children.length > 0) {
    cur = g.tree.nodes[cur.children[0]]
    plyCount++
  }
  return {
    id: g.id,
    white: g.headers['White'] ?? '?',
    black: g.headers['Black'] ?? '?',
    date: g.headers['Date'] ?? '',
    playedAt: playedAtOf(g.headers),
    whiteElo: eloOf(g.headers['WhiteElo']),
    blackElo: eloOf(g.headers['BlackElo']),
    speed: speedOf(g.headers['TimeControl']),
    ...(g.review && isOldReview(g.review) ? { oldReview: true } : {}),
    event: g.headers['Event'] ?? '',
    result: g.result,
    plyCount,
    hasReview: !!g.review,
    source: g.source.type,
    url: 'url' in g.source ? g.source.url : undefined,
    createdAt: g.createdAt
  }
}

// ---------- importing ----------
export interface ImportCandidate {
  key: string
  pgn: string
  white: string
  black: string
  result: string
  date: string
  timeControl?: string
  url?: string
  source: 'chesscom' | 'lichess'
}

// ---------- settings ----------
export const REVIEW_QUALITIES = [
  { name: 'Fast', nodes: 200_000 },
  { name: 'Standard', nodes: 1_000_000 },
  { name: 'Deep', nodes: 3_000_000 }
] as const

/** "Standard quality", or the node count for a value that is not one of the presets. */
export function qualityLabel(nodes: number): string {
  const q = REVIEW_QUALITIES.find((x) => x.nodes === nodes)
  return q ? `${q.name} quality` : `${nodes} nodes per position`
}

export type ReviewMode = 'nodes' | 'depth' | 'time'

export type ExplainDepth = 'brief' | 'standard' | 'detailed'

export type AiProviderId =
  'none' | 'gemini' | 'openai' | 'anthropic' | 'openrouter' | 'custom' | 'ollama' | 'claude-code'

/** "Your AI": the one setting behind descriptions and the coach. Keys are stored apart (secrets.json). */
export interface AiSettings {
  provider: AiProviderId
  /** chosen model per provider (Claude Code keeps its own in `coach.claudeCodeModel`) */
  models: Partial<Record<AiProviderId, string>>
  customUrl: string
  ollamaUrl: string
  /** per provider: the consent version the user accepted */
  consent: Partial<Record<AiProviderId, string>>
  /** per provider: describe games automatically (used by move descriptions) */
  autoDescribe: Partial<Record<AiProviderId, boolean>>
}

export interface Settings {
  /** `rating` is used when `ratingMode` is 'manual'; 'auto' takes it from the user's games */
  profile: {
    rating: number
    ratingMode: 'auto' | 'manual'
    goals: string
    explainDepth: ExplainDepth
  }
  /** Claude Code extras */
  coach: {
    /** model alias or id for Claude Code */
    claudeCodeModel: string
    /** manual path to the claude executable (optional) */
    claudePath: string
  }
  defaultEngineId: string
  review: {
    mode: ReviewMode
    /** node budget per position, used in 'nodes' mode */
    nodes: number
    depth: number
    movetimeMs: number
    /** review a game automatically when it is opened (no button press needed) */
    auto: boolean
  }
  thresholds: Thresholds
  analysis: {
    multipv: number
    showArrows: boolean
    /** how the engine's lines are drawn: arrows, small quality marks, or both */
    lineStyle: 'both' | 'arrows' | 'marks'
  }
  appearance: {
    boardTheme: 'brown' | 'blue' | 'green' | 'gray'
    mode: 'light' | 'dark' | 'system'
    /** show the class badge on the piece that just moved (needs a review) */
    moveBadges: boolean
  }
  ai: AiSettings
  import: { chesscomUser: string; lichessUser: string }
  onboarding: { engineOffered: boolean }
}

export const DEFAULT_SETTINGS: Settings = {
  profile: {
    rating: 1200,
    ratingMode: 'auto',
    goals: 'Improve steadily and understand my mistakes.',
    explainDepth: 'standard'
  },
  coach: {
    claudeCodeModel: 'claude-sonnet-5-5',
    claudePath: ''
  },
  defaultEngineId: '',
  review: { mode: 'nodes', nodes: 1_000_000, depth: 16, movetimeMs: 500, auto: true },
  thresholds: { inaccuracy: 0.1, mistake: 0.2, blunder: 0.4 },
  analysis: { multipv: 3, showArrows: true, lineStyle: 'both' },
  appearance: { boardTheme: 'brown', mode: 'system', moveBadges: true },
  ai: {
    provider: 'none',
    models: {},
    customUrl: '',
    ollamaUrl: 'http://127.0.0.1:11434',
    consent: {},
    autoDescribe: {}
  },
  import: { chesscomUser: '', lichessUser: '' },
  onboarding: { engineOffered: false }
}

export function mergeSettings(base: Settings, patch: DeepPartial<Settings>): Settings {
  const out = JSON.parse(JSON.stringify(base)) as Record<string, unknown>
  const walk = (dst: Record<string, unknown>, src: Record<string, unknown>): void => {
    for (const [k, v] of Object.entries(src)) {
      if (v === undefined) continue
      if (
        v &&
        typeof v === 'object' &&
        !Array.isArray(v) &&
        typeof dst[k] === 'object' &&
        dst[k] !== null
      ) {
        walk(dst[k] as Record<string, unknown>, v as Record<string, unknown>)
      } else dst[k] = v
    }
  }
  walk(out, patch as Record<string, unknown>)
  return out as unknown as Settings
}

export type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] }

// ---------- app ----------
export interface AppInfo {
  version: string
  userData: string
  platform: string
  arch: string
  isDev: boolean
}

/** The renderer mirrors its view state to main so Claude's tools can read it without a round trip. */
export interface ViewState {
  gameId: string | null
  fen: string
  /** position before the move just played (null at the start) */
  fenBefore: string | null
  nodeId: string
  ply: number
  lastMoveSan: string | null
  /** main-line-of-this-branch movetext up to here, no headers */
  pgnSoFar: string
  sideToMove: 'w' | 'b'
  startFen: string
  headers: Record<string, string>
}

/** What a Claude Code run reported at start-up (shown in Settings as "what still loads"). */
export interface InitSummary {
  tools: string[]
  mcpServers: { name: string; status: string }[]
  plugins: string[]
  agents: string[]
  skills: string[]
  slashCommands: string[]
  model?: string
  at: string
}
