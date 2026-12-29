import { describe, it, expect } from 'vitest'
import { checkDescription } from '../../src/shared/chess/check-description'
import type { MoveFacts } from '../../src/shared/chess/explain'

const facts: MoveFacts = {
  ply: 6,
  side: 'Black',
  move: 'Nf6',
  prev: 'Bc4',
  class: 'blunder',
  eval: '-0.19 to #1',
  standing: 'about equal, now getting mated',
  does: ['develops the knight to f6', 'attacks the queen on h5'],
  threat: 'checkmate next move with Qxf7#',
  reply: 'White mates in 1: Qxf7#',
  better: { move: 'g6', does: ['attacks the queen on h5'], line: 'g6 Qf3 Nf6' }
}
const quiet: MoveFacts = {
  ply: 1,
  side: 'White',
  move: 'O-O',
  class: 'best',
  eval: '+1.24 to +1.24',
  standing: 'clearly better',
  does: ['castles kingside']
}

const ok = (text: string, f: MoveFacts = facts): void =>
  expect(checkDescription(text, f)).toBeNull()
const no = (text: string, why: RegExp, f: MoveFacts = facts): void =>
  expect(checkDescription(text, f)).toMatch(why)

describe('checkDescription', () => {
  it('accepts the played move, the better move, the lines, the previous move and listed squares', () => {
    ok('Nf6 allows Qxf7#, checkmate. After Bc4, g6 (then Qf3) kept the queen on h5 away.')
    ok(
      '3...Nf6?? lets White mate in one with "Qxf7". Play (g6) and the knight can come to f6 later.'
    )
    ok('The evaluation goes from -0.2 to mate in 1.')
    ok('This is #1: a forced mate.')
  })
  it('accepts castling and check marks however they are written', () => {
    ok('0-0 gets the king safe.', quiet)
    ok('O-O keeps White at +1.2.', quiet)
  })
  it('rejects moves and squares that are not in the facts', () => {
    no('Better was Nc6.', /move Nc6/)
    no('Qd8 was needed.', /move Qd8/)
    no('The knight on d5 is strong.', /square d5/)
    no('bxf7 wins.', /move bxf7/)
    no('Black should have castled with O-O.', /move O-O/)
    no('e5 was stronger.', /square e5/)
  })
  it('rejects evaluations and mate distances that do not match', () => {
    no('The evaluation is +2.5.', /evaluation \+2\.5/)
    no('The evaluation is +0.2.', /evaluation \+0\.2/)
    no('This is +3 for White.', /evaluation \+3/, quiet)
    no('White mates in 3.', /mate in 3/)
    no('This is #3.', /mate in 3/)
  })
  it('allows check and mate claims only when the facts show them', () => {
    no('This gives check.', /check/, quiet)
    no('White threatens checkmate.', /mate/, quiet)
    ok('White was in check.', { ...quiet, inCheck: 'in check from the queen on h5' })
    no('Black was in check.', /other king/, { ...quiet, inCheck: 'in check from the queen on h5' })
    ok('A check.', { ...quiet, givesCheck: true })
  })
  it('rejects long text, addresses and markup', () => {
    no('a '.repeat(300), /longer/, quiet)
    no('See https://example.com for more.', /web address/, quiet)
    no('Visit chess.com.', /web address/, quiet)
    no('**Great** move.', /markup/, quiet)
    no('<b>Great</b> move.', /markup/, quiet)
    no('[a link](x)', /markup/, quiet)
    no('  ', /empty/, quiet)
  })
})
