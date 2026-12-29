import { promises as fs, realpathSync } from 'fs'
import { cpus, totalmem } from 'os'
import { basename, dirname, join, resolve, sep } from 'path'
import { randomBytes } from 'crypto'
import { readJson, writeJsonAtomic } from '../storage/json-store'
import { UciProcess, EngineError, type EngineIdentity } from './uci'
import { verifyEngine } from './verify'
import { installStockfish, fetchReleases } from './stockfish-installer'
import type { PoliteHttp } from '../importers/http'
import type {
  AnalysisLine,
  AnalysisUpdate,
  EngineOptionsInfo,
  EngineRecord,
  InstallProgress,
  StockfishRelease
} from '../../shared/engine-types'
import { gameStatus, sideToMove, uciLineToSan } from '../../shared/chess/game'
import { toPov, type Score } from '../../shared/chess/winning'
import type { InfoLine, UciOption } from '../../shared/chess/uci-parse'

export interface AnalysisRequest {
  panelId: string
  engineId: string
  fen: string
  multipv: number
  depth?: number
}

interface Panel {
  engineId: string
  /** the last request and whether analysis is wanted (not stopped by the user) */
  lastReq?: AnalysisRequest
  wanted: boolean
  proc: UciProcess
  generation: number
  lines: Map<number, AnalysisLine>
  lastEmit: number
  pending: ReturnType<typeof setTimeout> | null
  stats: { depth: number; nps: number; nodes: number; timeMs: number }
}

export class EngineManager {
  private records: EngineRecord[] | null = null
  private panels = new Map<string, Panel>()
  private extra = new Set<UciProcess>()
  private writeChain: Promise<unknown> = Promise.resolve()
  private starting = new Map<string, Promise<Panel>>()

  constructor(
    private readonly userData: string,
    private readonly githubHttp: PoliteHttp,
    private readonly emit: (u: AnalysisUpdate) => void,
    private readonly cacheDir: string = join(userData, 'downloads')
  ) {}

  get enginesRoot(): string {
    return join(this.userData, 'engines')
  }
  private get file(): string {
    return join(this.userData, 'engines.json')
  }

  // ---------- registry ----------
  private async load(): Promise<EngineRecord[]> {
    if (!this.records) this.records = await readJson<EngineRecord[]>(this.file, [])
    return this.records
  }

  private persist(): Promise<void> {
    const run = this.writeChain.then(async () => {
      if (this.records) await writeJsonAtomic(this.file, this.records)
    })
    this.writeChain = run.catch(() => undefined)
    return run
  }

  async list(): Promise<EngineRecord[]> {
    return [...(await this.load())]
  }

  async get(id: string): Promise<EngineRecord> {
    const r = (await this.load()).find((x) => x.id === id)
    if (!r) throw new Error('That engine is not in your list.')
    return r
  }

  /** The engine to use when none is chosen: the configured default, else the first enabled one. */
  async pickDefault(preferred?: string): Promise<EngineRecord | null> {
    const all = await this.load()
    return all.find((e) => e.id === preferred && e.enabled) ?? all.find((e) => e.enabled) ?? null
  }

  private defaultOptions(kind: EngineRecord['kind']): Record<string, string> {
    if (kind !== 'stockfish') return {}
    const logical = cpus().length
    const threads = Math.max(1, Math.floor(logical / 2))
    const hash = totalmem() >= 12 * 1024 ** 3 ? 512 : totalmem() >= 6 * 1024 ** 3 ? 256 : 64
    return { Threads: String(threads), Hash: String(hash) }
  }

  async releases(): Promise<StockfishRelease[]> {
    const rels = await fetchReleases(this.githubHttp, join(this.cacheDir, 'releases.json'))
    return rels.map((r) => ({ tag: r.tag, name: r.name, date: r.date, prerelease: r.prerelease }))
  }

