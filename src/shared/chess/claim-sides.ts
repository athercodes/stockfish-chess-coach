// Who a clause of a description is about: the side named before the verb, else the side that plays the
// move the sentence speaks of. null means it cannot be told, and the caller then does not check the side.
import type { MoveFacts } from './explain'

export type Side = 'White' | 'Black'
export const other = (s: Side): Side => (s === 'White' ? 'Black' : 'White')

export function sideOf(word: string, f: MoveFacts): Side {
  const w = word.toLowerCase().replace(/'s$/, '')
  if (w.includes('opponent')) return other(f.side)
  if (w.includes('white')) return 'White'
  if (w.includes('black')) return 'Black'
  return f.side
}

const SAN_SOURCE =
  '(?:O-O(?:-O)?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?|[a-h]x[a-h][1-8](?:=[QRBN])?|[a-h][1-8](?:=[QRBN])?)'
const SAN = new RegExp(`(?<![A-Za-z0-9])${SAN_SOURCE}(?![A-Za-z0-9])`, 'g')

/** Who plays each move the facts name; a move both sides play ("Nxe5 Nxe5") says nothing. */
function moveSides(f: MoveFacts): Map<string, Side | null> {
  const out = new Map<string, Side | null>()
  const me = f.side
  const add = (san: string, side: Side): void => {
    out.set(san, out.has(san) && out.get(san) !== side ? null : side)
  }
  const line = (text: string | undefined, first: Side): void => {
    let side = first
    for (const [san] of (text ?? '').matchAll(SAN)) {
      add(san, side)
      side = other(side)
    }
  }
  const lead = (text: string | undefined, side: Side): void => {
    const san = (text?.replace(/^.*mates in \d+: /, '') ?? '').match(SAN)?.[0]
    if (san) add(san, side)
  }
  line(f.move, me)
  line(f.better?.line ?? f.better?.move, me)
  line(f.line, other(me))
  lead(f.reply, other(me))
  lead(f.threat, other(me))
  return out
}

const PIECE_WORD = '(?:queen|rook|bishop|knight|pawn|king)s?'
const ON = '(?:\\s+on\\s+[a-h][1-8])?'
const AUX =
  '(?:\\s+(?:can|will|could|would|may|might|then|simply|now|also|just|still|to|easily|immediately))*\\s*$'
const SIDE_WORD = '(?:your\\s+opponent|(?:the\\s+)?opponent|the\\s+mover|white|black|you)'

/** Words that make the next side word an object ("attacks Black"), not a subject. */
const OBJECT_BEFORE =
  /\b(?:attacks?|hits?|threatens?|checks?|pressures?|punishes|against|on|from|than|behind|of|for)\s+$/i
/** Where a new clause starts. */
const BOUNDARY =
  /[,;:()—–]|\s-\s|\b(?:but|because|while|although|though|whereas|so|when|which|as|since|if|however)\b/i
/** A clause that is only these has its subject left out: "... but loses the knight". */
const ELIDED =
  /^(?:\s|\b(?:and|also|then|still|simply|now|just|even|later|soon|will|would|can|could|may|to|the|same|time)\b)*$/i

/** The side that does the verb that follows `before` (the sentence up to that verb). */
export function subjectOf(before: string, f: MoveFacts): Side | null {
  const clauses = before.split(new RegExp(BOUNDARY.source, 'gi'))
  let i = clauses.length - 1
  while (i > 0 && ELIDED.test(clauses[i])) i--
  const clause = clauses[i]
  const letsOther = /\b(?:allow\w*|lets?|letting)\b/i.test(before)

  // "White's knight takes", "your knight on e5 can take"
  const owned = new RegExp(
    `\\b(your\\s+opponent's|(?:the\\s+)?opponent's|white's|black's|your|the\\s+white|the\\s+black)\\s+${PIECE_WORD}${ON}${AUX}`,
    'i'
  ).exec(clause)
  if (owned && !/\b(?:lets?|allows?|with)\s+$/i.test(clause.slice(0, owned.index)))
    return sideOf(owned[1], f)
  // "the queen can simply take it": whose queen is not said
  if (new RegExp(`\\b(?:the|a|an)\\s+${PIECE_WORD}${ON}${AUX}`, 'i').test(clause))
    return letsOther ? other(f.side) : null

  let at = -1
  let side: Side | null = null
  for (const m of clause.matchAll(new RegExp(`\\b${SIDE_WORD}\\b(?!'s)`, 'gi'))) {
    if (OBJECT_BEFORE.test(clause.slice(0, m.index))) continue
    at = m.index
    side = sideOf(m[0], f)
  }
  const sides = moveSides(f)
  for (const m of clause.matchAll(SAN)) {
    if (/\b(?:on|to|at|from|square)\s+$/i.test(clause.slice(0, m.index))) continue
    if (m.index > at && sides.has(m[0])) {
      at = m.index
      side = sides.get(m[0]) ?? null
    }
  }
  if (at >= 0) return side
  if (letsOther) return other(f.side)
  if (/\b(?:then|after which|next)\b/i.test(before)) return null
  return f.side
}

/** Is the sentence about the better move, so that what that move does may be spoken of? */
export function aboutBetter(sentence: string, f: MoveFacts): boolean {
  if (!f.better) return false
  const san = f.better.move.replace(/[+#]+$/, '').replace(/[-=]/g, '\\$&')
  return (
    new RegExp(`(?<![A-Za-z0-9])${san}(?![A-Za-z0-9])`).test(sentence) ||
    /\b(?:better|best|instead|would|could|should|miss(?:ed|es)?|chance|had|was there)\b/i.test(
      sentence
    )
  )
}
