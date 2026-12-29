import { useEffect, useRef, useState } from 'react'
import { ROOT } from '@shared/chess/game'
import type { ChatMessage } from '@shared/types'
import Markdown from './Markdown'
import { setState, useAppState } from '../state/store'
import { goTo, moveLabel } from '../state/actions'
import { cancelChat, refreshCoachStatus, retryChat, sendChat } from '../state/chat'

const QUICK = [
  'Why was this move bad?',
  'What did I miss here?',
  'What is the plan in this position?',
  'Was my idea reasonable?'
]

function Chip({ m }: { m: ChatMessage }): React.JSX.Element | null {
  const game = useAppState((s) => s.game)
  if (!m.moveLabel) return null
  const exists = !!game?.tree.nodes[m.nodeId]
  return (
    <button
      type="button"
      className="move-chip"
      data-testid="move-chip"
      disabled={!exists}
      title={exists ? 'Jump to this move' : 'This move is no longer in the game'}
      onClick={() => exists && goTo(m.nodeId)}
    >
      {m.nodeId === ROOT ? 'Start' : m.moveLabel}
    </button>
  )
}

function ToolLines({
  tools
}: {
  tools: { name: string; summary: string; done?: boolean }[]
}): React.JSX.Element | null {
  if (!tools.length) return null
  return (
    <ul className="tool-lines" data-testid="tool-lines">
      {tools.map((t, i) => (
        <li key={i} className={t.done === false ? 'running' : ''}>
          <span aria-hidden>{t.done === false ? '⏳' : '✓'}</span> {t.summary || t.name}
        </li>
      ))}
    </ul>
  )
}

export default function ChatPanel(): React.JSX.Element {
  const game = useAppState((s) => s.game)
  const currentId = useAppState((s) => s.currentId)
  const streaming = useAppState((s) => s.streaming)
  const status = useAppState((s) => s.coachStatus)
  const settings = useAppState((s) => s.settings)
  const [text, setText] = useState('')
  const end = useRef<HTMLDivElement>(null)
  const busy = !!streaming && streaming.gameId === game?.id
  // an answer for ANOTHER game is still streaming: the coach can only do one thing at a time
  const busyElsewhere = !!streaming && !busy

  useEffect(() => {
    void refreshCoachStatus()
  }, [settings.ai, settings.coach.claudePath])

  const count = game?.thread.messages.length ?? 0
  useEffect(() => {
    // the log only: scrollIntoView would scroll the stacked layout too and push the input out of sight
    const log = end.current?.parentElement
    if (log) log.scrollTop = log.scrollHeight
  }, [count, streaming?.text, streaming?.tools.length])

  if (!game) {
    return (
      <div className="empty">
        <p className="muted">Open a game to talk to the coach about it.</p>
      </div>
    )
  }

  const label = moveLabel(game, currentId)
  // nothing chosen yet: say so and keep the input off
  const noProvider = status?.backend === 'none'
  const send = (q: string): void => {
    if (!q.trim() || busy || busyElsewhere || noProvider) return
    setText('')
    void sendChat(q).then((ok) => {
      // not sent: the question goes back into the box
      if (!ok) setText((cur) => cur || q)
    })
  }
  const last = game.thread.messages[game.thread.messages.length - 1]
  // a failed answer, or a question that never got one (the window closed while it was asked)
  const retryId =
    last && (last.error || last.role === 'user') && !streaming && game.tree.nodes[last.nodeId]
      ? last.id
      : null
  const retryButton = (id: string): React.JSX.Element => (
    <button
      type="button"
      className="small-btn"
      data-testid="chat-retry"
      onClick={() => void retryChat(id)}
    >
      Retry
    </button>
  )

  return (
    <div className="chat" data-testid="chat-panel">
      {noProvider && (
        <div className="coach-banner" data-testid="coach-setup">
          <div>
            The coach needs an AI. A free Google Gemini key is enough, and other providers work too.
          </div>
          <button type="button" onClick={() => setState({ modal: 'settings' })}>
            Set up your AI
          </button>
        </div>
      )}
      {status && !status.ok && !noProvider && (
        <div className="coach-banner" role="alert" data-testid="coach-banner">
          <div>{status.detail}</div>
          <button type="button" onClick={() => setState({ modal: 'settings' })}>
            Open Settings
          </button>
        </div>
      )}
      <div className="chat-log" data-testid="chat-log">
        {game.thread.messages.length === 0 && !busy && (
          <div className="empty small">
            <p className="muted">
              Ask about the position on the board. The coach sees the game and gets the
              engine&apos;s analysis, and the engine decides what is true.
            </p>
            <div className="quick">
              {QUICK.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => send(q)}
                  disabled={status?.ok === false}
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}
        {game.thread.messages.map((m) => (
          <div
            key={m.id}
            className={`msg ${m.role} ${m.error ? 'err' : ''}`}
            data-testid={`msg-${m.role}`}
          >
            <div className="msg-head">
              <span className="muted small">{m.role === 'user' ? 'You' : 'Coach'}</span>
              <Chip m={m} />
            </div>
            {m.role === 'assistant' ? (
              <>
                {m.tools && m.tools.length > 0 && <ToolLines tools={m.tools} />}
                {m.error ? <div className="error">{m.text}</div> : <Markdown text={m.text} />}
                {m.id === retryId && retryButton(m.id)}
              </>
            ) : (
              <>
                <div className="msg-text">{m.text}</div>
                {m.id === retryId && retryButton(m.id)}
              </>
            )}
          </div>
        ))}
        {busy && streaming && (
          <div className="msg assistant streaming" data-testid="msg-streaming">
            <div className="msg-head">
              <span className="muted small">Coach</span>
            </div>
            <ToolLines tools={streaming.tools} />
            {streaming.text ? <Markdown text={streaming.text} /> : null}
            {streaming.status && (
              <div className="muted small" data-testid="chat-status">
                {streaming.status}
              </div>
            )}
          </div>
        )}
        <div ref={end} />
      </div>
      <div className="composer">
        <div className="muted small">
          Asking about: <b>{label}</b>
        </div>
        <textarea
          data-testid="chat-input"
          value={text}
          rows={3}
          disabled={noProvider}
          placeholder="Ask the coach…  (Enter to send, Shift+Enter for a new line)"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              send(text)
            }
          }}
        />
        {busyElsewhere && (
          <div className="muted small" data-testid="busy-elsewhere">
            The coach is still answering a question about another game. You can ask here when it
            finishes.
          </div>
        )}
        <div className="row end">
          {busy ? (
            <button type="button" data-testid="chat-cancel" onClick={() => void cancelChat()}>
              Stop
            </button>
          ) : (
            <button
              type="button"
              className="primary"
              data-testid="chat-send"
              disabled={!text.trim() || busyElsewhere || noProvider}
              onClick={() => send(text)}
            >
              Send
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
