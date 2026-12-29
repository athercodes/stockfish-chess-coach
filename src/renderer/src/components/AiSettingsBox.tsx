// The "Your AI" box: one setting for descriptions and coach. "Save and test" stores everything at once.
import { useEffect, useState } from 'react'
import {
  AI_PROVIDERS,
  CONSENT_VERSION,
  PROVIDER_INFO,
  isKeyProvider,
  needsConsent,
  type AiKeyProvider
} from '@shared/ai-providers'
import type { AiTestResult } from '@shared/ipc'
import type { AiProviderId, Settings } from '@shared/types'
import { setState, useAppState } from '../state/store'
import { errMsg } from '../state/actions'
import { refreshCoachStatus } from '../state/chat'

interface Props {
  draft: Settings
  apiKey: string
  setApiKey: (v: string) => void
  onAi: (v: Partial<Settings['ai']>) => void
  /** the first run: one provider, no choice of provider or model */
  compact?: boolean
  /** save-and-test stored these settings: the dialog must not overwrite them with its old draft */
  onStored: (s: Settings) => void
  /** shown when the general Save button finds a key that was never tested */
  warning: string
}

type Status = { keys: Record<AiKeyProvider, boolean>; encryptionAvailable: boolean }
type Claude = { ok: boolean; detail: string; resolvedPath?: string }
type Model = { id: string; free?: boolean; price?: string }

const originOf = (u: string): string => {
  try {
    return new URL(u.trim()).origin
  } catch {
    return u.trim()
  }
}

