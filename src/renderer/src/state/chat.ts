import { ROOT, pgnUpTo } from '@shared/chess/game'
import type { ChatMessage, GameRecord } from '@shared/types'
import type { ChatEvent } from '@shared/ipc'
import { getState, setState, toast } from './store'
import { errMsg, goTo, isSaved, moveLabel, saveNow, updateGame } from './actions'

const api = (): Window['api'] => window.api

/** Add messages to a game's thread: the open game, or the stored copy of another game. */
async function mutateThread(gameId: string, fn: (g: GameRecord) => GameRecord): Promise<void> {
  const open = getState().game
  if (open && open.id === gameId) {
    updateGame(fn)
    return
  }
  try {
    const stored = await api().invoke('games:get', { id: gameId })
    if (stored) await api().invoke('games:save', { game: fn(stored) })
  } catch (e) {
    toast(`Could not save the chat: ${errMsg(e)}`, 'error')
  }
}

export function thinking(): boolean {
  return getState().streaming !== null
}

/**
 * Ask the coach about the position on the board. The question is shown at once; if it cannot be sent
 * it is taken back and false is returned. `retry` asks an already listed question again.
 */
export async function sendChat(text: string, retry?: ChatMessage): Promise<boolean> {
  const q = text.trim()
  const { game, currentId } = getState()
  if (!q || !game || thinking()) return false
  const node = game.tree.nodes[currentId]
  if (!node) return false
  const label = moveLabel(game, currentId)
  const at = retry ? game.thread.messages.findIndex((m) => m.id === retry.id) : -1
  const earlier = at >= 0 ? game.thread.messages.slice(0, at) : game.thread.messages
  const recent = earlier
    .filter((m) => !m.error)
    .slice(-8)
    .map((m) => ({ role: m.role, text: m.text }))
  const provisional: ChatMessage = {
    id: `pending-${Date.now()}`,
    role: 'user',
    text: q,
    ply: node.ply,
    nodeId: node.id,
    fen: node.fen,
    moveLabel: label,
    createdAt: new Date().toISOString()
  }
  const setMessages = (fn: (m: ChatMessage[]) => ChatMessage[]): Promise<void> =>
    mutateThread(game.id, (g) => ({
      ...g,
      thread: { ...g.thread, messages: fn(g.thread.messages) }
    }))
  // events can arrive before chat:send resolves: show the thinking state right away and adopt the id later
  setState({
    streaming: {
      gameId: game.id,
      messageId: '',
      text: '',
      status: 'thinking…',
      tools: [],
      about: { nodeId: node.id, ply: node.ply, fen: node.fen, moveLabel: label }
    }
  })
  try {
    // the thread is saved with the game, so the game must be in the library
    if (!isSaved(game.id)) await saveNow()
    // the question goes into the thread first, so a fast answer can never land above it
    if (!retry) await setMessages((m) => [...m, provisional])
    // make sure main has the exact position the user is looking at
    await api().invoke('app:push-state', {
      gameId: game.id,
      fen: node.fen,
      fenBefore: node.parent ? game.tree.nodes[node.parent].fen : null,
      nodeId: node.id,
      ply: node.ply,
      lastMoveSan: node.id === ROOT ? null : node.san,
      pgnSoFar: pgnUpTo(game.tree, node.id),
      sideToMove: node.fen.split(' ')[1] === 'b' ? 'b' : 'w',
      startFen: game.tree.startFen,
      headers: game.headers
    })
    const res = await api().invoke('chat:send', {
      gameId: game.id,
      text: q,
      nodeId: node.id,
      ply: node.ply,
      fen: node.fen,
      moveLabel: label,
      claudeSessionId: game.thread.claudeSessionId,
      recent
    })
    // adopt the real message id (events that arrived earlier were already accepted)
    setState((st) => ({
      streaming: st.streaming ? { ...st.streaming, messageId: res.assistantId } : st.streaming
    }))
    if (!retry)
      await setMessages((m) => m.map((x) => (x.id === provisional.id ? res.userMessage : x)))
    return true
  } catch (e) {
    setState({ streaming: null })
    if (!retry) await setMessages((m) => m.filter((x) => x.id !== provisional.id))
    toast(errMsg(e), 'error')
    return false
  }
}

/**
 * Ask the question behind a failed answer again, about the same position, without listing it twice.
 * `id` is the error message, or a last question that never got a reply.
 */
