import { useRef, useState } from 'react'
import type { ParsedGame } from '@shared/chess/game'
import { mainLine } from '@shared/chess/game'
import { playerName } from '@shared/library'
import Modal from './Modal'
import { openParsedGame, parseText, errMsg } from '../state/actions'
import { setState } from '../state/store'

const moveCount = (g: ParsedGame): string => {
  const n = Math.ceil(mainLine(g.tree).length / 2)
  return `${n} ${n === 1 ? 'move' : 'moves'}`
}

export default function LoadDialog(): React.JSX.Element {
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [games, setGames] = useState<ParsedGame[] | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const close = (): void => setState({ modal: null })

  const load = (raw: string): void => {
    setError('')
    try {
      const r = parseText(raw)
      if ('opened' in r) return close()
      if (r.games.length === 1) {
        openParsedGame(r.games[0])
        close()
      } else setGames(r.games)
    } catch (e) {
      setError(errMsg(e))
    }
  }

  const onFile = async (f: File | undefined): Promise<void> => {
    if (!f) return
    if (f.size > 20_000_000) return setError('That file is too large (limit 20 MB).')
    const t = await f.text()
    setText(t)
    load(t)
  }

  return (
    <Modal title="Load a game or position" onClose={close} wide testId="load-dialog">
      {games ? (
        <div>
          <p>
            This text contains {games.length} games. Pick one to open (you can import them all from
            the Library).
          </p>
          <ul className="list" data-testid="game-choices">
            {games.map((g, i) => (
              <li key={i}>
                <button
                  type="button"
                  className="list-row"
                  onClick={() => {
                    openParsedGame(g)
                    close()
                  }}
                >
                  <span>
                    {playerName(g.headers['White'], 'White')} –{' '}
                    {playerName(g.headers['Black'], 'Black')}
                  </span>
                  <span className="muted">
                    {g.headers['Date'] ?? ''} · {g.result} · {moveCount(g)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <>
          <p className="muted small">
            Paste a PGN (with or without headers, comments and variations) or a FEN. This app is for
            studying finished games, not for use during a live game.
          </p>
          <textarea
            data-testid="pgn-input"
            className="paste"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={
              '[Event "…"]\n\n1. e4 e5 2. Nf3 Nc6 …\n\nor a FEN: rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
            }
            spellCheck={false}
            autoFocus
          />
          {error && (
            <div className="error" role="alert" data-testid="load-error">
              {error}
            </div>
          )}
          <div className="row end">
            <input
              ref={fileRef}
              type="file"
              accept=".pgn,.txt,text/plain"
              hidden
              onChange={(e) => void onFile(e.target.files?.[0])}
            />
            <button type="button" onClick={() => fileRef.current?.click()}>
              Open .pgn file…
            </button>
            <button
              type="button"
              className="primary"
              data-testid="load-btn"
              onClick={() => load(text)}
            >
              Load
            </button>
          </div>
        </>
      )}
    </Modal>
  )
}
