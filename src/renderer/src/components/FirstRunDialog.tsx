// The first run: engine, username, AI. Closing at any step counts as seen.
import { useState } from 'react'
import { CONSENT_VERSION } from '@shared/ai-providers'
import type { Settings } from '@shared/types'
import Modal from './Modal'
import InstallProgressBar from './InstallProgress'
import AiSettingsBox from './AiSettingsBox'
import { getState, setState, toast, useAppState } from '../state/store'
import { installStockfish } from '../state/engines'
import { errMsg } from '../state/actions'

const TITLES = ['Chess engine', 'Your username', 'Your AI (optional)']

async function markSeen(): Promise<void> {
  try {
    const settings = await window.api.invoke('settings:set', {
      onboarding: { engineOffered: true }
    })
    setState({ settings })
  } catch (e) {
    toast(`Could not save the settings: ${errMsg(e)}`, 'error')
  }
}

export default function FirstRunDialog(): React.JSX.Element {
  const step = useAppState((s) => s.firstRunStep) ?? 1
  const install = useAppState((s) => s.install)
  const hasEngine = useAppState((s) => s.engines.length > 0)
  const settings = useAppState((s) => s.settings)
  const installing = !!install && !['done', 'error'].includes(install.phase)
  const [names, setNames] = useState(settings.import)
  const [draft, setDraft] = useState<Settings>(() => ({
    ...structuredClone(settings),
    ai: { ...structuredClone(settings.ai), provider: 'gemini' }
  }))
  const [apiKey, setApiKey] = useState('')
  const connected =
    settings.ai.provider === 'gemini' && settings.ai.consent.gemini === CONSENT_VERSION

  const go = (to: number): void => setState({ firstRunStep: to })
  const finish = (next: 'settings' | null = null): void => {
    void markSeen()
    setState({ modal: next, firstRunStep: null })
  }

  const download = async (): Promise<void> => {
    void markSeen()
    const rec = await installStockfish()
    const s = getState()
    if (!rec && s.modal !== 'first-run' && s.install?.phase === 'error')
      toast(`The engine download failed: ${s.install.message}`, 'error', 10000)
  }

  const saveNames = async (): Promise<void> => {
    try {
      const saved = await window.api.invoke('settings:set', {
        import: {
          chesscomUser: names.chesscomUser.trim(),
          lichessUser: names.lichessUser.trim()
        }
      })
      setState({ settings: saved })
      go(3)
    } catch (e) {
      toast(`Could not save your username: ${errMsg(e)}`, 'error')
    }
  }

  const footer =
    step === 1 ? (
      <>
        {!hasEngine && (
          <>
            <button type="button" data-testid="first-run-later" onClick={() => go(2)}>
              {installing ? 'Continue while it downloads' : 'Not now'}
            </button>
            <button
              type="button"
              data-testid="first-run-have-engine"
              onClick={() => {
                void markSeen()
                setState({ modal: 'engines', firstRunStep: 2 })
              }}
            >
              I already have one
            </button>
          </>
        )}
        {hasEngine ? (
          <button
            type="button"
            className="primary"
            data-testid="first-run-next"
            onClick={() => go(2)}
          >
            Next
          </button>
        ) : (
          <button
            type="button"
            className="primary"
            data-testid="first-run-install"
            disabled={installing}
            onClick={() => void download()}
          >
            {installing ? 'Installing…' : 'Download Stockfish'}
          </button>
        )}
      </>
    ) : step === 2 ? (
      <>
        <button type="button" data-testid="first-run-skip-user" onClick={() => go(3)}>
          Skip
        </button>
        <button
          type="button"
          className="primary"
          data-testid="first-run-next"
          onClick={() => void saveNames()}
        >
          Next
        </button>
      </>
    ) : (
      <>
        <button type="button" data-testid="first-run-other-ai" onClick={() => finish('settings')}>
          Another AI…
        </button>
        <button
          type="button"
          className={connected ? 'primary' : ''}
          data-testid="first-run-finish"
          onClick={() => finish()}
        >
          {connected ? 'Finish' : 'Skip, I’ll use the engine only'}
        </button>
      </>
    )

  return (
    <Modal
      title="Welcome to Chess Coach"
      onClose={() => finish()}
      testId="first-run-dialog"
      footer={footer}
      header={
        <ol className="steps" data-testid="first-run-progress">
          {TITLES.map((t, i) => (
            <li key={t} aria-current={step === i + 1 ? 'step' : undefined}>
              {i + 1}. {t}
            </li>
          ))}
        </ol>
      }
    >
      {step === 1 && (
        <>
          {hasEngine ? (
            <p className="ok" data-testid="first-run-engine-ready">
              ✓ Your chess engine is ready.
            </p>
          ) : (
            <>
              <p>
                To analyse games you need a chess engine. The app can download the latest{' '}
                <b>official Stockfish</b> and set it up for you.
              </p>
              <ul className="small muted">
                <li>Official releases only, from Stockfish&apos;s page on GitHub</li>
                <li>About 80 MB. The download resumes if your connection drops.</li>
                <li>It is checked and tried out before use.</li>
              </ul>
            </>
          )}
          <InstallProgressBar />
        </>
      )}
      {step === 2 && (
        <>
          <p>
            Where do you play? With your username the app can fetch your finished games and turn the
            board to your side. No password is needed.
          </p>
          <label>
            Chess.com username
            <input
              data-testid="first-run-chesscom"
              spellCheck={false}
              maxLength={60}
              value={names.chesscomUser}
              onChange={(e) => setNames({ ...names, chesscomUser: e.target.value })}
            />
          </label>
          <label>
            Lichess username
            <input
              data-testid="first-run-lichess"
              spellCheck={false}
              maxLength={60}
              value={names.lichessUser}
              onChange={(e) => setNames({ ...names, lichessUser: e.target.value })}
            />
          </label>
          <InstallProgressBar />
        </>
      )}
      {step === 3 && (
        <>
          <p className="small">
            An AI can describe your moves in words and answer questions. You can set this up later
            in Settings.
          </p>
          <AiSettingsBox
            compact
            draft={draft}
            apiKey={apiKey}
            setApiKey={setApiKey}
            onAi={(v) => setDraft((d) => ({ ...d, ai: { ...d.ai, ...v } }))}
            onStored={(saved) => setDraft((d) => ({ ...d, ai: saved.ai }))}
            warning=""
          />
        </>
      )}
    </Modal>
  )
}