  async installStockfish(
    tag: string | undefined,
    onProgress: (p: InstallProgress) => void
  ): Promise<EngineRecord> {
    const res = await installStockfish({
      http: this.githubHttp,
      enginesRoot: this.enginesRoot,
      cacheDir: this.cacheDir,
      engineId: (t) =>
        `stockfish-${t.replace(/[^A-Za-z0-9._-]/g, '_')}-${randomBytes(3).toString('hex')}`,
      tag,
      cpuModel: cpus()[0]?.model ?? '',
      onProgress
    })
    const rec: EngineRecord = {
      id: res.engineId,
      name: res.identity.idName || `Stockfish ${res.tag}`,
      path: res.exePath,
      kind: 'stockfish',
      version: res.tag,
      idName: res.identity.idName,
      enabled: true,
      managed: true,
      options: this.defaultOptions('stockfish'),
      installedAt: new Date().toISOString()
    }
    ;(await this.load()).push(rec)
    await this.persist()
    return rec
  }

  /** Add any UCI engine by file path. Verified with the handshake plus a short test search. */
  async addByPath(path: string, name?: string): Promise<EngineRecord> {
    const abs = resolve(path.trim().replace(/^"(.*)"$/, '$1'))
    const all = await this.load()
    const norm = (p: string): string =>
      process.platform === 'linux' ? resolve(p) : resolve(p).toLowerCase()
    if (all.some((e) => norm(e.path) === norm(abs))) {
      throw new Error('That engine is already in your list.')
    }
    const identity = await verifyEngine(abs)
    const kind: EngineRecord['kind'] = /stockfish/i.test(identity.idName) ? 'stockfish' : 'uci'
    const rec: EngineRecord = {
      id: `eng-${randomBytes(4).toString('hex')}`,
      name: (name?.trim() || identity.idName || basename(abs)).slice(0, 80),
      path: abs,
      kind,
      idName: identity.idName,
      enabled: true,
      managed: false,
      options: this.defaultOptions(kind),
      installedAt: new Date().toISOString()
    }
    all.push(rec)
    await this.persist()
    return rec
  }

  async setEnabled(id: string, enabled: boolean): Promise<EngineRecord> {
    const r = await this.get(id)
    r.enabled = enabled
    if (!enabled) await this.releaseEngine(id)
    await this.persist()
    return r
  }

  async rename(id: string, name: string): Promise<EngineRecord> {
    const r = await this.get(id)
    const n = name.trim()
    if (!n) throw new Error('The name cannot be empty.')
    r.name = n.slice(0, 80)
    await this.persist()
    return r
  }

  /**
   * Remove an engine from the list. Engines installed by the app also lose their own folder in
   * userData/engines/<id>/ (never anything else); engines added by path are only un-registered.
   */
  async remove(id: string): Promise<void> {
    const all = await this.load()
    const r = all.find((x) => x.id === id)
    if (!r) return
    await this.releaseEngine(id)
    if (r.managed) {
      const folder = join(this.enginesRoot, r.id)
      const root = resolve(this.enginesRoot)
      let real: string
      try {
        real = realpathSync(folder)
      } catch {
        real = resolve(folder)
      }
      const rootReal = (() => {
        try {
          return realpathSync(root)
        } catch {
          return root
        }
      })()
      if (
        dirname(real) !== rootReal ||
        basename(real) !== r.id ||
        real === rootReal ||
        !real.startsWith(rootReal + sep)
      ) {
        throw new Error('Refusing to delete a folder outside the engines folder.')
      }
      await fs.rm(real, { recursive: true, force: true })
    }
    this.records = all.filter((x) => x.id !== id)
    await this.persist()
  }

  // ---------- options ----------
  async getOptions(id: string): Promise<EngineOptionsInfo> {
    const r = await this.get(id)
    const ident = await this.probe(r)
    const values: Record<string, string> = {}
    for (const o of ident.options) values[o.name] = o.default ?? ''
    Object.assign(values, r.options)
    return { idName: ident.idName, options: ident.options, values }
  }

  private async probe(r: EngineRecord): Promise<EngineIdentity> {
    const p = new UciProcess({ command: r.path, cwd: dirname(r.path), handshakeTimeoutMs: 15_000 })
    try {
      return await p.start()
    } finally {
      await p.quit(300).catch(() => undefined)
    }
  }

