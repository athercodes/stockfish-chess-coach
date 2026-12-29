import { useState } from 'react'
import type { StockfishRelease } from '@shared/engine-types'
import Modal from './Modal'
import EngineOptions from './EngineOptions'
import InstallProgressBar from './InstallProgress'
import { setState, toast, useAppState } from '../state/store'
import { errMsg } from '../state/actions'
import { installStockfish, refreshEngines } from '../state/engines'

export default function EnginesDialog(): React.JSX.Element {
  const engines = useAppState((s) => s.engines)
  const install = useAppState((s) => s.install)
  const [releases, setReleases] = useState<StockfishRelease[] | null>(null)
  const [tag, setTag] = useState('')
  const [path, setPath] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [optsFor, setOptsFor] = useState<string | null>(null)
  const [removeId, setRemoveId] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null)
  // opened from the first run: closing goes back to it, at the next step
  const close = (): void => setState((s) => ({ modal: s.firstRunStep ? 'first-run' : null }))
  const installing = !!install && !['done', 'error'].includes(install.phase)

  const loadReleases = async (): Promise<void> => {
    setError('')
    try {
      setReleases(await window.api.invoke('engines:releases'))
    } catch (e) {
      setError(`Could not load the release list: ${errMsg(e)}`)
    }
  }

  const addEngine = async (): Promise<void> => {
    setError('')
    setBusy(true)
    try {
      const rec = await window.api.invoke('engines:add', { path, name: name || undefined })
      setPath('')
      setName('')
      await refreshEngines()
      toast(`Added ${rec.name}.`, 'ok')
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setBusy(false)
    }
  }

  const act = async (fn: () => Promise<unknown>): Promise<void> => {
    setError('')
    try {
      await fn()
      await refreshEngines()
    } catch (e) {
      setError(errMsg(e))
    }
  }

  return (
    <Modal title="Engines" onClose={close} wide testId="engines-dialog">
      <h3 className="h3">Your engines</h3>
      {engines.length === 0 ? (
        <p className="muted" data-testid="engines-empty">
          No engines yet. Install Stockfish below, or add any UCI engine by its file path.
        </p>
      ) : (
        <ul className="list" data-testid="engine-list">
          {engines.map((e) => (
            <li key={e.id} className="engine-item" data-testid="engine-item">
              <div className="row">
                <label className="check">
                  <input
                    type="checkbox"
                    aria-label={`Enable ${e.name}`}
                    checked={e.enabled}
                    onChange={(ev) =>
                      void act(() =>
                        window.api.invoke('engines:set-enabled', {
                          id: e.id,
                          enabled: ev.target.checked
                        })
                      )
                    }
                  />
                </label>
                <div className="grow">
                  {renaming?.id === e.id ? (
                    <input
                      autoFocus
                      value={renaming.text}
                      onChange={(ev) => setRenaming({ id: e.id, text: ev.target.value })}
                      onBlur={() => setRenaming(null)}
                      onKeyDown={(ev) => {
                        if (ev.key === 'Enter') {
                          const text = renaming.text
                          setRenaming(null)
                          void act(() =>
                            window.api.invoke('engines:rename', { id: e.id, name: text })
                          )
                        } else if (ev.key === 'Escape') setRenaming(null)
                      }}
                    />
                  ) : (
                    <b data-testid="engine-name">{e.name}</b>
                  )}
                  <div className="muted small path" title={e.path}>
                    {e.version && !e.managed ? `${e.version} · ` : ''}
                    {e.kind === 'stockfish' ? 'Stockfish' : 'UCI engine'} ·{' '}
                    {e.managed ? 'installed by the app' : 'added by path'}
                    <br />
                    {e.path}
                  </div>
                </div>
                <button type="button" onClick={() => setRenaming({ id: e.id, text: e.name })}>
                  Rename
                </button>
                <button
                  type="button"
                  data-testid="engine-options-btn"
                  onClick={() => setOptsFor(optsFor === e.id ? null : e.id)}
                >
                  {optsFor === e.id ? 'Hide options' : 'Options'}
                </button>
                {removeId === e.id ? (
                  <span className="row">
                    <button
                      type="button"
                      className="danger"
                      data-testid="engine-remove-confirm"
                      onClick={() => {
                        setRemoveId(null)
                        void act(() => window.api.invoke('engines:remove', { id: e.id }))
                      }}
                    >
                      {e.managed ? 'Delete engine' : 'Remove from list'}
                    </button>
                    <button type="button" onClick={() => setRemoveId(null)}>
                      Keep
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    data-testid="engine-remove"
                    onClick={() => setRemoveId(e.id)}
                  >
                    Remove
                  </button>
                )}
              </div>
              {removeId === e.id && (
                <p className="note">
                  {e.managed
                    ? 'This deletes the engine files the app installed in its own folder. You can install it again later.'
                    : 'The engine is only removed from this list. Its files stay where they are.'}
                </p>
              )}
              {optsFor === e.id && <EngineOptions key={e.id} engineId={e.id} />}
            </li>
          ))}
        </ul>
      )}

      <h3 className="h3">Install Stockfish</h3>
      <p className="muted small">
        Downloaded only from the official releases page (github.com/official-stockfish/Stockfish),
        checked against the published checksum, unpacked into the app&apos;s own folder and tested
        with a short search.
      </p>
      <div className="row wrap">
        <label className="grow">
          Version
          <select
            value={tag}
            onChange={(e) => setTag(e.target.value)}
            onFocus={() => !releases && void loadReleases()}
            data-testid="release-select"
          >
            <option value="">Latest official release</option>
            {(releases ?? []).map((r) => (
              <option key={r.tag} value={r.tag}>
                {r.tag}
                {r.prerelease ? ' (development build)' : ''} · {r.date.slice(0, 10)}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="primary"
          data-testid="install-stockfish"
          disabled={installing}
          onClick={() => void installStockfish(tag || undefined)}
        >
          {installing ? 'Installing…' : 'Download & install'}
        </button>
      </div>
      <InstallProgressBar />

      <h3 className="h3">Add another UCI engine</h3>
      <p className="muted small">
        Any engine that speaks UCI works (Lc0, Dragon, other Stockfish builds…). The app tries it
        out before adding it.
      </p>
      <div className="row wrap">
        <label className="grow">
          Engine file
          <input
            data-testid="engine-path"
            value={path}
            onChange={(e) => setPath(e.target.value)}
            placeholder="C:\engines\lc0\lc0.exe"
          />
        </label>
        <button
          type="button"
          onClick={async () => {
            const p = await window.api.invoke('engines:pick-file')
            if (p) setPath(p)
          }}
        >
          Browse…
        </button>
        <label>
          Name (optional)
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <button
          type="button"
          className="primary"
          data-testid="engine-add"
          disabled={busy || !path.trim()}
          onClick={() => void addEngine()}
        >
          {busy ? 'Checking…' : 'Add engine'}
        </button>
      </div>
      {error && (
        <div className="error" role="alert" data-testid="engines-error">
          {error}
        </div>
      )}
    </Modal>
  )
}
