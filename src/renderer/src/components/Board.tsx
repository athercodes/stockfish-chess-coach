import { useEffect, useRef, useState } from 'react'
import { Chessground } from '@lichess-org/chessground'
import type { Api } from '@lichess-org/chessground/api'
import type { Key } from '@lichess-org/chessground/types'
import type { DrawShape } from '@lichess-org/chessground/draw'
import { gameStatus, legalDests, sideToMove, START_FEN } from '@shared/chess/game'
import type { BoardArrow } from '@shared/ipc'
import { marksToShapes, type BoardMark } from './boardMarks'

interface Props {
  fen: string
  orientation: 'white' | 'black'
  /** UCI of the last move (e.g. e2e4), or '' */
  lastMoveUci: string
  arrows: BoardArrow[]
  marks?: BoardMark[]
  onMove: (from: string, to: string, promotion?: string) => void
}

const PROMO: { role: string; label: string }[] = [
  { role: 'q', label: 'Queen' },
  { role: 'r', label: 'Rook' },
  { role: 'b', label: 'Bishop' },
  { role: 'n', label: 'Knight' }
]

function safeFen(fen: string): string {
  return fen || START_FEN
}

export default function Board({
  fen,
  orientation,
  lastMoveUci,
  arrows,
  marks = [],
  onMove
}: Props): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const cg = useRef<Api | null>(null)
  const onMoveRef = useRef(onMove)
  const fenRef = useRef(fen)
  useEffect(() => {
    onMoveRef.current = onMove
    fenRef.current = fen
  })
  const [promo, setPromo] = useState<{ from: string; to: string } | null>(null)

  // create once
  useEffect(() => {
    if (!host.current) return
    const api = Chessground(host.current, {
      fen: safeFen(fen).split(' ')[0],
      coordinates: true,
      animation: { enabled: true, duration: 160 },
      highlight: { lastMove: true, check: true },
      draggable: { enabled: true, showGhost: true },
      movable: {
        free: false,
        color: 'both',
        showDests: true,
        events: {
          after: (orig: Key, dest: Key) => {
            const piece = api.state.pieces.get(dest)
            const rank = dest[1]
            if (piece?.role === 'pawn' && (rank === '8' || rank === '1')) {
              setPromo({ from: orig, to: dest })
              return
            }
            onMoveRef.current(orig, dest)
          }
        }
      }
    })
    cg.current = api
    return () => {
      api.destroy()
      cg.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // sync position
  useEffect(() => {
    const api = cg.current
    if (!api) return
    const f = safeFen(fen)
    const turn = sideToMove(f) === 'w' ? 'white' : 'black'
    let dests = new Map<Key, Key[]>()
    let check: boolean | 'white' | 'black' = false
    try {
      dests = legalDests(f) as Map<Key, Key[]>
      const st = gameStatus(f)
      check = st.inCheck ? turn : false
    } catch {
      /* invalid fen: no moves */
    }
    const last: [Key, Key] | undefined =
      lastMoveUci.length >= 4
        ? [lastMoveUci.slice(0, 2) as Key, lastMoveUci.slice(2, 4) as Key]
        : undefined
    api.set({
      fen: f.split(' ')[0],
      turnColor: turn,
      check,
      lastMove: last,
      orientation,
      movable: { color: 'both', dests }
    })
    setPromo(null)
  }, [fen, lastMoveUci, orientation])

  // arrows
  useEffect(() => {
    const api = cg.current
    if (!api) return
    const shapes: DrawShape[] = arrows.map((a) => ({
      orig: a.from as Key,
      dest: a.to as Key,
      brush: a.color
    }))
    api.setAutoShapes([...shapes, ...marksToShapes(marks)])
  }, [arrows, marks, fen])

  const cancelPromo = (): void => {
    setPromo(null)
    // snap the piece back
    cg.current?.set({ fen: safeFen(fenRef.current).split(' ')[0] })
  }

  return (
    <div className="board-wrap" data-testid="board" data-fen={fen} data-orientation={orientation}>
      <div ref={host} className="cg-host" />
      {promo && (
        <div
          className="promo-overlay"
          onClick={cancelPromo}
          role="dialog"
          aria-label="Choose promotion"
        >
          <div className="promo-box" onClick={(e) => e.stopPropagation()}>
            {PROMO.map((p) => (
              <button
                key={p.role}
                data-testid={`promo-${p.role}`}
                onClick={() => {
                  const m = promo
                  setPromo(null)
                  onMoveRef.current(m.from, m.to, p.role)
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
