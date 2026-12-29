import { useState } from 'react'
import type { ImportCandidate } from '@shared/types'
import { parseGames } from '@shared/chess/game'
import { playerName, readableDate } from '@shared/library'
import Modal from './Modal'
import { setState, toast, useAppState } from '../state/store'
import { errMsg, recordFromParsed, refreshLibrary, openGame } from '../state/actions'

type Tab = 'chesscom' | 'lichess' | 'lichess-game'

export default function ImportDialog(): React.JSX.Element {
  const settings = useAppState((s) => s.settings)
  const library = useAppState((s) => s.library)
  const [tab, setTab] = useState<Tab>('chesscom')
  const [user, setUser] = useState({
    chesscom: settings.import.chesscomUser,
    lichess: settings.import.lichessUser
  })
  const [months, setMonths] = useState(1)
  const [max, setMax] = useState(20)
  const [gameRef, setGameRef] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [cands, setCands] = useState<ImportCandidate[]>([])
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const close = (): void => setState({ modal: null })

  const known = new Set(library.map((g) => g.url).filter(Boolean) as string[])

  /**
   * The first name fetched is taken as the user's own (it decides the board side and the rating). Fetching
   * somebody else's games later must not change it; that is done in Settings.
   */
  const rememberUser = async (
    field: 'chesscomUser' | 'lichessUser',
    name: string
  ): Promise<void> => {
    if (settings.import[field].trim()) return
    const saved = await window.api.invoke('settings:set', { import: { [field]: name.trim() } })
    setState({ settings: saved })
  }

  const fetchList = async (): Promise<void> => {
    setError('')
    setCands([])
    setBusy('Fetching games…')
    try {
      let list: ImportCandidate[] = []
      if (tab === 'chesscom') {
        list = await window.api.invoke('import:chesscom', { username: user.chesscom, months })
        await rememberUser('chesscomUser', user.chesscom)
      } else if (tab === 'lichess') {
        list = await window.api.invoke('import:lichess', { username: user.lichess, max })
        await rememberUser('lichessUser', user.lichess)
      } else {
        list = [await window.api.invoke('import:lichess-game', { idOrUrl: gameRef })]
      }
      setCands(list)
      // a list of many games starts with nothing ticked, so one or two games can be picked without
      // un-ticking the rest; "Select all new" ticks every game that is not in the library yet.
      // A single game fetched by its link is ticked for you.
      setPicked(tab === 'lichess-game' ? new Set(list.map((c) => c.key)) : new Set())
      if (list.length === 0) setError('No finished games were found.')
      const s = await window.api.invoke('settings:get')
      setState({ settings: s })
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setBusy('')
    }
  }

  const importPicked = async (): Promise<void> => {
    const chosen = cands.filter((c) => picked.has(c.key))
    if (chosen.length === 0) return
    setError('')
    let ok = 0
    let first: ReturnType<typeof recordFromParsed> | null = null
    for (let i = 0; i < chosen.length; i++) {
      const c = chosen[i]
      setBusy(`Importing ${i + 1} of ${chosen.length}…`)
      try {
        const p = parseGames(c.pgn)[0]
        if (!p) continue
        const rec = recordFromParsed(p, { type: c.source, url: c.url })
        await window.api.invoke('games:save', { game: rec })
        first = first ?? rec
        ok++
      } catch {
        /* skip unreadable game */
      }
    }
    setBusy('')
    await refreshLibrary()
    if (ok === 0) return setError('None of the selected games could be read.')
    toast(`Imported ${ok} game${ok === 1 ? '' : 's'} into your library.`, 'ok')
    if (ok === 1 && first) {
      openGame(first)
      close()
    } else {
      setState({ modal: 'library' })
    }
  }

  const toggle = (k: string): void => {
    const n = new Set(picked)
    if (n.has(k)) n.delete(k)
    else n.add(k)
    setPicked(n)
  }

  const newCount = cands.filter((c) => !c.url || !known.has(c.url)).length

  const canFetch =
    tab === 'lichess-game'
      ? gameRef.trim().length > 0
      : (tab === 'chesscom' ? user.chesscom : user.lichess).trim().length > 1

  return (
    <Modal title="Import finished games" onClose={close} wide testId="import-dialog">
      <div className="tabs">
        {(['chesscom', 'lichess', 'lichess-game'] as Tab[]).map((t) => (
          <button
            key={t}
            type="button"
            className={tab === t ? 'tab active' : 'tab'}
            data-testid={`import-tab-${t}`}
            onClick={() => {
              setTab(t)
              setCands([])
              setError('')
            }}
          >
            {t === 'chesscom' ? 'Chess.com' : t === 'lichess' ? 'Lichess' : 'Lichess game link'}
          </button>
        ))}
      </div>
      <p className="muted small">
        No account or password is needed, and only finished games are fetched.
      </p>
      <div
        className="row wrap"
        onKeyDown={(e) => {
          const field = (e.target as HTMLElement).tagName
          if (e.key !== 'Enter' || (field !== 'INPUT' && field !== 'SELECT')) return
          e.preventDefault()
          if (canFetch && !busy) void fetchList()
        }}
      >
        {tab !== 'lichess-game' ? (
          <>
            <label className="grow">
              Username
              <input
                data-testid="import-user"
                value={tab === 'chesscom' ? user.chesscom : user.lichess}
                onChange={(e) => setUser({ ...user, [tab]: e.target.value })}
                placeholder="username"
                autoCapitalize="off"
                spellCheck={false}
              />
            </label>
            {tab === 'chesscom' ? (
              <label>
                Months
                <select value={months} onChange={(e) => setMonths(Number(e.target.value))}>
                  {[1, 2, 3, 6, 12].map((n) => (
                    <option key={n} value={n}>
                      last {n}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label>
                Games
                <select value={max} onChange={(e) => setMax(Number(e.target.value))}>
                  {[10, 20, 50, 100, 200].map((n) => (
                    <option key={n} value={n}>
                      latest {n}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
        ) : (
          <label className="grow">
            Game URL or id
            <input
              data-testid="import-game-ref"
              value={gameRef}
              onChange={(e) => setGameRef(e.target.value)}
              placeholder="https://lichess.org/abcd1234"
            />
          </label>
        )}
        <button
          type="button"
          className="primary"
          data-testid="import-fetch"
          disabled={!!busy || !canFetch}
          onClick={() => void fetchList()}
        >
          Fetch
        </button>
      </div>
      {busy && (
        <div className="muted" role="status">
          {busy}
        </div>
      )}
      {error && (
        <div className="error" role="alert" data-testid="import-error">
          {error}
        </div>
      )}
      {cands.length > 0 && (
        <>
          <ul className="list scroll" data-testid="import-list">
            {cands.map((c) => {
              const dup = !!c.url && known.has(c.url)
              return (
                <li key={c.key} className="list-item">
                  <label className="list-row">
                    <input
                      type="checkbox"
                      checked={picked.has(c.key)}
                      onChange={() => toggle(c.key)}
                    />
                    <span className="grow">
                      <b>{playerName(c.white, 'White')}</b> – <b>{playerName(c.black, 'Black')}</b>
                      {dup && <span className="tag">already in library</span>}
                    </span>
                    <span className="muted">
                      {readableDate(c.date) || 'no date'} · {c.result}
                      {c.timeControl ? ` · ${c.timeControl}` : ''}
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
          <div className="row end">
            <span className="muted small grow">
              {newCount} of {cands.length} not in your library yet
            </span>
            <button
              type="button"
              data-testid="import-select-new"
              disabled={newCount === 0}
              onClick={() =>
                setPicked(
                  new Set(cands.filter((c) => !c.url || !known.has(c.url)).map((c) => c.key))
                )
              }
            >
              Select all new ({newCount})
            </button>
            <button
              type="button"
              data-testid="import-clear"
              disabled={picked.size === 0}
              onClick={() => setPicked(new Set())}
            >
              Clear
            </button>
            <button
              type="button"
              className="primary"
              data-testid="import-selected"
              disabled={!!busy || picked.size === 0}
              onClick={() => void importPicked()}
            >
              Import {picked.size} selected
            </button>
          </div>
        </>
      )}
    </Modal>
  )
}
