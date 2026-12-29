import { useEffect, useRef } from 'react'
import { gameStatus, sideToMove } from '@shared/chess/game'
import { positionVerdict, reviewMatchesMainLine } from '@shared/chess/review'
import type { BoardArrow } from '@shared/ipc'
import { getState, setState, toast, useAppState } from './store'
import { errMsg } from './actions'

let seq = 0
export function newPanelId(): string {
  return `p${Date.now().toString(36)}${++seq}`
}

export function addPanel(engineId?: string): void {
  const s = getState()
  const eng = engineId ?? s.engines.find((e) => e.enabled)?.id
  if (!eng) return
  setState({
    panels: [...s.panels, { id: newPanelId(), engineId: eng, multipv: s.settings.analysis.multipv }]
  })
}

export function removePanel(id: string): void {
  setState((s) => ({ panels: s.panels.filter((p) => p.id !== id) }))
  void window.api.invoke('analysis:stop', { panelId: id }).catch(() => undefined)
}

export function updatePanel(
  id: string,
  patch: Partial<{ engineId: string; multipv: number }>
): void {
  setState((s) => ({ panels: s.panels.map((p) => (p.id === id ? { ...p, ...patch } : p)) }))
}

export function subscribeAnalysisEvents(): () => void {
  return window.api.on('analysis:update', (u) => {
    setState((s) => ({ analysis: { ...s.analysis, [u.panelId]: u } }))
  })
}

/** Arrows for the engine's best lines of the first panel (green = best, blue = alternatives). */
export function engineArrows(): BoardArrow[] {
  const s = getState()
  const node = s.game?.tree.nodes[s.currentId]
  if (!node || !s.settings.analysis.showArrows || !s.analysisOn) return []
  if (s.settings.analysis.lineStyle === 'marks') return []
  const first = s.panels[0]
  const u = first ? s.analysis[first.id] : undefined
  if (!u || u.fen !== node.fen) return []
  const out: BoardArrow[] = []
  u.lines.slice(0, 3).forEach((l, i) => {
    const m = l.pvUci[0]
    if (m && m.length >= 4)
      out.push({ from: m.slice(0, 2), to: m.slice(2, 4), color: i === 0 ? 'green' : 'blue' })
  })
  return out
}

/** Runs live analysis for every panel whenever the position, panels or settings change. */
export function useAnalysisController(): void {
  const fen = useAppState((s) => s.game?.tree.nodes[s.currentId]?.fen ?? null)
  const panels = useAppState((s) => s.panels)
  const engines = useAppState((s) => s.engines)
  const analysisOn = useAppState((s) => s.analysisOn)
  const analysis = useAppState((s) => s.analysis)
  const review = useAppState((s) => s.game?.review)
  const currentId = useAppState((s) => s.currentId)
  const defaultEngineId = useAppState((s) => s.settings.defaultEngineId)
  const multipvDefault = useAppState((s) => s.settings.analysis.multipv)
  const running = useRef(new Set<string>())

  // one panel with the default engine as soon as an engine exists
  useEffect(() => {
    if (panels.length > 0) return
    const def =
      engines.find((e) => e.id === defaultEngineId && e.enabled) ?? engines.find((e) => e.enabled)
    if (def) setState({ panels: [{ id: newPanelId(), engineId: def.id, multipv: multipvDefault }] })
  }, [engines, panels.length, defaultEngineId, multipvDefault])

  // a changed default number of lines applies to the panels that are already open too
  const lastMultipv = useRef(multipvDefault)
  useEffect(() => {
    if (lastMultipv.current === multipvDefault) return
    lastMultipv.current = multipvDefault
    setState((s) => ({ panels: s.panels.map((p) => ({ ...p, multipv: multipvDefault })) }))
  }, [multipvDefault])

  // drop panels whose engine was removed or disabled
  useEffect(() => {
    const ok = new Set(engines.filter((e) => e.enabled).map((e) => e.id))
    const keep = panels.filter((p) => ok.has(p.engineId))
    if (keep.length !== panels.length) {
      for (const p of panels)
        if (!ok.has(p.engineId))
          void window.api.invoke('analysis:stop', { panelId: p.id }).catch(() => undefined)
      setState({ panels: keep })
    }
  }, [engines, panels])

  // (re)start analysis, debounced so rapid arrow-key navigation only searches where it lands
  useEffect(() => {
    if (!fen || !analysisOn || panels.length === 0) {
      for (const id of running.current)
        void window.api.invoke('analysis:stop', { panelId: id }).catch(() => undefined)
      running.current.clear()
      return
    }
    const t = setTimeout(() => {
      for (const p of panels) {
        running.current.add(p.id)
        window.api
          .invoke('analysis:start', {
            panelId: p.id,
            engineId: p.engineId,
            fen,
            multipv: p.multipv
          })
          .catch((e) => toast(`Analysis problem: ${errMsg(e)}`, 'error'))
      }
    }, 150)
    return () => clearTimeout(t)
  }, [fen, analysisOn, panels])

  // eval bar: the review's value on a reviewed position, else the first panel's live result
  useEffect(() => {
    if (!fen) return setState({ evalScore: null })
    const st = gameStatus(fen)
    if (st.checkmate)
      return setState({ evalScore: { cp: sideToMove(fen) === 'b' ? 100000 : -100000 } })
    if (st.stalemate || st.draw) return setState({ evalScore: { cp: 0 } })
    const g = getState().game
    const stored = g?.review && reviewMatchesMainLine(g.review, g.tree) ? g.review : undefined
    const verdict = positionVerdict(stored, getState().currentId)
    if (verdict) return setState({ evalScore: verdict.score })
    const first = panels[0]
    const u = first ? analysis[first.id] : undefined
    if (u && u.fen === fen && u.lines[0]) return setState({ evalScore: u.lines[0].score })
    if (!analysisOn || !u || u.fen !== fen) setState({ evalScore: null })
  }, [fen, panels, analysis, analysisOn, review, currentId])
}
