// Facts about one reviewed move, read off the board and the engine lines. They are the only thing an AI
// model gets to describe the move from, and what its answer is checked against. No prose is written here,
// and nothing comes from PGN headers or comments.
import { Chess } from 'chess.js'
import { ROOT, uciLineToSan, type GameTree } from './game'
import { lineMaterial } from './material'
import {
  describeAction,
  legalCaptures,
  matingMove,
  opponent,
  PIECE_NAME,
  PIECE_VALUE,
  pieceList,
  threatsBy,
  withTurnFlipped,
  type Action
} from './motifs'
import {
  CLASS_META,
  formatScore,
  isProblem,
  letsMateGo,
  mateFor as forcedMate,
  toPov,
  type Score
} from './winning'
import type { ReviewMove } from '../types'

/** Part of every cache key: raise it when the prompt or the meaning of a fact changes. */
export const DESCRIBE_PROMPT_VERSION = '2'

export interface BetterFacts {
  move: string
  does?: string[]
  line?: string
  wins?: string
}

export interface MoveFacts {
  /** the mover was in check: always the first thing to say */
  inCheck?: string
  ply: number
  side: 'White' | 'Black'
  move: string
  /** the opponent's move before this one */
  prev?: string
  class: string
  /** evaluation before and after the move, White's view */
  eval: string
  /** the same in words, from the mover's side */
  standing: string
  onlyLegalMove?: true
  givesCheck?: true
  isMate?: true
  sacrifice?: true
  does?: string[]
  /** what the opponent was threatening before the move */
  threat?: string
  /** what the engine's answer to the move does */
  reply?: string
  line?: string
  /** pieces of the mover that can be taken profitably afterwards */
  hanging?: string[]
  material?: string
  better?: BetterFacts
  /** the next best move, for great and brilliant moves */
  nextBest?: string
  missed?: string
}

/** A mover's standing: "clearly better", "losing", "getting mated". */
export function standing(score: Score, color: 'w' | 'b'): string {
  const s = toPov(score, color)
  if (s.mate !== undefined && s.mate !== null && s.mate !== 0)
    return s.mate > 0 ? 'on the way to a forced mate' : 'getting mated'
  const cp = s.cp ?? 0
  const a = Math.abs(cp)
  if (a >= 100000) return cp > 0 ? 'has won' : 'has lost'
  if (a < 25) return 'about equal'
  if (a >= 300) return cp > 0 ? 'winning' : 'losing'
  const level = a < 100 ? 'slightly' : 'clearly'
  return cp > 0 ? `${level} better` : `${level} worse`
}

const evalText = (s: Score): string =>
  Math.abs(s.cp ?? 0) >= 100000 && s.mate == null ? 'checkmate' : formatScore(s)

/** Mate distance for `color`: >0 they mate, <0 they get mated; 0 when there is none. */
const mateFor = (score: Score, color: 'w' | 'b'): number => toPov(score, color).mate ?? 0

const sanLine = (fen: string, ucis: string[], max: number): string =>
  uciLineToSan(fen, ucis.slice(0, max)).join(' ')

/** "queen on h5": the pieces that give check to the side to move. */
function checkers(fen: string): string | null {
  const chess = new Chess(fen)
  if (!chess.inCheck()) return null
  const me = chess.turn()
  const king = chess
    .board()
    .flat()
    .find((p) => p?.type === 'k' && p.color === me)
  if (!king) return 'check'
  return chess
    .attackers(king.square, opponent(me))
    .map((sq) => `${PIECE_NAME[chess.get(sq)!.type]} on ${sq}`)
    .join(' and ')
}

/** A mate or a material-winning capture the opponent had before the move. */
function threatBefore(fenBefore: string, me: 'w' | 'b'): string | null {
  const flipped = withTurnFlipped(fenBefore)
  if (!flipped || new Chess(fenBefore).inCheck()) return null
  const mate = matingMove(flipped)
  if (mate) return `checkmate next move with ${mate}`
  const t = threatsBy(fenBefore, opponent(me))[0]
  return t ? `${t.san} would win the ${PIECE_NAME[t.victim]} on ${t.victimSquare}` : null
}

