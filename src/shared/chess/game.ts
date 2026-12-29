// Game model: a move tree with variations, built on chess.js for legality / SAN / FEN.
// Plain JSON-serialisable (stored in game files, passed over IPC).
import { Chess } from 'chess.js'
import { parsePgn, pgnEscape, type PgnGame, type PgnMove } from './pgn'

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
export const ROOT = 'root'

export type Color = 'w' | 'b'

export interface MoveNode {
  id: string
  parent: string | null
  /** SAN of the move that led here ('' for root) */
  san: string
  /** UCI of that move ('' for root) */
  uci: string
  /** position after the move */
  fen: string
  /** half-moves played from the game's start position (root = 0) */
  ply: number
  /** colour that made the move (undefined for root) */
  color?: Color
  comment?: string
  nags: number[]
  /** children[0] is the main continuation, the rest are variations */
  children: string[]
}

export interface GameTree {
  startFen: string
  nodes: Record<string, MoveNode>
  nextId: number
}

export interface ParsedGame {
  headers: Record<string, string>
  tree: GameTree
  result: string
  initialComment?: string
}

export class GameError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GameError'
  }
}

export function isValidFen(fen: string): boolean {
  try {
    new Chess(fen.trim())
    return true
  } catch {
    return false
  }
}

export function createTree(startFen: string = START_FEN): GameTree {
  const fen = startFen.trim()
  try {
    new Chess(fen)
  } catch {
    throw new GameError(`Invalid FEN: ${fen}`)
  }
  return {
    startFen: fen,
    nextId: 1,
    nodes: {
      [ROOT]: { id: ROOT, parent: null, san: '', uci: '', fen, ply: 0, nags: [], children: [] }
    }
  }
}

export function sideToMove(fen: string): Color {
  return fen.split(' ')[1] === 'b' ? 'b' : 'w'
}

/** Full move number (1-based) of the position's side to move. */
export function fullMoveNumber(fen: string): number {
  const n = Number(fen.split(' ')[5])
  return Number.isFinite(n) && n > 0 ? n : 1
}

function toUci(m: { from: string; to: string; promotion?: string }): string {
  return `${m.from}${m.to}${m.promotion ?? ''}`
}

/** Parse UCI like e2e4 / e7e8q. */
export function parseUciMove(uci: string): { from: string; to: string; promotion?: string } | null {
  const m = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(uci)
  return m ? { from: m[1], to: m[2], promotion: m[3] } : null
}

/**
 * Add `move` (SAN or UCI) as a child of `parentId`. If an identical continuation already exists
 * its id is returned (no duplicate). Throws GameError on an illegal move.
 */
export function addMove(
  tree: GameTree,
  parentId: string,
  move: string,
  extra?: { comment?: string; nags?: number[] }
): string {
  const parent = tree.nodes[parentId]
  if (!parent) throw new GameError(`Unknown node ${parentId}`)
  const chess = new Chess(parent.fen)
  let res
  try {
    const uci = parseUciMove(move)
    res = uci ? chess.move(uci) : chess.move(move)
  } catch {
    throw new GameError(`Illegal move "${move}" in position ${parent.fen}`)
  }
  const uci = toUci(res)
  for (const cid of parent.children) {
    if (tree.nodes[cid].uci === uci) return cid
  }
  const id = `n${tree.nextId++}`
  tree.nodes[id] = {
    id,
    parent: parentId,
    san: res.san,
    uci,
    fen: chess.fen(),
    ply: parent.ply + 1,
    color: res.color,
    comment: extra?.comment,
    nags: extra?.nags ?? [],
    children: []
  }
  parent.children.push(id)
  return id
}

/** Ids from the root's first child along children[0] to the end of the main line. */
export function mainLine(tree: GameTree): string[] {
  const out: string[] = []
  let cur = tree.nodes[ROOT]
  while (cur.children.length > 0) {
    cur = tree.nodes[cur.children[0]]
    out.push(cur.id)
  }
  return out
}

/** Ids from the root's child down to `id` (inclusive). Empty for the root. */
export function pathTo(tree: GameTree, id: string): string[] {
  const out: string[] = []
  let cur: MoveNode | undefined = tree.nodes[id]
  while (cur && cur.parent !== null) {
    out.push(cur.id)
    cur = tree.nodes[cur.parent]
  }
  return out.reverse()
}

/** Continue along children[0] from `id` to the end of that line. */
export function lineEnd(tree: GameTree, id: string): string {
  let cur = tree.nodes[id]
  while (cur.children.length > 0) cur = tree.nodes[cur.children[0]]
  return cur.id
}

function convertLine(
  tree: GameTree,
  parentId: string,
  moves: PgnMove[],
  startPly: number
): { firstError?: string } {
  let cur = parentId
  let ply = startPly
  for (const m of moves) {
    let id: string
    try {
      id = addMove(tree, cur, m.san, { comment: m.comment, nags: m.nags })
    } catch {
      const n = Math.floor(ply / 2) + 1
      const dots = sideToMove(tree.nodes[cur].fen) === 'w' ? '.' : '...'
      throw new GameError(`Illegal or unreadable move "${m.san}" (move ${n}${dots})`)
    }
    // variations are alternatives to this move: they start from the same parent
    for (const v of m.variations) convertLine(tree, cur, v, ply)
    cur = id
    ply++
  }
  return {}
}

