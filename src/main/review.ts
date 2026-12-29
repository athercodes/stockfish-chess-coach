// Full-game review: evaluates every position of the main line with its own small pool of one-thread
// engine processes, each position from a clean state, so that the same game gives the same result.
import { Chess } from 'chess.js'
import { cpus } from 'os'
import type { EngineManager } from './engines/manager'
import type { UciProcess } from './engines/uci'
import { parseUciMove } from '../shared/chess/game'
import { sideToMove } from '../shared/chess/game'
import { toPov, type Score, type Thresholds } from '../shared/chess/winning'
import {
  buildReviewMoves,
  REVIEW_FORMAT_VERSION,
  terminalResult,
  type PositionResult,
  type ReviewInputMove
} from '../shared/chess/review'
import type { ReviewData, ReviewMode } from '../shared/types'
import type { ReviewProgress } from '../shared/engine-types'
import type { InfoLine } from '../shared/chess/uci-parse'

export interface ReviewRequest {
  gameId: string
  engineId: string
  mode: ReviewMode
  nodes: number
  depth: number
  movetimeMs: number
  startFen: string
  moves: ReviewInputMove[]
}

/** The part of the engine manager a review needs. */
export type ReviewEngines = Pick<EngineManager, 'get' | 'spawnFor' | 'releaseProcess'>

/** Engine processes used by one review: at most 4, at most half of the logical processors. */
export const reviewPoolSize = (logicalCpus: number): number =>
  Math.min(4, Math.max(1, Math.floor(logicalCpus / 2)))

/** Overrides the stored engine options so that a review does not depend on them (or on timing). */
const REVIEW_OPTIONS = { Threads: '1', Hash: '64', MultiPV: '2' }

interface Job {
  cancelled: boolean
  failed: Error | null
  procs: UciProcess[]
  done?: Promise<void>
}

export class ReviewService {
  private jobs = new Map<string, Job>()

  constructor(
    private readonly engines: ReviewEngines,
    private readonly getThresholds: () => Promise<Thresholds>,
    private readonly onProgress: (p: ReviewProgress) => void,
    private readonly onDone: (gameId: string, review: ReviewData) => void,
    private readonly poolSize: number = reviewPoolSize(cpus().length)
  ) {}

  isRunning(gameId: string): boolean {
    return this.jobs.has(gameId)
  }

  /** Validates the request, then runs the review in the background. Progress and result arrive as events. */
  async start(req: ReviewRequest): Promise<void> {
    if (this.jobs.has(req.gameId)) throw new Error('A review of this game is already running.')
    const rec = await this.engines.get(req.engineId)
    if (!rec.enabled) throw new Error('That engine is disabled.')
    const fens = replay(req.startFen, req.moves)
    const job: Job = { cancelled: false, failed: null, procs: [] }
    this.jobs.set(req.gameId, job)
    job.done = this.run(req, fens, rec.name, job)
      .catch(() => undefined)
      .finally(() => {
        this.jobs.delete(req.gameId)
      })
  }

  /** Stop a review and wait until its engine processes are gone. */
  async cancel(gameId: string): Promise<void> {
    const job = this.jobs.get(gameId)
    if (!job) return
    job.cancelled = true
    stopAll(job)
    await job.done
  }

  /** Stop everything (app is quitting). */
  async cancelAll(): Promise<void> {
    await Promise.all([...this.jobs.keys()].map((id) => this.cancel(id)))
  }

