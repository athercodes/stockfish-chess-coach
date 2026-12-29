import { describe, it, expect } from 'vitest'
import { checkDescription } from '../../src/shared/chess/check-description'
import { moveFacts, type MoveFacts } from '../../src/shared/chess/explain'
import type { MoveClass, Score } from '../../src/shared/chess/winning'
import type { ReviewMove } from '../../src/shared/types'

function facts(
  fen: string,
  uci: string,
  san: string,
  cls: MoveClass,
  before: Score,
  after: Score,
  over: Partial<ReviewMove> = {}
): MoveFacts {
  return moveFacts(
    {
      nodeId: 'n',
      ply: 5,
      color: fen.split(' ')[1] as 'w' | 'b',
      san,
      uci,
      bestUci: uci,
      bestSan: san,
      bestPv: [san],
      evalBefore: before,
      evalAfter: after,
      drop: 0,
      cls,
      ...over
    },
    fen
  )
}

const cp = (v: number): Score => ({ cp: v })
const F = {
  // 1.f3 e5 2.g4??
  g4: facts(
    'rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2',
    'g2g4',
    'g4',
    'blunder',
    cp(-70),
    { mate: -1 },
    { bestUci: 'b1c3', bestSan: 'Nc3', afterPv: ['d8h4'] }
  ),
  // 2...Qh4#
  qh4: facts(
    'rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2',
    'd8h4',
    'Qh4#',
    'best',
    { mate: -1 },
    cp(-100000)
  ),
  // 3...Nf6?? allows Qxf7#
  nf6: facts(
    'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 4 3',
    'g8f6',
    'Nf6',
    'blunder',
    cp(-20),
    { mate: 1 },
    { bestUci: 'g7g6', bestSan: 'g6', afterPv: ['h5f7'] }
  ),
  // a pawn trade: exd5 Qxd5
  trade: facts(
    'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
    'e4d5',
    'exd5',
    'excellent',
    cp(60),
    cp(55),
    { afterPv: ['d8d5'] }
  ),
  // Ng5?? loses the knight to the queen
  ng5: facts(
    'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
    'f3g5',
    'Ng5',
    'blunder',
    cp(30),
    cp(-320),
    { bestUci: 'f1b5', bestSan: 'Bb5', afterPv: ['d8g5'] }
  ),
  // a knight fork of king and rook
  fork: facts('r3k3/8/8/1N6/8/8/8/4K3 w - - 0 1', 'b5c7', 'Nc7+', 'best', cp(300), cp(320), {
    afterPv: ['e8d7', 'c7a8']
  }),
  // castling
  oo: facts(
    'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4',
    'e1g1',
    'O-O',
    'good',
    cp(30),
    cp(15),
    { bestUci: 'c2c3', bestSan: 'c3' }
  ),
  // in check from Bb4, blocked by c3
  c3: facts(
    'rnbqk1nr/pppp1ppp/8/4p3/1b1PP3/8/PPP2PPP/RNBQKBNR w KQkq - 1 3',
    'c2c3',
    'c3',
    'inaccuracy',
    cp(20),
    cp(-80),
    { bestUci: 'b1d2', bestSan: 'Nd2' }
  ),
  // Re8# was there and was not played
  missed: facts(
    '6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1',
    'e1e4',
    'Re4',
    'miss',
    { mate: 1 },
    cp(560),
    {
      bestUci: 'e1e8',
      bestSan: 'Re8#'
    }
  ),
  // promotion
  queen: facts('8/P6k/8/8/8/8/7K/8 w - - 0 1', 'a7a8q', 'a8=Q', 'best', cp(900), cp(950)),
  // hand-made: a brilliant sacrifice by Black and a quiet mistake
  brill: {
    ply: 30,
    side: 'Black',
    move: 'Bxh2+',
    class: 'brilliant',
    eval: '-1.40 to -1.50',
    standing: 'clearly better',
    sacrifice: true,
    givesCheck: true,
    does: ['takes the pawn on h2', 'gives check'],
    material: 'the mover loses a bishop for a pawn in the engine line'
  } as MoveFacts,
  great: {
    ply: 40,
    side: 'White',
    move: 'Rd8',
    class: 'great',
    eval: '+2.60 to +2.55',
    standing: 'clearly better',
    does: ['attacks the bishop on c8'],
    nextBest: 'h3 gives only +0.10'
  } as MoveFacts,
  mistake: {
    ply: 22,
    side: 'Black',
    move: 'h6',
    class: 'mistake',
    eval: '+0.20 to +2.40',
    standing: 'about equal, now losing',
    reply: 'Nxe5 wins the pawn on e5',
    better: { move: 'Re8', does: ['takes the knight on e4'], wins: 'a knight' }
  } as MoveFacts
}
type Name = keyof typeof F

