import { useEffect, useRef, useState } from 'react'
import type { EngineOptionsInfo } from '@shared/engine-types'
import type { UciOption } from '@shared/chess/uci-parse'
import { errMsg } from '../state/actions'
import { refreshEngines } from '../state/engines'

const FIRST = ['Threads', 'Hash', 'MultiPV']
const PATHY = /file|path|weights|book|syzygy|nnue|net\b/i

function OptionRow(props: {
  opt: UciOption
  value: string
  onCommit: (name: string, value: string) => Promise<string | null>
}): React.JSX.Element | null {
  const { opt, value, onCommit } = props
  // edit is what the user is typing right now; null means 'show the stored value'.
  // (The row is NOT re-created when the value changes, so typing is never lost.)
  const [edit, setEdit] = useState<string | null>(null)
  const draft = edit ?? value
  const setDraft = (v: string): void => setEdit(v)
  const [err, setErr] = useState<string | null>(null)
  const latest = useRef(0)

  const commit = async (v: string): Promise<void> => {
    if (v === value) {
      setEdit(null)
      return
    }
    const mine = ++latest.current
    const e = await onCommit(opt.name, v)
    // commits can finish out of order (a slow valid one after a fast refused one): only the newest counts
    if (mine !== latest.current) return
    setErr(e)
    setEdit(null) // on success the new stored value is shown, on error the old one
  }

  if (opt.type === 'button') return null
  let control: React.JSX.Element
  switch (opt.type) {
    case 'check':
      control = (
        <input
          type="checkbox"
          checked={draft === 'true'}
          onChange={(e) => void commit(e.target.checked ? 'true' : 'false')}
        />
      )
      break
    case 'spin':
      control = (
        <input
          type="number"
          min={opt.min}
          max={opt.max}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void commit(draft)}
          onKeyDown={(e) => e.key === 'Enter' && void commit(draft)}
        />
      )
      break
    case 'combo':
      control = (
        <select value={draft} onChange={(e) => void commit(e.target.value)}>
          {opt.vars.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
      )
      break
    default:
      control = (
        <div className="row">
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => void commit(draft)}
            onKeyDown={(e) => e.key === 'Enter' && void commit(draft)}
            placeholder={PATHY.test(opt.name) ? 'file path' : ''}
          />
          {PATHY.test(opt.name) && (
            <button
              type="button"
              onClick={async () => {
                const p = await window.api.invoke('engines:pick-file')
                if (p) {
                  setDraft(p)
                  await commit(p)
                }
              }}
            >
              Browse…
            </button>
          )}
        </div>
      )
  }
  return (
    <div className="opt-row" data-testid={`opt-${opt.name}`}>
      <label>
        {opt.name}
        {opt.type === 'spin' && opt.min !== undefined && opt.max !== undefined ? (
          <span className="muted small">
            {' '}
            ({opt.min}–{opt.max})
          </span>
        ) : null}
        {control}
      </label>
      {err && <div className="error small">{err}</div>}
    </div>
  )
}

export default function EngineOptions({ engineId }: { engineId: string }): React.JSX.Element {
  const [info, setInfo] = useState<EngineOptionsInfo | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    window.api
      .invoke('engines:get-options', { id: engineId })
      .then((i) => alive && setInfo(i))
      .catch((e) => alive && setError(errMsg(e)))
    return () => {
      alive = false
    }
  }, [engineId])

  if (error) return <div className="error">{error}</div>
  if (!info) return <p className="muted small">Reading the engine&apos;s options…</p>

  const opts = [...info.options]
    .filter((o) => o.type !== 'button')
    .sort((a, b) => {
      const ia = FIRST.indexOf(a.name)
      const ib = FIRST.indexOf(b.name)
      if (ia >= 0 || ib >= 0) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib)
      return a.name.localeCompare(b.name)
    })

  const onCommit = async (name: string, value: string): Promise<string | null> => {
    try {
      const rec = await window.api.invoke('engines:set-option', { id: engineId, name, value })
      setInfo((cur) => (cur ? { ...cur, values: { ...cur.values, ...rec.options } } : cur))
      await refreshEngines()
      return null
    } catch (e) {
      return errMsg(e)
    }
  }

  return (
    <div className="opts" data-testid="engine-options">
      <p className="muted small">
        {info.idName}. Changes are saved as you go and used for the next analysis. Engines such as
        Lc0 need a weights file set here before they can analyse.
      </p>
      <div className="opts-grid">
        {opts.map((o) => (
          <OptionRow
            key={o.name}
            opt={o}
            value={info.values[o.name] ?? o.default ?? ''}
            onCommit={onCommit}
          />
        ))}
      </div>
    </div>
  )
}
