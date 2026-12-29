// A tiny, safe renderer for coach answers: paragraphs, bullet/numbered lists, **bold**, *italic*, `code`.
// It builds React elements only (no HTML is ever injected).
import { Fragment } from 'react'

function inline(text: string, keyBase: string): React.ReactNode[] {
  const out: React.ReactNode[] = []
  const re = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\*[^*\n]+\*)/g
  let last = 0
  let m: RegExpExecArray | null
  let i = 0
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const tok = m[0]
    const key = `${keyBase}-${i++}`
    if (tok.startsWith('**')) out.push(<strong key={key}>{tok.slice(2, -2)}</strong>)
    else if (tok.startsWith('`')) out.push(<code key={key}>{tok.slice(1, -1)}</code>)
    else out.push(<em key={key}>{tok.slice(1, -1)}</em>)
    last = m.index + tok.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

export default function Markdown({ text }: { text: string }): React.JSX.Element {
  const blocks = text.replace(/\r\n/g, '\n').split(/\n{2,}/)
  return (
    <div className="md">
      {blocks.map((b, bi) => {
        const lines = b.split('\n').filter((l) => l.trim() !== '')
        if (lines.length === 0) return null
        const bullets = lines.every((l) => /^\s*[-*•]\s+/.test(l))
        const numbered = lines.every((l) => /^\s*\d+[.)]\s+/.test(l))
        if (bullets || numbered) {
          const Tag = numbered ? 'ol' : 'ul'
          return (
            <Tag key={bi}>
              {lines.map((l, li) => (
                <li key={li}>{inline(l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, ''), `${bi}-${li}`)}</li>
              ))}
            </Tag>
          )
        }
        return (
          <p key={bi}>
            {lines.map((l, li) => (
              <Fragment key={li}>
                {li > 0 && <br />}
                {inline(l, `${bi}-${li}`)}
              </Fragment>
            ))}
          </p>
        )
      })}
    </div>
  )
}
