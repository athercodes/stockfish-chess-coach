import { useState } from 'react'
import type { Settings } from '@shared/types'
import { DEFAULT_SETTINGS, REVIEW_QUALITIES, type ReviewMode } from '@shared/types'
import { autoByDefault, PROVIDER_INFO } from '@shared/ai-providers'
import { changedSettings, profileRating } from '@shared/library'
import Modal from './Modal'
import AiSettingsBox from './AiSettingsBox'
import ClaudeCodeSettings from './ClaudeCodeSettings'
import { setState, toast, useAppState } from '../state/store'
import { errMsg } from '../state/actions'

const TABS = [
  { id: 'ai', label: 'AI' },
  { id: 'review', label: 'Game review' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'you', label: 'You and accounts' },
  { id: 'advanced', label: 'Advanced' }
] as const
type TabId = (typeof TABS)[number]['id']

/** How long one game takes, measured on an 8-thread laptop (slower computers take longer). */
const QUALITY_HINTS: Record<string, string> = {
  Fast: 'about 20 seconds a game',
  Standard: 'about 1 minute a game (recommended)',
  Deep: 'about 3 minutes a game'
}

const CLASS_LIMITS = ['inaccuracy', 'mistake', 'blunder'] as const

export default function SettingsDialog(): React.JSX.Element {
  const current = useAppState((s) => s.settings)
  const engines = useAppState((s) => s.engines)
  const library = useAppState((s) => s.library)
  const info = useAppState((s) => s.info)
  const [s, setS] = useState<Settings>(structuredClone(current))
  const [tab, setTab] = useState<TabId>('ai')
  const [apiKey, setApiKey] = useState('')
  const [aiWarning, setAiWarning] = useState('')
  const close = (): void => setState({ modal: null })
  // closing with Escape / the X / a click outside must not silently throw away edits
  const patch = changedSettings(current, s)
  const changed = Object.keys(patch).length > 0 || apiKey.trim() !== ''
  const closeAsk = (): void => {
    if (!changed || window.confirm('Discard your changes to the settings?')) close()
  }

  const upd = <K extends keyof Settings>(k: K, v: Partial<Settings[K]>): void =>
    setS(
      (p) =>
        ({ ...p, [k]: typeof p[k] === 'object' ? { ...(p[k] as object), ...v } : v }) as Settings
    )

  const save = async (): Promise<void> => {
    // a key is only ever stored by "Save and test": never drop a typed one silently
    if (apiKey.trim()) {
      setTab('ai')
      setAiWarning(
        'Your key has not been saved yet. Press “Save and test”, or clear the key field.'
      )
      return
    }
    // the AI's connection is only stored by "Save and test" (None has no test: Save stores it)
    const id = s.ai.provider
    const url = (a: Settings['ai']): string =>
      id === 'custom' ? a.customUrl : id === 'ollama' ? a.ollamaUrl : ''
    if (
      id !== 'none' &&
      (id !== current.ai.provider ||
        (s.ai.models[id] ?? '') !== (current.ai.models[id] ?? '') ||
        url(s.ai) !== url(current.ai) ||
        (s.ai.consent[id] ?? '') !== (current.ai.consent[id] ?? ''))
    ) {
      setTab('ai')
      setAiWarning(
        'Your AI choice has not been saved yet. Press “Save and test”, or press Cancel to keep the old one.'
      )
      return
    }
    const rest = structuredClone(patch)
    if (rest.ai) {
      delete rest.ai.models
      delete rest.ai.customUrl
      delete rest.ai.ollamaUrl
      delete rest.ai.consent
    }
    try {
      // only what was changed here: what "Save and test" stored is not written over
      const saved = await window.api.invoke('settings:set', rest)
      setState({ settings: saved })
      toast('Settings saved.', 'ok')
      close()
    } catch (e) {
      toast(`Could not save settings: ${errMsg(e)}`, 'error')
    }
  }

  const num = (v: string, d: number): number =>
    Number.isFinite(Number(v)) && v !== '' ? Number(v) : d

  const tabKey = (e: React.KeyboardEvent): void => {
    const i = TABS.findIndex((t) => t.id === tab)
    const to =
      e.key === 'ArrowRight'
        ? (i + 1) % TABS.length
        : e.key === 'ArrowLeft'
          ? (i + TABS.length - 1) % TABS.length
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? TABS.length - 1
              : -1
    if (to < 0) return
    e.preventDefault()
    setTab(TABS[to].id)
    document.getElementById(`settings-tab-${TABS[to].id}`)?.focus()
  }

  const panel = (id: TabId): React.HTMLAttributes<HTMLDivElement> & { 'data-testid': string } => ({
    role: 'tabpanel',
    id: `settings-panel-${id}`,
    'aria-labelledby': `settings-tab-${id}`,
    hidden: tab !== id,
    className: 'settings-panel',
    'data-testid': `settings-panel-${id}`
  })

  const p = s.ai.provider
  const auto = profileRating({ ...s.profile, ratingMode: 'auto' }, s.import, library)
  const manual = s.profile.ratingMode === 'manual'

  return (
    <Modal
      title="Settings"
      onClose={closeAsk}
      wide
      testId="settings-dialog"
      header={
        <div className="tabs" role="tablist" aria-label="Settings sections" onKeyDown={tabKey}>
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`settings-tab-${t.id}`}
              data-testid={`settings-tab-${t.id}`}
              aria-selected={tab === t.id}
              aria-controls={`settings-panel-${t.id}`}
              tabIndex={tab === t.id ? 0 : -1}
              className={tab === t.id ? 'tab active' : 'tab'}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
      }
      footer={
        <>
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="primary"
            data-testid="settings-save"
            onClick={() => void save()}
          >
            Save settings
          </button>
        </>
      }
    >
      {/* every panel stays mounted: a test in progress and typed text survive a change of tab */}
      <div {...panel('ai')}>
        <p className="muted small">
          This tab is saved by its own “Save and test” button. To turn the AI off, choose None and
          press Save settings.
        </p>
        <AiSettingsBox
          draft={s}
          apiKey={apiKey}
          setApiKey={(v) => {
            setApiKey(v)
            setAiWarning('')
          }}
          onAi={(v) => {
            setAiWarning('')
            upd('ai', v)
          }}
          onStored={(saved) =>
            setS((d) => ({
              ...d,
              ai: { ...saved.ai, autoDescribe: d.ai.autoDescribe },
              coach: saved.coach
            }))
          }
          warning={aiWarning}
        />
      </div>

      <div {...panel('review')}>
        <label className="check">
          <input
            type="checkbox"
            checked={s.review.auto}
            data-testid="auto-review"
            onChange={(e) => upd('review', { auto: e.target.checked })}
          />
          Review every game automatically when I open it (uses the processor for a while)
        </label>
        <fieldset>
          <legend>How carefully the engine looks</legend>
          {REVIEW_QUALITIES.map((q) => (
            <label key={q.nodes} className="check">
              <input
                type="radio"
                name="quality"
                data-testid={`quality-${q.nodes}`}
                checked={s.review.mode === 'nodes' && s.review.nodes === q.nodes}
                onChange={() => upd('review', { mode: 'nodes', nodes: q.nodes })}
              />
              <span>
                <b>{q.name}</b> <span className="muted">{QUALITY_HINTS[q.name]}</span>
              </span>
            </label>
          ))}
          {s.review.mode !== 'nodes' && (
            <p className="note">
              Under Advanced, reviews are set to search by {s.review.mode}. Choosing a quality here
              switches back.
            </p>
          )}
          <p className="muted small">
            Times are for a game of about 40 moves; slower computers take longer.
          </p>
        </fieldset>
        <fieldset>
          <legend>Move descriptions</legend>
          {p === 'none' ? (
            <p className="muted small">Connect an AI on the AI tab to get move descriptions.</p>
          ) : (
            <label className="check">
              <input
                type="checkbox"
                data-testid="auto-describe"
                checked={s.ai.autoDescribe[p] ?? autoByDefault(p)}
                onChange={(e) =>
                  upd('ai', { autoDescribe: { ...s.ai.autoDescribe, [p]: e.target.checked } })
                }
              />
              <span>
                Describe the moves with {PROVIDER_INFO[p].name} after each review
                {autoByDefault(p) ? '' : ' (this may cost money or use up your plan)'}
              </span>
            </label>
          )}
        </fieldset>
      </div>

      <div {...panel('appearance')}>
        <label>
          Light or dark
          <select
            data-testid="theme-mode"
            value={s.appearance.mode}
            onChange={(e) =>
              upd('appearance', { mode: e.target.value as Settings['appearance']['mode'] })
            }
          >
            <option value="system">Same as my computer</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
        <label>
          Board colours
          <select
            value={s.appearance.boardTheme}
            onChange={(e) =>
              upd('appearance', {
                boardTheme: e.target.value as Settings['appearance']['boardTheme']
              })
            }
          >
            <option value="brown">Brown</option>
            <option value="blue">Blue</option>
            <option value="green">Green</option>
            <option value="gray">Gray</option>
          </select>
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={s.appearance.moveBadges}
            data-testid="move-badges"
            onChange={(e) => upd('appearance', { moveBadges: e.target.checked })}
          />
          Show a class badge (best, blunder, ...) on the piece that just moved
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={s.analysis.showArrows}
            onChange={(e) => upd('analysis', { showArrows: e.target.checked })}
          />
          Mark the engine&apos;s best lines on the board
        </label>
        <label>
          Engine lines are drawn as
          <select
            value={s.analysis.lineStyle}
            data-testid="line-style"
            onChange={(e) =>
              upd('analysis', { lineStyle: e.target.value as Settings['analysis']['lineStyle'] })
            }
          >
            <option value="both">Arrows and small quality marks</option>
            <option value="arrows">Arrows only</option>
            <option value="marks">Small quality marks only</option>
          </select>
        </label>
      </div>

      <div {...panel('you')}>
        <fieldset>
          <legend>Your accounts</legend>
          <p className="muted small">
            Used to fill in the import, to turn the board to your colour and to find your rating.
          </p>
          <label>
            Chess.com username
            <input
              data-testid="chesscom-user"
              spellCheck={false}
              maxLength={60}
              value={s.import.chesscomUser}
              onChange={(e) => upd('import', { chesscomUser: e.target.value })}
            />
          </label>
          <label>
            Lichess username
            <input
              data-testid="lichess-user"
              spellCheck={false}
              maxLength={60}
              value={s.import.lichessUser}
              onChange={(e) => upd('import', { lichessUser: e.target.value })}
            />
          </label>
        </fieldset>
        <fieldset>
          <legend>About you (helps the AI explain at your level)</legend>
          <label className="check">
            <input
              type="radio"
              name="rating-mode"
              data-testid="rating-auto"
              checked={!manual}
              onChange={() => upd('profile', { ratingMode: 'auto' })}
            />
            Work it out from my games
          </label>
          <label className="check">
            <input
              type="radio"
              name="rating-mode"
              data-testid="rating-manual"
              checked={manual}
              onChange={() =>
                upd('profile', {
                  ratingMode: 'manual',
                  rating: manual ? s.profile.rating : auto.rating
                })
              }
            />
            Use my own number
          </label>
          <label>
            Rating
            <input
              type="number"
              min={100}
              max={3500}
              value={manual ? s.profile.rating : auto.rating}
              onChange={(e) =>
                upd('profile', { rating: num(e.target.value, 1200), ratingMode: 'manual' })
              }
            />
          </label>
          {!manual && (
            <p className="muted small" data-testid="rating-hint">
              {auto.source === 'games'
                ? `About ${auto.rating}, from your last ${auto.games} ${auto.speed ? `${auto.speed} ` : ''}game${auto.games === 1 ? '' : 's'}.`
                : `Not known yet (${auto.rating} is assumed). Add your username and import some games.`}
            </p>
          )}
          <label>
            Goals
            <textarea
              rows={2}
              value={s.profile.goals}
              onChange={(e) => upd('profile', { goals: e.target.value })}
            />
          </label>
          <label>
            Length of explanations
            <select
              value={s.profile.explainDepth}
              onChange={(e) =>
                upd('profile', {
                  explainDepth: e.target.value as Settings['profile']['explainDepth']
                })
              }
            >
              <option value="brief">Short</option>
              <option value="standard">Normal</option>
              <option value="detailed">Detailed</option>
            </select>
          </label>
        </fieldset>
      </div>

      <div {...panel('advanced')}>
        <label>
          Default engine (for new panels and reviews)
          <select
            value={s.defaultEngineId}
            onChange={(e) => setS({ ...s, defaultEngineId: e.target.value })}
          >
            <option value="">The first one that is switched on</option>
            {engines.map((en) => (
              <option key={en.id} value={en.id}>
                {en.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Engine lines shown in Analysis
          <input
            type="number"
            min={1}
            max={10}
            value={s.analysis.multipv}
            onChange={(e) => upd('analysis', { multipv: num(e.target.value, 3) })}
          />
        </label>
        <label>
          Review by
          <select
            value={s.review.mode}
            data-testid="review-mode"
            onChange={(e) => upd('review', { mode: e.target.value as ReviewMode })}
          >
            <option value="nodes">Quality (chosen on the Game review tab)</option>
            <option value="depth">Depth</option>
            <option value="time">Time per move (results differ from run to run)</option>
          </select>
        </label>
        {s.review.mode === 'depth' && (
          <label>
            Depth per position
            <input
              type="number"
              min={1}
              max={60}
              value={s.review.depth}
              onChange={(e) => upd('review', { depth: num(e.target.value, 16) })}
            />
          </label>
        )}
        {s.review.mode === 'time' && (
          <label>
            Milliseconds per position
            <input
              type="number"
              min={50}
              max={120000}
              step={50}
              value={s.review.movetimeMs}
              onChange={(e) => upd('review', { movetimeMs: num(e.target.value, 500) })}
            />
          </label>
        )}
        <fieldset>
          <legend>Move classification (how much the winning chances drop)</legend>
          {CLASS_LIMITS.map((k) => (
            <label key={k}>
              {k[0].toUpperCase() + k.slice(1)} at or above
              <input
                type="number"
                step={0.01}
                min={0}
                max={2}
                value={s.thresholds[k]}
                onChange={(e) =>
                  upd('thresholds', { [k]: num(e.target.value, DEFAULT_SETTINGS.thresholds[k]) })
                }
              />
            </label>
          ))}
          <button
            type="button"
            onClick={() => setS({ ...s, thresholds: { ...DEFAULT_SETTINGS.thresholds } })}
          >
            Reset to {CLASS_LIMITS.map((k) => DEFAULT_SETTINGS.thresholds[k]).join(' / ')}
          </button>
        </fieldset>
        {p === 'claude-code' && <ClaudeCodeSettings draft={s} onCoach={(v) => upd('coach', v)} />}
        {info && (
          <div className="about muted small" data-testid="about">
            <p>
              Your games and settings are stored in <span className="path">{info.userData}</span>
            </p>
            <p>
              Chess Coach {info.version}. Free software under the GNU GPL, version 3 or later.
              <br />
              Not affiliated with Chess.com or Lichess.
            </p>
          </div>
        )}
      </div>
    </Modal>
  )
}
