// Actions that change the open game. The renderer is the single writer of game files.
import {
  addMove,
  createTree,
  fullMoveNumber,
  parseInput,
  pgnUpTo,
  ROOT,
  lineEnd,
  moveNumberOf,
  sideToMove,
  type GameTree,
  type ParsedGame
} from '@shared/chess/game'
import { reviewMatchesMainLine } from '@shared/chess/review'
import { userColor } from '@shared/library'
import { SCHEMA_VERSION, type GameRecord, type GameSource, type ViewState } from '@shared/types'
import { getState, setState, toast } from './store'

const api = (): Window['api'] => window.api

export function newId(): string {
  return crypto.randomUUID()
}

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export function recordFromParsed(
  p: { headers: Record<string, string>; tree: GameTree; result: string },
  source: GameSource
): GameRecord {
  const now = new Date().toISOString()
  return {
    schemaVersion: SCHEMA_VERSION,
    id: newId(),
    headers: p.headers,
    result: p.result,
    tree: p.tree,
    source,
    createdAt: now,
    updatedAt: now,
    thread: { messages: [] }
  }
}

export function openGame(g: GameRecord, atNode = ROOT, dirty = false): void {
  flushPendingSave() // a pending autosave belongs to the game we are leaving
  // the user's own colour at the bottom; a manual flip stays until another game is opened
  const { game, orientation, settings } = getState()
  const mine = userColor(g.headers['White'] ?? '', g.headers['Black'] ?? '', settings.import)
  setState({
    game: g,
    currentId: atNode,
    dirty,
    arrows: [],
    orientation: game?.id === g.id ? orientation : (mine ?? 'white')
  })
  pushViewState()
}

/** Parse pasted text. Returns the list of games found (PGN may hold several) or opens a FEN directly. */
export function parseText(text: string): { games: ParsedGame[] } | { opened: true } {
  const r = parseInput(text)
  if (r.kind === 'fen') {
    openGame(
      recordFromParsed({ headers: r.headers, tree: r.tree, result: '*' }, { type: 'paste' }),
      ROOT,
      false
    )
    return { opened: true }
  }
  return { games: r.games }
}

export function openParsedGame(p: ParsedGame, source: GameSource = { type: 'paste' }): void {
  openGame(recordFromParsed(p, source), ROOT, false)
}

export function isSaved(id: string): boolean {
  return getState().library.some((g) => g.id === id)
}

let saveTimer: ReturnType<typeof setTimeout> | null = null

/** Write the open game now if it is in the library and has unsaved changes (no waiting for the timer). */
export function flushPendingSave(): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
  const { game, dirty } = getState()
  if (game && dirty && isSaved(game.id)) {
    api()
      .invoke('games:save', { game })
      .then(() => refreshLibrary())
      .catch((e) => toast(`Could not save the game: ${errMsg(e)}`, 'error'))
  }
}

/** Called by main when the window is closing. */
export async function flushForClose(saveUnsaved: boolean): Promise<{ unsaved: boolean }> {
  const { game, dirty } = getState()
  if (!game) return { unsaved: false }
  if (isSaved(game.id)) {
    if (dirty || saveTimer) await saveNow()
    return { unsaved: false }
  }
  if (!dirty) return { unsaved: false }
  if (saveUnsaved) {
    await saveNow()
    return { unsaved: false }
  }
  return { unsaved: true }
}

export async function saveNow(): Promise<void> {
  const g = getState().game
  if (!g) return
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
  try {
    await api().invoke('games:save', { game: g })
    // only clear the flag if the same game is still open (it may have changed while saving)
    if (getState().game?.id === g.id) setState({ dirty: false })
    await refreshLibrary()
  } catch (e) {
    toast(`Could not save the game: ${errMsg(e)}`, 'error')
  }
}

/** After the first explicit save, later edits (moves, review, chat) are saved automatically. */
export function scheduleAutoSave(): void {
  const g = getState().game
  if (!g || !isSaved(g.id)) return
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => void saveNow(), 800)
}

export async function refreshLibrary(): Promise<void> {
  try {
    setState({ library: await api().invoke('games:list') })
  } catch (e) {
    toast(`Could not read the library: ${errMsg(e)}`, 'error')
  }
}

export function updateGame(mut: (g: GameRecord) => GameRecord): void {
  const g = getState().game
  if (!g) return
  setState({ game: mut(g), dirty: true })
  scheduleAutoSave()
}