export const UNSUPPORTED_VARIANT = 'This variant is not supported.'
const BAD_START = 'The starting position in this game (its FEN) is not a valid chess position.'

/** A Chess960-style start: rook files as castling rights, or all pawns home behind a shuffled rank. */
function is960(fen: string): boolean {
  const [board = '', , castling = ''] = fen.trim().split(/\s+/)
  if (/[A-H]|[a-h]/.test(castling.replace(/[KQkq-]/g, ''))) return true
  const rows = board.split('/')
  return (
    /[KQkq]/.test(castling) &&
    rows[1] === 'pppppppp' &&
    rows[6] === 'PPPPPPPP' &&
    rows[7] !== 'RNBQKBNR' &&
    rows[7].length === 8 &&
    /^[KQRBN]{8}$/.test(rows[7])
  )
}

export function treeFromPgnGame(g: PgnGame): GameTree {
  const variant = (g.headers['Variant'] ?? '').trim()
  if (variant && !/^(standard|chess|from position)$/i.test(variant))
    throw new GameError(UNSUPPORTED_VARIANT)
  const fen = g.headers['FEN'] ?? START_FEN
  if (is960(fen)) throw new GameError(UNSUPPORTED_VARIANT)
  if (!isValidFen(fen)) throw new GameError(BAD_START)
  const tree = createTree(fen)
  convertLine(tree, ROOT, g.moves, 0)
  if (g.initialComment) tree.nodes[ROOT].comment = g.initialComment
  return tree
}

/** Parse PGN text (one or more games) into trees. Throws PgnError or GameError with a readable message. */
export function parseGames(text: string): ParsedGame[] {
  return parsePgn(text).map((g) => ({
    headers: g.headers,
    tree: treeFromPgnGame(g),
    result: g.result,
    initialComment: g.initialComment
  }))
}

export type ParsedInput =
  | { kind: 'fen'; fen: string; tree: GameTree; headers: Record<string, string> }
  | { kind: 'pgn'; games: ParsedGame[] }

/** Accepts a FEN or PGN (one or more games). Throws an Error with a user-readable message. */
export function parseInput(raw: string): ParsedInput {
  const text = raw.trim()
  if (!text) throw new GameError('Nothing to load: paste a PGN or a FEN.')
  const looksLikeFen =
    !text.includes('\n') && /^[prnbqkPRNBQK1-8]+(\/[prnbqkPRNBQK1-8]+){7}\s+[wb]\s/.test(text)
  if (looksLikeFen) {
    const fen = text.replace(/\s+/g, ' ')
    if (is960(fen)) throw new GameError(UNSUPPORTED_VARIANT)
    if (!isValidFen(fen)) throw new GameError(`This FEN is not valid: ${fen}`)
    return { kind: 'fen', fen, tree: createTree(fen), headers: { SetUp: '1', FEN: fen } }
  }
  const games = parseGames(text)
  if (games.length === 0) throw new GameError('No game found in the pasted text.')
  return { kind: 'pgn', games }
}

/** Full-move number of the move that led to 
ode (correct for games that start from a FEN). */
export function moveNumberOf(node: MoveNode): number {
  const n = fullMoveNumber(node.fen)
  return node.color === 'b' ? Math.max(1, n - 1) : n
}

function moveNumberText(node: MoveNode, forceNumber: boolean): string {
  const n = moveNumberOf(node)
  if (node.color === 'w') return `${n}. `
  return forceNumber ? `${n}... ` : ''
}

function nagText(nags: number[]): string {
  return nags.map((n) => ` $${n}`).join('')
}

function writeLine(tree: GameTree, firstId: string, forceNumberAtStart: boolean): string {
  const parts: string[] = []
  let id: string | undefined = firstId
  let force = forceNumberAtStart
  while (id) {
    const node: MoveNode = tree.nodes[id]
    const parent: MoveNode = tree.nodes[node.parent as string]
    let s = moveNumberText(node, force) + node.san + nagText(node.nags)
    if (node.comment) s += ` {${node.comment.replace(/}/g, ')')}}`
    parts.push(s)
    force = false
    // siblings after the first are variations of this move (written after the main move)
    const siblings = parent.children
    if (siblings[0] === id) {
      for (const sid of siblings.slice(1)) {
        parts.push(`(${writeLine(tree, sid, true)})`)
        force = true
      }
    }
    id = node.children[0]
  }
  return parts.join(' ')
}

/** Movetext only (no headers), with variations and comments. */
export function movetext(tree: GameTree, result = '*'): string {
  const root = tree.nodes[ROOT]
  if (root.children.length === 0) return result
  const first = root.children[0]
  const firstNode = tree.nodes[first]
  const startsBlack = sideToMove(tree.startFen) === 'b'
  const body = writeLine(tree, first, startsBlack && firstNode.color === 'b')
  const pre = root.comment ? `{${root.comment.replace(/}/g, ')')}} ` : ''
  return `${pre}${body} ${result}`
}

