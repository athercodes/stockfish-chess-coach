// Warm engine processes for the coach's tool calls. One search at a time per engine, idle expiry.
import { UciProcess } from '../engines/uci'
import { MAX_DEPTH } from '../../shared/coach-tools'
import { gameStatus, sideToMove, uciLineToSan, uciToSan } from '../../shared/chess/game'
import { terminalResult } from '../../shared/chess/review'
import { toPov, formatScore, type Score } from '../../shared/chess/winning'

export interface EngineLine {
  rank: number
  /** White's point of view */
  score: Score
  scoreText: string
  depth: number
  pv: string[]
}

export interface PoolAnalysis {
  engine: string
  fen: string
  sideToMove: 'w' | 'b'
  depth: number
  lines: EngineLine[]
  bestMove: { san: string; uci: string } | null
  terminal?: 'checkmate' | 'stalemate' | 'draw'
  /** best-line score, White POV (terminal positions included) */
  score: Score
  timedOut?: boolean
}

export interface PoolEngine {
  id: string
  name: string
  /** start a ready process for this engine */
  spawn: () => Promise<UciProcess>
  release: (p: UciProcess) => Promise<void>
}

interface Entry {
  proc: UciProcess | null
  starting: Promise<UciProcess> | null
  chain: Promise<unknown>
  idle: ReturnType<typeof setTimeout> | null
}

export class CoachEnginePool {
  private entries = new Map<string, Entry>()

  constructor(
    private readonly idleMs = 90_000,
    private readonly hardTimeoutMs = 40_000
  ) {}

  private entry(id: string): Entry {
    let e = this.entries.get(id)
    if (!e) {
      e = { proc: null, starting: null, chain: Promise.resolve(), idle: null }
      this.entries.set(id, e)
    }
    return e
  }

  /** Analyse `fen`. Calls for the same engine are queued so only one search runs at a time. */
  analyze(
    eng: PoolEngine,
    fen: string,
    opts: { depth?: number; multipv?: number }
  ): Promise<PoolAnalysis> {
    const e = this.entry(eng.id)
    const run = e.chain.then(
      () => this.doAnalyze(eng, e, fen, opts),
      () => this.doAnalyze(eng, e, fen, opts)
    )
    e.chain = run.catch(() => undefined)
    return run
  }

  private async doAnalyze(
    eng: PoolEngine,
    e: Entry,
    fen: string,
    opts: { depth?: number; multipv?: number }
  ): Promise<PoolAnalysis> {
    const stm = sideToMove(fen)
    const st = gameStatus(fen)
    if (st.over) {
      const t = terminalResult(fen)
      return {
        engine: eng.name,
        fen,
        sideToMove: stm,
        depth: 0,
        lines: [],
        bestMove: null,
        terminal: st.checkmate ? 'checkmate' : st.stalemate ? 'stalemate' : 'draw',
        score: t?.score ?? { cp: 0 }
      }
    }
    if (e.idle) {
      clearTimeout(e.idle)
      e.idle = null
    }
    const depth = Math.max(1, Math.min(MAX_DEPTH, Math.floor(opts.depth ?? 16)))
    const multipv = Math.max(1, Math.min(5, Math.floor(opts.multipv ?? 3)))
    const proc = await this.procFor(eng, e)
    const best = new Map<number, { score: Score; depth: number; pv: string[] }>()
    let timedOut = false
    const { result } = proc.search({
      fen,
      depth,
      multipv,
      onInfo: (info) => {
        if (!info.score || info.score.bound || info.pv.length === 0) return
        const w = toPov(info.score as Score, stm)
        best.set(info.multipv, {
          score: { cp: w.cp, mate: w.mate },
          depth: info.depth ?? 0,
          pv: info.pv
        })
      }
    })
    const timer = setTimeout(() => {
      timedOut = true
      void proc.stop()
    }, this.hardTimeoutMs)
    let bm: string | null
    try {
      const r = await result
      bm = r.bestmove.move
    } finally {
      clearTimeout(timer)
      e.idle = setTimeout(() => void this.expire(eng, e), this.idleMs)
    }
    const lines: EngineLine[] = [...best.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([rank, v]) => ({
        rank,
        score: v.score,
        scoreText: formatScore(v.score),
        depth: v.depth,
        pv: uciLineToSan(fen, v.pv).slice(0, 12)
      }))
    const top = best.get(1)
    return {
      engine: eng.name,
      fen,
      sideToMove: stm,
      depth: Math.max(0, ...[...best.values()].map((v) => v.depth)),
      lines,
      bestMove: bm ? { san: uciToSan(fen, bm) ?? bm, uci: bm } : null,
      score: top?.score ?? { cp: 0 },
      timedOut: timedOut || undefined
    }
  }

  private async procFor(eng: PoolEngine, e: Entry): Promise<UciProcess> {
    if (e.proc && e.proc.isAlive) return e.proc
    if (!e.starting) {
      e.starting = eng.spawn().then(
        (p) => {
          e.proc = p
          e.starting = null
          return p
        },
        (err) => {
          e.starting = null
          throw err
        }
      )
    }
    return e.starting
  }

  private async expire(eng: PoolEngine, e: Entry): Promise<void> {
    const p = e.proc
    e.proc = null
    e.idle = null
    if (p) await eng.release(p).catch(() => undefined)
  }

  /** Quit every warm process (app quit). */
  async shutdown(releaseFor: (id: string) => PoolEngine | undefined): Promise<void> {
    const jobs: Promise<void>[] = []
    for (const [id, e] of this.entries) {
      if (e.idle) clearTimeout(e.idle)
      const p = e.proc
      e.proc = null
      if (p) {
        const eng = releaseFor(id)
        jobs.push(eng ? eng.release(p) : p.quit(500))
      }
    }
    this.entries.clear()
    await Promise.all(jobs.map((j) => j.catch(() => undefined)))
  }

  liveProcessIds(): number[] {
    return [...this.entries.values()]
      .map((e) => e.proc?.pid)
      .filter((x): x is number => typeof x === 'number')
  }
}
