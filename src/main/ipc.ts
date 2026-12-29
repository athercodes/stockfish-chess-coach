import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { z } from 'zod'
import type { IpcInvokeMap, InvokeChannel } from '../shared/ipc'

export type IpcEnvelope<T> = { ok: true; data: T } | { ok: false; error: string }

type Handler<C extends InvokeChannel> = (
  req: IpcInvokeMap[C]['req'],
  ev: IpcMainInvokeEvent
) => Promise<IpcInvokeMap[C]['res']> | IpcInvokeMap[C]['res']

/** Only frames that load the app's own pages may call IPC. */
function senderAllowed(ev: IpcMainInvokeEvent): boolean {
  const url = ev.senderFrame?.url ?? ''
  const dev = process.env['ELECTRON_RENDERER_URL']
  if (dev && url.startsWith(dev)) return true
  return url.startsWith('file://')
}

export const INVALID_DATA = 'That did not work: some of the data is not in a form the app can use.'

export function friendlyError(e: unknown): string {
  if (e && typeof e === 'object' && 'issues' in e) {
    const issues = (e as { issues: { code?: string; message: string }[] }).issues
    // messages the app wrote itself are readable; the schema library's own are not shown
    const own = issues.find((i) => i.code === 'custom')
    return own ? `Invalid request: ${own.message}.` : INVALID_DATA
  }
  return e instanceof Error ? e.message : String(e)
}

/**
 * Register a typed handler. `schema` validates the renderer's request (pass null for void requests).
 * Results travel in an envelope so errors reach the renderer with a clean message.
 */
export function handle<C extends InvokeChannel>(
  channel: C,
  schema: z.ZodType<IpcInvokeMap[C]['req']> | null,
  fn: Handler<C>
): void {
  ipcMain.handle(channel, async (ev, raw): Promise<IpcEnvelope<IpcInvokeMap[C]['res']>> => {
    if (!senderAllowed(ev)) return { ok: false, error: 'Blocked: request from an untrusted page.' }
    try {
      const req = (schema ? schema.parse(raw) : undefined) as IpcInvokeMap[C]['req']
      return { ok: true, data: await fn(req, ev) }
    } catch (e) {
      return { ok: false, error: friendlyError(e) }
    }
  })
}
