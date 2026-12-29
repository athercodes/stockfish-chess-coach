import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { ChessTools, ToolError, type ToolDeps, type TurnContext } from '../../src/main/coach/tools'
import type { CoachEnginePool, PoolAnalysis } from '../../src/main/coach/engine-pool'
import { addMove, mainLine, parseGames, START_FEN, uciLineToSan } from '../../src/shared/chess/game'
import { buildReviewMoves, type PositionResult } from '../../src/shared/chess/review'
import { MAX_TOOL_CALLS_PER_TURN } from '../../src/shared/coach-tools'
import { DEFAULT_SETTINGS, SCHEMA_VERSION, type GameRecord } from '../../src/shared/types'
import type { EngineRecord } from '../../src/shared/engine-types'
import type { BoardArrow } from '../../src/shared/ipc'

const [parsed] = parseGames(readFileSync(resolve(__dirname, '../fixtures/blunder.pgn'), 'utf8'))
const ids = mainLine(parsed.tree)
const fens = [parsed.tree.startFen, ...ids.map((id) => parsed.tree.nodes[id].fen)]
const BEFORE = fens[5] // before 3...Nf6 (black to move)
const AFTER = fens[6] // after 3...Nf6 (white to move, Qxf7# available)

const engine = (id: string, enabled = true): EngineRecord => ({
  id,
  name: `Engine ${id}`,
  path: 'x',
  kind: 'uci',
  enabled,
  managed: false,
  options: {},
  installedAt: ''
})

interface PoolCall {
  engine: string
  fen: string
  depth?: number
  multipv?: number
}

function setup(
  over: { review?: boolean; game?: GameRecord | null; settings?: typeof DEFAULT_SETTINGS } = {}
): {
  tools: ChessTools
  poolCalls: PoolCall[]
  arrows: BoardArrow[][]
  positions: string[]
  setAnalysis: (fn: (fen: string) => Partial<PoolAnalysis>) => void
  game: GameRecord
  turn: TurnContext
} {
  const poolCalls: PoolCall[] = []
  const arrows: BoardArrow[][] = []
  const positions: string[] = []
  let analysis: (fen: string) => Partial<PoolAnalysis> = () => ({})
  const pool = {
    analyze: async (
      eng: { id: string; name: string },
      fen: string,
      o: { depth?: number; multipv?: number }
    ): Promise<PoolAnalysis> => {
      poolCalls.push({ engine: eng.id, fen, depth: o.depth, multipv: o.multipv })
      return {
        engine: eng.name,
        fen,
        sideToMove: fen.split(' ')[1] === 'b' ? 'b' : 'w',
        depth: 14,
        lines: [{ rank: 1, score: { cp: 30 }, scoreText: '+0.30', depth: 14, pv: ['e4', 'e5'] }],
        bestMove: { san: 'e4', uci: 'e2e4' },
        score: { cp: 30 },
        ...analysis(fen)
      }
    }
  } as unknown as CoachEnginePool

  const R = (score: PositionResult['score'], best: string | null): PositionResult => ({
    score,
    bestUci: best,
    pvUci: best ? [best] : []
  })
  const results = [
    R({ cp: 20 }, 'e2e4'),
    R({ cp: 25 }, 'e7e5'),
    R({ cp: 30 }, 'g1f3'),
    R({ cp: 20 }, 'b8c6'),
    R({ cp: 40 }, 'f1c4'),
    R({ cp: 60 }, 'g7g6'),
    R({ mate: 1 }, 'h5f7'),
    R({ cp: 100000 }, null)
  ]
  const moves = buildReviewMoves(
    parsed.tree.startFen,
    ids.map((id) => ({ nodeId: id, uci: parsed.tree.nodes[id].uci })),
    results,
    DEFAULT_SETTINGS.thresholds,
    (k) => fens[k]
  )
  const game: GameRecord =
    over.game ??
    ({
      schemaVersion: SCHEMA_VERSION,
      id: 'game-abcdef',
      headers: parsed.headers,
      result: '1-0',
      tree: structuredClone(parsed.tree),
      source: { type: 'paste' },
      createdAt: '',
      updatedAt: '',
      thread: { messages: [] },
      review:
        over.review === false
          ? undefined
          : {
              formatVersion: 3,
              engineId: 'e1',
              engineName: 'Engine e1',
              depth: 16,
              createdAt: '',
              complete: true,
              positionEvals: results.map((r) => r.score),
              moves
            }
    } as GameRecord)
  const engines = [engine('e1'), engine('e2'), engine('off', false)]
  const settings = over.settings ?? { ...DEFAULT_SETTINGS, defaultEngineId: 'e2' }
  const deps: ToolDeps = {
    listEngines: async () => engines,
    poolEngine: (rec) => ({
      id: rec.id,
      name: rec.name,
      spawn: async () => {
        throw new Error('unused')
      },
      release: async () => undefined
    }),
    getLiveView: () => ({
      gameId: game.id,
      fen: START_FEN,
      fenBefore: null,
      nodeId: 'root',
      ply: 0,
      lastMoveSan: null,
      pgnSoFar: '',
      sideToMove: 'w',
      startFen: START_FEN,
      headers: {}
    }),
    getGame: async (id) => (id === game.id ? game : null),
    getSettings: async () => settings,
    emitArrows: (a) => arrows.push(a),
    emitSetPosition: (f) => positions.push(f)
  }
  const tools = new ChessTools(deps, pool)
  const turn: TurnContext = {
    turnId: 't',
    gameId: game.id,
    nodeId: ids[5],
    fen: AFTER,
    fenBefore: BEFORE,
    ply: 6,
    lastMoveSan: 'Nf6',
    sideToMove: 'w',
    pgnSoFar: '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6',
    startFen: START_FEN,
    headers: { White: 'Fixture White', Black: 'Fixture Black', Result: '1-0' }
  }
  tools.beginTurn(turn)
  return { tools, poolCalls, arrows, positions, setAnalysis: (fn) => (analysis = fn), game, turn }
}

