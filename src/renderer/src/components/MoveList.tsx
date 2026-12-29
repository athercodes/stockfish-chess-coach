import { memo, useEffect, useMemo, useRef } from 'react'
import type { GameTree, MoveNode } from '@shared/chess/game'
import { ROOT, moveNumberOf } from '@shared/chess/game'
import type { ReviewData, ReviewMove } from '@shared/types'
import { positionVerdict } from '@shared/chess/review'
import { visibleComment } from '@shared/library'
import { CLASS_META, isNotable } from '@shared/chess/winning'

interface Props {
  tree: GameTree
  currentId: string
  review?: ReviewData
  onSelect: (id: string) => void
}

// memoised: a step through a long game must redraw two buttons, not hundreds
const MoveButton = memo(function MoveButton(props: {
  node: MoveNode
  showNumber: boolean
  current: boolean
  rm?: ReviewMove
  onSelect: (id: string) => void
}): React.JSX.Element {
  const { node, showNumber, current, rm, onSelect } = props
  const num = moveNumberOf(node)
  const label = node.color === 'w' ? `${num}.` : `${num}...`
  const cls = rm && isNotable(rm.cls) ? rm.cls : ''
  return (
    <span className="mv-group">
      {showNumber && <span className="mv-num">{label}</span>}
      <button
        type="button"
        data-node={node.id}
        data-testid={`move-${node.ply}`}
        className={`mv ${current ? 'current' : ''} ${cls}`}
        onClick={() => onSelect(node.id)}
      >
        {node.san}
        {cls && <span className="glyph">{CLASS_META[cls].glyph}</span>}
      </button>
    </span>
  )
})

export default function MoveList({ tree, currentId, review, onSelect }: Props): React.JSX.Element {
  const reviewByNode = useMemo(() => {
    const m = new Map<string, ReviewMove>()
    for (const r of review?.moves ?? []) {
      const played = positionVerdict(review, r.nodeId)?.played
      if (played) m.set(r.nodeId, played)
    }
    return m
  }, [review])
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = box.current?.querySelector<HTMLElement>('.mv.current')
    if (el && box.current) {
      const b = box.current.getBoundingClientRect()
      const r = el.getBoundingClientRect()
      if (r.top < b.top + 20 || r.bottom > b.bottom - 20) el.scrollIntoView({ block: 'center' })
    } else if (!el && box.current && currentId === ROOT) {
      box.current.scrollTop = 0
    }
  }, [currentId])

  const renderLine = (firstId: string, forceNumber: boolean): React.ReactNode[] => {
    const out: React.ReactNode[] = []
    let id: string | undefined = firstId
    let force = forceNumber
    while (id) {
      const node: MoveNode = tree.nodes[id]
      const parent: MoveNode = tree.nodes[node.parent as string]
      out.push(
        <MoveButton
          key={id}
          node={node}
          showNumber={node.color === 'w' || force}
          current={id === currentId}
          rm={reviewByNode.get(id)}
          onSelect={onSelect}
        />
      )
      force = false
      const comment = visibleComment(node.comment)
      if (comment)
        out.push(
          <span key={`c${id}`} className="mv-comment">
            {comment}
          </span>
        )
      if (parent.children[0] === id) {
        for (const sid of parent.children.slice(1)) {
          out.push(
            <span key={`v${sid}`} className="variation">
              ({renderLine(sid, true)})
            </span>
          )
          force = true
        }
      }
      id = node.children[0]
    }
    return out
  }

  const root = tree.nodes[ROOT]
  return (
    <div className="movelist" ref={box} data-testid="movelist">
      {visibleComment(root.comment) && (
        <div className="mv-comment">{visibleComment(root.comment)}</div>
      )}
      {root.children.length === 0 ? (
        <div className="muted small">No moves yet. Paste a PGN, or play moves on the board.</div>
      ) : (
        <div className="mv-flow">
          {renderLine(root.children[0], tree.nodes[root.children[0]].color === 'b')}
        </div>
      )}
    </div>
  )
}
