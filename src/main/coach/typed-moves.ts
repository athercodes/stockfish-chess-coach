// Finds the moves a student names in a question ("what about Nd5?") and says which of them are legal in
// the position on the board or in the one before the last move.
import { Chess, type Move } from 'chess.js'

export const MAX_TYPED_MOVES = 3

export interface TypedMove {
  /** as the student wrote it */
  written: string
  fen: string
  where: 'current' | 'before'
  san: string
  uci: string
  color: 'w' | 'b'
}

export interface TypedMoves {
  moves: TypedMove[]
  /** clear move notation that is legal in neither position */
  illegal: string[]
}

const SAN = '(?:[Oo0]-[Oo0](?:-[Oo0])?|[KQRBNkqrbn]?[a-h]?[1-8]?[x×]?[a-h][1-8](?:=?[QRBNqrbn])?)'
// a space only around an explicit - or x: "e4 e5" is two moves
const COORD = '(?:[a-h][1-8](?:\\s?[-x]\\s?)?[a-h][1-8](?:=?[qrbnQRBN])?)'
// not inside a word or a longer run of notation; check and annotation marks are taken along
const TOKEN = new RegExp(
  `(?<![A-Za-z0-9=/-])(${COORD}|${SAN})[+#]?[!?]*(?![A-Za-z0-9]|[-/][A-Za-z0-9])`,
  'g'
)

/** Words before a bare square that show it is meant as a move ("what about e5", "if I play d4"). */
const CUE =
  /(what about|how about|why not|what if (i|he|she|they|we)? ?(play(ed|s)?)?|play(ed|ing|s)?|instead|move(d)?|push(ed|ing)?|consider(ed)?|and if)\s*$/i

const promo = (s: string | undefined): string | undefined => s?.toLowerCase()

/** Moves of a position that the written token can mean. */
function matches(token: string, legal: Move[]): Move[] {
  const t = token.replace(/×/g, 'x')
  if (/^[Oo0]-/.test(t)) {
    const want = t.length > 3 ? 'O-O-O' : 'O-O'
    return legal.filter((m) => m.san.replace(/[+#]/g, '') === want)
  }
  const coord = /^([a-h][1-8])(?:\s?[-x]\s?)?([a-h][1-8])(?:=?([qrbnQRBN]))?$/.exec(t)
  if (coord)
    return legal.filter(
      (m) =>
        m.from === coord[1] &&
        m.to === coord[2] &&
        (!m.promotion || m.promotion === (promo(coord[3]) ?? 'q'))
    )
  const san = (piece: string, rest: string): Move[] => {
    const p = /^([a-h])?([1-8])?(x)?([a-h][1-8])(?:=?([QRBNqrbn]))?$/.exec(rest)
    if (!p) return []
    const [, file, rank, x, to, pr] = p
    return legal.filter(
      (m) =>
        m.piece === piece &&
        m.to === to &&
        (!file || m.from[0] === file) &&
        (!rank || m.from[1] === rank) &&
        (!x || !!m.captured) &&
        (pr ? m.promotion === promo(pr) : !m.promotion || m.promotion === 'q') &&
        // a pawn capture is written with its file: "d5" never means "exd5"
        (piece !== 'p' || (m.captured ? !!file : !file && !x))
    )
  }
  if (/^[KQRBN]/.test(t)) return san(t[0].toLowerCase(), t.slice(1))
  // exact case first: "bxc4" is a pawn move before it is a bishop move
  const pawn = san('p', t)
  if (pawn.length || !/^[kqrbn]/.test(t)) return pawn
  return san(t[0], t.slice(1))
}

/** Is this unmistakably move notation, not just the name of a square? */
function clearMove(token: string, before: string): boolean {
  if (/^[a-h][1-8]$/.test(token)) return CUE.test(before)
  return /^[Oo0]-|^[KQRBN]|[x×]|=|^[kqrbn][a-h1-8]?[a-h][1-8]|^[a-h][1-8](?:\s?-\s?)?[a-h][1-8]/.test(
    token
  )
}

export function findTypedMoves(
  question: string,
  fen: string,
  fenBefore: string | null
): TypedMoves {
  const positions = [
    { fen, where: 'current' as const },
    ...(fenBefore ? [{ fen: fenBefore, where: 'before' as const }] : [])
  ].map((p) => {
    const chess = new Chess(p.fen)
    return { ...p, color: chess.turn(), legal: chess.moves({ verbose: true }) }
  })
  const moves: TypedMove[] = []
  const illegal: string[] = []
  const seen = new Set<string>()
  for (const hit of question.matchAll(TOKEN)) {
    const token = hit[1]
    let found = false
    for (const p of positions) {
      for (const m of matches(token, p.legal)) {
        found = true
        const uci = `${m.from}${m.to}${m.promotion ?? ''}`
        const id = `${p.where} ${uci}`
        if (seen.has(id) || moves.length >= MAX_TYPED_MOVES) continue
        seen.add(id)
        moves.push({
          written: token,
          fen: p.fen,
          where: p.where,
          san: m.san,
          uci,
          color: p.color
        })
      }
    }
    if (!found && !illegal.includes(token) && illegal.length < MAX_TYPED_MOVES) {
      if (clearMove(token, question.slice(0, hit.index))) illegal.push(token)
    }
  }
  return { moves, illegal }
}