const run = (t: ChessTools, name: string, args: unknown = {}): Promise<Record<string, unknown>> =>
  t.run(name, args) as Promise<Record<string, unknown>>

describe('turn handling and validation', () => {
  it('refuses calls with no active turn and unknown tools', async () => {
    const { tools } = setup()
    tools.endTurn()
    await expect(tools.run('list_engines', {})).rejects.toThrow(/No coach conversation/)
    tools.beginTurn(setup().turn)
    await expect(tools.run('run_shell', {})).rejects.toThrow(/Unknown tool/)
  })
  it('allows 20 calls per turn, then stops; a new turn resets the counter', async () => {
    const { tools, turn } = setup()
    for (let i = 0; i < MAX_TOOL_CALLS_PER_TURN; i++) await tools.run('list_engines', {})
    await expect(tools.run('list_engines', {})).rejects.toThrow(/Tool call limit reached/)
    tools.beginTurn(turn)
    await expect(tools.run('list_engines', {})).resolves.toBeTruthy()
  })
  it('turns schema problems into readable ToolErrors', async () => {
    const { tools } = setup()
    await expect(tools.run('analyze_position', { fen: AFTER, depth: 99 })).rejects.toBeInstanceOf(
      ToolError
    )
    await expect(tools.run('analyze_position', { fen: AFTER, multipv: 0 })).rejects.toThrow(
      /Invalid arguments/
    )
    await expect(tools.run('analyze_position', { fen: 'garbage garbage garbage' })).rejects.toThrow(
      /not a valid chess position/
    )
  })
})

