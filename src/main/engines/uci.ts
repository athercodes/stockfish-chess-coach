// UCI engine client: one child process, one search at a time.
// Rules: never write `position` while a `bestmove` is outstanding; every wait has a
// timeout; `stop` waits for `bestmove`, and an engine that ignores `stop` is killed and restarted.
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import {
  LineSplitter,
  parseBestMove,
  parseId,
  parseInfo,
  parseOption,
  type BestMove,
  type InfoLine,
  type UciOption
} from '../../shared/chess/uci-parse'

export interface UciProcessOptions {
  command: string
  args?: string[]
  cwd?: string
  env?: Record<string, string>
  /** timeouts in ms */
  handshakeTimeoutMs?: number
  readyTimeoutMs?: number
  stopTimeoutMs?: number
  /** called for every raw line, for debugging ('>' sent to the engine, '<' received) */
  onTraffic?: (dir: '>' | '<', line: string) => void
}

export interface SearchOptions {
  fen: string
  multipv?: number
  depth?: number
  movetimeMs?: number
  /** stop after this many searched positions */
  nodes?: number
  /** run until stopped */
  infinite?: boolean
  onInfo?: (info: InfoLine, searchId: number) => void
  /** checked just before `go` is sent: a cancelled search is skipped */
  isCancelled?: () => boolean
}

export interface SearchResult {
  searchId: number
  bestmove: BestMove
  /** true when the search was ended by stop() or by a newer search rather than by finishing */
  stopped: boolean
}

export interface EngineIdentity {
  idName: string
  idAuthor: string
  options: UciOption[]
}

type State = 'new' | 'starting' | 'idle' | 'searching' | 'stopping' | 'dead'

interface ActiveSearch {
  id: number
  opts: SearchOptions
  resolve: (r: SearchResult) => void
  reject: (e: Error) => void
  stopRequested: boolean
  watchdog?: ReturnType<typeof setTimeout>
}

export class EngineError extends Error {
  constructor(
    message: string,
    public readonly traffic: string[] = []
  ) {
    super(message)
    this.name = 'EngineError'
  }
}

export class UciProcess {
  private child: ChildProcessWithoutNullStreams | null = null
  private splitter = new LineSplitter()
  private state: State = 'new'
  private identity: EngineIdentity | null = null
  private active: ActiveSearch | null = null
  private seq = 0
  private waiters: { token: string; resolve: () => void }[] = []
  private traffic: string[] = []
  /** options applied to the engine, replayed after a restart */
  private applied = new Map<string, string>()
  private currentMultiPv = 1
  private opChain: Promise<unknown> = Promise.resolve()
  private exitWaiters: (() => void)[] = []
  private idleWaiters: (() => void)[] = []
  private collecting: { name: string; author: string; options: UciOption[] } | null = null
  /** set while an unresponsive engine is being killed and restarted; every operation waits for it */
  private restarting: Promise<void> | null = null

  constructor(private readonly o: UciProcessOptions) {}

  get pid(): number | undefined {
    return this.child?.pid
  }
  get isAlive(): boolean {
    return this.state !== 'dead' && this.state !== 'new'
  }
  get lastTraffic(): string[] {
    return [...this.traffic]
  }
  get info(): EngineIdentity | null {
    return this.identity
  }

  // ---------- lifecycle ----------
  /** Spawn the engine and run the UCI handshake. Rejects with EngineError if it is not a UCI engine. */
  async start(): Promise<EngineIdentity> {
    if (this.state !== 'new' && this.state !== 'dead')
      throw new EngineError('Engine already started')
    this.state = 'starting'
    try {
      this.spawnChild()
    } catch (e) {
      this.state = 'dead'
      throw new EngineError(
        `Could not start the program (${e instanceof Error ? e.message : String(e)}). Is it an engine executable?`
      )
    }
    this.collecting = { name: '', author: '', options: [] }
    const ok = this.waitFor('uciok', this.o.handshakeTimeoutMs ?? 10_000)
    this.send('uci')
    try {
      await ok
    } catch {
      const t = this.lastTraffic
      await this.kill()
      const exitLine = t.find((l) => l.includes('[exit]'))
      throw new EngineError(
        'The program did not answer the UCI handshake (no "uciok"). It may not be a UCI chess engine, or it failed to start.' +
          (exitLine ? ' ' + exitLine.replace(/^< \[exit\] /, '') : ''),
        t
      )
    }
    const c = this.collecting
    this.collecting = null
    if (!c.name) {
      const t = this.lastTraffic
      await this.kill()
      throw new EngineError('The engine did not report a name ("id name").', t)
    }
    this.identity = { idName: c.name, idAuthor: c.author, options: c.options }
    this.state = 'idle'
    await this.isReady()
    return this.identity
  }

