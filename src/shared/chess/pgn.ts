// Dependency-free PGN parser with variations, comments and NAGs.
// It only tokenises and structures text; legality is checked later with chess.js.

export class PgnError extends Error {
  constructor(
    message: string,
    public readonly index: number
  ) {
    super(message)
    this.name = 'PgnError'
  }
}

export interface PgnMove {
  san: string
  nags: number[]
  /** comment after the move */
  comment?: string
  /** alternatives to THIS move (each is a line starting with a sibling of this move) */
  variations: PgnMove[][]
}

export interface PgnGame {
  headers: Record<string, string>
  /** comment before the first move */
  initialComment?: string
  moves: PgnMove[]
  /** result token from the movetext, or from the Result header, or '*' */
  result: string
}

type Tok =
  | { t: 'tag'; key: string; value: string; i: number }
  | { t: 'move'; san: string; i: number }
  | { t: 'num'; i: number }
  | { t: 'nag'; n: number; i: number }
  | { t: 'comment'; text: string; i: number }
  | { t: 'open'; i: number }
  | { t: 'close'; i: number }
  | { t: 'result'; r: string; i: number }

const RESULTS = new Set(['1-0', '0-1', '1/2-1/2', '*'])
const ANNOT_NAG: Record<string, number> = { '!': 1, '?': 2, '!!': 3, '??': 4, '!?': 5, '?!': 6 }

