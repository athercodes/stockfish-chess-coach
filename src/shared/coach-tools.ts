// The coach's tool set: one definition used by the MCP server (Claude Code backend) and by the
// Messages-API loop (API backend). Inputs are validated again in main before anything runs.
import { z } from 'zod'
import { isValidFen, parseUciMove, uciToSan } from './chess/game'

export const TOOL_NAMES = [
  'get_current_position',
  'analyze_position',
  'evaluate_move',
  'get_game_review',
  'list_engines',
  'show_arrows',
  'set_position'
] as const
export type ToolName = (typeof TOOL_NAMES)[number]

/** MCP server name; tools are exposed to Claude Code as mcp__chess__<tool>. */
export const MCP_SERVER_NAME = 'chess'
export const mcpToolId = (t: ToolName): string => `mcp__${MCP_SERVER_NAME}__${t}`

export const MAX_TOOL_CALLS_PER_TURN = 20
export const MAX_DEPTH = 24
export const MAX_MULTIPV = 5

const fen = z.string().min(10).max(120).describe('A position in FEN notation.')

export const toolInputs = {
  get_current_position: z.object({}),
  analyze_position: z.object({
    fen,
    depth: z.number().int().min(1).max(MAX_DEPTH).optional().describe('Search depth (default 16).'),
    multipv: z
      .number()
      .int()
      .min(1)
      .max(MAX_MULTIPV)
      .optional()
      .describe('How many best lines to return (default 3).'),
    engine: z
      .string()
      .max(80)
      .optional()
      .describe('Engine id from list_engines (default: the user default engine).')
  }),
  evaluate_move: z.object({
    fen,
    move: z.string().min(2).max(10).describe('The move in SAN (e.g. Nxe5) or UCI (e.g. g1f3).')
  }),
  get_game_review: z.object({
    ply: z
      .number()
      .int()
      .min(1)
      .max(1000)
      .optional()
      .describe('Return full detail for this half-move only.')
  }),
  list_engines: z.object({}),
  show_arrows: z.object({
    arrows: z
      .array(
        z.object({
          from: z.string().regex(/^[a-h][1-8]$/),
          to: z.string().regex(/^[a-h][1-8]$/),
          color: z.enum(['green', 'red', 'blue', 'yellow']).optional()
        })
      )
      .max(8)
      .describe('Arrows to draw on the board. An empty list clears them.')
  }),
  set_position: z.object({
    fen: fen.describe('A position that occurs in the open game; the board jumps to it.')
  })
} as const

export const toolDescriptions: Record<ToolName, string> = {
  get_current_position:
    'The position the user is asking about: FEN, the move just played, move number, side to move and the PGN so far.',
  analyze_position:
    'Run a real chess engine on a position. Returns the best lines (SAN) with evaluations. Use this before claiming anything about tactics, refutations or evaluations.',
  evaluate_move:
    'Evaluate one move in a position with the engine: evaluation before and after, the best alternative and how bad the move was (inaccuracy / mistake / blunder).',
  get_game_review:
    'The stored engine review of the open game: counts and the key mistakes, or one move in full detail with `ply`. Empty if the game has not been reviewed.',
  list_engines: 'The chess engines available to analyse with.',
  show_arrows:
    'Draw arrows on the board to illustrate a point (e.g. the best move). Empty list clears them.',
  set_position:
    'Move the board to a position that occurs in the open game, so the user sees what you are talking about.'
}

/** JSON Schema for the Messages API (Anthropic tool definitions). */
export function anthropicToolDefs(): {
  name: string
  description: string
  input_schema: Record<string, unknown>
}[] {
  return TOOL_NAMES.map((name) => {
    const schema = z.toJSONSchema(toolInputs[name]) as Record<string, unknown>
    delete schema['$schema']
    return { name, description: toolDescriptions[name], input_schema: schema }
  })
}

/** "g5f7" as "Nxf7": the user reads standard notation. */
const asSan = (move: string, fen: unknown): string =>
  (typeof fen === 'string' && parseUciMove(move) && isValidFen(fen) && uciToSan(fen, move)) || move

/** Human summary shown under a chat message while a tool runs. */
export function toolSummary(name: string, input: unknown, engineName?: string): string {
  const short = name.replace(/^mcp__chess__/, '')
  const i = (input ?? {}) as Record<string, unknown>
  const eng = engineName ? ` with ${engineName}` : ' with the engine'
  switch (short) {
    case 'analyze_position':
      return `analysing a position${eng}${typeof i.depth === 'number' ? ` (depth ${i.depth})` : ''}…`
    case 'evaluate_move':
      return `checking ${typeof i.move === 'string' ? asSan(i.move, i.fen) : 'a move'}${eng}…`
    case 'get_current_position':
      return 'reading the current position…'
    case 'get_game_review':
      return 'reading the game review…'
    case 'list_engines':
      return 'looking at the available engines…'
    case 'show_arrows':
      return 'drawing on the board…'
    case 'set_position':
      return 'moving the board…'
    default:
      return `${short}…`
  }
}