  /** Validate a value against the engine's own `option` line before it is stored or sent. */
  static validateOption(opt: UciOption, value: string): string {
    if (/[\r\n]/.test(value)) throw new Error('Values cannot contain line breaks.')
    switch (opt.type) {
      case 'check':
        if (value !== 'true' && value !== 'false')
          throw new Error(`${opt.name} must be true or false.`)
        return value
      case 'spin': {
        const n = value.trim() === '' ? NaN : Number(value)
        if (!Number.isInteger(n)) throw new Error(`${opt.name} must be a whole number.`)
        if (opt.min !== undefined && n < opt.min)
          throw new Error(`${opt.name} must be at least ${opt.min}.`)
        if (opt.max !== undefined && n > opt.max)
          throw new Error(`${opt.name} must be at most ${opt.max}.`)
        return String(n)
      }
      case 'combo':
        if (!opt.vars.includes(value))
          throw new Error(`${opt.name} must be one of: ${opt.vars.join(', ')}.`)
        return value
      case 'button':
        return ''
      default:
        return value
    }
  }

  async setOption(id: string, name: string, value: string): Promise<EngineRecord> {
    const r = await this.get(id)
    const ident = await this.probe(r)
    const opt = ident.options.find((o) => o.name === name)
    if (!opt) throw new Error(`This engine has no option called "${name}".`)
    if (opt.type === 'button') throw new Error('Buttons are not stored.')
    r.options[name] = EngineManager.validateOption(opt, value)
    await this.persist()
    // running panels pick the new value up on their next search
    for (const panel of [...this.panels.values()]) {
      if (panel.engineId !== id) continue
      await panel.proc.setOption(name, r.options[name]).catch(() => undefined)
      // setoption stops the running search: start it again so the panel does not freeze
      if (panel.wanted && panel.lastReq) void this.startAnalysis(panel.lastReq)
    }
    return r
  }

  // ---------- processes ----------
  /** Start a process for an engine with its stored options applied. Caller must `quit()` it. */
  async spawnFor(engineId: string, overrides: Record<string, string> = {}): Promise<UciProcess> {
    const r = await this.get(engineId)
    const p = new UciProcess({ command: r.path, cwd: dirname(r.path) })
    this.extra.add(p)
    try {
      await p.start()
      for (const [k, v] of Object.entries({ ...r.options, ...overrides })) {
        const known = p.info?.options.find((o) => o.name === k)
        if (!known || known.type === 'button') continue
        await p.setOption(k, v)
      }
      return p
    } catch (e) {
      this.extra.delete(p)
      await p.quit(300).catch(() => undefined)
      throw e
    }
  }

  async releaseProcess(p: UciProcess): Promise<void> {
    this.extra.delete(p)
    await p.quit(500).catch(() => undefined)
  }

  // ---------- live analysis ----------
  private async panelFor(panelId: string, engineId: string): Promise<Panel> {
    const existing = this.panels.get(panelId)
    if (existing && existing.engineId === engineId && existing.proc.isAlive) return existing
    const inflight = this.starting.get(panelId)
    if (inflight) {
      const p = await inflight
      if (p.engineId === engineId) return p
    }
    const create = (async (): Promise<Panel> => {
      if (existing) {
        this.panels.delete(panelId)
        await existing.proc.quit(300).catch(() => undefined)
      }
      const proc = await this.spawnFor(engineId)
      this.extra.delete(proc)
      const panel: Panel = {
        engineId,
        wanted: true,
        proc,
        generation: 0,
        lines: new Map(),
        lastEmit: 0,
        pending: null,
        stats: { depth: 0, nps: 0, nodes: 0, timeMs: 0 }
      }
      this.panels.set(panelId, panel)
      return panel
    })()
    this.starting.set(panelId, create)
    try {
      return await create
    } finally {
      this.starting.delete(panelId)
    }
  }