const GOOD: [Name, string][] = [
  ['g4', 'This allows Qh4#, which is checkmate.'],
  ['g4', 'White now gets mated: Black mates in 1.'],
  ['g4', 'A terrible move. Black is winning after it.'],
  ['g4', 'Nc3 was better. White was slightly worse before this.'],
  ['g4', 'The reply Qh4+ gives check and it is mate.'],
  ['qh4', 'Qh4# is checkmate.'],
  ['qh4', 'This gives check, and there is no way out: checkmate.'],
  ['qh4', 'The queen comes to h4 and checks the king. Black has won.'],
  ['qh4', 'Black finishes with a forced mate.'],
  ['nf6', 'This lets White mate at once with Qxf7#.'],
  ['nf6', 'Better was g6, which attacks the queen on h5.'],
  ['nf6', 'Black misses the threat and is now lost.'],
  ['nf6', 'Qxf7+ comes next with check, and it is mate in 1.'],
  ['trade', 'A simple pawn trade: you take the pawn and it is taken back.'],
  ['trade', 'White takes the pawn on d5 and stays slightly better.'],
  ['trade', 'Exchanging pawns keeps White a bit better (+0.6).'],
  ['trade', 'The queen takes back on d5, so the game stays about level.'],
  ['ng5', 'This drops the knight, because the queen can simply take it.'],
  ['ng5', 'The knight on g5 is lost after Qxg5.'],
  ['ng5', 'You lose a piece for nothing. Bb5 was better.'],
  ['ng5', 'Black is now clearly better, and White is losing.'],
  ['ng5', 'Your knight hangs on g5.'],
  ['fork', 'A knight fork: the king is in check and the rook on a8 is attacked.'],
  ['fork', 'This gives check and wins the rook.'],
  ['fork', 'White is winning, and Nc7+ makes it clearer.'],
  ['oo', 'Castling gets the king safe.'],
  ['oo', 'You castle kingside; the position is about equal.'],
  ['oo', 'A sensible move, though c3 was a little better.'],
  ['oo', 'It is still level.'],
  ['c3', 'You were in check, so c3 blocks it.'],
  ['c3', 'This blocks the check and hits the bishop. Nd2 was better.'],
  ['c3', 'White was in check from the bishop on b4.'],
  ['c3', 'Black is now slightly better.'],
  ['missed', 'There was a mate in 1 with Re8#, and this lets it slip.'],
  ['missed', 'White is still winning, but Re8+ gave check and ended the game at once.'],
  ['missed', 'Re8 was checkmate. A big miss.'],
  ['queen', 'The pawn promotes to a queen.'],
  ['queen', 'White queens the pawn and is completely winning.'],
  ['brill', 'A brilliant sacrifice: Black gives up the bishop for a pawn with check.'],
  ['brill', 'This checks the king, and Black stays clearly better.'],
  ['brill', 'You sacrifice a bishop here.'],
  ['great', 'The only strong move: it attacks the bishop on c8 and White stays winning.'],
  ['great', 'White keeps a big edge, while h3 would leave the game about level.'],
  ['mistake', 'This loses a pawn: Nxe5 takes it.'],
  ['mistake', 'Re8 would have won a knight. Now Black is lost.'],
  ['mistake', 'Black was about equal and now White is much better.'],
  ['c3', 'White is losing time.'],
  ['oo', 'White is ahead in development.'],
  ['oo', 'Black is better developed.'],
  ['oo', 'This gives up the bishop pair.']
]

