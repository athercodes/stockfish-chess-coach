import { useAppState } from '../state/store'
import { formatBytes } from '../state/engines'

export default function InstallProgressBar(): React.JSX.Element | null {
  const p = useAppState((s) => s.install)
  if (!p) return null
  const hasBar = p.phase === 'download' && p.total
  return (
    <div
      className={p.phase === 'error' ? 'error' : 'install-progress'}
      role="status"
      data-testid="install-progress"
    >
      <div>{p.message}</div>
      {hasBar ? (
        <>
          <progress value={p.received ?? 0} max={p.total} />
          <div className="muted small">
            {formatBytes(p.received ?? 0)} of {formatBytes(p.total ?? 0)}
            {' · '}
            {Math.round(((p.received ?? 0) / (p.total ?? 1)) * 100)}%
          </div>
        </>
      ) : null}
    </div>
  )
}
