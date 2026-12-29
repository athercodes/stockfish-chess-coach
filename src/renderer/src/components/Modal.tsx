import { useEffect, useRef } from 'react'

const FOCUSABLE =
  'button, [href], input:not([type="hidden"]), select, textarea, [tabindex]:not([tabindex="-1"])'

export default function Modal(props: {
  title: string
  onClose: () => void
  children: React.ReactNode
  wide?: boolean
  testId?: string
  /** stays under the title, above the scrolling body */
  header?: React.ReactNode
  /** stays at the bottom, always visible */
  footer?: React.ReactNode
}): React.JSX.Element {
  const { title, onClose, children, wide, testId, header, footer } = props
  const box = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  })

  // keyboard-only use: focus moves into the dialog, Tab stays inside it, focus returns afterwards
  useEffect(() => {
    const el = box.current
    const previous = document.activeElement as HTMLElement | null
    const items = (): HTMLElement[] =>
      Array.from(el?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []).filter(
        (x) => !x.hasAttribute('disabled') && x.tabIndex >= 0 && x.offsetParent !== null
      )
    const all = items()
    const first =
      all.find((x) => x.getAttribute('aria-selected') === 'true') ??
      all.find((x) => x.closest('.modal-body') && x.matches('input, textarea, select, button')) ??
      all.find((x) => x.matches('.modal-foot .primary')) ??
      all.find((x) => x.closest('.modal-foot')) ??
      all[0]
    ;(first ?? el)?.focus()

    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        closeRef.current()
        return
      }
      if (e.key !== 'Tab') return
      const f = items()
      if (f.length === 0) return
      const i = f.indexOf(document.activeElement as HTMLElement)
      if (e.shiftKey && i <= 0) {
        e.preventDefault()
        f[f.length - 1].focus()
      } else if (!e.shiftKey && i === f.length - 1) {
        e.preventDefault()
        f[0].focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      previous?.focus?.()
    }
  }, [])

  return (
    <div className="modal-backdrop" onMouseDown={() => closeRef.current()}>
      <div
        ref={box}
        className={`modal ${wide ? 'wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        data-testid={testId}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2>{title}</h2>
          <button
            type="button"
            className="icon-btn"
            onClick={() => closeRef.current()}
            aria-label="Close"
          >
            ✕
          </button>
        </div>
        {header}
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  )
}
