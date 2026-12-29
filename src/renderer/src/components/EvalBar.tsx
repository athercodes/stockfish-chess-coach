import { winningChances, formatScore, type Score } from '@shared/chess/winning'
import { evalBarLabel, evalLabelBackdrop } from '@shared/library'
import { useAppState } from '../state/store'

/** Vertical bar showing who is better, from White's point of view. */
export default function EvalBar({
  orientation
}: {
  orientation: 'white' | 'black'
}): React.JSX.Element {
  const score = useAppState((s) => s.evalScore)
  const wc = score ? winningChances(score) : 0
  const whitePct = Math.round(((wc + 1) / 2) * 1000) / 10
  const label = score ? formatScore(score) : ''
  const shortLabel = score ? evalBarLabel(score) : ''
  return (
    <div
      className={`evalbar ${orientation === 'black' ? 'flipped' : ''}`}
      data-testid="evalbar"
      aria-label={score ? `Evaluation ${label}` : 'No evaluation'}
      title={label || 'No evaluation yet'}
    >
      <div className="evalbar-white" style={{ height: `${score ? whitePct : 50}%` }} />
      {shortLabel && (
        <span className={`evalbar-label ${evalLabelBackdrop(whitePct)}`}>{shortLabel}</span>
      )}
    </div>
  )
}

export type { Score }
