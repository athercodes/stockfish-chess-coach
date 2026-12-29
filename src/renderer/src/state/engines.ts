import type { EngineRecord } from '@shared/engine-types'
import { getState, setState, toast } from './store'
import { errMsg } from './actions'

export async function refreshEngines(): Promise<EngineRecord[]> {
  const engines = await window.api.invoke('engines:list')
  setState({ engines })
  return engines
}

export function subscribeInstallEvents(): () => void {
  return window.api.on('engines:install-progress', (p) => setState({ install: p }))
}

/** Download and install official Stockfish (latest, or a specific release tag). */
export async function installStockfish(tag?: string): Promise<EngineRecord | null> {
  if (getState().install && !['done', 'error'].includes(getState().install?.phase ?? ''))
    return null
  setState({ install: { phase: 'query', message: 'Starting…' } })
  try {
    const rec = await window.api.invoke('engines:install-stockfish', tag ? { tag } : {})
    await refreshEngines()
    toast(`Installed ${rec.name}.`, 'ok')
    return rec
  } catch (e) {
    setState({ install: { phase: 'error', message: errMsg(e) } })
    return null
  }
}

export function formatBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`
  return `${Math.round(n / 1e3)} kB`
}