const BAD: [Name, string][] = [
  ['g4', 'White is completely winning and Black is lost.'],
  ['g4', 'You were in check here.'],
  ['g4', 'Castling was better.'],
  ['g4', 'This loses a whole rook.'],
  ['g4', 'This gives check.'],
  ['g4', 'Black is losing now.'],
  ['g4', 'It sets up a pin on the king.'],
  ['g4', 'White escapes the check.'],
  ['g4', 'Black has a forced stalemate.'],
  ['qh4', 'Wins the white queen with a knight fork.'],
  ['qh4', 'This is a skewer.'],
  ['qh4', 'White is winning.'],
  ['qh4', 'Black was in check.'],
  ['qh4', 'This wins material.'],
  ['nf6', 'Black wins the queen with this.'],
  ['nf6', 'This forks the king and queen, then comes mate.'],
  ['nf6', 'Black is now clearly better.'],
  ['nf6', 'You have a forced win now.'],
  ['nf6', 'A discovered attack on the queen.'],
  ['trade', 'This wins a knight.'],
  ['trade', 'Black is completely lost.'],
  ['trade', 'A clever sacrifice.'],
  ['trade', 'The bishop is trapped.'],
  ['trade', 'White threatens to promote.'],
  ['ng5', 'This wins the black queen.'],
  ['ng5', 'You drop your rook.'],
  ['ng5', 'White is winning after this.'],
  ['ng5', 'The black knight is lost.'],
  ['ng5', 'It gives check.'],
  ['fork', 'White loses the knight for nothing, the queen takes it.'],
  ['fork', 'Black is better here.'],
  ['fork', 'A back-rank problem for Black.'],
  ['oo', 'This hangs your queen.'],
  ['oo', 'You were in check, so you castle.'],
  ['oo', 'White is crushing.'],
  ['oo', 'The check is strong.'],
  ['c3', 'This wins the bishop.'],
  ['c3', 'White is now completely winning.'],
  ['c3', 'Black gives check again with this.'],
  ['missed', 'White was lost before this move.'],
  ['missed', 'Black is better now.'],
  ['queen', 'Black is winning.'],
  ['brill', 'Black gives up the queen.'],
  ['great', 'This takes the rook.'],
  ['mistake', 'Black wins a rook here.'],
  ['mistake', 'This keeps Black better.'],
  ['nf6', 'Black mates in 1.'],
  ['nf6', 'White gets mated.'],
  ['c3', 'Black was in check.'],
  ['oo', 'White is about 3 pawns ahead.'],
  ['oo', 'White is a rook up.'],
  ['oo', 'Your position is completely winning.'],
  ['oo', 'White has a winning position.'],
  ['oo', 'Black has a decisive advantage.']
]

describe('checkDescription: claims in words', () => {
  it('builds the facts the tables rely on', () => {
    expect(F.g4.reply).toBe('Black mates in 1: Qh4#')
    expect(F.ng5.hanging?.[0]).toContain('knight on g5')
    expect(F.fork.does?.join()).toContain('forks')
    expect(F.c3.inCheck).toBeTruthy()
    expect(F.missed.missed).toContain('forced mate in 1 starting with Re8#')
  })
  it('accepts every one of the true descriptions', () => {
    expect(GOOD.length).toBeGreaterThanOrEqual(40)
    const rejected = GOOD.map(([n, t]) => [n, t, checkDescription(t, F[n])]).filter((r) => r[2])
    expect(rejected).toEqual([])
  })
  it('rejects every one of the false descriptions, with a reason', () => {
    expect(BAD.length).toBeGreaterThanOrEqual(40)
    const accepted = BAD.filter(([n, t]) => !checkDescription(t, F[n]))
    expect(accepted).toEqual([])
  })
})

// the critic's own probes against the first version of the check
describe('checkDescription: the sentences from critic round 1', () => {
  const inCheck = {
    ply: 9,
    side: 'White',
    move: 'Kf1',
    class: 'best',
    eval: '-1.20 to -1.10',
    inCheck: 'in check',
    reply: 'Bh4 attacks',
    line: 'Bh4 g3 Ng4+'
  } as MoveFacts
  const quiet = {
    ply: 3,
    side: 'White',
    move: 'd3',
    class: 'good',
    eval: '+0.30 to +0.20',
    line: 'Nf6 Bb5+ c6'
  } as MoveFacts
  it.each([
    [inCheck, 'You were in check, so the king steps to f1.', true],
    [inCheck, 'Black is now slightly better.', true],
    [inCheck, 'White is completely winning.', false],
    [inCheck, 'Knight takes f7 wins the rook.', false],
    [inCheck, 'This hangs your queen.', false],
    [quiet, 'You were in check here.', false],
    [quiet, 'This gives check.', false],
    [quiet, 'Castling was better.', false],
    [quiet, 'White is about 3 pawns ahead.', false],
    [quiet, 'This loses a whole rook.', false],
    [quiet, 'A solid move that keeps White a bit better (+0.2).', true],
    [quiet, 'Black has a forced win.', false]
  ])('%#: %s', (f, text, fine) => {
    expect(checkDescription(text as string, f as MoveFacts) === null).toBe(fine)
  })
})