export function toPgn(tree: GameTree, headers: Record<string, string> = {}, result = '*'): string {
  const h = { ...headers }
  if (tree.startFen !== START_FEN) {
    h['SetUp'] = '1'
    h['FEN'] = tree.startFen
  }
  if (!h['Result']) h['Result'] = result
  const order = ['Event', 'Site', 'Date', 'Round', 'White', 'Black', 'Result']
  const keys = [...order.filter((k) => k in h), ...Object.keys(h).filter((k) => !order.includes(k))]
  const head = keys.map((k) => `[${k} "${pgnEscape(h[k])}"]`).join('\n')
  return `${head}\n\n${movetext(tree, h['Result'])}\n`
}

/** Main line from the start to `id` (following parents), as movetext without headers/result. */
export function pgnUpTo(tree: GameTree, id: string): string {
  // written from the stored moves: replaying a long game on every arrow key made the app stutter
  return pathTo(tree, id)
    .map((nid, i) => {
      const n = tree.nodes[nid]
      return moveNumberText(n, i === 0 && n.color === 'b') + n.san
    })
    .join(' ')
}

export function sanPathText(tree: GameTree, ids: string[]): string {
  return ids.map((id) => tree.nodes[id].san).join(' ')
}

/** Legal move check helpers used by the board. */
export function legalDests(fen: string): Map<string, string[]> {
  const chess = new Chess(fen)
  const dests = new Map<string, string[]>()
  for (const m of chess.moves({ verbose: true })) {
    const arr = dests.get(m.from)
    if (arr) arr.push(m.to)
    else dests.set(m.from, [m.to])
  }
  return dests
}

export function gameStatus(fen: string): {
  inCheck: boolean
  checkmate: boolean
  stalemate: boolean
  draw: boolean
  over: boolean
} {
  const c = new Chess(fen)
  return {
    inCheck: c.inCheck(),
    checkmate: c.isCheckmate(),
    stalemate: c.isStalemate(),
    draw: c.isDraw(),
    over: c.isGameOver()
  }
}

/** Convert a UCI line (from a position) into SAN moves. Stops at the first illegal move. */
export function uciLineToSan(fen: string, uciMoves: string[]): string[] {
  const chess = new Chess(fen)
  const out: string[] = []
  for (const u of uciMoves) {
    const p = parseUciMove(u)
    if (!p) break
    try {
      out.push(chess.move(p).san)
    } catch {
      break
    }
  }
  return out
}

/** SAN of a single UCI move in a position, or null. */
export function uciToSan(fen: string, uci: string): string | null {
  return uciLineToSan(fen, [uci])[0] ?? null
}

/** Structural check of a game tree coming from outside (renderer / disk). Throws GameError. */
export function validateTree(t: GameTree): void {
  const bad = (m: string): never => {
    throw new GameError(`Invalid game data: ${m}`)
  }
  if (!t || typeof t !== 'object' || !t.nodes || typeof t.startFen !== 'string') bad('missing tree')
  const entries = Object.entries(t.nodes)
  if (entries.length === 0 || entries.length > 50_000) bad('wrong number of moves')
  const root = t.nodes[ROOT]
  if (!root || root.parent !== null) bad('no root')
  for (const [id, n] of entries) {
    if (!n || n.id !== id) bad(`node ${id} has the wrong id`)
    if (typeof n.fen !== 'string' || n.fen.length > 120) bad(`node ${id} has a bad position`)
    if (typeof n.san !== 'string' || n.san.length > 16) bad(`node ${id} has a bad move`)
    if (typeof n.uci !== 'string' || n.uci.length > 5) bad(`node ${id} has a bad move`)
    if (typeof n.ply !== 'number' || !Number.isInteger(n.ply) || n.ply < 0)
      bad(`node ${id} has a bad ply`)
    if (!Array.isArray(n.nags) || n.nags.some((x) => typeof x !== 'number'))
      bad(`node ${id} has bad annotations`)
    if (n.comment !== undefined && (typeof n.comment !== 'string' || n.comment.length > 20_000))
      bad(`node ${id} has a bad comment`)
    if (!Array.isArray(n.children)) bad(`node ${id} has no children list`)
    if (id !== ROOT && (typeof n.parent !== 'string' || !t.nodes[n.parent]))
      bad(`node ${id} has no parent`)
    for (const c of n.children) {
      if (typeof c !== 'string' || !t.nodes[c] || t.nodes[c].parent !== id)
        bad(`node ${id} lists a missing child`)
    }
  }
  // everything must be reachable from the root (no cycles, no orphans)
  let count = 0
  const stack = [ROOT]
  const seen = new Set<string>()
  while (stack.length) {
    const id = stack.pop() as string
    if (seen.has(id)) bad('the move tree contains a loop')
    seen.add(id)
    count++
    for (const c of t.nodes[id].children) stack.push(c)
  }
  if (count !== entries.length) bad('some moves are not connected')
}
