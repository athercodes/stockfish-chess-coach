// The description part of the move card: the AI's text, or why there is none and what to do about it.
import { autoByDefault, PROVIDER_INFO } from '@shared/ai-providers'
import { getState, setState, useAppState } from '../state/store'
import { cancelDescribe, startDescribe, useFactsKey } from '../state/describe'

export default function MoveDescription(props: {
  nodeId: string
  /** the review covers the whole game */
  complete: boolean
}): React.JSX.Element | null {
  const { nodeId, complete } = props
  const gameId = useAppState((s) => s.game?.id)
  const item = useAppState((s) => s.game?.descriptions?.items[nodeId])
  const job = useAppState((s) => (s.game ? s.describe[s.game.id] : undefined))
  const ai = useAppState((s) => s.settings.ai)
  const key = useFactsKey(nodeId)
  const p = ai.provider
  if (!gameId) return null

  const current = !!item && item.key === key
  const text = item?.text && (
    <>
      <p className="explain" data-testid="move-description">
        {item.text}
      </p>
      <p className="muted small">Written by {item.model} from engine facts. It can be wrong.</p>
    </>
  )
  if (current && text) return text

  const waiting =
    (job?.state === 'queued' && !(item?.failed && current)) ||
    (job?.state === 'running' && job.nodeIds.includes(nodeId))
  if (waiting)
    return (
      <>
        {text}
        <div className="row" data-testid="description-busy">
          <span className="muted small">{job?.status ?? 'writing…'}</span>
          <button
            type="button"
            className="small-btn"
            data-testid="describe-cancel"
            onClick={() => void cancelDescribe(gameId)}
          >
            Cancel
          </button>
        </div>
      </>
    )

  const run = (label: string, testId: string, retry?: string[]): React.JSX.Element => (
    <button
      type="button"
      className="small-btn"
      data-testid={testId}
      disabled={!complete}
      title={complete ? undefined : 'Review the whole game first'}
      onClick={() => void startDescribe(gameId, retry)}
    >
      {label}
    </button>
  )

  if (p === 'none')
    return (
      <>
        {text}
        <div data-testid="no-ai">
          <p className="small">
            Connect a free Google AI Studio key (or another AI) to get move descriptions.
          </p>
          <button
            type="button"
            className="small-btn"
            data-testid="setup-ai"
            onClick={() => setState({ modal: 'settings' })}
          >
            Set up AI…
          </button>
        </div>
      </>
    )

  if (current && item.failed)
    return (
      <div data-testid="description-failed">
        <p className="muted small" title={`Rejected because ${item.failed}.`}>
          No reliable description for this move
        </p>
        {job?.state === 'error' && (
          <p className="error small" data-testid="description-error">
            {job.error}
          </p>
        )}
        {run('Retry', 'describe-retry', [nodeId])}
      </div>
    )

  if (job?.state === 'error')
    return (
      <>
        {text}
        <p className="error small" data-testid="description-error">
          {job.error}
        </p>
        {run('Retry', 'describe-retry')}
      </>
    )

  const setAuto = async (on: boolean): Promise<void> => {
    await window.api.invoke('settings:set', { ai: { autoDescribe: { [p]: on } } })
    const { settings } = getState()
    setState({
      settings: {
        ...settings,
        ai: { ...settings.ai, autoDescribe: { ...settings.ai.autoDescribe, [p]: on } }
      }
    })
  }

  return (
    <>
      {text && (
        <>
          {text}
          <p className="muted small">Written before this move&apos;s facts changed.</p>
        </>
      )}
      <div className="row wrap">
        {run(text ? 'Update the descriptions' : 'Describe this game', 'describe-game')}
      </div>
      {!autoByDefault(p) && (
        <>
          <p className="muted small" data-testid="describe-cost">
            {p === 'claude-code'
              ? 'Uses your Claude plan.'
              : `Sent to ${p === 'custom' ? 'your server' : PROVIDER_INFO[p].name}: it may be billed to your account.`}
          </p>
          <label className="small">
            <input
              type="checkbox"
              data-testid="describe-auto"
              checked={!!ai.autoDescribe[p]}
              onChange={(e) => void setAuto(e.target.checked)}
            />{' '}
            Do this automatically after each review
          </label>
        </>
      )}
    </>
  )
}