  private async run(
    req: ReviewRequest,
    fens: string[],
    engineName: string,
    job: Job
  ): Promise<void> {
    const total = fens.length
    const say = (done: number, state: ReviewProgress['state'], error?: string): void =>
      this.onProgress({ gameId: req.gameId, done, total, state, error })
    // indexed by position; positions finish in any order
    const results: (PositionResult | undefined)[] = new Array(total)
    let next = 0
    let finished = 0
    const halted = (): boolean => job.cancelled || job.failed !== null

    const worker = async (): Promise<void> => {
      let proc: UciProcess | null = null
      try {
        proc = await this.engines.spawnFor(req.engineId, REVIEW_OPTIONS)
        job.procs.push(proc)
        while (!halted() && next < total) {
          const i = next++
          const r = terminalResult(fens[i]) ?? (await this.evaluate(proc, req, fens[i], halted))
          if (!r) break
          results[i] = r
          finished++
          if (!halted()) say(finished, 'running')
        }
      } catch (e) {
        if (!halted()) {
          job.failed = e instanceof Error ? e : new Error(String(e))
          stopAll(job)
        }
      } finally {
        if (proc) await this.engines.releaseProcess(proc).catch(() => undefined)
      }
    }

    say(0, 'running')
    const searched = fens.filter((f) => !terminalResult(f)).length
    const size = Math.max(1, Math.min(this.poolSize, searched))
    await Promise.all(Array.from({ length: size }, worker)) // workers never reject

    // only the unbroken run of results from the start is kept
    const prefix: PositionResult[] = []
    for (let i = 0; i < total && results[i]; i++) prefix.push(results[i] as PositionResult)

    const finish = async (complete: boolean): Promise<void> => {
      const thresholds = await this.getThresholds()
      const moves = buildReviewMoves(req.startFen, req.moves, prefix, thresholds, (k) => fens[k])
      const review: ReviewData = {
        formatVersion: REVIEW_FORMAT_VERSION,
        engineId: req.engineId,
        engineName,
        nodes: req.mode === 'nodes' ? req.nodes : undefined,
        depth: req.mode === 'depth' ? req.depth : undefined,
        movetimeMs: req.mode === 'time' ? req.movetimeMs : undefined,
        createdAt: new Date().toISOString(),
        complete,
        positionEvals: prefix.map((r) => r.score),
        moves
      }
      this.onDone(req.gameId, review)
    }

    if (job.failed) {
      // keep what was evaluated before the failure, like a cancelled review
      if (prefix.length > 1) await finish(false).catch(() => undefined)
      say(prefix.length, 'error', job.failed.message)
    } else if (job.cancelled && next === 0) {
      say(0, 'cancelled') // cancelled while the engines were starting: nothing to keep
    } else {
      const complete = !job.cancelled && prefix.length === total
      await finish(complete)
      say(prefix.length, complete ? 'complete' : 'cancelled')
    }
  }

  /** Evaluate one position from a clean engine state; null when the review was stopped. */
  private async evaluate(
    proc: UciProcess,
    req: ReviewRequest,
    fen: string,
    halted: () => boolean
  ): Promise<PositionResult | null> {
    await proc.newGame()
    if (halted()) return null
    let last: InfoLine | null = null
    let last2: InfoLine | null = null
    const r = await proc.search({
      fen,
      nodes: req.mode === 'nodes' ? req.nodes : undefined,
      depth: req.mode === 'depth' ? req.depth : undefined,
      movetimeMs: req.mode === 'time' ? req.movetimeMs : undefined,
      multipv: 2,
      isCancelled: halted,
      onInfo: (info) => {
        if (!info.score || info.score.bound || info.pv.length === 0) return
        if (info.multipv === 1) last = info
        else if (info.multipv === 2) last2 = info
      }
    }).result
    if (r.stopped || halted()) return null
    const best = last as InfoLine | null
    if (!best?.score) throw new Error('The engine gave no evaluation for a position.')
    const stm = sideToMove(fen)
    const white = (s: Score): Score => {
      const w = toPov(s, stm)
      return { cp: w.cp, mate: w.mate }
    }
    // best move, score and line all come from the same info line (a node limit can stop mid-iteration,
    // so `bestmove` need not match it)
    const bestUci = best.pv[0]
    const second = last2 as InfoLine | null
    // only trust a second line searched to the same depth as the first
    const secondOk =
      !!second?.score && second.pv[0] !== bestUci && (second.depth ?? 0) >= (best.depth ?? 0) - 1
    return {
      score: white(best.score as Score),
      bestUci,
      pvUci: best.pv,
      second: secondOk && second ? { uci: second.pv[0], score: white(second.score as Score) } : null
    }
  }
}

function stopAll(job: Job): void {
  for (const p of job.procs) void p.stop().catch(() => undefined)
}

/** Replay UCI moves from a start position; returns the FEN before every move plus the final FEN. */
export function replay(startFen: string, moves: ReviewInputMove[]): string[] {
  const chess = new Chess(startFen)
  const fens = [chess.fen()]
  for (const m of moves) {
    const p = parseUciMove(m.uci)
    if (!p) throw new Error(`Bad move in the request: ${m.uci}`)
    try {
      chess.move(p)
    } catch {
      throw new Error(`Illegal move in the request: ${m.uci}`)
    }
    fens.push(chess.fen())
  }
  return fens
}