  async startAnalysis(req: AnalysisRequest): Promise<void> {
    const rec = await this.get(req.engineId)
    if (!rec.enabled) throw new Error('That engine is disabled.')
    const base = { panelId: req.panelId, fen: req.fen, engineId: req.engineId }
    const old = this.panels.get(req.panelId)
    if (old) old.generation++
    // positions with no legal moves are decided with chess.js, never sent to the engine
    const st = gameStatus(req.fen)
    if (st.over) {
      if (old) await old.proc.stop().catch(() => undefined)
      this.emit({
        ...base,
        searchId: 0,
        lines: [],
        depth: 0,
        nps: 0,
        nodes: 0,
        timeMs: 0,
        done: true,
        terminal: st.checkmate ? 'checkmate' : st.stalemate ? 'stalemate' : 'draw'
      })
      return
    }
    let panel: Panel
    try {
      panel = await this.panelFor(req.panelId, req.engineId)
    } catch (e) {
      this.emit({
        ...base,
        searchId: 0,
        lines: [],
        depth: 0,
        nps: 0,
        nodes: 0,
        timeMs: 0,
        done: true,
        error: msg(e)
      })
      return
    }
    const gen = ++panel.generation
    panel.lastReq = req
    panel.wanted = true
    panel.lines = new Map()
    panel.stats = { depth: 0, nps: 0, nodes: 0, timeMs: 0 }
    const stm = sideToMove(req.fen)

    const emitNow = (searchId: number, done: boolean): void => {
      if (panel.pending) {
        clearTimeout(panel.pending)
        panel.pending = null
      }
      panel.lastEmit = Date.now()
      const lines = [...panel.lines.values()].sort((a, b) => a.multipv - b.multipv)
      this.emit({ ...base, searchId, lines, ...panel.stats, done })
    }

    const { searchId, result } = panel.proc.search({
      fen: req.fen,
      multipv: req.multipv,
      depth: req.depth,
      infinite: req.depth === undefined,
      isCancelled: () => panel.generation !== gen,
      onInfo: (info: InfoLine, sid) => {
        if (panel.generation !== gen) return
        if (!info.score || info.pv.length === 0 || info.score.bound) return
        const white = toPov(info.score as Score, stm)
        panel.lines.set(info.multipv, {
          multipv: info.multipv,
          score: { cp: white.cp, mate: white.mate },
          depth: info.depth ?? 0,
          pvUci: info.pv,
          pvSan: uciLineToSan(req.fen, info.pv)
        })
        panel.stats = {
          depth: Math.max(panel.stats.depth, info.depth ?? 0),
          nps: info.nps ?? panel.stats.nps,
          nodes: info.nodes ?? panel.stats.nodes,
          timeMs: info.time ?? panel.stats.timeMs
        }
        // at most ~8 updates per second
        const since = Date.now() - panel.lastEmit
        if (since >= 120) emitNow(sid, false)
        else if (!panel.pending) panel.pending = setTimeout(() => emitNow(sid, false), 120 - since)
      }
    })
    void result
      .then((r) => {
        if (panel.generation !== gen) return
        if (!r.stopped) emitNow(searchId, true)
      })
      .catch((e) => {
        if (panel.generation !== gen) return
        this.emit({
          ...base,
          searchId,
          lines: [],
          depth: 0,
          nps: 0,
          nodes: 0,
          timeMs: 0,
          done: true,
          error: msg(e)
        })
        this.panels.delete(req.panelId)
      })
  }

  async stopAnalysis(panelId: string): Promise<void> {
    const p = this.panels.get(panelId)
    if (!p) return
    p.generation++
    p.wanted = false
    if (p.pending) {
      clearTimeout(p.pending)
      p.pending = null
    }
    await p.proc.stop().catch(() => undefined)
  }

  /** Quit and forget every process of one engine (it is being disabled, removed or reconfigured). */
  private async releaseEngine(engineId: string): Promise<void> {
    const jobs: Promise<void>[] = []
    for (const [panelId, p] of this.panels) {
      if (p.engineId === engineId) {
        this.panels.delete(panelId)
        p.generation++
        jobs.push(p.proc.quit(500).catch(() => undefined))
      }
    }
    await Promise.all(jobs)
  }

  /** Quit every engine process (called when the app closes). */
  async shutdown(): Promise<void> {
    const procs = [...[...this.panels.values()].map((p) => p.proc), ...this.extra]
    this.panels.clear()
    this.extra.clear()
    await Promise.all(procs.map((p) => p.quit(800).catch(() => undefined)))
  }

  /** Number of engine processes currently alive (for tests and diagnostics). */
  liveProcessIds(): number[] {
    return [...[...this.panels.values()].map((p) => p.proc), ...this.extra]
      .map((p) => p.pid)
      .filter((x): x is number => typeof x === 'number')
  }
}

function msg(e: unknown): string {
  if (e instanceof EngineError) return e.message
  return e instanceof Error ? e.message : String(e)
}
