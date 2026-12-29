// Real-Stockfish lifecycle tests that complement stockfish.test.ts (re-uses the cached archive).
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { basename, join, resolve } from 'path'
import { EngineManager } from '../../src/main/engines/manager'
import { PoliteHttp } from '../../src/main/importers/http'
import type { AnalysisUpdate, EngineRecord } from '../../src/shared/engine-types'

const CACHE = resolve(__dirname, '../.engine-cache')
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

let userData: string
let mgr: EngineManager
let rec: EngineRecord
const updates: AnalysisUpdate[] = []

beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'cc-life-'))
  mgr = new EngineManager(
    userData,
    new PoliteHttp({ allowedHosts: ['api.github.com'] }),
    (u) => updates.push(u),
    CACHE
  )
  rec = await mgr.installStockfish('sf_19', () => undefined)
}, 3_600_000)

afterAll(async () => {
  await mgr.shutdown()
})

describe('engine lifecycle (real Stockfish)', () => {
  it('uses a <name>-<version> folder id', () => {
    expect(rec.id).toMatch(/^stockfish-sf_19-[0-9a-f]{6}$/)
    expect(basename(join(userData, 'engines', rec.id))).toBe(rec.id)
    expect(rec.path.startsWith(join(userData, 'engines', rec.id))).toBe(true)
  })

  it('changing an option while a panel is searching restarts the analysis (no frozen panel)', async () => {
    updates.length = 0
    await mgr.startAnalysis({ panelId: 'live', engineId: rec.id, fen: START, multipv: 1 })
    const t0 = Date.now()
    while (updates.length < 2 && Date.now() - t0 < 20_000) await sleep(50)
    expect(updates.length).toBeGreaterThanOrEqual(2)

    await mgr.setOption(rec.id, 'Hash', '32') // stops the search internally
    const mark = updates.length
    const t1 = Date.now()
    while (updates.length < mark + 3 && Date.now() - t1 < 20_000) await sleep(50)
    expect(updates.length).toBeGreaterThanOrEqual(mark + 3) // updates keep coming after the change
    expect(updates.some((u) => u.error)).toBe(false)
    await mgr.stopAnalysis('live')
  })

  it('an engine added by path is un-registered on remove, its files are left alone', async () => {
    const elsewhere = join(mkdtempSync(join(tmpdir(), 'cc-ext-')), 'my engines')
    mkdirSync(elsewhere)
    const copy = join(elsewhere, basename(rec.path))
    copyFileSync(rec.path, copy)

    const added = await mgr.addByPath(copy, 'My copy')
    expect(added).toMatchObject({ managed: false, name: 'My copy', kind: 'stockfish' })
    expect((await mgr.list()).map((e) => e.id)).toContain(added.id)

    await mgr.remove(added.id)
    expect(existsSync(copy)).toBe(true) // the user's file is untouched
    expect((await mgr.list()).map((e) => e.id)).not.toContain(added.id)
    // and the app-installed engine is still there
    expect(existsSync(rec.path)).toBe(true)
  })

  it('disabling an engine stops its processes; re-enabling works', async () => {
    updates.length = 0
    await mgr.startAnalysis({ panelId: 'x', engineId: rec.id, fen: START, multipv: 1 })
    const t0 = Date.now()
    while (updates.length < 1 && Date.now() - t0 < 20_000) await sleep(50)
    expect(mgr.liveProcessIds().length).toBeGreaterThan(0)
    await mgr.setEnabled(rec.id, false)
    expect(mgr.liveProcessIds()).toEqual([])
    await expect(
      mgr.startAnalysis({ panelId: 'x', engineId: rec.id, fen: START, multipv: 1 })
    ).rejects.toThrow(/disabled/)
    await mgr.setEnabled(rec.id, true)
  })
})
