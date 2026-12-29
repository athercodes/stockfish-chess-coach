import { dirname } from 'path'
import { promises as fs } from 'fs'
import { UciProcess, EngineError, type EngineIdentity } from './uci'
import { START_FEN, parseUciMove } from '../../shared/chess/game'

/**
 * Prove an executable is a working UCI engine: `uci` -> `uciok`, `isready` -> `readyok`, and a real
 * `go depth 5` that returns a legal-looking move. (A build for an unsupported CPU can pass the handshake
 * and still crash on its first search, so the handshake alone is not enough.)
 */
export async function verifyEngine(
  path: string,
  opts: { searchTimeoutMs?: number } = {}
): Promise<EngineIdentity> {
  const st = await fs.stat(path).catch(() => null)
  if (!st || !st.isFile()) throw new EngineError(`No file at ${path}`)
  const p = new UciProcess({
    command: path,
    cwd: dirname(path),
    handshakeTimeoutMs: 20_000,
    readyTimeoutMs: 20_000,
    stopTimeoutMs: 2_000
  })
  try {
    const id = await p.start()
    const { result } = p.search({ fen: START_FEN, depth: 5 })
    const timeout = new Promise<never>((_, rej) =>
      setTimeout(
        () =>
          rej(
            new EngineError('The engine did not finish a short test search in time.', p.lastTraffic)
          ),
        opts.searchTimeoutMs ?? 40_000
      )
    )
    const r = await Promise.race([result, timeout])
    const mv = r.bestmove.move
    if (!mv || !parseUciMove(mv)) {
      throw new EngineError(
        'The engine started but did not return a move for a test search.',
        p.lastTraffic
      )
    }
    return id
  } finally {
    await p.quit(500).catch(() => undefined)
  }
}
