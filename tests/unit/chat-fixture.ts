import { mainLine, parseGames } from '../../src/shared/chess/game'
import { SCHEMA_VERSION, type GameRecord } from '../../src/shared/types'

export function gameFromPgn(): GameRecord & { lastId: string } {
  const p = parseGames('1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 *')[0]
  const ids = mainLine(p.tree)
  return {
    schemaVersion: SCHEMA_VERSION,
    id: 'game-abcdef',
    headers: {},
    result: '*',
    tree: p.tree,
    source: { type: 'paste' },
    createdAt: '',
    updatedAt: '',
    thread: { messages: [] },
    lastId: ids[ids.length - 1]
  }
}
