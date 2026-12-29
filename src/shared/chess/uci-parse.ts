// Pure UCI text parsing: no I/O. Handles CRLF and chunk-split lines.

/** Splits a byte/text stream into complete lines. Handles \r\n, \n and partial chunks. */
export class LineSplitter {
  private buf = ''
  push(chunk: string): string[] {
    this.buf += chunk
    const out: string[] = []
    let idx: number
    while ((idx = this.buf.search(/\r?\n|\r/)) !== -1) {
      const m = /\r\n|\n|\r/.exec(this.buf.slice(idx))
      const len = m ? m[0].length : 1
      out.push(this.buf.slice(0, idx))
      this.buf = this.buf.slice(idx + len)
    }
    return out.filter((l) => l.length > 0)
  }
  /** Remaining partial line (without terminator). */
  rest(): string {
    return this.buf
  }
}

export interface InfoLine {
  depth?: number
  seldepth?: number
  multipv: number
  score?: { cp?: number; mate?: number; bound?: 'lower' | 'upper' }
  nodes?: number
  nps?: number
  time?: number
  hashfull?: number
  tbhits?: number
  pv: string[]
  currmove?: string
  string?: string
}

const INT_KEYS = new Set([
  'depth',
  'seldepth',
  'multipv',
  'nodes',
  'nps',
  'time',
  'hashfull',
  'tbhits',
  'currmovenumber',
  'cpuload'
])

/** Parse an `info ...` line. Returns null if it is not an info line. */
export function parseInfo(line: string): InfoLine | null {
  const t = line.trim().split(/\s+/)
  if (t[0] !== 'info') return null
  const res: InfoLine = { multipv: 1, pv: [] }
  let i = 1
  while (i < t.length) {
    const k = t[i]
    if (k === 'string') {
      res.string = t.slice(i + 1).join(' ')
      break
    }
    if (k === 'pv') {
      res.pv = t.slice(i + 1)
      break
    }
    if (k === 'score') {
      const kind = t[i + 1]
      const val = Number(t[i + 2])
      if ((kind === 'cp' || kind === 'mate') && Number.isFinite(val)) {
        res.score = kind === 'cp' ? { cp: val } : { mate: val }
        i += 3
        if (t[i] === 'lowerbound' || t[i] === 'upperbound') {
          res.score.bound = t[i] === 'lowerbound' ? 'lower' : 'upper'
          i += 1
        }
        continue
      }
      i += 1
      continue
    }
    if (k === 'currmove') {
      res.currmove = t[i + 1]
      i += 2
      continue
    }
    if (k === 'refutation' || k === 'currline') {
      break
    }
    if (INT_KEYS.has(k)) {
      const v = Number(t[i + 1])
      if (Number.isFinite(v)) {
        if (
          k === 'depth' ||
          k === 'seldepth' ||
          k === 'multipv' ||
          k === 'nodes' ||
          k === 'nps' ||
          k === 'time' ||
          k === 'hashfull' ||
          k === 'tbhits'
        ) {
          ;(res as unknown as Record<string, number>)[k] = v
        }
      }
      i += 2
      continue
    }
    i += 1
  }
  return res
}

export type UciOptionType = 'check' | 'spin' | 'combo' | 'button' | 'string'

export interface UciOption {
  name: string
  type: UciOptionType
  default?: string
  min?: number
  max?: number
  vars: string[]
}

const OPT_KEYWORDS = new Set(['name', 'type', 'default', 'min', 'max', 'var'])

/** Parse `option name <id> type <t> [default <x>] [min <x>] [max <y>] [var <v>]*`. Names/values may contain spaces. */
export function parseOption(line: string): UciOption | null {
  const t = line.trim().split(/\s+/)
  if (t[0] !== 'option' || t[1] !== 'name') return null
  const fields: Record<string, string[]> = {}
  const vars: string[] = []
  let cur: string | null = null
  let curVar: string[] | null = null
  for (let i = 1; i < t.length; i++) {
    const w = t[i]
    // A keyword always starts a new field. Engines (Stockfish, Lc0, ...) never use these bare words in names.
    if (OPT_KEYWORDS.has(w)) {
      if (curVar) {
        vars.push(curVar.join(' '))
        curVar = null
      }
      if (w === 'var') {
        curVar = []
        cur = 'var'
      } else {
        cur = w
        fields[cur] = []
      }
      continue
    }
    if (cur === 'var' && curVar) curVar.push(w)
    else if (cur) fields[cur].push(w)
  }
  if (curVar) vars.push(curVar.join(' '))
  const name = (fields['name'] ?? []).join(' ')
  const type = (fields['type'] ?? [])[0] as UciOptionType | undefined
  if (!name || !type || !['check', 'spin', 'combo', 'button', 'string'].includes(type)) return null
  const def = fields['default'] ? fields['default'].join(' ') : undefined
  const min = fields['min'] ? Number(fields['min'][0]) : undefined
  const max = fields['max'] ? Number(fields['max'][0]) : undefined
  return {
    name,
    type,
    default: def === '<empty>' ? '' : def,
    min: Number.isFinite(min as number) ? min : undefined,
    max: Number.isFinite(max as number) ? max : undefined,
    vars
  }
}

export interface BestMove {
  /** UCI move, or null for `(none)` / `0000` (no legal move: mate or stalemate) */
  move: string | null
  ponder?: string
}

export function parseBestMove(line: string): BestMove | null {
  const t = line.trim().split(/\s+/)
  if (t[0] !== 'bestmove') return null
  const m = t[1]
  const move = !m || m === '(none)' || m === '0000' ? null : m
  const pi = t.indexOf('ponder')
  return { move, ponder: pi >= 0 ? t[pi + 1] : undefined }
}

export function parseId(line: string): { key: 'name' | 'author'; value: string } | null {
  const m = /^id\s+(name|author)\s+(.*)$/.exec(line.trim())
  return m ? { key: m[1] as 'name' | 'author', value: m[2] } : null
}