  private spawnChild(): void {
    this.splitter = new LineSplitter()
    const child = spawn(this.o.command, this.o.args ?? [], {
      cwd: this.o.cwd,
      env: this.o.env ? { ...process.env, ...this.o.env } : process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
    this.child = child
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      if (this.child !== child) return
      for (const line of this.splitter.push(chunk)) this.onLine(line)
    })
    child.stderr.on('data', (chunk: Buffer | string) => {
      const s = chunk.toString().trim()
      if (s) this.log('<', `[stderr] ${s.slice(0, 300)}`)
    })
    // stdin errors (EPIPE after a crash) must not crash the app
    child.stdin.on('error', () => undefined)
    child.on('error', (e) => {
      if (this.child === child) this.onExit(`Could not start the engine: ${e.message}`)
    })
    child.on('exit', (code, signal) => {
      if (this.child === child)
        this.onExit(`The engine exited unexpectedly (${signal ?? `code ${code}`}).`)
    })
  }

  private onExit(reason: string): void {
    const wasDead = this.state === 'dead'
    this.state = 'dead'
    const a = this.active
    this.active = null
    if (a) {
      if (a.watchdog) clearTimeout(a.watchdog)
      a.reject(new EngineError(reason, this.lastTraffic))
    }
    // wake everybody who waits for output; they will see state === 'dead'
    for (const w of this.waiters.splice(0)) w.resolve()
    for (const w of this.exitWaiters.splice(0)) w()
    this.notifyIdle()
    if (!wasDead) this.log('<', `[exit] ${reason}`)
  }

  private notifyIdle(): void {
    if (this.restarting) return
    for (const w of this.idleWaiters.splice(0)) w()
  }

  private whenIdle(): Promise<void> {
    const idle =
      (this.state === 'idle' || this.state === 'dead' || this.state === 'new') && !this.restarting
    if (idle) return Promise.resolve()
    return new Promise((resolve) => this.idleWaiters.push(resolve))
  }

  private log(dir: '>' | '<', line: string): void {
    this.traffic.push(`${dir} ${line}`)
    if (this.traffic.length > 200) this.traffic.shift()
    this.o.onTraffic?.(dir, line)
  }

  private send(line: string): void {
    this.log('>', line)
    if (this.child && this.child.stdin.writable) this.child.stdin.write(line + '\n')
  }

