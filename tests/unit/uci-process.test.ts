import { describe, it, expect, afterEach } from 'vitest'
import { resolve } from 'path'
import { UciProcess, EngineError } from '../../src/main/engines/uci'
import type { InfoLine } from '../../src/shared/chess/uci-parse'

const MOCK = resolve(__dirname, '../fixtures/mock-engine.js')
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
const MATE1 = '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1'
const CHECKMATED = 'R5k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 1'

const live: UciProcess[] = []
function make(
  env: Record<string, string> = {},
  extra: Partial<ConstructorParameters<typeof UciProcess>[0]> = {}
): UciProcess {
  const p = new UciProcess({
    command: process.execPath,
    args: [MOCK],
    cwd: resolve(__dirname, '../..'),
    env,
    handshakeTimeoutMs: 3000,
    readyTimeoutMs: 3000,
    stopTimeoutMs: 600,
    ...extra
  })
  live.push(p)
  return p
}
afterEach(async () => {
  await Promise.all(live.splice(0).map((p) => p.quit(300)))
})

function alive(pid: number | undefined): boolean {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('UciProcess handshake', () => {
  it('reads id and options', async () => {
    const p = make()
    const id = await p.start()
    expect(id.idName).toBe('MockFish 1.0')
    expect(id.options.map((o) => o.name)).toEqual([
      'Threads',
      'Hash',
      'MultiPV',
      'WeightsFile',
      'Clear Hash',
      'Debug Log File'
    ])
    expect(id.options.find((o) => o.name === 'WeightsFile')?.type).toBe('string')
  })

  it('works with CRLF output and output split into single characters', async () => {
    for (const env of [{ MOCK_CRLF: '1' }, { MOCK_SPLIT: '1', MOCK_CRLF: '1' }] as Record<
      string,
      string
    >[]) {
      const p = make(env)
      await p.start()
      const r = await p.search({ fen: START, depth: 3 }).result
      expect(r.bestmove.move).toMatch(/^[a-h][1-8][a-h][1-8]/)
      await p.quit(300)
    }
  })

  it('rejects a program that is not a UCI engine (timeout)', async () => {
    const p = make({ MOCK_NOT_UCI: '1' }, { handshakeTimeoutMs: 400 })
    await expect(p.start()).rejects.toThrow(/did not answer the UCI handshake/)
    expect(alive(p.pid)).toBe(false)
  })

  it('reports a missing executable clearly', async () => {
    const p = new UciProcess({ command: 'definitely-not-an-engine.exe', handshakeTimeoutMs: 1000 })
    await expect(p.start()).rejects.toBeInstanceOf(EngineError)
  })
})

describe('UciProcess searching', () => {
  it('returns info updates and a bestmove for a depth search', async () => {
    const p = make()
    await p.start()
    const infos: InfoLine[] = []
    const { result } = p.search({ fen: START, depth: 4, onInfo: (i) => infos.push(i) })
    const r = await result
    expect(r.stopped).toBe(false)
    expect(infos.length).toBeGreaterThanOrEqual(4)
    expect(infos[infos.length - 1].depth).toBe(4)
    expect(r.bestmove.move).toBeTruthy()
  })

  it('MultiPV: sends the option and receives one line per pv index', async () => {
    const p = make()
    await p.start()
    const seen = new Set<number>()
    await p.search({ fen: START, depth: 2, multipv: 3, onInfo: (i) => seen.add(i.multipv) }).result
    expect([...seen].sort()).toEqual([1, 2, 3])
    expect(p.lastTraffic.some((l) => l.includes('setoption name MultiPV value 3'))).toBe(true)
  })

  it('stop waits for bestmove, and a new search after it works', async () => {
    const p = make()
    await p.start()
    const first = p.search({ fen: START, infinite: true })
    await new Promise((r) => setTimeout(r, 100))
    await p.stop()
    const r1 = await first.result
    expect(r1.stopped).toBe(true)
    expect(r1.bestmove.move).toBeTruthy()
    const r2 = await p.search({ fen: START, depth: 2 }).result
    expect(r2.stopped).toBe(false)
  })

  it('never writes position while a bestmove is outstanding (stop -> bestmove -> position -> go)', async () => {
    const p = make()
    await p.start()
    const a = p.search({ fen: START, infinite: true })
    await new Promise((r) => setTimeout(r, 80))
    const b = p.search({ fen: MATE1, depth: 2 })
    const rb = await b.result
    const ra = await a.result
    expect(ra.stopped).toBe(true)
    expect(rb.bestmove.move).toBe('a1a8')
    const t = p.lastTraffic
    const stopAt = t.findIndex((l) => l === '> stop')
    const bestAt = t.findIndex((l, i) => i > stopAt && l.startsWith('< bestmove'))
    const posAt = t.findIndex((l, i) => i > stopAt && l.startsWith('> position'))
    expect(stopAt).toBeGreaterThan(-1)
    expect(bestAt).toBeGreaterThan(stopAt)
    expect(posAt).toBeGreaterThan(bestAt)
  })

  it('rapid position changes: only the latest search runs (coalescing), none of the infos mix', async () => {
    const p = make({ MOCK_DELAY: '10' })
    await p.start()
    const perSearch = new Map<number, string[]>()
    const mk = (fen: string): { searchId: number; result: Promise<unknown> } =>
      p.search({
        fen,
        depth: 3,
        onInfo: (i, id) => perSearch.set(id, [...(perSearch.get(id) ?? []), i.pv[0]])
      })
    const runs = [mk(START), mk(MATE1), mk(START), mk(MATE1)]
    const results = (await Promise.all(runs.map((r) => r.result))) as { stopped: boolean }[]
    expect(results[results.length - 1].stopped).toBe(false)
    const last = runs[runs.length - 1].searchId
    expect(new Set(perSearch.get(last))).toEqual(new Set(['a1a8']))
    for (const [id, pvs] of perSearch)
      if (id !== last) expect(pvs.every((m) => m !== 'a1a8' || id === last)).toBe(true)
  })

  it('skips a search cancelled before it starts', async () => {
    const p = make()
    await p.start()
    const a = p.search({ fen: START, infinite: true })
    let cancelled = false
    const b = p.search({ fen: MATE1, depth: 2, isCancelled: () => cancelled })
    cancelled = true
    await p.stop()
    const rb = await b.result
    expect(rb.stopped).toBe(true)
    await a.result
  })

  it('handles terminal positions: bestmove (none) -> move null', async () => {
    const p = make()
    await p.start()
    const r = await p.search({ fen: CHECKMATED, depth: 3 }).result
    expect(r.bestmove.move).toBeNull()
  })

  it('timeout: an engine that ignores stop is killed, restarted and keeps its options', async () => {
    const p = make({ MOCK_IGNORE_STOP: '1' })
    await p.start()
    await p.setOption('Threads', '2')
    const oldPid = p.pid
    const a = p.search({ fen: START, infinite: true })
    await new Promise((r) => setTimeout(r, 80))
    await p.stop()
    const ra = await a.result
    expect(ra.stopped).toBe(true)
    expect(p.pid).not.toBe(oldPid)
    expect(alive(oldPid)).toBe(false)
    expect(p.lastTraffic.some((l) => l.includes('setoption name Threads value 2'))).toBe(true)
    const r = await p.search({ fen: START, depth: 2 }).result
    expect(r.bestmove.move).toBeTruthy()
  })

  it('a crash during a search rejects with a helpful error including recent traffic', async () => {
    const p = make({ MOCK_CRASH_ON_GO: '1' })
    await p.start()
    const err = await p.search({ fen: START, depth: 3 }).result.catch((e) => e)
    expect(err).toBeInstanceOf(EngineError)
    expect((err as EngineError).message).toMatch(/exited unexpectedly/)
    expect((err as EngineError).traffic.some((l) => l.startsWith('> go'))).toBe(true)
  })

  it('rejects option values with line breaks (no command injection)', async () => {
    const p = make()
    await p.start()
    await expect(p.setOption('Debug Log File', 'x\nquit')).rejects.toThrow(/line breaks/)
  })
})

describe('UciProcess shutdown', () => {
  it('quit leaves no process behind, even mid-search', async () => {
    const p = make()
    await p.start()
    const pid = p.pid
    void p.search({ fen: START, infinite: true }).result.catch(() => undefined)
    await new Promise((r) => setTimeout(r, 60))
    await p.quit(500)
    await new Promise((r) => setTimeout(r, 100))
    expect(alive(pid)).toBe(false)
  })

  it('quit kills an engine that ignores the quit command path via timeout', async () => {
    const p = make({ MOCK_IGNORE_STOP: '1' })
    await p.start()
    const pid = p.pid
    await p.quit(300)
    await new Promise((r) => setTimeout(r, 100))
    expect(alive(pid)).toBe(false)
  })
})
