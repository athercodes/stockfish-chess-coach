// Integration tests with the REAL Stockfish. The archive is downloaded once into tests/.engine-cache
// (git-ignored) by the installer itself and re-used on later runs.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { existsSync, mkdtempSync, readdirSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { EngineManager } from '../../src/main/engines/manager'
import { PoliteHttp } from '../../src/main/importers/http'
import { UciProcess } from '../../src/main/engines/uci'
import { verifyEngine } from '../../src/main/engines/verify'
import type {
  AnalysisUpdate,
  EngineRecord,
  InstallProgress,
  ReviewProgress
} from '../../src/shared/engine-types'
import { ReviewService } from '../../src/main/review'
import { mainLine, parseGames } from '../../src/shared/chess/game'
import { summarizeReview } from '../../src/shared/chess/review'
import { DEFAULT_THRESHOLDS } from '../../src/shared/chess/winning'
import type { ReviewData } from '../../src/shared/types'

const CACHE = resolve(__dirname, '../.engine-cache')
const TAG = 'sf_19'
const MATE1 = '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1'
const CHECKMATED = 'R5k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 1'
const STALEMATE = '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1'
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

let userData: string
let mgr: EngineManager
let rec: EngineRecord
const updates: AnalysisUpdate[] = []
const progress: InstallProgress[] = []

beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'cc-int-'))
  mgr = new EngineManager(
    userData,
    new PoliteHttp({ allowedHosts: ['api.github.com'] }),
    (u) => updates.push(u),
    CACHE
  )
  rec = await mgr.installStockfish(TAG, (p) => progress.push(p))
}, 3_600_000) // a first run may have to download ~80 MB on a slow connection

afterAll(async () => {
  await mgr.shutdown()
})

describe('install (real download or cache)', () => {
  it('installs official Stockfish, verifies it with a real search and registers it', async () => {
    expect(rec.kind).toBe('stockfish')
    expect(rec.managed).toBe(true)
    expect(rec.version).toBe(TAG)
    expect(rec.idName).toMatch(/Stockfish/i)
    expect(existsSync(rec.path)).toBe(true)
    expect(rec.path.startsWith(join(userData, 'engines'))).toBe(true)
    const phases = progress.map((p) => p.phase)
    expect(phases).toContain('query')
    expect(phases).toContain('handshake')
    expect(phases[phases.length - 1]).toBe('done')
    expect(
      existsSync(
        join(
          CACHE,
          readdirSync(CACHE).find((f) => f.startsWith('stockfish-') && !f.endsWith('.part')) ?? 'x'
        )
      )
    ).toBe(true)
    expect((await mgr.list()).map((e) => e.id)).toEqual([rec.id])
  })

  it('defaults Threads/Hash sensibly for Stockfish', () => {
    expect(Number(rec.options.Threads)).toBeGreaterThanOrEqual(1)
    expect(Number(rec.options.Hash)).toBeGreaterThanOrEqual(64)
  })

  it('verifyEngine passes for the installed engine and fails clearly for a non-engine file', async () => {
    const id = await verifyEngine(rec.path)
    expect(id.idName).toMatch(/Stockfish/i)
    await expect(verifyEngine(join(userData, 'engines.json'))).rejects.toThrow(
      /UCI|handshake|start/i
    )
  })
})

describe('UCI with real Stockfish', () => {
  it('finds the mating move in the mate-in-1 fixture', async () => {
    const p = new UciProcess({ command: rec.path })
    await p.start()
    const infos: { mate?: number; cp?: number }[] = []
    const r = await p.search({
      fen: MATE1,
      depth: 12,
      onInfo: (i) => i.score && infos.push(i.score)
    }).result
    expect(r.bestmove.move).toBe('a1a8')
    expect(infos[infos.length - 1].mate).toBe(1)
    await p.quit()
  })

  it('MultiPV 3 on the start position gives three distinct lines with cp scores', async () => {
    const p = new UciProcess({ command: rec.path })
    const id = await p.start()
    expect(id.options.find((o) => o.name === 'Threads')?.type).toBe('spin')
    expect(id.options.find((o) => o.name === 'MultiPV')?.type).toBe('spin')
    const best = new Map<number, string>()
    await p.search({
      fen: START,
      depth: 10,
      multipv: 3,
      onInfo: (i) => {
        if (i.pv[0] && i.depth === 10) best.set(i.multipv, i.pv[0])
      }
    }).result
    expect(best.size).toBe(3)
    expect(new Set(best.values()).size).toBe(3)
    await p.quit()
  })

  it('stop mid-search returns a bestmove, and switching positions quickly never mixes results', async () => {
    const p = new UciProcess({ command: rec.path })
    await p.start()
    const a = p.search({ fen: START, infinite: true })
    await sleep(300)
    const t0 = Date.now()
    await p.stop()
    expect(Date.now() - t0).toBeLessThan(2500)
    const ra = await a.result
    expect(ra.stopped).toBe(true)
    expect(ra.bestmove.move).toBeTruthy()

    // ten quick position changes: the last one wins and its infos are for its own position
    const seen = new Map<number, Set<string>>()
    const runs = Array.from({ length: 10 }, (_, i) =>
      p.search({
        fen: i % 2 === 0 ? START : MATE1,
        depth: 8,
        onInfo: (info, sid) => {
          if (info.pv[0]) seen.set(sid, (seen.get(sid) ?? new Set()).add(info.pv[0]))
        }
      })
    )
    const results = await Promise.all(runs.map((r) => r.result))
    expect(results[9].stopped).toBe(false)
    expect(results[9].bestmove.move).toBe('a1a8')
    expect([...(seen.get(runs[9].searchId) ?? [])]).toEqual(['a1a8'])
    await p.quit()
  })

  it('applies Threads and Hash options', async () => {
    const p = new UciProcess({ command: rec.path })
    await p.start()
    await p.setOption('Threads', '2')
    await p.setOption('Hash', '32')
    const r = await p.search({ fen: START, depth: 6 }).result
    expect(r.bestmove.move).toBeTruthy()
    expect(p.lastTraffic.some((l) => l === '> setoption name Threads value 2')).toBe(true)
    await p.quit()
  })
})

