import { useRef } from 'react'
import { CLASS_META, isNotable, winningChances, type Score } from '@shared/chess/winning'
import type { ReviewMove } from '@shared/types'

interface Props {
  evals: Score[]
  moves: ReviewMove[]
  /** index of the position shown on the board (0 = start), or null if it is not on the main line */
  current: number | null
  onSelect: (index: number) => void
}

const W = 400
const H = 120
const PAD = 4

/** Evaluation graph across the game (White's advantage fills from the bottom). Click to jump to a move. */
export default function EvalGraph({ evals, moves, current, onSelect }: Props): React.JSX.Element {
  const ref = useRef<SVGSVGElement>(null)
  const n = evals.length
  if (n < 2) return <div className="muted small">Not enough positions for a graph.</div>

  const x = (i: number): number => PAD + (i / (n - 1)) * (W - 2 * PAD)
  const y = (s: Score): number => H / 2 - winningChances(s) * (H / 2 - 4)
  const pts = evals.map((s, i) => `${x(i).toFixed(1)},${y(s).toFixed(1)}`)
  const area = `M ${x(0)},${H} L ${pts.join(' L ')} L ${x(n - 1)},${H} Z`

  const click = (e: React.MouseEvent<SVGSVGElement>): void => {
    const r = ref.current?.getBoundingClientRect()
    if (!r) return
    const frac = (e.clientX - r.left) / r.width
    const px = frac * W
    const i = Math.round(((px - PAD) / (W - 2 * PAD)) * (n - 1))
    onSelect(Math.max(0, Math.min(n - 1, i)))
  }

  return (
    <svg
      ref={ref}
      className="eval-graph"
      data-testid="eval-graph"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label="Evaluation graph. Click to jump to a move."
      onClick={click}
    >
      <rect x="0" y="0" width={W} height={H} fill="#3a3a3a" rx="4" />
      <path d={area} fill="#f2f2f2" />
      <line
        x1="0"
        y1={H / 2}
        x2={W}
        y2={H / 2}
        stroke="#888"
        strokeDasharray="3 3"
        strokeWidth="1"
      />
      {moves
        .filter((m) => isNotable(m.cls))
        .map((m) => (
          <circle
            key={m.nodeId}
            cx={x(m.ply)}
            cy={y(evals[m.ply] ?? { cp: 0 })}
            r={m.cls === 'blunder' ? 4 : 3}
            fill={CLASS_META[m.cls].color}
            stroke="#111"
            strokeWidth="0.8"
          />
        ))}
      {current !== null && current >= 0 && current < n && (
        <line
          x1={x(current)}
          y1="0"
          x2={x(current)}
          y2={H}
          stroke="var(--accent)"
          strokeWidth="2"
          data-testid="graph-cursor"
        />
      )}
    </svg>
  )
}