/** Threats against the mover that the move deals with. */
function solvedThreat(fenBefore: string, played: Action, me: 'w' | 'b'): string | null {
  const before = threatsBy(fenBefore, opponent(me))
  const after = legalCaptures(played.fenAfter)
  const solved = before.find(
    (t) => !after.some((a) => a.victimSquare === t.victimSquare && a.victim === t.victim)
  )
  if (!solved) return null
  const name = PIECE_NAME[solved.victim]
  if (played.from === solved.victimSquare)
    return after.some((a) => a.victimSquare === played.to && (a.net >= 2 || !a.defended))
      ? null
      : `moves the ${name} on ${solved.victimSquare} out of attack`
  const was = new Chess(fenBefore).attackers(solved.victimSquare, me).length
  const now = new Chess(played.fenAfter).attackers(solved.victimSquare, me).length
  return now > was
    ? `defends the ${name} on ${solved.victimSquare}, which was under attack`
    : `answers the threat against the ${name} on ${solved.victimSquare}`
}

function playedFacts(m: ReviewMove, fenBefore: string, played: Action, inCheck: boolean): string[] {
  const phrases = [...played.phrases]
  if (inCheck) {
    // getting out of check comes first; whatever else the move does is secondary
    const escape = played.captured
      ? `escapes the check by taking the ${PIECE_NAME[played.captured]} on ${played.captureSquare}`
      : played.piece === 'k'
        ? `escapes the check: the king steps to ${played.to}`
        : `blocks the check with the ${PIECE_NAME[played.piece]} on ${played.to}`
    return [escape, ...phrases.filter((p) => !p.startsWith('takes the')).map((p) => `also ${p}`)]
  }
  if (m.recapture && played.captured) {
    const i = phrases.findIndex((p) => p.startsWith('takes the'))
    if (i >= 0) phrases[i] = `takes back the ${PIECE_NAME[played.captured]} on ${played.to}`
  }
  if (phrases.length === 0) {
    const solved = solvedThreat(fenBefore, played, m.color)
    if (solved) phrases.push(solved)
  }
  return phrases
}

/**
 * Material change for the mover over the move and the engine's line. Capturing a piece and being taken back
 * is a trade, not a loss: nothing is called "won" or "hanging" unless this says so.
 */
function lineSwing(m: ReviewMove, fenBefore: string, played: Action): number {
  const lm = m.afterPv?.length ? lineMaterial(fenBefore, [m.uci, ...m.afterPv], 7) : null
  if (lm) return lm.swing
  if (!played.captured) return 0
  const taken = legalCaptures(played.fenAfter).find((c) => c.to === played.to)
  return PIECE_VALUE[played.captured] - (taken ? PIECE_VALUE[taken.victim] : 0)
}

/** The piece that just captured, when being taken back for it costs the mover nothing overall. */
const tradedSquare = (played: Action, swing: number): string | null =>
  played.captured && swing >= 0 ? played.to : null

function hangingPieces(fenAfter: string, traded: string | null): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const caps = legalCaptures(fenAfter)
    .filter((c) => c.victim !== 'k' && PIECE_VALUE[c.victim] >= 3 && c.net >= 1)
    .filter((c) => c.victimSquare !== traded)
    .sort((a, b) => b.net - a.net)
  for (const c of caps) {
    if (seen.has(c.victimSquare) || out.length >= 2) continue
    seen.add(c.victimSquare)
    out.push(
      `${PIECE_NAME[c.victim]} on ${c.victimSquare} (${c.defended ? '' : 'undefended, '}attacked by the ${PIECE_NAME[c.attacker]} on ${c.from})`
    )
  }
  return out
}

