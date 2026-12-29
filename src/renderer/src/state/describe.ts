// Move descriptions on the renderer side: start and cancel the job in main, and attach what it sends
// (the renderer stays the only writer of game files).
import { useEffect, useMemo } from 'react'
import { DESCRIBE_PROMPT_VERSION, factsKey, moveFacts } from '@shared/chess/explain'
import { ROOT } from '@shared/chess/game'
import { classifiedReview } from '@shared/chess/review'
import { autoDescribeAllowed } from '@shared/ai-providers'
import type { DescriptionItem, GameRecord } from '@shared/types'
import { getState, setState, toast, useAppState } from './store'
import { errMsg, isSaved, saveNow, updateGame } from './actions'
import { useClassifiedReview } from './review'

/** Games whose run was cancelled or failed: not started again by themselves in this session. */
const stopped = new Set<string>()

export async function startDescribe(gameId: string, retry?: string[]): Promise<void> {
  const { game } = getState()
  try {
    // main reads the stored game, so it must be up to date
    if (game?.id === gameId) await saveNow()
    await window.api.invoke('describe:start', { gameId, ...(retry ? { retry } : {}) })
  } catch (e) {
    setState((s) => {
      const describe = { ...s.describe }
      delete describe[gameId]
      return { describe }
    })
    toast(`Could not ask for descriptions: ${errMsg(e)}`, 'error')
  }
}

export async function cancelDescribe(gameId: string): Promise<void> {
  stopped.add(gameId)
  await window.api.invoke('describe:cancel', { gameId }).catch(() => undefined)
}

/** Starts an automatic run when the settings allow it and something is missing (or out of date). */
export function autoDescribe(game: GameRecord, includeStale: boolean): void {
  const { settings, describe, reviewProgress } = getState()
  if (!autoDescribeAllowed(settings.ai) || stopped.has(game.id)) return
  const state = describe[game.id]?.state
  if (state === 'queued' || state === 'running') return
  // a local model and the engine would share the processor
  if (
    settings.ai.provider === 'ollama' &&
    Object.values(reviewProgress).some((p) => p.state === 'running')
  )
    return
  const review = classifiedReview(game.review, game.tree, settings.thresholds)
  if (!review?.complete) return
  // by presence only: working out every move's facts takes a second on a long game. After a new review
  // the run is started anyway, and main finds what is out of date (or nothing).
  const missing = includeStale || review.moves.some((m) => !game.descriptions?.items[m.nodeId])
  if (!missing) return
  setState((s) => ({
    describe: { ...s.describe, [game.id]: { gameId: game.id, state: 'queued', nodeIds: [] } }
  }))
  void startDescribe(game.id)
}

const merged = (g: GameRecord, items: Record<string, DescriptionItem>): GameRecord => ({
  ...g,
  descriptions: {
    promptVersion: DESCRIBE_PROMPT_VERSION,
    items: { ...g.descriptions?.items, ...items }
  }
})

/** One at a time: two quick results for a game that is not open must not overwrite each other. */
let attaching: Promise<void> = Promise.resolve()

async function attach(gameId: string, items: Record<string, DescriptionItem>): Promise<void> {
  if (getState().game?.id === gameId) return updateGame((g) => merged(g, items))
  if (!isSaved(gameId)) return
  const stored = await window.api.invoke('games:get', { id: gameId })
  if (!stored) return
  // it may have been opened meanwhile
  if (getState().game?.id === gameId) return updateGame((g) => merged(g, items))
  await window.api.invoke('games:save', { game: merged(stored, items) })
  // opened while it was being saved: the open copy needs them too, or its next save drops them
  if (getState().game?.id === gameId) updateGame((g) => merged(g, items))
}

export function subscribeDescribeEvents(): () => void {
  const off1 = window.api.on('describe:progress', (p) => {
    if (p.state === 'cancelled' || p.state === 'error') stopped.add(p.gameId)
    setState((s) => ({ describe: { ...s.describe, [p.gameId]: p } }))
  })
  const off2 = window.api.on('describe:items', ({ gameId, items }) => {
    attaching = attaching
      .then(() => attach(gameId, items))
      .catch((e) => toast(`Could not save the descriptions: ${errMsg(e)}`, 'error'))
  })
  return () => {
    off1()
    off2()
  }
}

/**
 * The facts key of one reviewed move of the open game: a stored text with another key is out of date. Only
 * this move is worked out, because it runs on every step through the game.
 */
export function useFactsKey(nodeId: string): string | undefined {
  const tree = useAppState((s) => s.game?.tree)
  const review = useClassifiedReview()
  return useMemo(() => {
    const i = review?.moves.findIndex((m) => m.nodeId === nodeId) ?? -1
    if (!tree || !review || i < 0) return undefined
    const fen = tree.nodes[tree.nodes[nodeId]?.parent ?? ROOT]?.fen
    return fen ? factsKey(moveFacts(review.moves[i], fen, review.moves[i - 1])) : undefined
  }, [tree, review, nodeId])
}

/**
 * Describes a game by itself when it is opened with a finished review and moves without a description.
 * Deliberately not tied to the thresholds: moving a slider asks nothing.
 */
export function useAutoDescribe(): void {
  const gameId = useAppState((s) => s.game?.id ?? null)
  const ready = useAppState((s) => s.ready)
  const reviewedAt = useAppState((s) => s.game?.review?.createdAt)
  const ai = useAppState((s) => s.settings.ai)
  const reviewing = useAppState((s) =>
    Object.values(s.reviewProgress).some((p) => p.state === 'running')
  )

  useEffect(() => {
    const game = getState().game
    if (ready && game && game.id === gameId) autoDescribe(game, false)
  }, [gameId, ready, reviewedAt, ai, reviewing])
}