// ---------- navigation ----------
export function goTo(id: string): void {
  const g = getState().game
  if (!g || !g.tree.nodes[id]) return
  setState({ currentId: id, arrows: [] })
  pushViewState()
}

export function goPrev(): void {
  const { game, currentId } = getState()
  if (!game) return
  const n = game.tree.nodes[currentId]
  if (n?.parent) goTo(n.parent)
}
export function goNext(): void {
  const { game, currentId } = getState()
  if (!game) return
  const n = game.tree.nodes[currentId]
  if (n?.children[0]) goTo(n.children[0])
}
export function goFirst(): void {
  goTo(ROOT)
}
export function goLast(): void {
  const { game, currentId } = getState()
  if (!game) return
  goTo(lineEnd(game.tree, currentId))
}
export function flipBoard(): void {
  setState((s) => ({ orientation: s.orientation === 'white' ? 'black' : 'white' }))
}

// ---------- editing ----------
/** The stored review is only kept while it still describes the game's main line. */
export function keepReview(game: GameRecord, tree: GameTree): GameRecord['review'] {
  return game.review && reviewMatchesMainLine(game.review, tree) ? game.review : undefined
}

/** Play a move on the board from the current position (creates a variation if needed). */
export function playMove(from: string, to: string, promotion?: string): void {
  const { game, currentId } = getState()
  if (!game) return
  const tree = structuredClone(game.tree)
  try {
    const id = addMove(tree, currentId, `${from}${to}${promotion ?? ''}`)
    setState({
      game: { ...game, tree, review: keepReview(game, tree) },
      currentId: id,
      dirty: true,
      arrows: []
    })
    scheduleAutoSave()
    pushViewState()
  } catch (e) {
    toast(errMsg(e), 'error')
  }
}

/** Remove a move and everything after it. */
export function deleteFrom(id: string): void {
  const { game, currentId } = getState()
  if (!game || id === ROOT) return
  const tree = structuredClone(game.tree)
  const node = tree.nodes[id]
  if (!node?.parent) return
  const drop = (nid: string): void => {
    for (const c of tree.nodes[nid].children) drop(c)
    delete tree.nodes[nid]
  }
  const parent = tree.nodes[node.parent]
  parent.children = parent.children.filter((c) => c !== id)
  drop(id)
  const stillThere = tree.nodes[currentId] ? currentId : parent.id
  // the stored review refers to the old main line; drop it if the main line changed
  setState({
    game: { ...game, tree, review: keepReview(game, tree) },
    currentId: stillThere,
    dirty: true
  })
  scheduleAutoSave()
  pushViewState()
}

/** Make a variation the main line (swap with its siblings' first place). */
export function promoteVariation(id: string): void {
  const { game } = getState()
  if (!game) return
  const tree = structuredClone(game.tree)
  const node = tree.nodes[id]
  if (!node?.parent) return
  const parent = tree.nodes[node.parent]
  parent.children = [id, ...parent.children.filter((c) => c !== id)]
  setState({ game: { ...game, tree, review: keepReview(game, tree) }, dirty: true })
  scheduleAutoSave()
}

// ---------- mirror to main (for Claude's tools) ----------
export function moveLabel(g: GameRecord, nodeId: string): string {
  const n = g.tree.nodes[nodeId]
  if (!n || nodeId === ROOT) return 'Start position'
  const num = moveNumberOf(n)
  return n.color === 'w' ? `${num}. ${n.san}` : `${num}... ${n.san}`
}

export function pushViewState(): void {
  const { game, currentId } = getState()
  if (!game) return
  const n = game.tree.nodes[currentId]
  if (!n) return
  const vs: ViewState = {
    gameId: game.id,
    fen: n.fen,
    fenBefore: n.parent ? game.tree.nodes[n.parent].fen : null,
    nodeId: n.id,
    ply: n.ply,
    lastMoveSan: n.id === ROOT ? null : n.san,
    pgnSoFar: pgnUpTo(game.tree, n.id),
    sideToMove: sideToMove(n.fen),
    startFen: game.tree.startFen,
    headers: game.headers
  }
  api()
    .invoke('app:push-state', vs)
    .catch(() => undefined)
}

export function emptyBoard(): void {
  const tree = createTree()
  openGame(recordFromParsed({ headers: {}, tree, result: '*' }, { type: 'paste' }), ROOT, false)
}

export { fullMoveNumber }
