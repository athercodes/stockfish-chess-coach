import { app, nativeTheme, shell } from 'electron'
import { z } from 'zod'
import { handle } from './ipc'
import type { AppContext } from './context'
import { fetchChesscomGames } from './importers/chesscom'
import { fetchLichessGame, fetchLichessGames } from './importers/lichess'
import { isValidGameId } from './storage/games'
import { mergeSettings, summarize, type GameRecord } from '../shared/types'
import { AI_PROVIDERS } from '../shared/ai-providers'
import { validateTree, type GameTree } from '../shared/chess/game'

const OPEN_EXTERNAL_HOSTS = new Set([
  'lichess.org',
  'www.chess.com',
  'chess.com',
  'github.com',
  'console.anthropic.com',
  'aistudio.google.com',
  'platform.openai.com',
  'openrouter.ai',
  'ollama.com',
  'docs.anthropic.com',
  'claude.ai',
  'support.claude.com'
])

export function isAllowedExternalUrl(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && OPEN_EXTERNAL_HOSTS.has(u.hostname)
  } catch {
    return false
  }
}

const id = z.string().regex(/^[A-Za-z0-9_-]{6,64}$/)
const short = (n: number): z.ZodString => z.string().max(n)

const gameSchema = z.object({
  schemaVersion: z.number(),
  id,
  headers: z.record(z.string().max(100), z.string().max(2000)),
  result: short(10),
  tree: z.object({
    startFen: short(120),
    nextId: z.number().int().nonnegative(),
    nodes: z.record(z.string(), z.any())
  }),
  source: z.object({
    type: z.enum(['paste', 'file', 'chesscom', 'lichess']),
    url: z.string().optional()
  }),
  createdAt: z.string(),
  updatedAt: z.string(),
  review: z.any().optional(),
  descriptions: z
    .object({ promptVersion: short(20), items: z.record(short(40), z.any()) })
    .optional(),
  thread: z.object({ messages: z.array(z.any()), claudeSessionId: z.string().optional() })
})

const thresholds = z
  .object({
    inaccuracy: z.number().min(0).max(2),
    mistake: z.number().min(0).max(2),
    blunder: z.number().min(0).max(2)
  })
  .partial()

const modelName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._[\]:-]{0,79}$/)

const settingsPatch = z
  .object({
    profile: z
      .object({
        rating: z.number().int().min(100).max(3500),
        ratingMode: z.enum(['auto', 'manual']),
        goals: short(1000),
        explainDepth: z.enum(['brief', 'standard', 'detailed'])
      })
      .partial(),
    coach: z
      .object({
        claudeCodeModel: modelName,
        claudePath: short(500)
      })
      .partial(),
    defaultEngineId: short(100),
    review: z
      .object({
        mode: z.enum(['nodes', 'depth', 'time']),
        nodes: z.number().int().min(1000).max(100_000_000),
        depth: z.number().int().min(1).max(60),
        movetimeMs: z.number().int().min(50).max(120000),
        auto: z.boolean()
      })
      .partial(),
    thresholds,
    analysis: z
      .object({
        multipv: z.number().int().min(1).max(10),
        showArrows: z.boolean(),
        lineStyle: z
          .enum(['both', 'arrows', 'marks', 'circles'])
          .transform((v) => (v === 'circles' ? ('both' as const) : v))
      })
      .partial(),
    appearance: z
      .object({
        boardTheme: z.enum(['brown', 'blue', 'green', 'gray']),
        mode: z.enum(['light', 'dark', 'system']),
        moveBadges: z.boolean()
      })
      .partial(),
    ai: z
      .object({
        provider: z.enum(AI_PROVIDERS),
        models: z
          .partialRecord(z.enum(AI_PROVIDERS), short(200))
          .refine((m) => !m.anthropic || modelName.safeParse(m.anthropic).success, {
            message: 'not a valid model name'
          }),
        customUrl: short(300),
        ollamaUrl: short(100),
        consent: z.partialRecord(z.enum(AI_PROVIDERS), short(20)),
        autoDescribe: z.partialRecord(z.enum(AI_PROVIDERS), z.boolean())
      })
      .partial(),
    import: z.object({ chesscomUser: short(60), lichessUser: short(60) }).partial(),
    onboarding: z.object({ engineOffered: z.boolean() }).partial()
  })
  .partial()

const viewState = z.object({
  gameId: id.nullable(),
  fen: short(120),
  fenBefore: short(120).nullable(),
  nodeId: short(40),
  ply: z.number().int().nonnegative(),
  lastMoveSan: short(20).nullable(),
  pgnSoFar: short(200_000),
  sideToMove: z.enum(['w', 'b']),
  startFen: short(120),
  headers: z.record(z.string().max(100), z.string().max(2000))
})

export function registerCoreHandlers(ctx: AppContext): void {
  handle('app:info', null, () => ({
    version: app.getVersion(),
    userData: ctx.userData,
    platform: process.platform,
    arch: process.arch,
    isDev: !app.isPackaged
  }))

  handle('app:open-external', z.object({ url: z.string().max(500) }), async ({ url }) => {
    if (!isAllowedExternalUrl(url)) throw new Error('That link is not allowed.')
    await shell.openExternal(url)
  })

  handle('app:push-state', viewState, (s) => {
    ctx.viewState = s
  })

  handle('games:list', null, () => ctx.games.list())
  handle('games:get', z.object({ id }), ({ id }) => ctx.games.get(id))
  handle('games:save', z.object({ game: gameSchema }), async ({ game }) => {
    if (!isValidGameId(game.id)) throw new Error('Invalid game id')
    validateTree(game.tree as unknown as GameTree)
    const s = await ctx.games.save(game as unknown as GameRecord)
    return s ?? summarize(game as unknown as GameRecord)
  })
  handle('games:delete', z.object({ id }), ({ id }) => ctx.games.delete(id))

  handle(
    'import:chesscom',
    z.object({ username: short(60), months: z.number().int().min(1).max(12) }),
    ({ username, months }) => fetchChesscomGames(ctx.http, username, months)
  )
  handle(
    'import:lichess',
    z.object({ username: short(60), max: z.number().int().min(1).max(200) }),
    ({ username, max }) => fetchLichessGames(ctx.http, username, max)
  )
  handle('import:lichess-game', z.object({ idOrUrl: short(200) }), ({ idOrUrl }) =>
    fetchLichessGame(ctx.http, idOrUrl)
  )

  handle('settings:get', null, () => ctx.settings.get())
  handle('settings:set', settingsPatch, async (patch) => {
    const next = mergeSettings(await ctx.settings.get(), patch)
    const t = next.thresholds
    if (!(t.inaccuracy <= t.mistake && t.mistake <= t.blunder)) {
      throw new Error('The thresholds must be in order: inaccuracy <= mistake <= blunder.')
    }
    const saved = await ctx.settings.set(patch)
    nativeTheme.themeSource = saved.appearance.mode
    return saved
  })
}
