// Opt-in: prints (Elo header, accuracy) pairs from a COPY of the real games folder to calibrate the rating estimate.
//   CHESS_COACH_REAL_GAMES=<copy of userData\games> npx vitest run tests/unit/accuracy-calibration.test.ts --reporter=verbose
import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { reclassify, summarizeReview } from '../../src/shared/chess/review'
import { DEFAULT_THRESHOLDS } from '../../src/shared/chess/winning'
import { factsText, moveFacts } from '../../src/shared/chess/explain'
import type { GameRecord } from '../../src/shared/types'

const dir = process.env['CHESS_COACH_REAL_GAMES']

describe.skipIf(!dir || !existsSync(dir))('accuracy vs Elo in the real games', () => {
  it('prints pairs', () => {
    const rows: string[] = []
    for (const f of readdirSync(dir as string).filter((x) => x.endsWith('.json'))) {
      const g = JSON.parse(readFileSync(join(dir as string, f), 'utf8')) as GameRecord
      if (!g.review?.complete) continue
      const s = summarizeReview(reclassify(g.review.moves, DEFAULT_THRESHOLDS))
      const we = g.headers['WhiteElo']
      const be = g.headers['BlackElo']
      rows.push(
        `${g.headers['White']}(${we ?? '?'}) acc ${s.accuracy.w} | ${g.headers['Black']}(${be ?? '?'}) acc ${s.accuracy.b} | plies ${g.review.moves.length} | v2=${g.review.moves.some((m) => m.secondUci !== undefined)}`
      )
    }
    console.log('CALIB\n' + rows.join('\n'))
    expect(rows.length).toBeGreaterThanOrEqual(0)
  })
})

describe.skipIf(!dir || !existsSync(dir))('class distribution in the real games', () => {
  it('prints counts with the old and the new blunder limit', () => {
    const tot = (t: {
      inaccuracy: number
      mistake: number
      blunder: number
    }): Record<string, number> => {
      const c: Record<string, number> = {}
      for (const f of readdirSync(dir as string).filter((x) => x.endsWith('.json'))) {
        const g = JSON.parse(readFileSync(join(dir as string, f), 'utf8')) as GameRecord
        if (!g.review?.complete) continue
        for (const m of reclassify(g.review.moves, t)) c[m.cls] = (c[m.cls] ?? 0) + 1
      }
      return c
    }
    console.log(
      'DIST old limits',
      JSON.stringify(tot({ inaccuracy: 0.1, mistake: 0.2, blunder: 0.3 }))
    )
    console.log('DIST new limits', JSON.stringify(tot(DEFAULT_THRESHOLDS)))
    expect(true).toBe(true)
  })
})

describe.skipIf(!dir || !existsSync(dir))('moves whose class changed', () => {
  it('prints some', () => {
    const out: string[] = []
    for (const f of readdirSync(dir as string).filter((x) => x.endsWith('.json'))) {
      const g = JSON.parse(readFileSync(join(dir as string, f), 'utf8')) as GameRecord
      if (!g.review?.complete) continue
      const a = reclassify(g.review.moves, { inaccuracy: 0.1, mistake: 0.2, blunder: 0.3 })
      const b = reclassify(g.review.moves, DEFAULT_THRESHOLDS)
      a.forEach((m, i) => {
        if (m.cls !== b[i].cls && out.length < 14)
          out.push(
            `${Math.ceil(m.ply / 2)}${m.color === 'w' ? '.' : '...'} ${m.san}: ${m.cls} -> ${b[i].cls} (eval ${m.evalBefore.cp ?? '#' + m.evalBefore.mate} -> ${m.evalAfter.cp ?? '#' + m.evalAfter.mate}, mover ${m.color})`
          )
      })
    }
    console.log('CHANGED\n' + out.join('\n'))
    expect(true).toBe(true)
  })
})

describe.skipIf(!dir || !existsSync(dir))('explanations on real moves', () => {
  it('prints a sample', () => {
    const out: string[] = []
    const seen: Record<string, number> = {}
    for (const f of readdirSync(dir as string).filter((x) => x.endsWith('.json'))) {
      const g = JSON.parse(readFileSync(join(dir as string, f), 'utf8')) as GameRecord
      if (!g.review?.complete || !g.review.moves.some((m) => m.afterPv)) continue
      const rc = reclassify(g.review.moves, DEFAULT_THRESHOLDS)
      for (const m of rc) {
        seen[m.cls] = (seen[m.cls] ?? 0) + 1
        if (seen[m.cls] > 3) continue
        const parent = g.tree.nodes[m.nodeId].parent
        const fen = parent ? g.tree.nodes[parent].fen : g.tree.startFen
        out.push(`[${m.cls}] ${factsText(moveFacts(m, fen, rc[m.ply - 2]))}`)
      }
    }
    console.log('FACTS\n' + out.join('\n'))
    expect(true).toBe(true)
  })
})

describe.skipIf(!dir || !existsSync(dir))('the c6 game', () => {
  it('prints the facts for 15...c6 and the summary with Elo anchoring', () => {
    const lines: string[] = []
    for (const f of readdirSync(dir as string).filter((x) => x.endsWith('.json'))) {
      const g = JSON.parse(readFileSync(join(dir as string, f), 'utf8')) as GameRecord
      if (!g.review?.complete || !g.review.moves.some((m) => m.afterPv)) continue
      const rc = reclassify(g.review.moves, DEFAULT_THRESHOLDS)
      const s = summarizeReview(rc, {
        w: Number(g.headers['WhiteElo']) || null,
        b: Number(g.headers['BlackElo']) || null
      })
      lines.push(
        `GAME ${g.headers['White']}(${g.headers['WhiteElo']}) ${s.accuracy.w} -> ${s.rating.w} | ${g.headers['Black']}(${g.headers['BlackElo']}) ${s.accuracy.b} -> ${s.rating.b}`
      )
      for (const m of rc) {
        if (m.san === 'c6' && m.ply === 30) {
          const parent = g.tree.nodes[m.nodeId].parent
          const fen = parent ? g.tree.nodes[parent].fen : g.tree.startFen
          lines.push('   C6: ' + factsText(moveFacts(m, fen, rc[m.ply - 2])))
        }
      }
    }
    console.log('RATINGS\n' + lines.join('\n'))
    expect(true).toBe(true)
  })
})
