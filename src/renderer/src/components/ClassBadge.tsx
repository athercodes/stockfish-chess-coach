import { CLASS_ICON_PATH, CLASS_META } from '@shared/chess/winning'
import type { MoveClass } from '@shared/chess/winning'

/** Round coloured mark with the class symbol, like the ones on the board. */
export default function ClassBadge({
  cls,
  size = 18
}: {
  cls: MoveClass
  size?: number
}): React.JSX.Element {
  const m = CLASS_META[cls]
  const icon = CLASS_ICON_PATH[cls]
  return (
    <span
      className="class-badge"
      data-cls={cls}
      title={m.label}
      style={{
        background: m.color,
        width: size,
        height: size,
        fontSize: Math.round(size * (m.glyph.length > 1 && cls !== 'excellent' ? 0.5 : 0.62))
      }}
    >
      {icon ? (
        <svg width={size * 0.64} height={size * 0.64} viewBox="0 0 24 24" aria-hidden="true">
          <path d={icon} fill="#fff" />
        </svg>
      ) : (
        m.glyph
      )}
    </span>
  )
}
