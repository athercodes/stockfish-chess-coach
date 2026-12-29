// The gate between an AI's text and the screen: every move, square, evaluation and check or mate claim
// must come from the facts that were sent. A text that fails is not shown.
import { checkClaimsInWords } from './claims'
import type { MoveFacts } from './explain'

export const MAX_DESCRIPTION = 500

const SAN =
  /(?<![A-Za-z0-9])(?:O-O(?:-O)?|0-0(?:-0)?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?|[a-h]x[a-h][1-8](?:=[QRBN])?|[a-h][18]=[QRBN]|[a-h][1-8])[+#]?(?![A-Za-z0-9])/g

const bare = (san: string): string =>
  san.replace(/[+#]$/, '').replace(/^0-0(-0)?$/, (_m, q) => (q ? 'O-O-O' : 'O-O'))
const isSquare = (s: string): boolean => /^[a-h][1-8]$/.test(s)

const WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10
}

const round1 = (n: number): number => Math.round(Math.abs(n) * 10 + 1e-6) / 10

/** Why `text` may not be shown for this move, or null when it may. */
export function checkDescription(text: string, facts: MoveFacts): string | null {
  if (!text.trim()) return 'it is empty'
  if (text.length > MAX_DESCRIPTION) return `it is longer than ${MAX_DESCRIPTION} characters`
  if (/https?:|www\.|\b[\w-]+\.(?:com|org|net|io)\b/i.test(text)) return 'it contains a web address'
  if (/<\/?[a-z!][^>]*>|\*\*|__|`|\[[^\]]*\]\(|^\s*(?:#{1,6}|[-*])\s/im.test(text))
    return 'it contains markup'

  const source = JSON.stringify(facts)
  const moves = new Set<string>()
  const squares = new Set<string>()
  for (const [raw] of source.matchAll(SAN)) {
    const t = bare(raw)
    moves.add(t)
    for (const sq of t.match(/[a-h][1-8]/g) ?? []) squares.add(sq)
  }
  const plain = text.replace(/−/g, '-')
  for (const [raw] of plain.matchAll(SAN)) {
    const t = bare(raw)
    if (moves.has(t)) continue
    if (isSquare(t)) {
      if (!squares.has(t)) return `it names the square ${t}, which is not in the facts`
    } else return `it names the move ${raw}, which is not in the facts`
  }

  // evaluations: only from the facts' own evaluation texts
  const evals = [facts.eval, facts.nextBest?.split('gives only')[1] ?? ''].join(' ')
  const scores = [...evals.matchAll(/(?<![\w#])([+-])(\d+\.\d+)/g)].map((m) => Number(m[1] + m[2]))
  for (const m of plain.matchAll(/(?<![\w.#-])(?:([+-])(\d+(?:\.\d+)?)|(\d+\.\d+))(?!\w)/g)) {
    const [raw, sign = ''] = m
    const num = m[2] ?? m[3]
    const value = Number(num)
    const ok = scores.some(
      (s) => round1(s) === round1(value) && (!sign || value === 0 || s < 0 === (sign === '-'))
    )
    if (!ok) return `it states the evaluation ${raw}, which is not in the facts`
  }

  const mates = new Set<number>()
  for (const m of source.matchAll(/#-?(\d+)|mates? in (\d+)/g)) mates.add(Number(m[1] ?? m[2]))
  const claimed = plain.matchAll(
    /#-?(\d+)|\b(?:check)?mate[sd]? in (\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/gi
  )
  for (const m of claimed) {
    // "Qf3#" is a move, not "#3"
    if (m[1] !== undefined && /\w/.test(plain[(m.index ?? 0) - 1] ?? '')) continue
    const n = m[1] !== undefined ? Number(m[1]) : (WORDS[m[2].toLowerCase()] ?? Number(m[2]))
    if (!mates.has(n)) return `it claims mate in ${n}, which is not in the facts`
  }

  const mateKnown =
    !!facts.isMate ||
    mates.size > 0 ||
    /#|checkmate|getting mated|forced mate/.test(source.toLowerCase())
  if (/\b(?:checkmat\w*|mate[sd]?|mating)\b/i.test(plain) && !mateKnown)
    return 'it speaks of mate, which the facts do not show'
  return checkClaimsInWords(plain, facts)
}
