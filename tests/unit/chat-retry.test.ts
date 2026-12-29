// The renderer's chat state: the question is listed once, stays on failure, and Retry asks it again.
import { beforeEach, describe, expect, it } from 'vitest'
import { gameFromPgn } from './chat-fixture'
import { onChatEvent, retryChat, sendChat } from '../../src/renderer/src/state/chat'
import { getState, setState } from '../../src/renderer/src/state/store'

import type { ChatEvent, ChessApi } from '../../src/shared/ipc'

declare global {
  interface Window {
    api: ChessApi
  }
}

let sent: { text: string; nodeId: string; recent: { text: string }[] }[] = []
let refuse = false
/** events sent for the next question; null: an error first, then an answer */
let reply: Record<string, unknown>[] | null = null

beforeEach(() => {
  sent = []
  refuse = false
  reply = null
  let n = 0
  ;(globalThis as { window?: unknown }).window = {
    setTimeout,
    clearTimeout,
    api: {
      invoke: async (channel: string, req: never) => {
        if (channel !== 'chat:send') return undefined
        if (refuse) throw new Error('The coach is busy.')
        sent.push(req)
        n++
        const r = req as { text: string; nodeId: string }
        // an answer that arrives before chat:send resolves
        const events = reply ?? [
          n === 1
            ? { kind: 'error', text: 'Rate limited.' }
            : { kind: 'done', text: 'Because of Qxf7#.' }
        ]
        for (const e of events)
          onChatEvent({ gameId: 'game-abcdef', messageId: `a${n}`, ...e } as ChatEvent)
        return {
          assistantId: `a${n}`,
          userMessage: { id: `u${n}`, role: 'user', text: r.text, nodeId: r.nodeId }
        }
      }
    }
  }
  const game = gameFromPgn()
  setState({ game, currentId: game.lastId, streaming: null, library: [{ id: game.id }] as never })
})

const thread = (): string[] => getState().game!.thread.messages.map((m) => `${m.role}:${m.text}`)

describe('a failed question', () => {
  it('stays listed above its error, and Retry answers it without listing it twice', async () => {
    const asked = getState().currentId
    expect(await sendChat('why?')).toBe(true)
    expect(thread()).toEqual(['user:why?', 'assistant:Rate limited.'])
    setState({ currentId: 'root' })
    await retryChat('a1')
    expect(thread()).toEqual(['user:why?', 'assistant:Because of Qxf7#.'])
    expect(sent[1]).toMatchObject({ text: 'why?', nodeId: asked, recent: [] })
  })

  it('keeps its move, position and tools on the error', async () => {
    reply = [
      { kind: 'tool', name: 'analyze_position', summary: 'Analysed', state: 'start' },
      { kind: 'error', text: 'Rate limited.' }
    ]
    const asked = getState().game!.tree.nodes[getState().currentId]
    await sendChat('why?')
    const m = getState().game!.thread.messages[1]
    expect(m).toMatchObject({ error: true, nodeId: asked.id, fen: asked.fen, ply: asked.ply })
    expect(m.moveLabel).not.toBe('')
    expect(m.tools).toEqual([{ name: 'analyze_position', summary: 'Analysed' }])
  })

  it('stopped before any text gets an error reply that can be retried', async () => {
    reply = [{ kind: 'error', text: 'Cancelled.' }]
    await sendChat('why?')
    expect(thread()).toEqual(['user:why?', 'assistant:Stopped before an answer arrived.'])
    expect(getState().game!.thread.messages[1].error).toBe(true)
    reply = null
    await retryChat('a1')
    expect(thread()).toEqual(['user:why?', 'assistant:Because of Qxf7#.'])
  })

  it('stopped with partial text keeps it, marked cancelled and not as an error', async () => {
    reply = [
      { kind: 'delta', text: 'Because' },
      { kind: 'error', text: 'Cancelled.' }
    ]
    await sendChat('why?')
    expect(thread()).toEqual(['user:why?', 'assistant:Because\n\n(cancelled)'])
    expect(getState().game!.thread.messages[1].error).toBe(false)
  })

  it('a last question with no reply can be retried, without listing it twice', async () => {
    reply = []
    await sendChat('why?')
    setState({ streaming: null, currentId: 'root' })
    expect(thread()).toEqual(['user:why?'])
    reply = null
    await retryChat('u1')
    expect(thread()).toEqual(['user:why?', 'assistant:Because of Qxf7#.'])
    expect(sent[1]).toMatchObject({ text: 'why?', recent: [] })
  })

  it('an unanswered question stays when the retry cannot be sent', async () => {
    reply = []
    await sendChat('why?')
    setState({ streaming: null })
    refuse = true
    await retryChat('u1')
    expect(thread()).toEqual(['user:why?'])
  })

  it('that cannot be sent at all is taken back so it returns to the input', async () => {
    refuse = true
    expect(await sendChat('why?')).toBe(false)
    expect(thread()).toEqual([])
  })
})
