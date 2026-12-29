// Opt-in: run against a COPY of a real games folder to prove old stored games and reviews still work.
//   CHESS_COACH_REAL_GAMES=<copy of userData\games> npx vitest run tests/unit/real-data.test.ts
import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { mainLine } from '../../src/shared/chess/game'
import { reclassify, reviewMatchesMainLine, summarizeReview } from '../../src/shared/chess/review'
import { moveFacts } from '../../src/shared/chess/explain'
import { DEFAULT_THRESHOLDS } from '../../src/shared/chess/winning'
import type { GameRecord } from '../../src/shared/types'

const dir = process.env['CHESS_COACH_REAL_GAMES']

describe.skipIf(!dir || !existsSync(dir))('real stored games', () => {
  it('every game still parses; every stored review reclassifies, summarises and explains', () => {
    const files = readdirSync(dir as string).filter((f) => f.endsWith('.json'))
    let games = 0
    let reviewed = 0
    let moves = 0
    for (const f of files) {
      const g = JSON.parse(readFileSync(join(dir as string, f), 'utf8')) as GameRecord
      if (!g.tree) continue
      games++
      expect(mainLine(g.tree).length).toBeGreaterThanOrEqual(0)
      if (!g.review) continue
      reviewed++
      const rc = reclassify(g.review.moves, DEFAULT_THRESHOLDS)
      const sum = summarizeReview(rc)
      expect(sum.accuracy.w === null || sum.accuracy.w >= 0).toBe(true)
      if (!reviewMatchesMainLine(g.review, g.tree)) continue
      for (const m of rc) {
        const parent = g.tree.nodes[m.nodeId].parent
        const fenBefore = parent ? g.tree.nodes[parent].fen : g.tree.startFen
        const f = moveFacts(m, fenBefore, rc[m.ply - 2])
        expect(f.move).toBe(m.san)
        moves++
      }
    }
    console.log(`real data: ${games} games, ${reviewed} reviewed, ${moves} moves turned into facts`)
    expect(games).toBeGreaterThan(0)
  }, 180_000) // well over a thousand moves
})
