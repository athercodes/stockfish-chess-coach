import { z } from 'zod'
import { handle } from './ipc'
import type { AppContext } from './context'
import { probeClaude } from './coach/claude-code'
import { resolveClaude } from './coach/claude-path'
import { AiError } from './ai/types'
import { listProviderModels, providerStatus, saveAndTest } from './ai/setup'
import { keyOrigin } from './ai/registry'
import { AI_PROVIDERS, KEY_PROVIDERS, type AiKeyProvider } from '../shared/ai-providers'

const KEY_PROVIDER_IDS = KEY_PROVIDERS as [AiKeyProvider, ...AiKeyProvider[]]

const id = z.string().regex(/^[A-Za-z0-9_-]{6,64}$/)

export function registerCoachHandlers(ctx: AppContext): void {
  handle(
    'chat:send',
    z.object({
      gameId: id,
      text: z.string().min(1).max(4000),
      nodeId: z.string().min(1).max(40),
      ply: z.number().int().min(0).max(2000),
      fen: z.string().max(120),
      moveLabel: z.string().max(40),
      claudeSessionId: z
        .string()
        .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
        .optional(),
      recent: z
        .array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(8000) }))
        .max(12)
        .optional()
    }),
    (req) => ctx.coach.send(req)
  )

  handle('chat:cancel', z.object({ gameId: id }), ({ gameId }) => ctx.coach.cancel(gameId))

  handle('coach:status', null, async () => {
    if (process.env['CHESS_COACH_COACH_BACKEND'] === 'mock') {
      return { backend: 'mock', ok: true, detail: 'Test coach (no Claude is used).' }
    }
    const s = await ctx.settings.get()
    const backend = s.ai.provider
    if (backend === 'claude-code') {
      const p = await probeClaude(await resolveClaude(s.coach.claudePath))
      return {
        backend,
        ok: p.ok,
        detail: p.detail,
        resolvedPath: p.path,
        init: ctx.coach.lastInit ?? undefined
      }
    }
    return { backend, ...(await providerStatus(ctx.ai)) }
  })

  // ---- "Your AI": keys go in, never out ----
  const aiFail = (e: unknown): never => {
    if (e instanceof AiError) throw new Error(e.message)
    throw e
  }
  const provider = z.enum(AI_PROVIDERS)
  const key = z.string().max(500).optional()
  const url = z.string().max(300).optional()

  handle('ai:status', null, async () => {
    const { ai } = await ctx.settings.get()
    const keys = {} as Record<AiKeyProvider, boolean>
    for (const p of KEY_PROVIDERS) {
      let origin: string | undefined
      if (p === 'custom') {
        try {
          origin = keyOrigin(p, ai)
        } catch {
          origin = ''
        }
      }
      keys[p] = await ctx.secrets.has(p, origin)
    }
    return { keys, encryptionAvailable: ctx.secrets.encryptionAvailable }
  })
  handle('ai:models', z.object({ provider, key, url }), async (req) => {
    try {
      return { models: await listProviderModels(ctx.ai, req) }
    } catch (e) {
      return aiFail(e)
    }
  })
  let testing: AbortController | null = null
  handle('ai:cancel-test', null, () => {
    testing?.abort()
  })
  handle(
    'ai:save-and-test',
    z.object({ provider, key, url, model: z.string().max(200).optional(), consent: z.boolean() }),
    (req) => {
      testing = new AbortController()
      return saveAndTest(ctx.ai, req, testing.signal)
    }
  )
  handle('ai:clear-key', z.object({ provider: z.enum(KEY_PROVIDER_IDS) }), ({ provider }) =>
    ctx.secrets.clear(provider)
  )

  // ---- move descriptions ----
  handle(
    'describe:start',
    z.object({ gameId: id, retry: z.array(z.string().max(40)).max(1000).optional() }),
    ({ gameId, retry }) => ctx.describe.start(gameId, retry)
  )
  handle('describe:cancel', z.object({ gameId: id }), ({ gameId }) => ctx.describe.cancel(gameId))
}
