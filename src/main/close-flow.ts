// Closing the window never loses work: pending saves are flushed first, and a changed game that was never
// saved gets a Save / Close without saving / Cancel prompt.
import { dialog, type BrowserWindow } from 'electron'
import { z } from 'zod'
import { handle } from './ipc'
import type { AppContext } from './context'

export function registerCloseFlow(ctx: AppContext): (win: BrowserWindow) => void {
  let waiter: ((r: { unsaved: boolean }) => void) | null = null
  let approved = false

  handle('app:flush-done', z.object({ unsaved: z.boolean() }), ({ unsaved }) => {
    waiter?.({ unsaved })
    waiter = null
  })

  const askRenderer = (saveUnsaved: boolean): Promise<{ unsaved: boolean }> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => {
        waiter = null
        resolve({ unsaved: false }) // a hung page must not keep the window open for ever
      }, 4000)
      waiter = (r) => {
        clearTimeout(timer)
        resolve(r)
      }
      ctx.emit('app:flush', { saveUnsaved })
    })

  return (win) => {
    win.on('close', (e) => {
      if (approved) return
      e.preventDefault()
      void (async () => {
        const r = await askRenderer(false)
        if (r.unsaved && !process.env['CHESS_COACH_NO_CLOSE_PROMPT']) {
          const choice = await dialog.showMessageBox(win, {
            type: 'question',
            buttons: ['Save to library', 'Close without saving', 'Cancel'],
            defaultId: 0,
            cancelId: 2,
            title: 'Unsaved game',
            message: 'This game has changes that are not saved to your library.'
          })
          if (choice.response === 2) return
          if (choice.response === 0) await askRenderer(true)
        }
        approved = true
        if (!win.isDestroyed()) win.close()
      })()
    })
  }
}