function tokenize(src: string): Tok[] {
  const toks: Tok[] = []
  const s = src.replace(/^\uFEFF/, '')
  let i = 0
  const n = s.length
  let atLineStart = true
  while (i < n) {
    const c = s[i]
    if (c === '\n' || c === '\r') {
      atLineStart = true
      i++
      continue
    }
    if (c === ' ' || c === '\t') {
      i++
      continue
    }
    if (c === '%' && atLineStart) {
      while (i < n && s[i] !== '\n') i++
      continue
    }
    atLineStart = false
    if (c === '[') {
      const m = /^\[\s*([A-Za-z0-9_]+)\s+"((?:[^"\\]|\\.)*)"\s*\]/.exec(s.slice(i))
      if (!m) throw new PgnError('Malformed header tag', i)
      toks.push({ t: 'tag', key: m[1], value: m[2].replace(/\\(["\\])/g, '$1'), i })
      i += m[0].length
      continue
    }
    if (c === '{') {
      const end = s.indexOf('}', i + 1)
      if (end === -1) throw new PgnError('Unterminated { comment', i)
      toks.push({ t: 'comment', text: s.slice(i + 1, end).trim(), i })
      i = end + 1
      continue
    }
    if (c === ';') {
      let end = i
      while (end < n && s[end] !== '\n') end++
      toks.push({ t: 'comment', text: s.slice(i + 1, end).trim(), i })
      i = end
      continue
    }
    if (c === '(') {
      toks.push({ t: 'open', i })
      i++
      continue
    }
    if (c === ')') {
      toks.push({ t: 'close', i })
      i++
      continue
    }
    if (c === '$') {
      const m = /^\$(\d+)/.exec(s.slice(i))
      if (!m) throw new PgnError('Malformed NAG', i)
      toks.push({ t: 'nag', n: Number(m[1]), i })
      i += m[0].length
      continue
    }
    // word: move number, move, result, annotation
    const m = /^[^\s(){}[\];$]+/.exec(s.slice(i))
    if (!m) throw new PgnError(`Unexpected character "${c}"`, i)
    const w = m[0]
    const at = i
    i += w.length
    if (RESULTS.has(w)) {
      toks.push({ t: 'result', r: w, i: at })
      continue
    }
    const num = /^(\d+)\.*(.*)$/.exec(w)
    if (num && /^\d+\.+/.test(w)) {
      toks.push({ t: 'num', i: at })
      const rest = num[2]
      if (rest) pushMoveWord(toks, rest, at)
      continue
    }
    if (/^\d+$/.test(w)) {
      // bare number: treat as move number (e.g. "1 e4" from sloppy sources)
      toks.push({ t: 'num', i: at })
      continue
    }
    pushMoveWord(toks, w, at)
  }
  return toks
}

function pushMoveWord(toks: Tok[], word: string, at: number): void {
  // split trailing annotation glyphs (!, ?, !!, ??, !?, ?!)
  const m = /^(.*?)([!?]{1,2})?$/.exec(word)
  let san = m ? m[1] : word
  const annot = m && m[2] ? m[2] : ''
  if (!san) {
    if (annot && ANNOT_NAG[annot] !== undefined) toks.push({ t: 'nag', n: ANNOT_NAG[annot], i: at })
    return
  }
  if (/^[Oo0]-[Oo0](-[Oo0])?[+#]?$/.test(san)) san = san.replace(/[o0]/gi, 'O')
  if (san === '--' || san === 'Z0' || san === '@@@@')
    throw new PgnError('Null moves are not supported', at)
  if (!/^[A-Za-z0-9+#=\-:xO]+$/.test(san)) throw new PgnError(`Unexpected token "${word}"`, at)
  toks.push({ t: 'move', san, i: at })
  if (annot && ANNOT_NAG[annot] !== undefined) toks.push({ t: 'nag', n: ANNOT_NAG[annot], i: at })
}

/** More than a game file can use: overlong values are shortened so the game can still be saved. */
export const MAX_HEADER_VALUE = 2000
export const MAX_HEADER_NAME = 100
export const MAX_HEADERS = 100

/** Parse one or more games from PGN text. Throws PgnError on structural problems. */
export function parsePgn(text: string): PgnGame[] {
  const toks = tokenize(text)
  const games: PgnGame[] = []
  let p = 0

  while (p < toks.length) {
    const headers: Record<string, string> = {}
    let sawAny = false
    while (p < toks.length && toks[p].t === 'tag') {
      const tk = toks[p] as Extract<Tok, { t: 'tag' }>
      const fits = tk.key.length <= MAX_HEADER_NAME
      // the headers the app needs are kept however many came before them
      const needed = /^(?:FEN|SetUp|Variant|White|Black|Result|Date)$/.test(tk.key)
      if (fits && (needed || Object.keys(headers).length < MAX_HEADERS))
        headers[tk.key] = tk.value.slice(0, MAX_HEADER_VALUE)
      p++
      sawAny = true
    }
    const game: PgnGame = { headers, moves: [], result: '*' }
    // stack of lines; each line is a list of moves; parentLine tracks variations
    const root: PgnMove[] = []
    const stack: { line: PgnMove[]; last: PgnMove | null; pre?: string }[] = [
      { line: root, last: null }
    ]
    let ended = false
    let sawMove = false
    while (p < toks.length && !ended) {
      const tk = toks[p]
      const top = stack[stack.length - 1]
      switch (tk.t) {
        case 'tag':
          ended = true // next game begins without a result token
          break
        case 'num':
          p++
          break
        case 'move': {
          const mv: PgnMove = { san: tk.san, nags: [], variations: [] }
          if (top.pre) {
            mv.comment = top.pre
            top.pre = undefined
          }
          top.line.push(mv)
          top.last = mv
          sawMove = true
          p++
          break
        }
        case 'nag':
          if (top.last) top.last.nags.push(tk.n)
          p++
          break
        case 'comment':
          if (top.last)
            top.last.comment = top.last.comment ? `${top.last.comment} ${tk.text}` : tk.text
          else if (stack.length > 1) top.pre = top.pre ? `${top.pre} ${tk.text}` : tk.text
          else if (stack.length === 1)
            game.initialComment = game.initialComment
              ? `${game.initialComment} ${tk.text}`
              : tk.text
          p++
          break
        case 'open': {
          if (!top.last) throw new PgnError('Variation without a preceding move', tk.i)
          const line: PgnMove[] = []
          top.last.variations.push(line)
          stack.push({ line, last: null })
          p++
          break
        }
        case 'close':
          if (stack.length === 1) throw new PgnError('Unbalanced ")"', tk.i)
          stack.pop()
          p++
          break
        case 'result':
          if (stack.length > 1) throw new PgnError('Result inside a variation (missing ")")', tk.i)
          game.result = tk.r
          ended = true
          p++
          break
      }
    }
    if (stack.length > 1)
      throw new PgnError('Unclosed "(" variation', toks[Math.min(p, toks.length - 1)]?.i ?? 0)
    if (!sawAny && !sawMove && !ended) break
    if (!sawAny && !sawMove && game.result === '*' && game.initialComment === undefined) continue
    game.moves = root
    if (game.result === '*' && headers['Result'] && RESULTS.has(headers['Result']))
      game.result = headers['Result']
    games.push(game)
  }
  return games
}

export function pgnEscape(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}
