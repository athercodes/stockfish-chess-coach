// A tiny scripted UCI engine for tests. Behaviour is chosen with environment variables:
//   MOCK_CRLF=1          end lines with \r\n
//   MOCK_SPLIT=1         write output one character at a time (tests chunk splitting)
//   MOCK_IGNORE_STOP=1   never answer `stop` (tests the kill + restart path)
//   MOCK_NOT_UCI=1       never answer `uci`
//   MOCK_CRASH_ON_GO=1   exit when `go` arrives
//   MOCK_CRASH_ON_FEN=s  exit when `go` arrives for a position whose FEN contains s
//   MOCK_DELAY=ms        delay between info lines (default 15)
const { Chess } = require('chess.js')

const eol = process.env.MOCK_CRLF ? '\r\n' : '\n'
const delay = Number(process.env.MOCK_DELAY || 15)
const options = { Threads: '1', Hash: '16', MultiPV: '1', WeightsFile: '', 'Debug Log File': '' }
let fen = new Chess().fen()
let timer = null
let searchSeq = 0

let splitQueue = ''
let splitTimer = null
function out(line) {
  const s = line + eol
  if (process.env.MOCK_SPLIT) {
    splitQueue += s
    if (!splitTimer) {
      splitTimer = true
      const pump = () => {
        if (!splitQueue) {
          splitTimer = null
          return
        }
        process.stdout.write(splitQueue.slice(0, 3))
        splitQueue = splitQueue.slice(3)
        setImmediate(pump)
      }
      setImmediate(pump)
    }
  } else process.stdout.write(s)
}

function legalUci() {
  const c = new Chess(fen)
  const ms = c.moves({ verbose: true })
  ms.sort((a, b) => Number(b.san.endsWith('#')) - Number(a.san.endsWith('#')))
  return ms.map((m) => m.from + m.to + (m.promotion || ''))
}

function finish(token) {
  if (timer) clearInterval(timer)
  timer = null
  const mv = legalUci()
  out(mv.length ? `bestmove ${mv[0]}` : 'bestmove (none)')
  searchSeq++
}

function go(args) {
  if (process.env.MOCK_CRASH_ON_GO) process.exit(3)
  if (process.env.MOCK_CRASH_ON_FEN && fen.includes(process.env.MOCK_CRASH_ON_FEN)) process.exit(3)
  const mv = legalUci()
  const mpv = Math.min(Number(options.MultiPV), Math.max(mv.length, 1))
  const infinite = args.includes('infinite')
  const di = args.indexOf('depth')
  const maxDepth = infinite
    ? 9999
    : di >= 0
      ? Number(args[di + 1])
      : args.includes('movetime')
        ? 6
        : 10
  if (mv.length === 0) {
    out('info depth 0 score mate 0')
    return finish()
  }
  let d = 0
  timer = setInterval(() => {
    d++
    for (let k = 1; k <= mpv; k++) {
      out(
        `info depth ${d} seldepth ${d + 2} multipv ${k} score cp ${d * 10 - (k - 1) * 20} nodes ${d * 1000} nps 500000 time ${d * 15} pv ${mv[k - 1]}`
      )
    }
    if (d >= maxDepth) finish()
  }, delay)
}

let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buf += chunk
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).replace(/\r$/, '').trim()
    buf = buf.slice(i + 1)
    handle(line)
  }
})
process.stdin.on('end', () => process.exit(0))

function handle(line) {
  const [cmd, ...rest] = line.split(/\s+/)
  switch (cmd) {
    case 'uci':
      if (process.env.MOCK_NOT_UCI) return
      out('id name MockFish 1.0')
      out('id author tests')
      out('option name Threads type spin default 1 min 1 max 64')
      out('option name Hash type spin default 16 min 1 max 4096')
      out('option name MultiPV type spin default 1 min 1 max 10')
      out('option name WeightsFile type string default <empty>')
      out('option name Clear Hash type button')
      out('option name Debug Log File type string default <empty>')
      out('uciok')
      break
    case 'isready':
      out('readyok')
      break
    case 'setoption': {
      const m = /^setoption name (.+?)(?: value (.*))?$/.exec(line)
      if (m) {
        options[m[1]] = m[2] === undefined ? '' : m[2]
        out(`info string setoption ${m[1]}=${m[2] === undefined ? '' : m[2]}`)
      }
      break
    }
    case 'position': {
      const m = /^position fen (.+)$/.exec(line)
      fen = m ? m[1] : new Chess().fen()
      break
    }
    case 'go':
      go(rest)
      break
    case 'stop':
      if (process.env.MOCK_IGNORE_STOP) return
      if (timer) finish()
      break
    case 'quit':
      process.exit(0)
  }
}
