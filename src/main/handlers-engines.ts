import { dialog } from 'electron'
import { z } from 'zod'
import { handle } from './ipc'
import type { AppContext } from './context'

const id = z.string().regex(/^[A-Za-z0-9._-]{1,80}$/)

export function registerEngineHandlers(ctx: AppContext): void {
  handle('engines:list', null, () => ctx.engines.list())
  handle('engines:releases', null, () => ctx.engines.releases())

  handle(
    'engines:install-stockfish',
    z.object({
      tag: z
        .string()
        .regex(/^[A-Za-z0-9._-]{1,60}$/)
        .optional()
    }),
    ({ tag }) => ctx.engines.installStockfish(tag, (p) => ctx.emit('engines:install-progress', p))
  )

  handle(
    'engines:add',
    z.object({ path: z.string().min(1).max(1000), name: z.string().max(80).optional() }),
    ({ path, name }) => ctx.engines.addByPath(path, name)
  )

  handle('engines:pick-file', null, async () => {
    const win = ctx.getWindow()
    const opts: Electron.OpenDialogOptions = {
      title: 'Choose a UCI engine program',
      properties: ['openFile'],
      filters:
        process.platform === 'win32'
          ? [
              { name: 'Programs', extensions: ['exe'] },
              { name: 'All files', extensions: ['*'] }
            ]
          : [{ name: 'All files', extensions: ['*'] }]
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0]
  })

  handle('engines:set-enabled', z.object({ id, enabled: z.boolean() }), ({ id, enabled }) =>
    ctx.engines.setEnabled(id, enabled)
  )
  handle('engines:rename', z.object({ id, name: z.string().min(1).max(80) }), ({ id, name }) =>
    ctx.engines.rename(id, name)
  )
  handle('engines:remove', z.object({ id }), ({ id }) => ctx.engines.remove(id))
  handle('engines:get-options', z.object({ id }), ({ id }) => ctx.engines.getOptions(id))
  handle(
    'engines:set-option',
    z.object({ id, name: z.string().min(1).max(100), value: z.string().max(2000) }),
    ({ id, name, value }) => ctx.engines.setOption(id, name, value)
  )

  handle(
    'analysis:start',
    z.object({
      panelId: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
      engineId: id,
      fen: z.string().max(120),
      multipv: z.number().int().min(1).max(10),
      depth: z.number().int().min(1).max(60).optional()
    }),
    (req) => ctx.engines.startAnalysis(req)
  )
  handle(
    'review:start',
    z.object({
      gameId: z.string().regex(/^[A-Za-z0-9_-]{6,64}$/),
      engineId: id,
      mode: z.enum(['nodes', 'depth', 'time']),
      nodes: z.number().int().min(1000).max(100_000_000),
      depth: z.number().int().min(1).max(60),
      movetimeMs: z.number().int().min(50).max(120000),
      startFen: z.string().max(120),
      moves: z
        .array(
          z.object({
            nodeId: z.string().max(40),
            uci: z.string().regex(/^[a-h][1-8][a-h][1-8][qrbn]?$/)
          })
        )
        .max(1000)
    }),
    (req) => ctx.reviews.start(req)
  )
  handle('review:cancel', z.object({ gameId: z.string().max(64) }), ({ gameId }) =>
    ctx.reviews.cancel(gameId)
  )
  handle('analysis:stop', z.object({ panelId: z.string().max(40) }), ({ panelId }) =>
    ctx.engines.stopAnalysis(panelId)
  )
}