/** What the engine's answer does: a mate, a piece it wins, a fork. */
function replyFacts(m: ReviewMove, played: Action, swing: number, detail: boolean): string | null {
  const fenAfter = played.fenAfter
  const pv = m.afterPv ?? []
  const mate = mateFor(m.evalAfter, m.color)
  if (mate < 0)
    return `${m.color === 'w' ? 'Black' : 'White'} mates in ${-mate}${pv.length ? `: ${sanLine(fenAfter, pv, 5)}` : ''}`
  if (mate > 0) return `the mover can force mate in ${mate}`
  if (!pv.length) return null
  const reply = describeAction(fenAfter, pv[0])
  if (!reply) return null
  const cap = legalCaptures(fenAfter).find(
    (c) => c.from + c.to === pv[0].slice(0, 4) && (pv[0].length < 5 || c.promotion === pv[0][4])
  )
  if (cap && cap.victimSquare === tradedSquare(played, swing))
    return `${cap.san} takes back the ${PIECE_NAME[cap.victim]} on ${cap.victimSquare}${swing === 0 ? ' (an even trade)' : ''}`
  if (cap && cap.net >= 1)
    return swing < 0
      ? `${cap.san} wins the ${PIECE_NAME[cap.victim]} on ${cap.victimSquare}${cap.defended ? '' : ' (undefended)'}`
      : `${cap.san} takes the ${PIECE_NAME[cap.victim]} on ${cap.victimSquare}`
  if (!detail) return null
  if (reply.fork && reply.forkWins)
    return `${reply.san} forks the ${reply.fork
      .map((t) => `${PIECE_NAME[t.type]} on ${t.square}`)
      .join(' and the ')}`
  return reply.phrases.length ? `${reply.san} ${reply.phrases.join(', ')}` : reply.san
}

function materialChange(fen: string, ucis: string[]): string | null {
  const lm = lineMaterial(fen, ucis, 7)
  if (!lm || lm.swing === 0) return null
  const [gain, pay] = lm.swing > 0 ? [lm.won, lm.lost] : [lm.lost, lm.won]
  const verb = lm.swing > 0 ? 'wins' : 'loses'
  if (!gain.length) return null
  return `the mover ${verb} ${pieceList(gain)}${pay.length ? ` for ${pieceList(pay)}` : ''} in the engine line`
}

function betterFacts(m: ReviewMove, fenBefore: string, problem: boolean): BetterFacts | null {
  if (!m.bestSan || m.bestUci === m.uci) return null
  const out: BetterFacts = { move: m.bestSan }
  const act = m.bestUci ? describeAction(fenBefore, m.bestUci) : null
  const does = [...(act?.phrases ?? [])]
  const mate = mateFor(m.evalBefore, m.color)
  if (mate > 0) does.push(`forces mate in ${mate}`)
  if (does.length) out.does = does
  if (problem) {
    const line = m.bestPvUci?.length
      ? sanLine(fenBefore, m.bestPvUci, 5)
      : m.bestPv.slice(0, 5).join(' ')
    if (line && line !== m.bestSan) out.line = line
    const lm = m.bestPvUci?.length ? lineMaterial(fenBefore, m.bestPvUci, 7) : null
    if (lm && lm.swing >= 2 && lm.won.length)
      out.wins = `${pieceList(lm.won)}${lm.lost.length ? ` for ${pieceList(lm.lost)}` : ''}`
  }
  return out
}

