import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { EVENT_CHANNELS, INVOKE_CHANNELS, type ChessApi } from '../shared/ipc'

// A minimal, typed bridge. The renderer can only call channels listed in INVOKE_CHANNELS
// and listen to channels in EVENT_CHANNELS. No ipcRenderer, fs or child_process is exposed.
const api: ChessApi = {
  async invoke(channel, ...args) {
    if (!Object.prototype.hasOwnProperty.call(INVOKE_CHANNELS, channel)) {
      throw new Error(`Unknown channel: ${String(channel)}`)
    }
    const res = (await ipcRenderer.invoke(channel, args[0])) as
      { ok: true; data: never } | { ok: false; error: string }
    if (!res.ok) throw new Error(res.error)
    return res.data
  },
  on(channel, cb) {
    if (!Object.prototype.hasOwnProperty.call(EVENT_CHANNELS, channel)) {
      throw new Error(`Unknown event: ${String(channel)}`)
    }
    const listener = (_e: IpcRendererEvent, payload: unknown): void => cb(payload as never)
    ipcRenderer.on(channel, listener)
    return () => {
      ipcRenderer.removeListener(channel, listener)
    }
  }
}

contextBridge.exposeInMainWorld('api', api)