  private waitFor(token: string, timeoutMs: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== entry)
        reject(
          new EngineError(`Timed out waiting for "${token}" from the engine.`, this.lastTraffic)
        )
      }, timeoutMs)
      const entry = {
        token,
        resolve: (): void => {
          clearTimeout(timer)
          if (this.state === 'dead')
            reject(new EngineError('The engine has stopped.', this.lastTraffic))
          else resolve()
        }
      }
      this.waiters.push(entry)
    })
  }

  private onLine(line: string): void {
    this.log('<', line)
    const w = line.trim()
    if (w === 'uciok' || w === 'readyok') {
      const i = this.waiters.findIndex((x) => x.token === w)
      if (i >= 0) this.waiters.splice(i, 1)[0].resolve()
      return
    }
    if (this.collecting) {
      const id = parseId(w)
      if (id) {
        if (id.key === 'name') this.collecting.name = id.value
        else this.collecting.author = id.value
        return
      }
      const opt = parseOption(w)
      if (opt) {
        this.collecting.options.push(opt)
        return
      }
    }
    if (w.startsWith('bestmove')) {
      const bm = parseBestMove(w)
      const a = this.active
      if (bm && a && (this.state === 'searching' || this.state === 'stopping')) {
        if (a.watchdog) clearTimeout(a.watchdog)
        this.active = null
        this.state = 'idle'
        a.resolve({ searchId: a.id, bestmove: bm, stopped: a.stopRequested })
        this.notifyIdle()
      }
      return
    }
    if (w.startsWith('info')) {
      const a = this.active
      if (a && this.state === 'searching') {
        const info = parseInfo(w)
        if (info && (info.pv.length > 0 || info.score)) a.opts.onInfo?.(info, a.id)
      }
    }
  }

  // ---------- commands ----------
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.opChain.then(fn, fn)
    this.opChain = run.catch(() => undefined)
    return run
  }

  async isReady(): Promise<void> {
    const p = this.waitFor('readyok', this.o.readyTimeoutMs ?? 10_000)
    this.send('isready')
    await p
  }

  /** Forget everything from earlier searches (`ucinewgame`, then wait until the engine is ready). */
  newGame(): Promise<void> {
    return this.enqueue(async () => {
      await this.settle()
      if (this.state === 'dead')
        throw new EngineError('The engine is not running.', this.lastTraffic)
      this.send('ucinewgame')
      await this.isReady()
    })
  }

  /** Set a UCI option. A running search is stopped first; start a new search afterwards. */
  setOption(name: string, value?: string): Promise<void> {
    this.requestStop()
    return this.enqueue(async () => {
      await this.settle()
      this.sendOption(name, value)
      await this.isReady()
    })
  }

  private sendOption(name: string, value?: string): void {
    if (/[\r\n]/.test(name) || (value !== undefined && /[\r\n]/.test(value))) {
      throw new EngineError('Option names and values cannot contain line breaks.')
    }
    this.send(
      value === undefined ? `setoption name ${name}` : `setoption name ${name} value ${value}`
    )
    if (value !== undefined) {
      this.applied.set(name, value)
      if (name.toLowerCase() === 'multipv') this.currentMultiPv = Number(value) || 1
    }
  }

  /**
   * Start a search. A running search is stopped immediately (we then wait for its `bestmove` before
   * sending anything else). Resolves when this search finishes, or is stopped / superseded by a newer one.
   */
  search(opts: SearchOptions): { searchId: number; result: Promise<SearchResult> } {
    if (/[\r\n]/.test(opts.fen)) throw new EngineError('The position cannot contain line breaks.')
    const searchId = ++this.seq
    this.requestStop() // do not wait in the queue behind the search we are replacing
    const result = this.enqueue(async () => {
      await this.settle()
      if (this.state === 'dead')
        throw new EngineError('The engine is not running.', this.lastTraffic)
      // latest wins: a newer search was requested while this one waited in the queue (or it was cancelled)
      if (searchId !== this.seq || opts.isCancelled?.()) {
        return { searchId, bestmove: { move: null }, stopped: true } as SearchResult
      }
      const wantPv = Math.max(1, Math.floor(opts.multipv ?? 1))
      if (wantPv !== this.currentMultiPv && this.hasOption('MultiPV')) {
        this.sendOption('MultiPV', String(wantPv))
        await this.isReady()
        if (searchId !== this.seq || opts.isCancelled?.()) {
          return { searchId, bestmove: { move: null }, stopped: true } as SearchResult
        }
      }
      return await new Promise<SearchResult>((resolve, reject) => {
        this.active = { id: searchId, opts, resolve, reject, stopRequested: false }
        this.state = 'searching'
        this.send(`position fen ${opts.fen}`)
        if (opts.infinite) this.send('go infinite')
        else if (opts.movetimeMs) this.send(`go movetime ${Math.floor(opts.movetimeMs)}`)
        else if (opts.nodes) this.send(`go nodes ${Math.floor(opts.nodes)}`)
        else this.send(`go depth ${Math.floor(opts.depth ?? 18)}`)
      })
    })
    return { searchId, result }
  }

  private hasOption(name: string): boolean {
    return !!this.identity?.options.some((x) => x.name.toLowerCase() === name.toLowerCase())
  }

  /** Stop the running search (if any) and wait until the engine is idle again. */
  async stop(): Promise<void> {
    this.requestStop()
    await this.whenIdle()
  }

  /** Send `stop` for the active search and arm a watchdog: an engine that ignores it is restarted. */
  private requestStop(): void {
    const a = this.active
    if (!a) return
    a.stopRequested = true
    if (this.state !== 'searching') return
    this.state = 'stopping'
    this.send('stop')
    a.watchdog = setTimeout(() => {
      if (this.active === a) this.restarting = this.forceRestart(a)
    }, this.o.stopTimeoutMs ?? 3000)
  }

  /** Wait for any restart, and for the active search to end. */
  private async settle(): Promise<void> {
    if (this.restarting) await this.restarting.catch(() => undefined)
    this.requestStop()
    await this.whenIdle()
  }

  private async forceRestart(a: ActiveSearch): Promise<void> {
    this.active = null
    this.log('<', '[watchdog] engine ignored stop; restarting it')
    a.resolve({ searchId: a.id, bestmove: { move: null }, stopped: true })
    try {
      await this.restart()
    } finally {
      this.restarting = null
      this.notifyIdle()
    }
  }

  private async restart(): Promise<void> {
    await this.kill()
    this.state = 'new'
    const saved = new Map(this.applied)
    this.identity = null
    this.currentMultiPv = 1
    this.applied.clear()
    await this.start()
    for (const [k, v] of saved) this.sendOption(k, v)
    await this.isReady()
  }

  private kill(): Promise<void> {
    const c = this.child
    if (!c || c.exitCode !== null || c.signalCode !== null) {
      this.state = 'dead'
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      const t = setTimeout(resolve, 2000)
      this.exitWaiters.push(() => {
        clearTimeout(t)
        resolve()
      })
      try {
        c.kill('SIGKILL')
      } catch {
        /* already gone */
      }
    })
  }

  /** Graceful shutdown: `quit`, short grace period, then kill. Resolves when the process is gone. */
  async quit(graceMs = 1000): Promise<void> {
    if (this.restarting) await this.restarting.catch(() => undefined)
    const c = this.child
    if (!c || this.state === 'dead' || this.state === 'new') return
    const a = this.active
    if (a) a.stopRequested = true
    const gone = new Promise<void>((resolve) => this.exitWaiters.push(resolve))
    this.send('quit')
    const exited = await Promise.race([
      gone.then(() => true),
      new Promise<boolean>((r) => setTimeout(() => r(false), graceMs))
    ])
    if (!exited) await this.kill()
    this.state = 'dead'
  }
}
