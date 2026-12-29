// SVG for class marks drawn on the board (chessground custom shapes: a 100x100 box per square, origin at
// the square's top-left corner). Two kinds, in two different corners so they never overlap:
//   'move' = how the move that was just played was rated, top-right corner of the piece's square;
//   'line' = how good an engine line is, bottom-left corner of the line's target square (with its rank).
import type { DrawShape } from '@lichess-org/chessground/draw'
import type { Key } from '@lichess-org/chessground/types'
import { CLASS_ICON_PATH, CLASS_META, type MoveClass } from '@shared/chess/winning'

export interface BoardMark {
  square: string
  cls: MoveClass
  kind: 'line' | 'move'
  /** for lines: which engine lines end here, e.g. "1" or "1,2" */
  rank?: string
}

const R = 13 // badge radius, in 1/100 of a square
const FONT = 'Segoe UI, Arial, sans-serif'

function glyphSize(cls: MoveClass): number {
  const g = CLASS_META[cls].glyph
  return g.length > 1 ? 14 : 19
}

function badge(cx: number, cy: number, cls: MoveClass): string {
  const { glyph, color } = CLASS_META[cls]
  const icon = CLASS_ICON_PATH[cls]
  const s = 0.6 // icon scale: a 24-unit path becomes about 14 units
  const inner = icon
    ? `<path d="${icon}" fill="#fff" transform="translate(${cx - 12 * s} ${cy - 12 * s}) scale(${s})"/>`
    : `<text x="${cx}" y="${cy + 1}" text-anchor="middle" dominant-baseline="central" font-size="${glyphSize(cls)}" font-weight="800" fill="#fff" font-family="${FONT}">${glyph}</text>`
  return `<circle cx="${cx}" cy="${cy}" r="${R}" fill="${color}" stroke="#fff" stroke-width="2.5"/>${inner}`
}

function svgFor(m: BoardMark): string {
  if (m.kind === 'move') return `<g data-mark="move">${badge(84, 16, m.cls)}</g>`
  const rank = m.rank
    ? `<text x="${16 + R + 3}" y="91" font-size="17" font-weight="800" fill="#fff" stroke="#000" stroke-width="3" paint-order="stroke" font-family="${FONT}">${m.rank}</text>`
    : ''
  return `<g data-mark="line">${badge(16, 84, m.cls)}${rank}</g>`
}

export function marksToShapes(marks: BoardMark[]): DrawShape[] {
  return marks.map((m) => ({
    orig: m.square as Key,
    customSvg: { html: svgFor(m), center: 'orig' as const }
  }))
}
