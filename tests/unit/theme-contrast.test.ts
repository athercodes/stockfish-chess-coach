import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const css = readFileSync(join(__dirname, '../../src/renderer/src/styles.css'), 'utf8')

function vars(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`)
  const block = css.slice(start, css.indexOf('}', start))
  return Object.fromEntries(
    [...block.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6});/g)].map((m) => [m[1], m[2]])
  )
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const light = vars(':root')
const dark = { ...light, ...vars(":root[data-theme='dark']") }

describe.each([
  ['light', light],
  ['dark', dark]
])('%s theme contrast', (_, t) => {
  const pairs = [
    ...['bg', 'panel', 'panel-2'].flatMap((bg) =>
      ['text', 'muted', 'accent', 'danger', 'ok'].map((fg) => [fg, bg])
    ),
    ['accent-text', 'accent'],
    ['panel', 'danger']
  ]
  it.each(pairs)('%s on %s is at least 4.5 to 1', (fg, bg) => {
    expect(ratio(t[fg], t[bg])).toBeGreaterThanOrEqual(4.5)
  })
})

describe('dark theme', () => {
  it('uses the chosen warm greys and amber', () => {
    expect(dark).toMatchObject({
      bg: '#1f1e1d',
      panel: '#262624',
      'panel-2': '#30302d',
      border: '#45443f',
      text: '#ece9e2',
      muted: '#a8a49a',
      accent: '#e0a458',
      'accent-text': '#1f1e1d'
    })
  })
})
