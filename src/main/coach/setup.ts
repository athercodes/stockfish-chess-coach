// Builds the coach: tools, localhost bridge, backends and the service. Called once at start-up.
import { app } from 'electron'
import { promises as fs } from 'fs'
import { join } from 'path'
import type { AppContext } from '../context'
import { SecretStore } from '../secrets'
import { DescribeService, describeModel } from '../ai/describe'
import { readJson, writeJsonAtomic } from '../storage/json-store'
import { DEFAULT_SETTINGS, type InitSummary, type Settings } from '../../shared/types'
import { profileRating } from '../../shared/library'
import { McpBridge } from './bridge'
import { AnthropicApiBackend } from './anthropic-api'
import { ClaudeCodeBackend, runPlainClaude } from './claude-code'
import { FactsCoachBackend } from './facts'
import { activeClient, providerStatus, type AiDeps } from '../ai/setup'
import { baseOverrides, baseUrl } from '../ai/registry'
import { probeClaude } from './claude-code'
import { PROVIDER_INFO } from '../../shared/ai-providers'
import { resolveClaude } from './claude-path'
import { MockBackend } from './mock'
import { CoachService } from './service'
import { ChessTools } from './tools'

/** Where the bundled MCP server lives: next to the app in dev, outside the asar archive when installed. */
export function mcpServerPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'mcp', 'server.cjs')
    : join(app.getAppPath(), 'out', 'mcp', 'server.cjs')
}

export async function setupCoach(ctx: AppContext): Promise<void> {
  ctx.secrets = new SecretStore(ctx.userData)

  // token files from a run that crashed must not linger
  const coachDir = join(ctx.userData, 'coach')
  for (const f of await fs.readdir(coachDir).catch(() => [] as string[])) {
    if (/^mcp-.*\.json$/.test(f))
      await fs.rm(join(coachDir, f), { force: true }).catch(() => undefined)
  }

  // what the AI is told about the student: the rating follows their games unless they typed one
  const studentSettings = async (): Promise<Settings> => {
    const s = await ctx.settings.get()
    const { rating } = profileRating(s.profile, s.import, await ctx.games.list())
    return { ...s, profile: { ...s.profile, rating } }
  }

  const tools = new ChessTools({
    listEngines: () => ctx.engines.list(),
    poolEngine: (rec) => ({
      id: rec.id,
      name: rec.name,
      spawn: () => ctx.engines.spawnFor(rec.id),
      release: (p) => ctx.engines.releaseProcess(p)
    }),
    getLiveView: () => ctx.viewState,
    getGame: (id) => ctx.games.get(id),
    getSettings: () => ctx.settings.get(),
    emitArrows: (arrows) => ctx.emit('board:arrows', { arrows }),
    emitSetPosition: (fen) => ctx.emit('board:set-position', { fen })
  })
  ctx.tools = tools
  ctx.bridge = new McpBridge(tools)
  await ctx.bridge.start()

  const claude = new ClaudeCodeBackend({
    userData: ctx.userData,
    resolve: async () => resolveClaude((await ctx.settings.get()).coach.claudePath),
    bridge: () => ctx.bridge.connection,
    mcpCommand: () => ({ command: process.execPath, script: mcpServerPath() }),
    engineName: async () => {
      const s = await ctx.settings.get()
      return (await ctx.engines.pickDefault(s.defaultEngineId))?.name
    },
    onInit: (i) => {
      ctx.coach.lastInit = i
      void writeJsonAtomic(join(ctx.userData, 'coach-init.json'), i).catch(() => undefined)
    }
  })
  const engineName = async (): Promise<string | undefined> => {
    const s = await ctx.settings.get()
    return (await ctx.engines.pickDefault(s.defaultEngineId))?.name
  }
  const mock = new MockBackend(tools, engineName)
  const overrides = baseOverrides(process.env, app.isPackaged)
  ctx.ai = {
    settings: ctx.settings,
    secrets: ctx.secrets,
    overrides,
    probeClaude: async () =>
      probeClaude(await resolveClaude((await ctx.settings.get()).coach.claudePath))
  } satisfies AiDeps
  ctx.describe = new DescribeService({
    getGame: (id) => ctx.games.get(id),
    getSettings: studentSettings,
    connect: describeModel(ctx.ai, (q) =>
      runPlainClaude(
        {
          userData: ctx.userData,
          resolve: async () => resolveClaude((await ctx.settings.get()).coach.claudePath)
        },
        q
      )
    ),
    onProgress: (p) => ctx.emit('describe:progress', p),
    onItems: (gameId, items) => ctx.emit('describe:items', { gameId, items })
  })
  ctx.onQuit(() => ctx.describe.cancelAll())

  const anthropicBase = overrides.anthropic ?? 'https://api.anthropic.com'
  const api = new AnthropicApiBackend({
    getKey: () => ctx.secrets.get('anthropic', new URL(anthropicBase).origin),
    blocked: async () => {
      const s = await providerStatus(ctx.ai)
      return s.ok ? null : s.detail
    },
    baseUrl: () => baseUrl('anthropic', DEFAULT_SETTINGS.ai, overrides),
    tools,
    engineName
  })

  const facts = new FactsCoachBackend({
    connect: async () => {
      const a = await activeClient(ctx.ai)
      const name = PROVIDER_INFO[a.provider].name
      return { client: a.client, model: a.model, name, provider: a.provider }
    },
    tools,
    engineName
  })

  ctx.coach = new CoachService({
    tools,
    getSettings: studentSettings,
    getGame: (id) => ctx.games.get(id),
    getViewState: () => ctx.viewState,
    emit: (e) => ctx.emit('chat:event', e),
    backendFor: async (s) => {
      if (process.env['CHESS_COACH_COACH_BACKEND'] === 'mock') return mock
      if (s.ai.provider === 'anthropic') return api
      if (s.ai.provider === 'claude-code') return claude
      return facts
    }
  })

  ctx.coach.lastInit = await readJson<InitSummary | null>(
    join(ctx.userData, 'coach-init.json'),
    null
  )

  ctx.onQuit(async () => {
    ctx.coach.cancelAll()
    await ctx.bridge.stop()
    await tools.pool.shutdown(() => undefined)
  })
}