// critic round 2: a claim must fit who it is about. The game 1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. Nxe5 Nxe5
// 5. d3 Nxc4 6. dxc4 d6 7. O-O Nf6, and castling and forks for both colours.
const W = {
  // 4. Nxe5
  n7: {
    ply: 7,
    side: 'White',
    move: 'Nxe5',
    prev: 'Bc5',
    class: 'blunder',
    eval: '+0.30 to -2.70',
    does: ['takes the pawn on e5', 'attacks the knight on c6'],
    reply: 'Nxe5 wins the knight on e5 (undefended)',
    hanging: ['knight on e5 (undefended, attacked by the knight on c6)'],
    line: 'Nxe5 d3 Nxc4',
    material: 'the mover loses a knight and a bishop for a pawn in the engine line',
    better: { move: 'c3' }
  },
  // 4... Nxe5
  n8: {
    ply: 8,
    side: 'Black',
    move: 'Nxe5',
    prev: 'Nxe5',
    class: 'good',
    eval: '-2.70 to -2.80',
    does: ['takes back the knight on e5', 'attacks the bishop on c4'],
    material: 'the mover wins a knight and a bishop for a knight in the engine line'
  },
  // 7. O-O
  oo: {
    ply: 13,
    side: 'White',
    move: 'O-O',
    prev: 'd6',
    class: 'good',
    eval: '-2.70 to -2.60',
    does: ['castles kingside']
  },
  // a quiet developing move before White has castled
  dev: {
    ply: 5,
    side: 'White',
    move: 'Bc4',
    class: 'best',
    eval: '+0.30 to +0.30',
    does: ['develops the bishop to c4']
  },
  bOO: {
    ply: 14,
    side: 'Black',
    move: 'O-O',
    class: 'best',
    eval: '+0.20 to +0.20',
    does: ['castles kingside']
  },
  wOOO: {
    ply: 19,
    side: 'White',
    move: 'O-O-O',
    class: 'good',
    eval: '+0.40 to +0.30',
    does: ['castles queenside']
  },
  // Black could have castled long instead
  bLong: {
    ply: 20,
    side: 'Black',
    move: 'h6',
    class: 'mistake',
    eval: '+0.20 to +1.40',
    better: { move: 'O-O-O', does: ['castles queenside'] }
  },
  wFork: {
    ply: 21,
    side: 'White',
    move: 'Nc7+',
    class: 'best',
    eval: '+3.00 to +3.20',
    givesCheck: true,
    does: ['gives check and forks the king on e8 and the rook on a8']
  },
  bFork: {
    ply: 22,
    side: 'Black',
    move: 'Nc2+',
    class: 'best',
    eval: '-3.00 to -3.20',
    givesCheck: true,
    does: ['gives check and forks the king on e1 and the rook on a1']
  },
  // White walks into a fork, and could have taken the queen
  intoFork: {
    ply: 23,
    side: 'White',
    move: 'Kf2',
    class: 'blunder',
    eval: '0.00 to -8.50',
    reply: 'Qd2+ forks the king on f2 and the knight on e3',
    better: { move: 'Nxd5', does: ['takes the queen on d5'], wins: 'a queen' }
  },
  // Black walks into a fork
  bIntoFork: {
    ply: 24,
    side: 'Black',
    move: 'Ke8',
    class: 'blunder',
    eval: '+0.10 to +5.00',
    reply: 'Nc7+ forks the king on e8 and the rook on a8',
    better: { move: 'Kd8' }
  }
} as unknown as Record<string, MoveFacts>

