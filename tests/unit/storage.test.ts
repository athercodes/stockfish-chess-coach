import { describe, it, expect, beforeEach } from 'vitest'
import { mkdtempSync, existsSync, readdirSync, writeFileSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { GameStore, emptyGame, migrateGame, isValidGameId } from '../../src/main/storage/games'
import { SettingsStore } from '../../src/main/storage/settings'
import { writeJsonAtomic, readJson } from '../../src/main/storage/json-store'
import { addMove, ROOT } from '../../src/shared/chess/game'
import { DEFAULT_SETTINGS, mergeSettings } from '../../src/shared/types'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cc-store-'))
})

function sampleGame(white = 'A', black = 'B'): ReturnType<typeof emptyGame> {
  const g = emptyGame()
  g.headers = { White: white, Black: black, Date: '2026.12.01' }
  const e4 = addMove(g.tree, ROOT, 'e4')
  addMove(g.tree, e4, 'e5')
  return g
}

describe('GameStore', () => {
  it('saves, lists, reads back and summarises', async () => {
    const store = new GameStore(dir)
    expect(await store.list()).toEqual([])
    const g = sampleGame('Alice', 'Bob')
    const s = await store.save(g)
    expect(s).toMatchObject({
      id: g.id,
      white: 'Alice',
      black: 'Bob',
      plyCount: 2,
      hasReview: false
    })
    const list = await store.list()
    expect(list).toHaveLength(1)
    const back = await store.get(g.id)
    expect(back?.tree.nodes[ROOT].children).toHaveLength(1)
    expect(back?.schemaVersion).toBe(1)
  })

  it('persists across store instances (restart) and rebuilds a missing index', async () => {
    const a = new GameStore(dir)
    const g1 = sampleGame('One', 'X')
    const g2 = sampleGame('Two', 'Y')
    await a.save(g1)
    await a.save(g2)
    const b = new GameStore(dir)
    expect((await b.list()).map((x) => x.white).sort()).toEqual(['One', 'Two'])
    // delete the index file by overwriting it with garbage -> rebuilt from the game files
    writeFileSync(join(dir, 'games', 'index.json'), '{not json')
    const c = new GameStore(dir)
    expect(await c.list()).toHaveLength(2)
    expect(readdirSync(join(dir, 'games')).some((f) => f.includes('.corrupt-'))).toBe(true)
  })

  it('delete moves the file to _trash instead of removing it', async () => {
    const store = new GameStore(dir)
    const g = sampleGame()
    await store.save(g)
    await store.delete(g.id)
    expect(await store.list()).toEqual([])
    expect(existsSync(join(dir, 'games', `${g.id}.json`))).toBe(false)
    expect(readdirSync(join(dir, 'games', '_trash'))).toHaveLength(1)
    expect(await store.get(g.id)).toBeNull()
  })

  it('serialises concurrent saves without corrupting files', async () => {
    const store = new GameStore(dir)
    const games = Array.from({ length: 12 }, (_, i) => sampleGame(`P${i}`, 'Q'))
    await Promise.all(games.map((g) => store.save(g)))
    expect(await store.list()).toHaveLength(12)
    for (const g of games) expect((await store.get(g.id))?.headers.White).toBe(g.headers.White)
  })

  it('rejects unsafe ids (no path traversal)', async () => {
    const store = new GameStore(dir)
    expect(isValidGameId('../../etc/passwd')).toBe(false)
    await expect(store.get('../../x')).rejects.toThrow(/Invalid game id/)
    const g = sampleGame()
    g.id = '..\\evil'
    await expect(store.save(g)).rejects.toThrow(/Invalid game id/)
  })

  it('skips an unreadable game file but keeps the others', async () => {
    const store = new GameStore(dir)
    const g = sampleGame()
    await store.save(g)
    writeFileSync(join(dir, 'games', 'brokenbroken.json'), '{"nope":1}')
    const fresh = new GameStore(dir)
    expect((await fresh.list()).map((x) => x.id)).toEqual([g.id])
  })

  it('migrateGame refuses records from a newer schema and fills defaults', () => {
    const g = sampleGame() as unknown as Record<string, unknown>
    expect(() => migrateGame({ ...g, schemaVersion: 99 })).toThrow(/newer version/)
    const old = { ...g }
    delete old.thread
    delete old.schemaVersion
    expect(migrateGame(old).thread).toEqual({ messages: [] })
  })
})

describe('json-store and settings', () => {
  it('writeJsonAtomic leaves no temp files and readJson falls back on missing files', async () => {
    const f = join(dir, 'x', 'a.json')
    await writeJsonAtomic(f, { a: 1 })
    expect(JSON.parse(readFileSync(f, 'utf8'))).toEqual({ a: 1 })
    expect(readdirSync(join(dir, 'x')).filter((n) => n.endsWith('.tmp'))).toEqual([])
    expect(await readJson(join(dir, 'missing.json'), { z: 1 })).toEqual({ z: 1 })
  })

  it('SettingsStore merges patches over defaults and persists', async () => {
    const s = new SettingsStore(dir)
    expect(await s.get()).toEqual(DEFAULT_SETTINGS)
    const next = await s.set({ profile: { rating: 1800 }, thresholds: { blunder: 0.4 } })
    expect(next.profile.rating).toBe(1800)
    expect(next.profile.goals).toBe(DEFAULT_SETTINGS.profile.goals)
    expect(next.thresholds).toEqual({ inaccuracy: 0.1, mistake: 0.2, blunder: 0.4 })
    const again = await new SettingsStore(dir).get()
    expect(again.profile.rating).toBe(1800)
  })

  it('mergeSettings ignores undefined and does not mutate the base', () => {
    const base = structuredClone(DEFAULT_SETTINGS)
    const out = mergeSettings(base, { appearance: { mode: 'dark', boardTheme: undefined } })
    expect(out.appearance).toMatchObject({ boardTheme: 'brown', mode: 'dark' })
    expect(base.appearance.mode).toBe('system')
  })
})

describe('imported games keep their source url in the summary (duplicate detection)', () => {
  it('summary carries the url of Chess.com / Lichess games and none for pasted games', async () => {
    const store = new GameStore(dir)
    const g = sampleGame('Alice', 'Bob')
    g.source = { type: 'chesscom', url: 'https://www.chess.com/game/live/42' }
    const s = await store.save(g)
    expect(s.url).toBe('https://www.chess.com/game/live/42')
    expect((await new GameStore(dir).list())[0].url).toBe('https://www.chess.com/game/live/42')
    const p = await store.save(sampleGame('P', 'Q'))
    expect(p.url).toBeUndefined()
  })
})