/** Facts about one reviewed move. `fenBefore` is the position it was played in. */
export function moveFacts(m: ReviewMove, fenBefore: string, prev?: ReviewMove): MoveFacts {
  const problem = isProblem(m.cls)
  const notable = problem || m.cls === 'brilliant' || m.cls === 'great'
  let inCheck: string | null = null
  let played: Action | null = null
  try {
    inCheck = checkers(fenBefore)
    played = describeAction(fenBefore, m.uci)
  } catch {
    /* an unreadable position leaves only the engine's numbers */
  }
  const before = standing(m.evalBefore, m.color)
  const after = standing(m.evalAfter, m.color)
  const f: MoveFacts = {
    ...(inCheck ? { inCheck: `in check from the ${inCheck}` } : {}),
    ply: m.ply,
    side: m.color === 'w' ? 'White' : 'Black',
    move: m.san,
    ...(prev ? { prev: prev.san } : {}),
    class: CLASS_META[m.cls].label.toLowerCase(),
    eval: `${evalText(m.evalBefore)} to ${evalText(m.evalAfter)}`,
    standing: before === after ? after : `${before}, now ${after}`
  }
  if (m.forced || m.legalMoves === 1) f.onlyLegalMove = true
  if (m.cls === 'brilliant') f.sacrifice = true
  try {
    if (played) {
      if (played.check) f.givesCheck = true
      if (played.mate) f.isMate = true
      const does = playedFacts(m, fenBefore, played, !!inCheck)
      if (new Chess(played.fenAfter).isStalemate()) does.push('is stalemate')
      if (does.length) f.does = does
      const threat = threatBefore(fenBefore, m.color)
      if (threat) f.threat = threat
      if (!played.mate) {
        const swing = lineSwing(m, fenBefore, played)
        const reply = replyFacts(m, played, swing, notable)
        if (reply) f.reply = reply
        const hanging = hangingPieces(played.fenAfter, tradedSquare(played, swing))
        if (hanging.length) f.hanging = hanging
        if (notable && mateFor(m.evalAfter, m.color) === 0 && m.afterPv?.length)
          f.line = sanLine(played.fenAfter, m.afterPv, 4)
        if (m.afterPv?.length && (notable || played.captured)) {
          const material = materialChange(fenBefore, [m.uci, ...m.afterPv])
          if (material) f.material = material
        }
      }
    }
    const better = betterFacts(m, fenBefore, problem)
    if (better) f.better = better
    if (
      (m.cls === 'great' || m.cls === 'brilliant') &&
      m.secondUci &&
      m.secondUci !== m.uci &&
      m.secondScore
    ) {
      const san = uciLineToSan(fenBefore, [m.secondUci])[0]
      if (san) f.nextBest = `${san} gives only ${evalText(m.secondScore)}`
    }
    const mateBefore = forcedMate(m.evalBefore, m.color)
    if (
      m.cls === 'miss' &&
      letsMateGo({
        playedIsBest: m.bestUci === m.uci,
        mateBefore,
        mateAfter: forcedMate(m.evalAfter, m.color)
      })
    )
      f.missed = `there was a forced mate in ${mateBefore}${m.bestSan ? ` starting with ${m.bestSan}` : ''} and this move lets it go`
    else if (m.cls === 'miss' && prev)
      f.missed = `the opponent's ${prev.san} gave a chance and this move lets it go`
  } catch {
    /* facts are best effort: what was read so far stands */
  }
  return f
}

/** FNV-1a over the facts and the prompt version: the same move with the same facts is never asked twice. */
export function factsKey(f: MoveFacts): string {
  const s = `${DESCRIBE_PROMPT_VERSION}|${JSON.stringify(f)}`
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193)
    h2 = Math.imul(h2 ^ c, 0x85ebca6b)
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')
}

/** The same facts as one line of text, for the coach. */
export function factsText(f: MoveFacts): string {
  return Object.entries(f)
    .filter(([k]) => k !== 'ply')
    .map(([k, v]) => {
      if (v === true) return k
      if (k === 'better') {
        const b = v as BetterFacts
        return `better: ${b.move}${b.does ? ` (${b.does.join(', ')})` : ''}${b.line ? `, line ${b.line}` : ''}${b.wins ? `, wins ${b.wins}` : ''}`
      }
      return `${k}: ${Array.isArray(v) ? v.join(', ') : v}`
    })
    .join('; ')
}

export interface GameMoveFacts {
  nodeId: string
  facts: MoveFacts
  key: string
}

/** Facts and cache key of every reviewed main-line move. Pass the moves of a `classifiedReview`. */
export function gameFacts(tree: GameTree, moves: ReviewMove[]): GameMoveFacts[] {
  return [...gameFactsSteps(tree, moves)]
}

/** The same, one move at a time, for a caller that must not block (a long game takes over a second). */
export function* gameFactsSteps(tree: GameTree, moves: ReviewMove[]): Generator<GameMoveFacts> {
  for (const [i, m] of moves.entries()) {
    const node = tree.nodes[m.nodeId]
    const fen = node ? tree.nodes[node.parent ?? ROOT]?.fen : undefined
    if (!fen) continue
    const facts = moveFacts(m, fen, moves[i - 1])
    yield { nodeId: m.nodeId, facts, key: factsKey(facts) }
  }
}
