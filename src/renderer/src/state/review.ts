import { useEffect, useMemo } from 'react'
import { mainLine, ROOT } from '@shared/chess/game'
import {
  classifiedReview,
  isOldReview,
  reviewMatchesMainLine,
  worthKeeping
} from '@shared/chess/review'
import type { ReviewData, ReviewMode } from '@shared/types'
import { getState, setState, toast, useAppState } from './store'
import { errMsg, isSaved, saveNow, updateGame } from './actions'
import { autoDescribe } from './describe'

export interface ReviewOptions {
  engineId: string
  mode: ReviewMode
  nodes: number
  depth: number
  movetimeMs: number
}

export async function startReview(o: ReviewOptions): Promise<void> {
  const { game } = getState()
  if (!game) return
  const ids = mainLine(game.tree)
  if (ids.length === 0) return toast('There are no moves to review.', 'error')
  // the result is stored with the game, so the game must be in the library first
  if (!isSaved(game.id)) await saveNow()
  try {
    await window.api.invoke('review:start', {
      gameId: game.id,
      engineId: o.engineId,
      mode: o.mode,
      nodes: o.nodes,
      depth: o.depth,
      movetimeMs: o.movetimeMs,
      startFen: game.tree.startFen,
      moves: ids.map((id) => ({ nodeId: id, uci: game.tree.nodes[id].uci }))
    })
  } catch (e) {
    toast(`Could not start the review: ${errMsg(e)}`, 'error')
  }
}

/** Games the automatic review has already started (or the user cancelled): never started twice per session. */
const autoTried = new Set<string>()

export async function cancelReview(): Promise<void> {
  const { game } = getState()
  if (!game) return
  autoTried.add(game.id) // a review the user cancelled is not started again by itself
  await window.api.invoke('review:cancel', { gameId: game.id }).catch(() => undefined)
}

/** Attach a finished review to its game (open now, or stored in the library). */
async function attachReview(gameId: string, review: ReviewData): Promise<void> {
  const open = getState().game
  if (open && open.id === gameId) {
    if (!reviewMatchesMainLine(review, open.tree)) {
      toast('The game was edited while it was being reviewed, so the result was discarded.', 'info')
      return
    }
    if (worthKeeping(review, open.review)) {
      updateGame((g) => ({ ...g, review }))
      const next = getState().game
      if (next) autoDescribe(next, true)
    }
    return
  }
  // the user switched games while the review ran: update the stored copy
  try {
    const stored = await window.api.invoke('games:get', { id: gameId })
    if (
      stored &&
      reviewMatchesMainLine(review, stored.tree) &&
      worthKeeping(review, stored.review)
    ) {
      await window.api.invoke('games:save', { game: { ...stored, review } })
      autoDescribe({ ...stored, review }, true)
    }
  } catch (e) {
    toast(`Could not save the review: ${errMsg(e)}`, 'error')
  }
}

export function subscribeReviewEvents(): () => void {
  const off1 = window.api.on('review:progress', (p) => {
    setState((s) => ({ reviewProgress: { ...s.reviewProgress, [p.gameId]: p } }))
    if (p.state === 'error') toast(`Review failed: ${p.error ?? 'unknown error'}`, 'error')
  })
  const off2 = window.api.on('review:done', ({ gameId, review }) => {
    void attachReview(gameId, review)
  })
  return () => {
    off1()
    off2()
  }
}

/** Node id for a position index of the main line (0 = start position). */
export function nodeForIndex(index: number): string | null {
  const { game } = getState()
  if (!game) return null
  if (index <= 0) return ROOT
  return mainLine(game.tree)[index - 1] ?? null
}

/**
 * The open game's review with moves classified by the CURRENT thresholds (settings can change at any
 * time). Undefined when there is none, or it is old or out of date: nothing of it may be shown then.
 */
export function useClassifiedReview(): ReviewData | undefined {
  const review = useAppState((s) => s.game?.review)
  const tree = useAppState((s) => s.game?.tree)
  const thresholds = useAppState((s) => s.settings.thresholds)
  return useMemo(
    () => (tree ? classifiedReview(review, tree, thresholds) : undefined),
    [review, tree, thresholds]
  )
}

/**
 * Reviews a game by itself when it is opened and has no usable review (none, out of date, or made by an
 * older version). One review at a time: if another game is being reviewed, this waits for it. A review
 * the user cancelled is left alone, and editing a game never starts one.
 */
export function useAutoReview(): void {
  const gameId = useAppState((s) => s.game?.id ?? null)
  const ready = useAppState((s) => s.ready)
  const auto = useAppState((s) => s.settings.review.auto)
  const engines = useAppState((s) => s.engines)
  const anyRunning = useAppState((s) =>
    Object.values(s.reviewProgress).some((p) => p.state === 'running')
  )
  const hasReview = useAppState((s) => !!s.game?.review)

  useEffect(() => {
    if (!ready || !auto || !gameId || anyRunning) return
    if (autoTried.has(gameId)) return
    const st = getState()
    const game = st.game
    if (!game || game.id !== gameId) return
    const enabled = st.engines.filter((e) => e.enabled)
    if (enabled.length === 0) return
    const ids = mainLine(game.tree)
    if (ids.length < 2) return
    const r = game.review
    if (r && reviewMatchesMainLine(r, game.tree)) {
      // already reviewed completely in the current format: nothing to do (an interrupted or older review is redone)
      if (r.complete && !isOldReview(r)) return
    }
    autoTried.add(gameId)
    const eng = enabled.find((e) => e.id === st.settings.defaultEngineId)?.id ?? enabled[0].id
    const rv = st.settings.review
    void startReview({
      engineId: eng,
      mode: rv.mode,
      nodes: rv.nodes,
      depth: rv.depth,
      movetimeMs: rv.movetimeMs
    })
  }, [gameId, ready, auto, engines, anyRunning, hasReview])
}