export default function AiSettingsBox(props: Props): React.JSX.Element {
  const { draft, apiKey, setApiKey, onAi, onStored, warning, compact } = props
  const ai = draft.ai
  const p = ai.provider
  const info = PROVIDER_INFO[p]
  const [status, setStatus] = useState<Status | null>(null)
  const [models, setModels] = useState<Partial<Record<AiProviderId, Model[]>>>({})
  const [busy, setBusy] = useState<'' | 'test' | 'models'>('')
  const [result, setResult] = useState<(AiTestResult & { provider: AiProviderId }) | null>(null)
  const [note, setNote] = useState('')
  /** the user chose a model since the last test: only then is it the only one tried */
  const [picked, setPicked] = useState(false)
  const [claude, setClaude] = useState<Claude | null>(null)
  /** the test has run for 10 seconds: say so and offer Cancel */
  const [slow, setSlow] = useState(false)
  const saved = useAppState((s) => s.settings.ai)
  useEffect(() => {
    if (busy !== 'test') return
    const t = setTimeout(() => setSlow(true), 10_000)
    return () => {
      clearTimeout(t)
      setSlow(false)
    }
  }, [busy])

  const refresh = (): void => {
    window.api
      .invoke('ai:status')
      .then(setStatus)
      .catch(() => setStatus(null))
    window.api
      .invoke('coach:status')
      .then((c) => setClaude(c.backend === 'claude-code' ? c : null))
      .catch(() => setClaude(null))
  }
  useEffect(refresh, [])

  const keyed = isKeyProvider(p)
  const model = ai.models[p] ?? ''
  const list = models[p] ?? []
  const url = p === 'custom' ? ai.customUrl : p === 'ollama' ? ai.ollamaUrl : ''
  // a key belongs to the address it was saved for: another address has no stored key
  const stored =
    keyed && !!status?.keys[p] && (p !== 'custom' || originOf(url) === originOf(saved.customUrl))
  const agreed = !needsConsent(p) || ai.consent[p] === CONSENT_VERSION
  const blocked = !agreed
    ? 'Tick the box above to turn on “Save and test”.'
    : keyed && p !== 'custom' && !stored && !apiKey.trim()
      ? 'Paste your API key to turn on “Save and test”.'
      : ''
  const setModel = (v: string): void => {
    setPicked(true)
    onAi({ models: { ...ai.models, [p]: v } })
  }

  const choose = (v: AiProviderId): void => {
    setApiKey('')
    setResult(null)
    setNote('')
    setPicked(false)
    onAi({ provider: v })
  }

  const loadModels = async (): Promise<void> => {
    setBusy('models')
    setNote('')
    setResult(null)
    try {
      const r = await window.api.invoke('ai:models', {
        provider: p,
        key: apiKey.trim() || undefined,
        url: url || undefined
      })
      setModels((m) => ({ ...m, [p]: r.models }))
      setNote(r.models.length ? `${r.models.length} models found.` : 'No models found.')
    } catch (e) {
      setNote(errMsg(e))
    } finally {
      setBusy('')
    }
  }

  const saveAndTest = async (): Promise<void> => {
    setBusy('test')
    setNote('')
    setResult(null)
    try {
      // the check of Claude Code uses the saved path and model
      if (p === 'claude-code') await window.api.invoke('settings:set', { coach: draft.coach })
      const r = await window.api.invoke('ai:save-and-test', {
        provider: p,
        key: apiKey.trim() || undefined,
        model: (picked && model) || undefined,
        url: url || undefined,
        consent: agreed
      })
      setResult({ ...r, provider: p })
      if (r.models.length) setModels((m) => ({ ...m, [p]: r.models }))
      if (r.saved) {
        setPicked(false)
        setApiKey('')
        const saved = await window.api.invoke('settings:get')
        setState({ settings: saved })
        onStored(saved)
        refresh()
        void refreshCoachStatus()
      }
    } catch (e) {
      setNote(errMsg(e))
    } finally {
      setBusy('')
    }
  }

  const removeKey = async (provider: AiKeyProvider): Promise<void> => {
    try {
      await window.api.invoke('ai:clear-key', { provider })
      setResult(null)
      refresh()
      void refreshCoachStatus()
    } catch (e) {
      setNote(errMsg(e))
    }
  }

  return (
    <fieldset data-testid="ai-settings">
      <legend>
        {compact ? 'Google Gemini (recommended)' : 'Your AI (move descriptions and the coach)'}
      </legend>
      <label hidden={compact}>
        Use
        <select
          value={p}
          data-testid="ai-provider"
          disabled={busy !== ''}
          onChange={(e) => choose(e.target.value as AiProviderId)}
        >
          {AI_PROVIDERS.map((id) => (
            <option key={id} value={id}>
              {PROVIDER_INFO[id].label}
            </option>
          ))}
        </select>
      </label>
      {p !== 'none' && (
        <>
          <ol className="note" data-testid="ai-steps">
            {info.steps.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ol>
          {info.keyPage && (
            <div className="row">
              <button
                type="button"
                data-testid="ai-key-page"
                onClick={() =>
                  void window.api.invoke('app:open-external', { url: info.keyPage as string })
                }
              >
                {info.keyPageLabel}
              </button>
            </div>
          )}
          {(p === 'custom' || p === 'ollama') && (
            <label>
              Address
              <input
                value={url}
                data-testid="ai-url"
                placeholder="https://example.com/v1"
                onChange={(e) => {
                  // what was said about the old address does not hold for the new one
                  setResult(null)
                  setNote('')
                  onAi(
                    p === 'custom' ? { customUrl: e.target.value } : { ollamaUrl: e.target.value }
                  )
                }}
              />
            </label>
          )}
          {keyed && (
            <label>
              API key {stored ? '(a key is stored)' : p === 'custom' ? '(if it needs one)' : ''}
              <input
                type="password"
                autoComplete="off"
                value={apiKey}
                data-testid="ai-key"
                placeholder={stored ? '•••••• (leave blank to keep)' : 'paste the whole key here'}
                onChange={(e) => setApiKey(e.target.value)}
              />
            </label>
          )}
          {keyed && status && !status.encryptionAvailable && (
            <p className="error small">
              Secure storage is not available on this system, so a key cannot be saved safely.
            </p>
          )}
          {p === 'claude-code' && (
            <>
              <p className="note">
                This uses your Claude plan&apos;s usage. Check Anthropic&apos;s current terms on
                using Claude Code this way. The model and program path are under Advanced.
              </p>
              {claude && (
                <p className={claude.ok ? 'ok small' : 'error small'} data-testid="coach-status">
                  {claude.detail}
                  {claude.resolvedPath ? ` (${claude.resolvedPath})` : ''}
                </p>
              )}
            </>
          )}
          {p !== 'claude-code' && !compact && (
            <>
              <label>
                Model
                {list.length > 0 ? (
                  <select
                    value={model}
                    data-testid="ai-model"
                    onChange={(e) => setModel(e.target.value)}
                  >
                    <option value="">(choose automatically)</option>
                    {model && !list.some((m) => m.id === model) && (
                      <option value={model}>{model}</option>
                    )}
                    {list.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.id}
                        {m.free ? ' (free)' : m.price ? ` (${m.price})` : ''}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    value={model}
                    data-testid="ai-model"
                    placeholder="leave empty to choose automatically"
                    onChange={(e) => setModel(e.target.value)}
                  />
                )}
              </label>
              <div className="row">
                <button
                  type="button"
                  data-testid="ai-load-models"
                  disabled={busy !== '' || !agreed}
                  onClick={() => void loadModels()}
                >
                  {busy === 'models' ? 'Loading…' : 'Show available models'}
                </button>
              </div>
            </>
          )}
          {needsConsent(p) && (
            <label className="check">
              <input
                type="checkbox"
                checked={agreed}
                data-testid="ai-consent"
                onChange={(e) =>
                  onAi({ consent: { ...ai.consent, [p]: e.target.checked ? CONSENT_VERSION : '' } })
                }
              />
              {info.consent}
            </label>
          )}
          <div className="row">
            <button
              type="button"
              className="primary"
              data-testid="ai-test"
              disabled={busy !== '' || !!blocked}
              onClick={() => void saveAndTest()}
            >
              {busy === 'test' ? 'Testing…' : 'Save and test'}
            </button>
            {keyed && stored && !compact && (
              <button type="button" data-testid="ai-remove-key" onClick={() => void removeKey(p)}>
                Remove stored key
              </button>
            )}
          </div>
          {blocked && busy === '' && (
            <p className="muted small" data-testid="ai-blocked">
              {blocked}
            </p>
          )}
          {slow && (
            <div className="row" role="status" data-testid="ai-waiting">
              <span className="muted small">Still waiting for an answer…</span>
              <button
                type="button"
                data-testid="ai-cancel-test"
                onClick={() => void window.api.invoke('ai:cancel-test')}
              >
                Cancel
              </button>
            </div>
          )}
        </>
      )}
      {result && result.provider === p && (
        <p className={result.ok ? 'ok small' : 'error small'} data-testid="ai-result">
          {result.ok ? '✓' : '✗'} {result.message}
          {result.model ? ` Model: ${result.model}.` : ''}
          {result.sample ? ` Sample answer: “${result.sample}”` : ''}
        </p>
      )}
      {note && <p className="note">{note}</p>}
      {warning && (
        <p className="error small" data-testid="ai-warning">
          {warning}
        </p>
      )}
    </fieldset>
  )
}