const WHO_TRUE: [string, string][] = [
  ['n7', 'Black is up a piece.'],
  ['dev', 'This develops the bishop and prepares to castle.'],
  ['n7', 'Black is a piece up after this.'],
  ['n7', 'White loses a knight for a pawn.'],
  ['n7', 'You give up a knight for a pawn here.'],
  ['n7', 'Black simply takes the knight on e5.'],
  ['n7', 'Your knight on e5 is hanging.'],
  ['n7', 'White wins a pawn here but loses the knight.'],
  ['n7', 'This takes the pawn, but your opponent wins the knight.'],
  ['n7', 'This leaves your knight hanging.'],
  ['n7', 'Black wins the knight on e5.'],
  ['n7', 'White is now a piece down.'],
  ['n7', 'This lets Black take the knight.'],
  ['n8', 'Black takes back the knight on e5.'],
  ['n8', 'White loses the bishop.'],
  ['n8', 'Black wins a bishop.'],
  ['oo', 'White castles kingside.'],
  ['oo', 'You castle short.'],
  ['oo', 'Kingside castling tucks the king away.'],
  ['dev', 'White can castle kingside soon.'],
  ['dev', 'White is ready to castle.'],
  ['bOO', 'Black castles kingside.'],
  ['bOO', 'You castle and the king is safe.'],
  ['wOOO', 'White castles queenside.'],
  ['wOOO', 'You castle long.'],
  ['bLong', 'Black could have castled queenside instead.'],
  ['wFork', 'White forks the king and the rook.'],
  ['wFork', 'This forks the king and rook with check.'],
  ['wFork', 'Black is forked: the king and rook are both attacked.'],
  ['bFork', 'Black forks the king and rook.'],
  ['bFork', 'Your knight forks the king and the rook.'],
  ['bFork', 'The king and rook are forked.'],
  ['intoFork', 'This allows Qd2+, which forks the king and knight.'],
  ['intoFork', 'Black forks your king and knight with Qd2+.'],
  ['intoFork', 'You walk into a fork.'],
  ['intoFork', 'Nxd5 was better and would have won the queen.'],
  ['bIntoFork', 'This allows White to fork the king and rook.'],
  ['bIntoFork', 'White forks the king and rook with Nc7+.']
]

const WHO_FALSE: [string, string][] = [
  ['n7', 'White is up a piece.'],
  ['n7', 'White wins a knight here.'],
  ['n7', 'Black loses the knight.'],
  ['n7', 'You win a knight with this.'],
  ['n7', 'Black is a piece down after this.'],
  ['n7', 'White is a piece up.'],
  ['n7', 'Black hangs a knight.'],
  ['n7', 'The black knight on e5 is hanging.'],
  ['n7', 'White wins the pawn on e4.'],
  ['n7', 'This wins the pawn on d5.'],
  ['n8', 'Black loses the knight.'],
  ['n8', 'White wins the knight.'],
  ['n8', 'White takes back the knight.'],
  ['n8', 'White wins a bishop.'],
  ['n8', 'You lose the bishop.'],
  ['oo', 'White castles queenside.'],
  ['oo', 'Black castles queenside.'],
  ['oo', 'Black castles kingside.'],
  ['oo', 'You castle long.'],
  ['oo', 'Your opponent castles here.'],
  ['bOO', 'White castles here.'],
  ['bOO', 'White castles kingside.'],
  ['bOO', 'Black castles queenside.'],
  ['bOO', 'Queenside castling keeps the king safe.'],
  ['wOOO', 'White castles kingside.'],
  ['wOOO', 'Black castles queenside.'],
  ['bLong', 'White could have castled queenside instead.'],
  ['bLong', 'Black could have castled kingside instead.'],
  ['wFork', 'Black forks the king and rook.'],
  ['wFork', 'White forks the king and queen.'],
  ['wFork', 'White is forked here.'],
  ['bFork', 'White forks the king and rook.'],
  ['bFork', 'Your opponent forks your king and rook.'],
  ['bFork', 'This forks the queen and the rook.'],
  ['bFork', 'The black king and rook are forked.'],
  ['intoFork', 'White forks the king and queen.'],
  ['intoFork', 'White forks the king and knight.'],
  ['intoFork', 'This forks the king and knight.'],
  ['intoFork', 'You take the queen with this move.'],
  ['intoFork', 'Black loses the queen.'],
  ['intoFork', 'Black is forked.'],
  ['bIntoFork', 'Black forks the king and rook.'],
  ['bIntoFork', 'This allows Black to fork the king and rook.']
]

describe('checkDescription: who a claim is about', () => {
  it.each(WHO_TRUE)('accepts for %s: %s', (name, text) => {
    expect(checkDescription(text, W[name])).toBeNull()
  })
  it.each(WHO_FALSE)('rejects for %s: %s', (name, text) => {
    expect(checkDescription(text, W[name])).not.toBeNull()
  })
})
