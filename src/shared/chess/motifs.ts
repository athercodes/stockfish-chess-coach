// Board facts used to explain moves: what a move does, what a threat is, what a reply wins.
// Everything here is read off the position with chess.js (attackers, legal captures), never guessed.
import { Chess, type Color, type PieceSymbol, type Square } from 'chess.js'
import { parseUciMove } from './game'

export const PIECE_NAME: Record<PieceSymbol, string> = {
  p: 'pawn',
  n: 'knight',
  b: 'bishop',
  r: 'rook',
  q: 'queen',
  k: 'king'
}
export const PIECE_VALUE: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 }

export const opponent = (c: Color): Color => (c === 'w' ? 'b' : 'w')
/** "a knight", "a queen" */
export const aPiece = (t: PieceSymbol): string => `a ${PIECE_NAME[t]}`

/** "a pawn and a knight", "two pawns", "a queen and a rook" (sorted from the most valuable). */
export function pieceList(types: PieceSymbol[]): string {
  if (types.length === 0) return 'nothing'
  const count = new Map<PieceSymbol, number>()
  for (const t of types) count.set(t, (count.get(t) ?? 0) + 1)
  const words = ['', 'a', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight']
  const parts = [...count.entries()]
    .sort((a, b) => PIECE_VALUE[b[0]] - PIECE_VALUE[a[0]])
    .map(([t, n]) => (n === 1 ? `a ${PIECE_NAME[t]}` : `${words[n] ?? n} ${PIECE_NAME[t]}s`))
  return parts.length <= 1
    ? parts[0]
    : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}

export interface Capture {
  from: Square
  to: Square
  /** where the captured piece stood (differs from `to` only for en passant) */
  victimSquare: Square
  promotion?: PieceSymbol
  san: string
  attacker: PieceSymbol
  victim: PieceSymbol
  /** the victim's square is covered by one of the victim's own pieces (a recapture is possible) */
  defended: boolean
  /** material the capturer is ahead after the capture and a recapture (pawn = 1) */
  net: number
  check: boolean
}

interface Moves {
  captures: readonly Capture[]
  /** the first move that gives checkmate, in SAN */
  mate: string | null
}

/**
 * Listing the legal moves of a position is by far the slowest step here, and the facts about one move ask
 * for the same few positions many times: the latest ones are kept. The results are shared, never changed.
 */
const recent = new Map<string, Moves>()
const KEEP = 64

function movesIn(fen: string): Moves {
  const known = recent.get(fen)
  if (known) return known
  const found = listMoves(fen)
  if (recent.size >= KEEP) recent.delete(recent.keys().next().value as string)
  recent.set(fen, found)
  return found
}

/** Legal captures for the side to move, each with a simple profit estimate. */
export const legalCaptures = (fen: string): readonly Capture[] => movesIn(fen).captures

/** A move that gives checkmate at once, or null. */
export const matingMove = (fen: string): string | null => movesIn(fen).mate

function listMoves(fen: string): Moves {
  let chess: Chess
  try {
    chess = new Chess(fen)
  } catch {
    return { captures: [], mate: null }
  }
  const out: Capture[] = []
  let mate: string | null = null
  for (const m of chess.moves({ verbose: true })) {
    if (!mate && m.san.endsWith('#')) mate = m.san
    if (!m.captured) continue
    const victimColor = opponent(m.color)
    const victimSquare = (m.isEnPassant() ? `${m.to[0]}${m.from[1]}` : m.to) as Square
    const defended = chess.attackers(victimSquare, victimColor).length > 0
    const v = PIECE_VALUE[m.captured]
    const a = PIECE_VALUE[m.piece]
    out.push({
      from: m.from,
      to: m.to,
      victimSquare,
      promotion: m.promotion,
      san: m.san,
      attacker: m.piece,
      victim: m.captured,
      defended,
      net: defended ? v - a : v,
      check: m.san.includes('+') || m.san.includes('#')
    })
  }
  return { captures: out, mate }
}

/** The same position with the other side to move (null when that is not a legal position). */
export function withTurnFlipped(fen: string): string | null {
  const f = fen.split(' ')
  if (f.length < 4) return null
  f[1] = f[1] === 'w' ? 'b' : 'w'
  f[3] = '-' // no en passant after a null move
  const flipped = f.join(' ')
  try {
    new Chess(flipped)
    return flipped
  } catch {
    return null
  }
}

/**
 * What `color` is threatening to win, if it were its turn: profitable captures against the other side.
 * Computed on the position before a move, to see what the move had to deal with.
 */
export function threatsBy(fen: string, color: Color): Capture[] {
  const turn = fen.split(' ')[1]
  const f = turn === color ? fen : withTurnFlipped(fen)
  if (!f) return []
  return legalCaptures(f)
    .filter((c) => c.victim !== 'k')
    .filter((c) => c.net >= 2 || (c.net >= 1 && !c.defended))
    .sort((a, b) => PIECE_VALUE[b.victim] - PIECE_VALUE[a.victim])
}

export interface Target {
  square: Square
  type: PieceSymbol
  /** nothing of its own side protects it */
  undefended: boolean
}

/** Enemy pieces worth 3+ (or the king) that the piece standing on `from` attacks. */
export function valuableTargets(fen: string, from: Square): Target[] {
  let chess: Chess
  try {
    chess = new Chess(fen)
  } catch {
    return []
  }
  const me = chess.get(from)
  if (!me) return []
  const enemy = opponent(me.color)
  const out: Target[] = []
  for (const row of chess.board()) {
    for (const p of row) {
      if (!p || p.color !== enemy || p.type === 'p') continue
      if (!chess.attackers(p.square, me.color).includes(from)) continue
      // a king can only be "attacked" when it is in check; other pieces count when they are worth 3+
      if (p.type !== 'k' && PIECE_VALUE[p.type] < 3) continue
      out.push({
        square: p.square,
        type: p.type,
        undefended: chess.attackers(p.square, enemy).length === 0
      })
    }
  }
  return out.sort((a, b) => PIECE_VALUE[b.type] - PIECE_VALUE[a.type])
}

/** A fork: one piece attacks the king and a piece, or two pieces worth 3+, at once. */
export function forkTargets(fen: string, from: Square): Target[] | null {
  const t = valuableTargets(fen, from)
  const hasKing = t.some((x) => x.type === 'k')
  if ((hasKing && t.length >= 2) || t.filter((x) => x.type !== 'k').length >= 2)
    return t.slice(0, 3)
  return null
}

export interface Action {
  /** short phrases, e.g. "takes the knight on c6", "gives check" */
  phrases: string[]
  san: string
  captured?: PieceSymbol
  piece: PieceSymbol
  from: Square
  to: Square
  castle: boolean
  check: boolean
  mate: boolean
  promotion?: PieceSymbol
  /** minor piece developed from its home square in the opening */
  develops: boolean
  /** targets attacked by the moved piece after the move */
  attacks: Target[]
  fork: Target[] | null
  /** the moved piece cannot simply be captured on its new square */
  forkerSafe: boolean
  /** a real fork: the piece is safe and a target is the king, unprotected, or worth more than the forker */
  forkWins: boolean
  /** square of the captured piece (en passant: not the destination) */
  captureSquare?: Square
  fenAfter: string
}

const HOME: Record<Color, Square[]> = {
  w: ['b1', 'g1', 'c1', 'f1'],
  b: ['b8', 'g8', 'c8', 'f8']
}

/** What a move does, as facts. `fenBefore` is the position the move is played in. */
export function describeAction(fenBefore: string, uci: string): Action | null {
  const p = parseUciMove(uci)
  if (!p) return null
  let chess: Chess
  try {
    chess = new Chess(fenBefore)
  } catch {
    return null
  }
  const full = Number(fenBefore.split(' ')[5] ?? '1')
  let mv
  try {
    mv = chess.move(p)
  } catch {
    return null
  }
  const fenAfter = chess.fen()
  const castle = mv.isKingsideCastle() || mv.isQueensideCastle()
  const check = mv.san.includes('+') || mv.san.includes('#')
  const mate = mv.san.includes('#')
  const develops =
    !mv.captured &&
    (mv.piece === 'n' || mv.piece === 'b') &&
    HOME[mv.color].includes(mv.from) &&
    full <= 12
  const captureSquare = mv.captured
    ? ((mv.isEnPassant() ? `${mv.to[0]}${mv.from[1]}` : mv.to) as Square)
    : undefined
  const forkerSafe = !legalCaptures(fenAfter).some((c) => c.to === mv.to)
  const attacks = mate ? [] : valuableTargets(fenAfter, mv.to).filter((t) => t.type !== 'k')
  const fork = mate ? null : forkTargets(fenAfter, mv.to)
  const phrases: string[] = []
  if (castle) phrases.push(mv.isKingsideCastle() ? 'castles kingside' : 'castles queenside')
  else if (mv.promotion) phrases.push(`promotes to ${aPiece(mv.promotion)}`)
  else if (mv.captured)
    phrases.push(`takes the ${PIECE_NAME[mv.captured]} on ${captureSquare ?? mv.to}`)
  else if (develops) phrases.push(`develops the ${PIECE_NAME[mv.piece]} to ${mv.to}`)
  const forkWins =
    !!fork &&
    forkerSafe &&
    fork.some((t) => t.type === 'k' || t.undefended || PIECE_VALUE[t.type] > PIECE_VALUE[mv.piece])
  const forkNames =
    fork && fork.length >= 2
      ? fork
          .map((t) => `${t.type === 'k' ? 'king' : PIECE_NAME[t.type]} on ${t.square}`)
          .join(' and the ')
      : ''
  if (mate) phrases.push('is checkmate')
  else if (fork && fork.length >= 2)
    phrases.push(
      `${check ? 'gives check and ' : ''}${forkWins ? 'forks' : 'attacks'} the ${forkNames}${forkWins ? '' : ' at once'}`
    )
  else {
    if (check) phrases.push('gives check')
    if (attacks.length > 0 && !castle)
      phrases.push(`attacks the ${PIECE_NAME[attacks[0].type]} on ${attacks[0].square}`)
  }
  if (
    phrases.length === 0 &&
    mv.piece === 'p' &&
    !mv.captured &&
    ['d4', 'e4', 'd5', 'e5'].includes(mv.to) &&
    full <= 10
  )
    phrases.push('takes space in the centre')
  return {
    phrases,
    san: mv.san,
    captured: mv.captured,
    piece: mv.piece,
    from: mv.from,
    to: mv.to,
    castle,
    check,
    mate,
    promotion: mv.promotion,
    develops,
    attacks,
    fork,
    forkerSafe,
    forkWins,
    captureSquare,
    fenAfter
  }
}
