import { useMemo, useState } from 'react'
import Modal from './Modal'
import { useAppState, setState, toast } from '../state/store'
import { openGame, refreshLibrary, errMsg } from '../state/actions'
import { playerName, readableDate } from '@shared/library'

export default function LibraryDialog(): React.JSX.Element {
  const library = useAppState((s) => s.library)
  const [q, setQ] = useState('')
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const close = (): void => setState({ modal: null })

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return library.filter(
      (g) =>
        !needle ||
        `${g.white} ${g.black} ${g.event} ${g.date} ${readableDate(g.playedAt)} ${g.result}`
          .toLowerCase()
          .includes(needle)
    )
  }, [library, q])

  const open = async (id: string): Promise<void> => {
    try {
      const g = await window.api.invoke('games:get', { id })
      if (!g) return toast('That game could not be found.', 'error')
      openGame(g)
      close()
    } catch (e) {
      toast(`Could not open the game: ${errMsg(e)}`, 'error')
    }
  }

  const del = async (id: string): Promise<void> => {
    try {
      await window.api.invoke('games:delete', { id })
      setConfirmId(null)
      await refreshLibrary()
    } catch (e) {
      toast(`Could not remove the game: ${errMsg(e)}`, 'error')
    }
  }

  return (
    <Modal title="Game library" onClose={close} wide testId="library-dialog">
      <input
        className="search"
        placeholder="Search players, event, date…"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        data-testid="library-search"
      />
      {library.length === 0 ? (
        <div className="empty" data-testid="library-empty">
          <p>Your library is empty.</p>
          <p className="muted small">
            Load a PGN and press <b>Save</b>, or use <b>Import</b> to fetch finished games from
            Chess.com or Lichess.
          </p>
        </div>
      ) : (
        <ul className="list" data-testid="library-list">
          {rows.map((g) => (
            <li key={g.id} className="list-item">
              <button type="button" className="list-row" onClick={() => void open(g.id)}>
                <span className="grow">
                  <b>{playerName(g.white, 'White')}</b> – <b>{playerName(g.black, 'Black')}</b>
                  {g.hasReview && (
                    <span className="tag">{g.oldReview ? 'needs a new review' : 'reviewed'}</span>
                  )}
                </span>
                <span className="muted">
                  {readableDate(g.playedAt) || 'no date'} · {g.result} · {Math.ceil(g.plyCount / 2)}{' '}
                  moves
                  {g.source === 'chesscom'
                    ? ' · Chess.com'
                    : g.source === 'lichess'
                      ? ' · Lichess'
                      : ''}
                </span>
              </button>
              {confirmId === g.id ? (
                <span className="row">
                  <button type="button" className="danger" onClick={() => void del(g.id)}>
                    Remove
                  </button>
                  <button type="button" onClick={() => setConfirmId(null)}>
                    Keep
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="icon-btn"
                  title="Remove from library"
                  aria-label={`Remove ${playerName(g.white, 'White')} – ${playerName(g.black, 'Black')}`}
                  onClick={() => setConfirmId(g.id)}
                >
                  🗑
                </button>
              )}
            </li>
          ))}
          {rows.length === 0 && <li className="muted small pad">No games match “{q}”.</li>}
        </ul>
      )}
    </Modal>
  )
}