describe('EngineManager with real Stockfish', () => {
  it('getOptions lists real options and setOption validates ranges', async () => {
    const info = await mgr.getOptions(rec.id)
    expect(info.options.some((o) => o.name === 'Hash')).toBe(true)
    expect(info.values.Threads).toBe(rec.options.Threads)
    await expect(mgr.setOption(rec.id, 'Threads', '999999')).rejects.toThrow(/at most/)
    await expect(mgr.setOption(rec.id, 'Nope', '1')).rejects.toThrow(/no option/)
    const updated = await mgr.setOption(rec.id, 'MultiPV', '2')
    expect(updated.options.MultiPV).toBe('2')
  })

  it('analyses a position: SAN lines, White-POV score, mate in 1', async () => {
    updates.length = 0
    await mgr.startAnalysis({ panelId: 'p1', engineId: rec.id, fen: MATE1, multipv: 1, depth: 12 })
    const t0 = Date.now()
    while (!updates.some((u) => u.done) && Date.now() - t0 < 20_000) await sleep(50)
    const last = updates[updates.length - 1]
    expect(last.done).toBe(true)
    expect(last.error).toBeUndefined()
    expect(last.lines[0].pvSan[0]).toBe('Ra8#')
    expect(last.lines[0].score).toMatchObject({ mate: 1 })
  })

  it('scores are from White POV even when Black is to move', async () => {
    updates.length = 0
    // Black to move, White has a big material edge (Black has only king + pawn): White POV score must be > 0
    await mgr.startAnalysis({
      panelId: 'p2',
      engineId: rec.id,
      fen: '4k3/8/8/8/8/8/p7/Q3K3 b - - 0 1',
      multipv: 1,
      depth: 10
    })
    const t0 = Date.now()
    while (!updates.some((u) => u.done) && Date.now() - t0 < 20_000) await sleep(50)
    const last = updates[updates.length - 1]
    expect(last.lines[0].score.cp ?? 0).toBeGreaterThan(300)
  })

  it('decides checkmate and stalemate with chess.js without starting the engine', async () => {
    updates.length = 0
    await mgr.startAnalysis({ panelId: 'p3', engineId: rec.id, fen: CHECKMATED, multipv: 1 })
    expect(updates[0]).toMatchObject({ terminal: 'checkmate', done: true })
    await mgr.startAnalysis({ panelId: 'p3', engineId: rec.id, fen: STALEMATE, multipv: 1 })
    expect(updates[1]).toMatchObject({ terminal: 'stalemate', done: true })
  })

  it('infinite analysis streams updates and stops on request', async () => {
    updates.length = 0
    await mgr.startAnalysis({ panelId: 'p4', engineId: rec.id, fen: START, multipv: 2 })
    const t0 = Date.now()
    while (updates.filter((u) => u.lines.length === 2).length < 3 && Date.now() - t0 < 20_000)
      await sleep(50)
    expect(updates.filter((u) => u.lines.length === 2).length).toBeGreaterThanOrEqual(3)
    expect(updates.every((u) => !u.done)).toBe(true)
    await mgr.stopAnalysis('p4')
    const n = updates.length
    await sleep(600)
    expect(updates.length).toBe(n) // nothing arrives after stop
  })

  it('two panels can run engines at the same time', async () => {
    updates.length = 0
    await Promise.all([
      mgr.startAnalysis({ panelId: 'pa', engineId: rec.id, fen: START, multipv: 1 }),
      mgr.startAnalysis({ panelId: 'pb', engineId: rec.id, fen: MATE1, multipv: 1 })
    ])
    const t0 = Date.now()
    const have = (id: string): boolean =>
      updates.some((u) => u.panelId === id && u.lines.length > 0)
    while (!(have('pa') && have('pb')) && Date.now() - t0 < 20_000) await sleep(50)
    expect(have('pa') && have('pb')).toBe(true)
    expect(mgr.liveProcessIds().length).toBeGreaterThanOrEqual(2)
  })

  it('shutdown leaves NO engine processes running', async () => {
    const pids = mgr.liveProcessIds()
    expect(pids.length).toBeGreaterThan(0)
    await mgr.shutdown()
    await sleep(300)
    for (const pid of pids) expect(alive(pid)).toBe(false)
    expect(mgr.liveProcessIds()).toEqual([])
  })

  it('remove deletes only the engine folder, and engines added by path are never deleted', async () => {
    // add the same executable by path: refused as a duplicate
    await expect(mgr.addByPath(rec.path)).rejects.toThrow(/already/)
    const folder = join(userData, 'engines', rec.id)
    expect(existsSync(folder)).toBe(true)
    await mgr.remove(rec.id)
    expect(existsSync(folder)).toBe(false)
    expect(existsSync(join(userData, 'engines'))).toBe(true)
    expect(await mgr.list()).toEqual([])
    // the downloaded archive stays in the cache
    expect(readdirSync(CACHE).some((f) => f.startsWith('stockfish-'))).toBe(true)
  })
})