describe('analyze_position', () => {
  it('forwards depth and multipv, defaults to the user default engine, and returns SAN lines with White-POV evals', async () => {
    const { tools, poolCalls } = setup()
    const r = await run(tools, 'analyze_position', { fen: AFTER, depth: 10, multipv: 2 })
    expect(poolCalls).toEqual([{ engine: 'e2', fen: AFTER, depth: 10, multipv: 2 }]) // e2 = defaultEngineId
    expect((r.lines as { eval: string }[])[0].eval).toContain('positive = good for White')
    expect(r.note).toMatch(/White's point of view/)
  })
  it('accepts only registered, enabled engine ids', async () => {
    const { tools, poolCalls } = setup()
    await run(tools, 'analyze_position', { fen: AFTER, engine: 'e1' })
    expect(poolCalls[0].engine).toBe('e1')
    await expect(tools.run('analyze_position', { fen: AFTER, engine: 'off' })).rejects.toThrow(
      /Unknown engine "off"\. Available ids: e1, e2/
    )
    await expect(
      tools.run('analyze_position', { fen: AFTER, engine: '../../evil.exe' })
    ).rejects.toThrow(/Unknown engine/)
  })
})

describe('evaluate_move', () => {
  it('classifies a move that throws away a win as a blunder and reports the engine alternative', async () => {
    // a move the stored review does not cover: the engine is asked
    const { tools, poolCalls, setAnalysis } = setup({ review: false })
    setAnalysis((fen) =>
      fen === BEFORE
        ? {
            score: { cp: 60 },
            bestMove: { san: 'g6', uci: 'g7g6' },
            lines: [{ rank: 1, score: { cp: 60 }, scoreText: '', depth: 14, pv: ['g6', 'Qf3'] }]
          }
        : {
            score: { mate: 1 },
            bestMove: { san: 'Qxf7#', uci: 'h5f7' },
            lines: [{ rank: 1, score: { mate: 1 }, scoreText: '', depth: 14, pv: ['Qxf7#'] }]
          }
    )
    const r = await run(tools, 'evaluate_move', { fen: BEFORE, move: 'Nf6' })
    expect(poolCalls.map((c) => c.fen)).toEqual([BEFORE, AFTER]) // before AND after the move
    expect(r.move).toBe('Nf6')
    expect(r.classification).toBe('blunder')
    expect(r.lossInWinningChances as number).toBeGreaterThan(0.5)
    expect(r.playedIsEngineBest).toBe(false)
    expect(r.evalAfter).toContain('White mates in 1')
    expect((r.bestMove as { san: string }).san).toBe('g6')
    expect(r.bestLine).toBe('g6 Qf3')
    expect(String(r.classificationScale)).toContain('blunder >= 0.4')
  })
  it('a reviewed move gets the verdict of the review, labelled, and no new search', async () => {
    const { tools, poolCalls, game } = setup()
    const reviewed = game.review!.moves[5] // 3... Nf6
    const r = await run(tools, 'evaluate_move', { fen: BEFORE, move: 'Nf6' })
    expect(poolCalls).toHaveLength(0)
    expect(String(r.source)).toContain('stored game review')
    const key = await run(tools, 'get_game_review', { ply: reviewed.ply })
    for (const k of ['classification', 'evalBefore', 'evalAfter', 'lossInWinningChances'])
      expect(r[k]).toEqual(key[k])
    // the reply that punished it comes along, so the coach can say why
    expect(r.lineAfterPlayedMove).toBe(
      uciLineToSan(game.tree.nodes[reviewed.nodeId].fen, reviewed.afterPv!).join(' ')
    )
    expect(String(r.lineAfterPlayedMove)).toContain('Qxf7')
    // another move in the same position is not in the review: the engine answers
    await run(tools, 'evaluate_move', { fen: BEFORE, move: 'g6' })
    expect(poolCalls.length).toBeGreaterThan(0)
  })
  it('a review made by an older version is not quoted', async () => {
    const { tools, poolCalls, game } = setup()
    delete game.review!.formatVersion
    const r = await run(tools, 'evaluate_move', { fen: BEFORE, move: 'Nf6' })
    expect(r.source).toBeUndefined()
    expect(poolCalls.length).toBeGreaterThan(0)
  })
  it('the engine best move has zero loss; UCI input works; illegal moves are refused', async () => {
    const { tools, setAnalysis } = setup()
    setAnalysis(() => ({ bestMove: { san: 'g6', uci: 'g7g6' } }))
    const best = await run(tools, 'evaluate_move', { fen: BEFORE, move: 'g7g6' })
    expect(best.playedIsEngineBest).toBe(true)
    expect(best.lossInWinningChances).toBe(0)
    expect(best.classification).toBe('best')
    await expect(tools.run('evaluate_move', { fen: BEFORE, move: 'Qh8' })).rejects.toThrow(
      /not a legal move/
    )
  })
  it('a move that ends the game is scored by the rules, not the engine', async () => {
    const { tools, setAnalysis } = setup()
    setAnalysis((fen) =>
      fen === AFTER ? { score: { cp: 0 }, bestMove: { san: 'Qxf7#', uci: 'h5f7' } } : {}
    )
    // White mates with Qxf7#: after the move Black is checkmated (terminal), so the result is a White win
    const r = await run(tools, 'evaluate_move', { fen: AFTER, move: 'Qxf7#' })
    expect(r.evalAfter).toContain('White has won')
    expect(r.classification).toBe('best')
  })
})

describe('get_game_review', () => {
  it('returns counts and the key moments, classified with the CURRENT thresholds', async () => {
    const { tools } = setup()
    const r = await run(tools, 'get_game_review')
    expect(r.available).toBe(true)
    expect(r.complete).toBe(true)
    expect(r.engine).toBe('Engine e1')
    expect((r.counts as { black: { blunder: number } }).black.blunder).toBe(1)
    const km = r.keyMoments as {
      move: string
      classification: string
      engineBest: string
      evalAfter: string
    }[]
    const blunder = km.find((m) => m.classification === 'blunder')!
    expect(blunder.move).toBe('3... Nf6')
    expect(blunder.engineBest).toBe('g6')
    expect(blunder.evalAfter).toContain('White mates in 1')

    const strict = setup({
      settings: {
        ...DEFAULT_SETTINGS,
        defaultEngineId: 'e1',
        thresholds: { inaccuracy: 1.5, mistake: 1.6, blunder: 1.9 }
      }
    })
    const none = await run(strict.tools, 'get_game_review')
    expect((none.keyMoments as unknown[]).length).toBe(0) // same stored evals, stricter thresholds
  })
  it('returns the full detail of one move with `ply`, and says so when there is none', async () => {
    const { tools } = setup()
    const d = await run(tools, 'get_game_review', { ply: 6 })
    expect(d).toMatchObject({
      available: true,
      ply: 6,
      move: '3... Nf6',
      player: 'Black',
      classification: 'blunder',
      engineBest: 'g6'
    })
    const none = await run(tools, 'get_game_review', { ply: 40 })
    expect(none.available).toBe(false)
  })
  it('says an old review needs a new one, and gives no classes from it', async () => {
    const s = setup()
    delete s.game.review!.formatVersion
    const r = await run(s.tools, 'get_game_review', { ply: 6 })
    expect(r.available).toBe(false)
    expect(r.message).toMatch(/needs a new review/)
  })

  it('reports when the game was not reviewed, or the review is out of date', async () => {
    const plain = setup({ review: false })
    expect((await run(plain.tools, 'get_game_review')).message).toMatch(/not been reviewed/)

    const s = setup()
    addMove(s.game.tree, 'root', 'd4') // a new first move ...
    s.game.tree.nodes['root'].children.reverse() // ... becomes the main line, so the review no longer matches
    const stale = await run(s.tools, 'get_game_review')
    expect(stale.available).toBe(false)
    expect(String(stale.message)).toMatch(/out of date/)
  })
})

describe('set_position, show_arrows, list_engines, get_current_position', () => {
  it('set_position jumps to a position that occurs in the game and says whether it is on the main line', async () => {
    const { tools, positions, game } = setup()
    const ok = await run(tools, 'set_position', { fen: fens[3] })
    expect(ok).toMatchObject({ ok: true, ply: 3, onMainLine: true })
    expect(positions).toEqual([fens[3]])
    // a variation node
    const root = game.tree.nodes['root']
    const varId = addMove(game.tree, root.id, 'd4')
    const v = await run(tools, 'set_position', { fen: game.tree.nodes[varId].fen })
    expect(v).toMatchObject({ ok: true, ply: 1, onMainLine: false })
    // move counters are ignored when matching positions
    const same = await run(tools, 'set_position', {
      fen: fens[3].split(' ').slice(0, 4).join(' ') + ' 0 1'
    })
    expect(same.ok).toBe(true)
    const missing = await run(tools, 'set_position', { fen: '8/8/8/8/8/8/8/K6k w - - 0 1' })
    expect(missing.ok).toBe(false)
    expect(String(missing.reason)).toMatch(/does not occur in the open game/)
  })
  it('show_arrows colours the first green and the rest blue, and an empty list clears', async () => {
    const { tools, arrows } = setup()
    await run(tools, 'show_arrows', {
      arrows: [
        { from: 'h5', to: 'f7' },
        { from: 'c4', to: 'f7' },
        { from: 'a1', to: 'a2', color: 'red' }
      ]
    })
    expect(arrows[0].map((a) => a.color)).toEqual(['green', 'blue', 'red'])
    await run(tools, 'show_arrows', { arrows: [] })
    expect(arrows[1]).toEqual([])
    await expect(
      tools.run('show_arrows', {
        arrows: Array.from({ length: 9 }, () => ({ from: 'a1', to: 'a2' }))
      })
    ).rejects.toThrow(/Invalid arguments/)
  })
  it('list_engines marks the default and hides nothing', async () => {
    const { tools } = setup()
    const l = (await tools.run('list_engines', {})) as {
      id: string
      enabled: boolean
      isDefault: boolean
    }[]
    expect(l.map((e) => [e.id, e.enabled, e.isDefault])).toEqual([
      ['e1', true, false],
      ['e2', true, true],
      ['off', false, false]
    ])
  })
  it('get_current_position returns the frozen turn, bounded text, and flags a moved board', async () => {
    const { tools, turn } = setup()
    tools.beginTurn({
      ...turn,
      headers: { ...turn.headers, White: 'x'.repeat(500) },
      pgnSoFar: 'y'.repeat(30_000)
    })
    const r = await run(tools, 'get_current_position')
    expect(r.fen).toBe(AFTER)
    expect(r.fenBeforeLastMove).toBe(BEFORE)
    expect(r.lastMove).toBe('3... Nf6')
    expect(JSON.stringify(r)).not.toContain('xxx') // player names are not sent
    expect((r.pgnSoFar as string).length).toBeLessThanOrEqual(20_001)
    expect((r.liveBoard as { fen: string }).fen).toBe(START_FEN)
    expect(r.startFen).toBeUndefined() // standard start: not repeated
  })
})
