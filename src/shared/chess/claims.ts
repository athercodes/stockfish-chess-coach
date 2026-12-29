// What a description says in words, checked sentence by sentence against the facts: check, castling,
// pieces won or lost, tactic words and who stands better. Moves, squares and numbers are checked elsewhere.
import { aboutBetter, other, sideOf, subjectOf, type Side } from './claim-sides'
import type { MoveFacts } from './explain'

export const sentences = (text: string): string[] =>
  text
    .replace(/[’‘]/g, "'")
    .split(/(?<=[.!?;])\s+(?=["'(]?[A-Z0-9])/)
    .filter((s) => s.trim())

// ---------- who is meant ----------
const SUBJECT = "(white|black|your opponent|you|your|the opponent|opponent|the mover)(?:'s)?"
// ---------- check ----------
const GIVING = new RegExp(
  [
    '\\b(?:gives?|giving|gave|delivers?|delivering)\\s+(?:a\\s+|another\\s+)?(?:discovered\\s+|double\\s+)?check\\b',
    '\\b(?:with|and)\\s+(?:a\\s+)?check\\b',
    "\\bchecks?\\s+(?:on\\s+)?(?:the|your|their|its|white's|black's)\\s+(?:opponent's\\s+)?king\\b",
    "\\b(?:puts?|putting|leaves?|places?)\\s+(?:[\\w']+\\s+){0,4}?in\\s+check\\b",
    '\\bchecking\\b',
    '\\bchecks\\s+(?:white|black)\\b',
    "\\bit'?s\\s+(?:a\\s+)?check\\b"
  ].join('|'),
  'gi'
)
const BEING =
  /\b(?:in check|(?:was|were|is|are|been|being|got|gets)\s+checked|(?:escap\w+|evad\w+|block\w*|answer\w*|parr\w+|meet\w*|respond\w* to|(?:get|got|gets|getting|step\w*|move\w*)(?:\s+\w+){0,2}?\s+out of)\s+(?:the\s+|a\s+|this\s+|that\s+)?check)\b/gi

const hasCheckMark = (s: string | undefined): boolean => !!s && /(?:[a-h1-8]|O|=[QRBN])[+#]/.test(s)
const bareSan = (s: string): string => s.replace(/[+#]+$/, '')
const namesMove = (sentence: string, san: string): boolean =>
  new RegExp(`(?<![A-Za-z0-9])${bareSan(san).replace(/[-=+]/g, '\\$&')}(?![A-Za-z0-9])`).test(
    sentence
  )

/** May this sentence say that a check is given? Which move it is about decides where the "+" may be. */
function givingKnown(sentence: string, f: MoveFacts): boolean {
  if (f.givesCheck || f.isMate) return true
  const texts = [
    f.reply,
    f.line,
    f.threat,
    f.better?.move,
    f.better?.line,
    ...(f.better?.does ?? [])
  ]
  // a named move that checks
  for (const t of texts) {
    for (const [san] of (t ?? '').matchAll(/[A-Za-z0-9=-]+[+#]/g))
      if (namesMove(sentence, san)) return true
  }
  const better = [f.better?.move, f.better?.line, ...(f.better?.does ?? [])]
  const aboutBetter =
    (f.better && namesMove(sentence, f.better.move)) ||
    /\b(?:better|best|instead|would|could|should)\b/i.test(sentence)
  if (aboutBetter && better.some((t) => hasCheckMark(t) || /gives check/.test(t ?? ''))) return true
  const aboutReply =
    /\b(?:allow\w*|lets?|repl\w+|answer\w*|respond\w*|now|next|then|follow\w*|threat\w*|opponent)\b/i.test(
      sentence
    ) || new RegExp(`\\b${other(f.side)}\\b`).test(sentence)
  return (
    aboutReply &&
    [f.reply, f.line, f.threat].some((t) => hasCheckMark(t) || /gives check/.test(t ?? ''))
  )
}

function checkClaims(sentence: string, f: MoveFacts): string | null {
  let rest = sentence.replace(/\bcheck(?:\s+out\b|mat\w*)/gi, ' ')
  const givingFound = rest.match(GIVING)
  if (givingFound) {
    if (!givingKnown(sentence, f)) return 'it says a check is given, which the facts do not show'
    rest = rest.replace(GIVING, ' ')
  }
  const named = new RegExp(
    `\\b${SUBJECT}(?:\\s+king)?\\s+(?:was|were|is|are|gets|got)\\s+(?:now\\s+|then\\s+)?(?:in check|checked)\\b`,
    'i'
  ).exec(rest)
  if (named && sideOf(named[1], f) !== f.side && !givingKnown(sentence, f))
    return 'it says the other king is in check, which the facts do not show'
  if (rest.match(BEING)) {
    // "Black is now in check" after a checking move is about the other side
    const theirs = new RegExp(
      `\\b(?:the king|${other(f.side)}(?:'s king)?|your opponent(?:'s king)?|the opponent(?:'s king)?)\\s+(?:is|are)\\s+(?:now\\s+)?in check`,
      'i'
    ).test(rest)
    if (!(theirs && f.givesCheck) && !f.inCheck)
      return 'it says a king was in check, which the facts do not show'
    rest = rest.replace(BEING, ' ')
  }
  if (/\bcheck(?:s|ed)?\b/i.test(rest) && !f.inCheck && !givingKnown(sentence, f))
    return 'it speaks of check, which the facts do not show'
  return null
}

// ---------- castling ----------
interface Castle {
  side: Side
  wing: 'king' | 'queen'
}

/** The castling moves the facts name, with who plays them. */
function castles(f: MoveFacts): Castle[] {
  const out: Castle[] = []
  const line = (text: string | undefined, first: Side): void => {
    let side = first
    for (const t of (text ?? '').replace(/^.*mates in \d+: /, '').split(/\s+/)) {
      if (/^(?:O-O|0-0)/.test(t))
        out.push({ side, wing: /^(?:O-O-O|0-0-0)/.test(t) ? 'queen' : 'king' })
      side = other(side)
    }
  }
  line(f.move, f.side)
  line(f.better?.line ?? f.better?.move, f.side)
  line(f.reply?.split(' ')[0], other(f.side))
  line(f.line, other(f.side))
  line(f.prev, other(f.side))
  line(/with (\S+)$/.exec(f.threat ?? '')?.[1], other(f.side))
  return out
}

/** Castling that has not happened: "prepares to castle", "can still castle". */
const AHEAD =
  /\b(?:(?:prepar\w+|ready|wants?|plans?|able|hop\w+|looks?|going|right|chance|time|way)\s+(?:\w+\s+)?(?:to|for)\s+castl\w+|(?:can|cannot|can't|may|might|soon|before)\s+(?:\w+\s+)?castl(?:e|ing)|(?:prevent\w*|stops?|stopping)\s+(?:[\w']+\s+){0,3}castling|castling\s+rights?)\b/gi

function castleClaims(sentence: string, f: MoveFacts): string | null {
  const wrong = 'it speaks of castling, which the facts do not show'
  // not yet castled in this move, so looking ahead to it can be said
  const rest = /^(?:O-O|0-0)/.test(f.move) ? sentence : sentence.replace(AHEAD, ' ')
  const known = castles(f)
  for (const m of rest.matchAll(/\bcastl(?:es|ed|ing|e)\b/gi)) {
    const before = rest.slice(0, m.index)
    const wing =
      /^[\s-]*(?:on\s+(?:the\s+)?)?(king[\s-]?side|queen[\s-]?side|short|long)\b/i.exec(
        rest.slice(m.index + m[0].length)
      )?.[1] ?? /\b(king[\s-]?side|queen[\s-]?side|short|long)\s+$/i.exec(before)?.[1]
    const named = /\b(white|black|your opponent|you|your|the opponent|opponent)(?:'s)?\b/i.test(
      before
    )
    const verb = !/ing$/i.test(m[0])
    const side = named || verb ? subjectOf(before, f) : null
    const fits = known.some(
      (c) =>
        (!side || c.side === side) &&
        (!wing || c.wing === (/^(?:king|short)/i.test(wing) ? 'king' : 'queen'))
    )
    if (!fits) return wrong
  }
  return null
}

// ---------- pieces won or lost ----------
const NAMES: Record<string, string> = {
  q: 'queen',
  r: 'rook',
  b: 'bishop',
  n: 'knight',
  p: 'pawn'
}
const PIECE = '(queen|rook|bishop|knight|pawn)s?'

interface Evidence {
  piece: string
  side: Side
  square?: string
  /** only the better move does this: a sentence about the played move cannot use it */
  better?: true
}

const COUNTS: Record<string, number> = { a: 1, an: 1, two: 2, three: 3, four: 4, five: 5 }

/** "a knight and two pawns" as single pieces. */
const pieceWords = (text: string | undefined): string[] =>
  [
    ...(text ?? '').matchAll(/(?:\b(a|an|two|three|four|five) )?(queen|rook|bishop|knight|pawn)/g)
  ].flatMap(([, n, p]) => Array<string>(COUNTS[n ?? 'a']).fill(p))

/** Which pieces the facts show as taken, threatened or given up, and whose they are. */
function evidence(f: MoveFacts): Evidence[] {
  const out: Evidence[] = []
  const me = f.side
  const them = other(me)
  const add = (text: string | undefined, side: Side, better?: true): void => {
    for (const [, piece, square] of (text ?? '').matchAll(
      /(queen|rook|bishop|knight|pawn)s?(?: on ([a-h][1-8]))?/g
    ))
      out.push({ piece, side, ...(square ? { square } : {}), ...(better ? { better } : {}) })
  }
  // what both sides give up cancels: "a knight and a bishop for a knight" is a bishop
  const exchange = (
    gain: string | undefined,
    pay: string | undefined,
    winner: Side,
    better?: true
  ): void => {
    const got = pieceWords(gain)
    const gave = pieceWords(pay).filter((p) => {
      const i = got.indexOf(p)
      if (i < 0) return true
      got.splice(i, 1)
      return false
    })
    const tag = better ? { better } : {}
    for (const piece of got) out.push({ piece, side: other(winner), ...tag })
    for (const piece of gave) out.push({ piece, side: winner, ...tag })
  }
  const does = (list: string[] | undefined, better?: true): void => {
    for (const d of list ?? []) {
      if (/takes the|takes back the|by taking the/.test(d))
        add(/(?:takes(?: back)?|taking) the \w+(?: on [a-h][1-8])?/.exec(d)?.[0], them, better)
      else if (/forks|at once/.test(d)) add(d, them, better)
    }
  }
  does(f.does)
  does(f.better?.does, true)
  for (const h of f.hanging ?? []) add(h.split(' (')[0], me)
  const reply = f.reply ?? ''
  if (/\b(?:wins|takes|takes back) the/.test(reply))
    add(/(?:wins|takes(?: back)?) the \w+(?: on [a-h][1-8])?/.exec(reply)?.[0], me)
  else if (/forks/.test(reply)) add(reply, me)
  add(f.threat && /would win the \w+(?: on [a-h][1-8])?/.exec(f.threat)?.[0], me)
  const m = /the mover (wins|loses) (.*?)(?: for (.*?))? in the engine line/.exec(f.material ?? '')
  if (m) exchange(m[2], m[3], m[1] === 'wins' ? me : them)
  const [gain, pay] = (f.better?.wins ?? '').split(' for ')
  exchange(gain, pay, me, true)
  // a sacrifice gives up the piece that moved
  if (f.sacrifice) {
    const piece = NAMES[f.move[0].toLowerCase()]
    if (/^[QRBN]/.test(f.move) && piece) out.push({ piece, side: me })
  }
  return out
}

/** The evidence a sentence may rest on. */
const evidenceFor = (sentence: string, f: MoveFacts): Evidence[] => {
  const better = aboutBetter(sentence, f)
  return evidence(f).filter((e) => better || !e.better)
}

const VERB =
  '(?:wins?|winning|won|loses?|losing|lost|takes?|taking|took|taken|captur(?:e|es|ed|ing)|grabs?|grabbing|snatch(?:es|ed)?|picks? up|drops?|dropped|dropping|hangs?|hanging|hung|traps?|trapped|trapping|sacrific(?:e|es|ed|ing)|gives? up|giving up|gave up|blunders?|blundered|costs?(?: you| white| black)?|leav(?:es?|ing))'
/** Verbs after which the piece belongs to the other side; after the rest it is the subject's own. */
const GAINING = /^(?:win|won|take|taking|took|taken|captur|grab|snatch|pick|trap)/i
const OWNER = "(?:your opponent's|the opponent's|opponent's|white's|black's|white|black|your)"
const FILLER =
  "(?:(?:a|an|the|your|my|his|her|their|its|white's|black's|white|black|whole|free|full|extra|clean|only|unprotected|undefended|opponent's|that|this|one|two|back|enemy)\\s+){0,4}"
const ACTIVE = new RegExp(`\\b${VERB}\\s+(${FILLER})${PIECE}\\b`, 'gi')
const MORE = new RegExp(
  `^\\s*(?:on [a-h][1-8]\\s*)?(,|and|in exchange for|in return for|for|plus)\\s+(${FILLER})${PIECE}\\b`,
  'i'
)
const PASSIVE = new RegExp(
  `\\b(${OWNER}\\s+)?${PIECE}(?:\\s+on\\s+[a-h][1-8])?\\s+` +
    '(?:(?:is|was|gets|got|will be|would be|can be|could be|can now be|is now|is then|is left|is simply)\\s+(?:lost|taken|captured|trapped|hanging|won|gone|dropped|sacrificed|en prise|given up)|' +
    'hangs|falls|drops off)\\b',
  'gi'
)

/** Whose piece the words before it say it is: "your opponent's", "Black's". */
function ownerIn(words: string, f: MoveFacts): Side | null {
  const m = /(?:your opponent's|opponent's|\b(?:white|black)(?:'s)?\b|\byour\b)/i.exec(words)
  return m ? sideOf(m[0], f) : null
}

/** Whose piece the verb speaks of, from who does it. */
function ownerByVerb(verb: string, before: string, f: MoveFacts): Side | null {
  // "the trapped knight", "your hanging pawn": a description, nobody is doing it
  if (
    /(?:\b(?:the|a|an|your|their|this|that|white|black)|'s)\s+$/i.test(before) &&
    /(?:ed|ing|lost|won|taken|hung)$/i.test(verb)
  )
    return null
  const cost = /^costs? (you|white|black)/i.exec(verb)
  if (cost) return sideOf(cost[1], f)
  const who = subjectOf(before, f)
  if (!who) return null
  return GAINING.test(verb) ? other(who) : who
}

function pieceClaims(sentence: string, f: MoveFacts): string | null {
  const known = evidenceFor(sentence, f)
  const ok = (piece: string, colour: Side | null, after: string): string | null => {
    const p = piece.toLowerCase()
    const same = known.filter((e) => e.piece === p)
    if (!same.length) return `it says a ${p} is won or lost, which the facts do not show`
    const theirs = same.filter((e) => !colour || e.side === colour)
    if (!theirs.length)
      return `it says the ${colour?.toLowerCase()} ${p} is won or lost, which the facts do not show`
    const square = /^\s+on\s+([a-h][1-8])/i.exec(after)?.[1]?.toLowerCase()
    const squares = theirs.flatMap((e) => (e.square ? [e.square] : []))
    if (square && squares.length && !squares.includes(square))
      return `it says the ${p} on ${square} is won or lost, but the facts put it on ${squares[0]}`
    return null
  }
  for (const m of sentence.matchAll(ACTIVE)) {
    // "takes the queen out of danger", "leaves the bishop defended": nothing is won or lost
    const after = sentence.slice(m.index + m[0].length)
    if (/^\s+pair\b/i.test(after)) continue
    if (/^\s*(?:out of|away|to safety|defended|protected|safe\b|active)/i.test(after)) continue
    if (
      /^leav/i.test(m[0]) &&
      !/^\s*(?:on [a-h][1-8]\s+)?(?:hanging|en prise|undefended|unprotected|to be|behind)/i.test(
        after
      )
    )
      continue
    const verb = m[0].slice(0, m[0].length - m[1].length - m[2].length).trim()
    let owner =
      ownerIn(m[1], f) ?? ownerByVerb(verb.replace(/\s+/g, ' '), sentence.slice(0, m.index), f)
    let r = ok(m[2], owner, after)
    if (r) return r
    let rest = after
    for (let more = MORE.exec(rest); more; more = MORE.exec(rest)) {
      // "a knight for a pawn": what is paid belongs to the other side
      if (/for$/i.test(more[1]) && owner) owner = other(owner)
      rest = rest.slice(more[0].length)
      r = ok(more[3], ownerIn(more[2], f) ?? owner, rest)
      if (r) return r
    }
  }
  for (const m of sentence.matchAll(PASSIVE)) {
    const end = sentence.slice(m.index + (m[1]?.length ?? 0) + m[2].length)
    const r = ok(m[2], ownerIn(m[1] ?? '', f), end.replace(/^s/, ''))
    if (r) return r
  }
  const generic = new RegExp(`\\b(${VERB})\\s+(${FILLER})(material|piece|exchange)\\b`, 'i').exec(
    sentence
  )
  if (generic) {
    const [, verb, filler, what] = generic
    const owner = ownerIn(filler, f) ?? ownerByVerb(verb, sentence.slice(0, generic.index), f)
    const pieces = known.filter((e) => !owner || e.side === owner).map((e) => e.piece)
    const g = what.toLowerCase()
    const fine =
      g === 'material'
        ? pieces.length > 0
        : g === 'piece'
          ? pieces.some((p) => p !== 'pawn')
          : pieces.includes('rook')
    if (!fine)
      return `it says ${g === 'exchange' ? 'the exchange' : g} is won or lost, which the facts do not show`
  }
  return null
}

// ---------- tactic words ----------
function tacticClaims(sentence: string, f: MoveFacts, source: string): string | null {
  const facts = source.toLowerCase()
  const rules: [string, RegExp, boolean][] = [
    ['a fork', /\bfork\w*/i, /fork/.test(facts)],
    ['a pin', /\b(?:pin|pins|pinned|pinning)\b/i, /\bpin/.test(facts)],
    ['a skewer', /\bskewer\w*/i, /skewer/.test(facts)],
    ['a discovered attack', /\bdiscover(?:ed|y)\b/i, /discovered/.test(facts)],
    ['a double attack', /\bdouble[- ]attack\w*/i, /fork|at once|double attack/.test(facts)],
    [
      'the back rank',
      /\bback[- ]rank\b/i,
      /back rank/.test(facts) || /\b[RQ][a-h1-8]?x?[a-h][18]#/.test(source)
    ],
    ['stalemate', /\bstalemat\w*/i, /stalemate/.test(facts)],
    ['a promotion', /\b(?:promot\w+|queening)\b/i, /promot|=[qrbn]/.test(facts)],
    [
      'a sacrifice',
      /\bsacrific\w*/i,
      !!f.sacrifice || /sacrific/.test(facts) || / for .* in the engine line/.test(f.material ?? '')
    ]
  ]
  for (const [name, re, known] of rules)
    if (re.test(sentence) && !known) return `it speaks of ${name}, which the facts do not show`
  return null
}

// ---------- forks ----------
interface Fork {
  side: Side
  pieces: string[]
  better?: true
}

const FORKED = /(king|queen|rook|bishop|knight|pawn)/g

/** The forks the facts show, with who gives them and what is forked. */
function forks(f: MoveFacts): Fork[] {
  const out: Fork[] = []
  const add = (text: string | undefined, side: Side, better?: true): void => {
    const hit = /\bforks (.*)$/.exec(text ?? '')
    if (hit)
      out.push({
        side,
        pieces: hit[1].match(FORKED) ?? [],
        ...(better ? { better } : {})
      })
  }
  for (const d of f.does ?? []) add(d, f.side)
  for (const d of f.better?.does ?? []) add(d, f.side, true)
  add(f.reply, other(f.side))
  return out
}

const FORKED_LIST = new RegExp(
  '^(?:\\s*(?:,|&|and\\b|on\\b|of\\b|against\\b|both\\b|the\\b|a\\b|an\\b|your\\b|their\\b|' +
    "opponent's|white's|black's|white\\b|black\\b|(?:king|queen|rook|bishop|knight|pawn)s?(?:\\s+on\\s+[a-h][1-8])?))+",
  'i'
)

function forkClaims(sentence: string, f: MoveFacts): string | null {
  const better = aboutBetter(sentence, f)
  const all = forks(f)
  if (!all.length) return null // the word itself is checked against the facts' text
  const known = all.filter((k) => better || !k.better)
  for (const m of sentence.matchAll(/\bfork(?:s|ed|ing)?\b/gi)) {
    const before = sentence.slice(0, m.index)
    const after = sentence.slice(m.index + m[0].length)
    let side: Side | null = null
    let forked = FORKED_LIST.exec(after)?.[0] ?? ''
    const passive =
      /\b(?:is|are|was|were|gets?|got|will be|would be|be|being)\s+(?:now\s+|then\s+|both\s+)?$/i
    if (/ed$/i.test(m[0]) && passive.test(before)) {
      // "your king and knight are forked": the other side forks
      forked = before.split(/[,;:]/).pop() ?? ''
      const owner = /(?:your opponent|opponent|\bwhite\b|\bblack\b|\byour?\b)/i.exec(forked)
      side = owner ? other(sideOf(owner[0], f)) : null
    } else {
      const into = /\b(?:in|into|to)\s+(?:a|an|the)\s+(?:\w+\s+)?$/i.test(before)
      const noun = /\b(?:a|an|the|this|that|with|knight|pawn|queen|bishop|rook)\s+$/i.test(before)
      const named = /\b(?:white|black|you|opponent|allow\w*|lets?|this|it)\b/i.test(before)
      if (!noun || named) {
        side = subjectOf(before.replace(/\b(?:a|an|the|with)\s+(?:\w+\s+)?$/i, ''), f)
        if (into && side) side = other(side)
      }
    }
    const pieces = forked.match(FORKED) ?? []
    const owner = /(?:opponent's|white's|black's|\bwhite\b|\bblack\b|\byour\b)/i.exec(forked)
    if (!side && owner) side = other(sideOf(owner[0], f))
    const fits = known.some(
      (k) => (!side || k.side === side) && pieces.every((p) => k.pieces.includes(p))
    )
    if (!fits) return 'it speaks of a fork the facts do not show for that side or those pieces'
  }
  return null
}

// ---------- who stands better ----------
/** White's view in pawns; a mate or a finished game counts as 100. */
function evalValues(f: MoveFacts): number[] {
  return f.eval.split(' to ').map((t) => {
    if (t === 'checkmate') return f.side === 'White' ? 100 : -100
    if (t === '1-0') return 100
    if (t === '0-1') return -100
    if (t.startsWith('#')) return t.startsWith('#-') ? -100 : 100
    return Number(t)
  })
}

const FITS: Record<string, (v: number) => boolean> = {
  winning: (v) => v >= 2,
  won: (v) => v >= 2,
  crushing: (v) => v >= 2,
  crushed: (v) => v <= -2,
  dominating: (v) => v >= 1.5,
  lost: (v) => v <= -2,
  losing: (v) => v <= -2,
  better: (v) => v >= 0.25,
  ahead: (v) => v >= 0.25,
  worse: (v) => v <= -0.25,
  behind: (v) => v <= -0.25,
  equal: (v) => Math.abs(v) <= 0.75,
  level: (v) => Math.abs(v) <= 0.75
}
const ADJ = `(${Object.keys(FITS).join('|')})`
const ADVERB =
  '(?:(?:completely|totally|clearly|slightly|much|far|easily|now|still|already|then|a bit|a little|very|simply|also|quite|almost|nearly|in a|a|not|no longer|never|only|well|just|currently)\\s+){0,4}'
const LINK =
  "(?:is|are|was|were|stays?|stayed|remains?|remained|becomes?|became|gets?|got|stands?|stood|will be|would be|would have been|has been|isn't|aren't|wasn't)"
const TRAILER =
  '(?!\\s+(?:a|an|the|your|their|its|off|material|one|two|three|back|to (?:move|play)|\\d+ |' +
  'in (?:development|space|time)|developed|placed|coordinated|time|tempo|tempi|control|ground|space|squares?)\\b)'
const PATTERNS = [
  // "White is completely winning", "Black's position is lost", "you were still equal"
  new RegExp(
    `\\b${SUBJECT}(?:\\s+(?:position|game|king))?\\s+(${ADVERB})${LINK}\\s+(${ADVERB})${ADJ}\\b${TRAILER}`,
    'gi'
  ),
  // "keeps White a bit better", "leaves you lost"
  new RegExp(
    `\\b(?:keeps?|leaves?|puts?|makes?)\\s+${SUBJECT}()\\s+(${ADVERB})${ADJ}\\b${TRAILER}`,
    'gi'
  ),
  // "winning for Black"
  new RegExp(`()()\\b(winning|lost|losing) for ${SUBJECT}\\b`, 'gi')
]

function standingClaims(sentence: string, f: MoveFacts): string | null {
  const values = evalValues(f)
  const povs = (s: Side): number[] => values.map((v) => (s === 'White' ? v : -v))
  for (const [i, re] of PATTERNS.entries()) {
    for (const m of sentence.matchAll(re)) {
      const forSide = i === 2
      const who = forSide ? m[4] : m[1]
      const adj = (forSide ? m[3] : m[4]).toLowerCase()
      const negated = /\b(?:not|no longer|never)\b|n't/i.test(m[0])
      const side = sideOf(who, f)
      const fits = povs(side).map(FITS[adj])
      if (negated ? fits.every(Boolean) : !fits.some(Boolean))
        return `it says ${side} is ${negated ? 'not ' : ''}${adj}, which the evaluations do not show`
    }
  }
  if (
    /\b(?:the (?:position|game) is|it is|it's)\s+(?:now\s+|still\s+|about\s+|roughly\s+)*(?:equal|level|balanced)\b/i.test(
      sentence
    )
  ) {
    if (!values.some(FITS.equal))
      return 'it says the position is equal, which the evaluations do not show'
  }
  if (
    /\bforc(?:ed|ing|es?)\s+(?:a\s+)?(?:win|mate|checkmate)\b|\bmate is forced\b/i.test(sentence)
  ) {
    const named = [...sentence.matchAll(new RegExp(`\\b${SUBJECT}\\b`, 'gi'))].map((m) =>
      sideOf(m[1], f)
    )
    const decided = (s: Side): boolean => povs(s).some((v) => v >= 5)
    const sides: Side[] = named.length ? [named[0]] : ['White', 'Black']
    if (!sides.some(decided))
      return 'it speaks of a forced win or mate, which the facts do not show'
  }
  return null
}

/** "a winning position", "a decisive advantage": what the word before the noun claims. */
const EDGE: Record<string, string> = {
  winning: 'winning',
  decisive: 'winning',
  crushing: 'winning',
  won: 'winning',
  lost: 'lost',
  losing: 'lost',
  big: 'dominating',
  huge: 'dominating',
  large: 'dominating',
  clear: 'better',
  slight: 'better',
  small: 'better',
  better: 'better',
  worse: 'worse'
}
const HAS = new RegExp(
  `\\b${SUBJECT}\\s+(?:now\\s+|still\\s+)?(?:has|have|had|gets|got|keeps|holds)\\s+(?:a|an|the)\\s+(?:\\w+ly\\s+)?(${Object.keys(EDGE).join('|')})\\s+(?:position|advantage|edge|game)\\b`,
  'gi'
)
const MATES = new RegExp(
  `\\b${SUBJECT}\\s+(?:now\\s+|can\\s+|will\\s+|could\\s+)?(?:(mates?|(?:has|had|have|forces?)\\s+(?:a\\s+)?(?:forced\\s+)?(?:check)?mate)|((?:is|gets?|was|will be|be)\\s+(?:check)?mated))\\b`,
  'gi'
)

/** Whose advantage or mate it is said to be. */
function sideClaims(sentence: string, f: MoveFacts): string | null {
  const povs = (s: Side): number[] => evalValues(f).map((v) => (s === 'White' ? v : -v))
  for (const m of sentence.matchAll(HAS)) {
    const side = sideOf(m[1], f)
    if (!povs(side).some(FITS[EDGE[m[2].toLowerCase()]]))
      return `it says ${side} has a ${m[2].toLowerCase()} position, which the evaluations do not show`
  }
  for (const m of sentence.matchAll(MATES)) {
    const side = sideOf(m[1], f)
    const wanted = m[3] ? -100 : 100
    if (!povs(side).includes(wanted))
      return `it says ${side} ${m[3] ? 'is mated' : 'mates'}, which the evaluations do not show`
  }
  return null
}

/** "a rook up", "3 pawns ahead": the facts carry no material count, only what changed hands. */
function countClaims(sentence: string, f: MoveFacts): string | null {
  // "a piece up", "the exchange down", and the other way round: "up a piece"
  const before =
    /\b(\d+|one|two|three|four|five|a|an|the(?=\s+exchange))\s+(pawn|piece|point|rook|knight|bishop|queen|exchange)s?\s+(ahead|up|down|behind)\b/i.exec(
      sentence
    )
  const after =
    /\b(up|down)\s+(a|an|one|two|three|the(?=\s+exchange))\s+(pawn|piece|exchange)s?\b/i.exec(
      sentence
    )
  const m = before ?? after
  if (!m) return null
  const [count, noun, way] = before ? [m[1], m[2], m[3]] : [m[2], m[3], m[1]]
  const wrong = 'it counts material, which the facts do not show'
  if (!/^(a|an|one|the)$/i.test(count)) return wrong
  const who = subjectOf(sentence.slice(0, m.index), f)
  const loser = who && (/^(?:ahead|up)$/i.test(way) ? other(who) : who)
  const what = noun.toLowerCase()
  const known = evidenceFor(sentence, f).some(
    (e) =>
      (!loser || e.side === loser) &&
      (what === 'piece'
        ? e.piece !== 'pawn'
        : what === 'exchange'
          ? e.piece === 'rook'
          : e.piece === what)
  )
  return known ? null : wrong
}

/** Why the words of `text` do not fit the facts, or null. */
export function checkClaimsInWords(text: string, f: MoveFacts): string | null {
  const source = JSON.stringify(f)
  for (const s of sentences(text)) {
    const reason =
      checkClaims(s, f) ??
      castleClaims(s, f) ??
      tacticClaims(s, f, source) ??
      forkClaims(s, f) ??
      pieceClaims(s, f) ??
      countClaims(s, f) ??
      sideClaims(s, f) ??
      standingClaims(s, f)
    if (reason) return reason
  }
  return null
}