// ---------------------------------------------------------------------------------------------
// Repeatable reviews (0.3.0): invented games, a small node budget, different pool sizes
// ---------------------------------------------------------------------------------------------
const INVENTED = [
  '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0',
  '1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 5. e3 O-O 6. Nf3 h6 7. Bh4 b6 8. cxd5 Nxd5 1/2-1/2',
  '1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 g6 6. Be3 Bg7 7. f3 O-O 8. Qd2 Nc6 9. g4 e5 *'
]

async function review(
  pgn: string,
  poolSize: number,
  nodes: number,
  onProgress?: (p: ReviewProgress, service: ReviewService, pids: number[]) => void
): Promise<{ review?: ReviewData; pids: number[] }> {
  const game = parseGames(pgn)[0]
  const ids = mainLine(game.tree)
  const pids: number[] = []
  let out: ReviewData | undefined
  let end: () => void = () => undefined
  const ended = new Promise<void>((r) => (end = r))
  const service: ReviewService = new ReviewService(
    {
      get: (id) => mgr.get(id),
      spawnFor: async (id, o) => {
        const p = await mgr.spawnFor(id, o)
        pids.push(p.pid as number)
        return p
      },
      releaseProcess: (p) => mgr.releaseProcess(p)
    },
    async () => DEFAULT_THRESHOLDS,
    (p) => {
      onProgress?.(p, service, pids)
      if (p.state !== 'running') end()
    },
    (_id, r) => (out = r),
    poolSize
  )
  await service.start({
    gameId: 'game-1',
    engineId: rec.id,
    mode: 'nodes',
    nodes,
    depth: 16,
    movetimeMs: 500,
    startFen: game.tree.startFen,
    moves: ids.map((id) => ({ nodeId: id, uci: game.tree.nodes[id].uci }))
  })
  await ended
  await service.cancel('game-1')
  return { review: out, pids }
}

describe('game review with the real engine', () => {
  // the tests above remove engines: register one again (from the cache)
  beforeAll(async () => {
    rec = await mgr.installStockfish(TAG, () => undefined)
  }, 600_000)

  it('gives identical results twice, whatever the number of processes', async () => {
    for (const pgn of INVENTED) {
      const a = await review(pgn, 1, 30_000)
      const b = await review(pgn, 3, 30_000)
      expect(a.review?.complete).toBe(true)
      expect(b.pids.length).toBeGreaterThan(1)
      const strip = (r?: ReviewData): unknown => ({ ...r, createdAt: '' })
      expect(strip(b.review)).toEqual(strip(a.review))
      const x = summarizeReview(a.review?.moves ?? [])
      const y = summarizeReview(b.review?.moves ?? [])
      expect(y).toEqual(x)
      for (const m of a.review?.moves ?? []) {
        expect(m.secondUci === null || m.secondUci !== m.bestUci).toBe(true)
        expect(m.bestPvUci?.[0]).toBe(m.bestUci)
      }
      for (const pid of [...a.pids, ...b.pids]) expect(alive(pid)).toBe(false)
    }
  }, 120_000)

  it('cancel stops every process and keeps the start of the game', async () => {
    let cancelled = false
    const r = await review(INVENTED[2], 4, 400_000, (p, service) => {
      if (p.state === 'running' && p.done >= 3 && !cancelled) {
        cancelled = true
        void service.cancel('game-1')
      }
    })
    expect(r.review?.complete).toBe(false)
    expect(r.pids).toHaveLength(4)
    for (const pid of r.pids) expect(alive(pid)).toBe(false)
  }, 120_000)
})