export async function retryChat(id: string): Promise<void> {
  const game = getState().game
  if (!game || thinking()) return
  const i = game.thread.messages.findIndex((m) => m.id === id)
  const found = game.thread.messages[i]
  const unanswered = found?.role === 'user' && i === game.thread.messages.length - 1
  const question = unanswered ? found : game.thread.messages[i - 1]
  const failed = unanswered ? undefined : found
  if (!unanswered && (!failed?.error || question?.role !== 'user')) return
  if (!question) return
  if (!game.tree.nodes[question.nodeId]) {
    toast('That move is no longer in the game.', 'error')
    return
  }
  goTo(question.nodeId)
  if (!failed) {
    await sendChat(question.text, question)
    return
  }
  const without = (m: ChatMessage[]): ChatMessage[] => m.filter((x) => x.id !== id)
  await mutateThread(game.id, (g) => ({
    ...g,
    thread: { ...g.thread, messages: without(g.thread.messages) }
  }))
  // could not even be sent: keep the error (and its Retry button)
  if (!(await sendChat(question.text, question)))
    await mutateThread(game.id, (g) => ({
      ...g,
      thread: { ...g.thread, messages: [...without(g.thread.messages), failed] }
    }))
}

export async function cancelChat(): Promise<void> {
  const s = getState().streaming
  if (!s) return
  await api()
    .invoke('chat:cancel', { gameId: s.gameId })
    .catch(() => undefined)
}

function assistantMessage(
  ev: ChatEvent,
  text: string,
  extra: Partial<ChatMessage> = {}
): ChatMessage {
  const s = getState().streaming
  // an answer belongs to the move the question was about (remembered when the question was sent)
  const about = s?.about
  return {
    id: ev.messageId,
    role: 'assistant',
    text,
    ply: about?.ply ?? 0,
    nodeId: about?.nodeId ?? ROOT,
    fen: about?.fen ?? '',
    moveLabel: about?.moveLabel ?? '',
    createdAt: new Date().toISOString(),
    tools: s?.tools.map((t) => ({ name: t.name.replace(/^mcp__chess__/, ''), summary: t.summary })),
    ...extra
  }
}

export function onChatEvent(ev: ChatEvent): void {
  let s = getState().streaming
  if (!s) return
  if (s.messageId === '') {
    // the answer started before chat:send returned: adopt its id
    s = { ...s, messageId: ev.messageId }
    setState({ streaming: s })
  } else if (s.messageId !== ev.messageId) return
  switch (ev.kind) {
    case 'status':
      setState({ streaming: { ...s, status: ev.text } })
      break
    case 'delta':
      setState({ streaming: { ...s, text: s.text + ev.text, status: '' } })
      break
    case 'tool': {
      if (ev.state === 'start') {
        setState({
          streaming: {
            ...s,
            tools: [...s.tools, { name: ev.name, summary: ev.summary, done: false }]
          }
        })
      } else {
        const i = s.tools.findIndex((t) => t.name === ev.name && !t.done)
        if (i >= 0) {
          const tools = s.tools.map((t, k) => (k === i ? { ...t, done: true } : t))
          setState({ streaming: { ...s, tools } })
        }
      }
      break
    }
    case 'done': {
      const msg = assistantMessage(ev, ev.text || s.text)
      setState({ streaming: null })
      void mutateThread(s.gameId, (g) => ({
        ...g,
        thread: {
          messages: [...g.thread.messages, msg],
          claudeSessionId: ev.claudeSessionId ?? g.thread.claudeSessionId
        }
      }))
      break
    }
    case 'error': {
      const cancelled = ev.text === 'Cancelled.'
      const partial = s.text.trim()
      const stopped = cancelled && !partial
      // built before the streaming state is cleared: it holds the move, position and tools
      const msg = assistantMessage(
        ev,
        stopped
          ? 'Stopped before an answer arrived.'
          : cancelled
            ? `${partial}\n\n(cancelled)`
            : partial
              ? `${partial}\n\n${ev.text}`
              : ev.text,
        { error: stopped || !cancelled }
      )
      setState({ streaming: null })
      void mutateThread(s.gameId, (g) => ({
        ...g,
        thread: { ...g.thread, messages: [...g.thread.messages, msg] }
      }))
      break
    }
  }
}

export async function refreshCoachStatus(): Promise<void> {
  try {
    const r = await api().invoke('coach:status')
    setState({ coachStatus: { ok: r.ok, detail: r.detail, backend: r.backend } })
  } catch {
    setState({ coachStatus: null })
  }
}

/** Board events from Claude's tools. */
export function subscribeBoardEvents(): () => void {
  const off1 = api().on('board:arrows', ({ arrows }) => setState({ arrows }))
  const off2 = api().on('board:set-position', ({ fen }) => {
    const g = getState().game
    if (!g) return
    const key = fen.split(' ').slice(0, 4).join(' ')
    const node = Object.values(g.tree.nodes).find(
      (n) => n.fen.split(' ').slice(0, 4).join(' ') === key
    )
    if (node) goTo(node.id)
  })
  const off3 = api().on('chat:event', onChatEvent)
  return () => {
    off1()
    off2()
    off3()
  }
}
