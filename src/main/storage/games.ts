import { promises as fs } from 'fs'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { readJson, writeJsonAtomic } from './json-store'
import { SCHEMA_VERSION, summarize, type GameRecord, type GameSummary } from '../../shared/types'
import { createTree } from '../../shared/chess/game'
import { comparePlayed } from '../../shared/library'

const ID_RE = /^[A-Za-z0-9_-]{6,64}$/

export function newGameId(): string {
  return randomUUID()
}

export function isValidGameId(id: unknown): id is string {
  return typeof id === 'string' && ID_RE.test(id)
}

/** Bring older stored records up to the current schema. Add steps here when SCHEMA_VERSION changes. */
export function migrateGame(raw: unknown): GameRecord {
  const g = raw as GameRecord
  if (!g || typeof g !== 'object' || !g.tree || !g.id) throw new Error('Not a game record')
  if (typeof g.schemaVersion !== 'number') g.schemaVersion = 1
  if (g.schemaVersion > SCHEMA_VERSION) {
    throw new Error(`Game was saved by a newer version of the app (schema ${g.schemaVersion})`)
  }
  // future: if (g.schemaVersion === 1) { ...; g.schemaVersion = 2 }
  if (!g.thread) g.thread = { messages: [] }
  return g
}

export function emptyGame(): GameRecord {
  const now = new Date().toISOString()
  return {
    schemaVersion: SCHEMA_VERSION,
    id: newGameId(),
    headers: {},
    result: '*',
    tree: createTree(),
    source: { type: 'paste' },
    createdAt: now,
    updatedAt: now,
    thread: { messages: [] }
  }
}

/** One JSON file per game, plus an index of summaries that is rebuilt if it is missing or stale. */
export class GameStore {
  private index: Map<string, GameSummary> | null = null
  private writeChain: Promise<unknown> = Promise.resolve()

  constructor(private readonly root: string) {}

  private get dir(): string {
    return join(this.root, 'games')
  }
  private file(id: string): string {
    if (!isValidGameId(id)) throw new Error('Invalid game id')
    return join(this.dir, `${id}.json`)
  }
  private get indexFile(): string {
    return join(this.dir, 'index.json')
  }

  /** Serialise writes so concurrent saves can't interleave. */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writeChain.then(fn, fn)
    this.writeChain = run.catch(() => undefined)
    return run
  }

  private async loadIndex(): Promise<Map<string, GameSummary>> {
    if (this.index) return this.index
    await fs.mkdir(this.dir, { recursive: true })
    const files = (await fs.readdir(this.dir)).filter(
      (f) => f.endsWith('.json') && f !== 'index.json'
    )
    const stored = await readJson<GameSummary[] | null>(this.indexFile, null)
    const map = new Map<string, GameSummary>()
    const fileIds = new Set(files.map((f) => f.slice(0, -5)))
    let stale = !stored || stored.length !== fileIds.size
    // an index written before summaries carried the source url is rebuilt once
    if (stored?.some((s) => (s.source === 'chesscom' || s.source === 'lichess') && !('url' in s)))
      stale = true
    // and one from before 0.3.0 lacks the date of play and the ratings
    if (stored?.some((s) => !('playedAt' in s))) stale = true
    // and one without the speed of play (it decides which games give the profile rating)
    if (stored?.some((s) => !('speed' in s))) stale = true
    if (stored) {
      for (const s of stored) {
        if (fileIds.has(s.id)) map.set(s.id, s)
        else stale = true
      }
    }
    if (stale) {
      map.clear()
      for (const id of fileIds) {
        try {
          const g = migrateGame(await readJson<unknown>(this.file(id), null))
          map.set(id, summarize(g))
        } catch {
          /* unreadable game file: skipped, left on disk */
        }
      }
      await writeJsonAtomic(this.indexFile, [...map.values()])
    }
    this.index = map
    return map
  }

  async list(): Promise<GameSummary[]> {
    const idx = await this.loadIndex()
    return [...idx.values()].sort(comparePlayed)
  }

  async get(id: string): Promise<GameRecord | null> {
    const raw = await readJson<unknown>(this.file(id), null)
    return raw ? migrateGame(raw) : null
  }

  save(game: GameRecord): Promise<GameSummary> {
    return this.enqueue(async () => {
      if (!isValidGameId(game.id)) throw new Error('Invalid game id')
      const idx = await this.loadIndex()
      const now = new Date().toISOString()
      const rec: GameRecord = { ...game, schemaVersion: SCHEMA_VERSION, updatedAt: now }
      await writeJsonAtomic(this.file(rec.id), rec)
      const s = summarize(rec)
      idx.set(rec.id, s)
      await writeJsonAtomic(this.indexFile, [...idx.values()])
      return s
    })
  }

  /** Moves the game file to games/_trash/ instead of deleting it. */
  delete(id: string): Promise<void> {
    return this.enqueue(async () => {
      const idx = await this.loadIndex()
      const src = this.file(id)
      const trash = join(this.dir, '_trash')
      await fs.mkdir(trash, { recursive: true })
      try {
        await fs.rename(src, join(trash, `${id}-${Date.now()}.json`))
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      }
      idx.delete(id)
      await writeJsonAtomic(this.indexFile, [...idx.values()])
    })
  }
}
