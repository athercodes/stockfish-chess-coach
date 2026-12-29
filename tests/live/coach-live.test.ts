// OPT-IN live test (npm run test:live): the real Claude Code answers "why was this move a blunder?" on the
// blunder fixture, through the production path (CoachService -> ClaudeCodeBackend -> real `claude` -> the
// production MCP command (Electron as node) -> real bridge -> real tools -> real Stockfish).
// It uses a little of the user's Claude plan, so it only runs when asked for.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createWriteStream, mkdirSync, mkdtempSync } from 'fs'
import { createRequire } from 'module'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { EngineManager } from '../../src/main/engines/manager'
import { PoliteHttp } from '../../src/main/importers/http'
import { ChessTools } from '../../src/main/coach/tools'
import { McpBridge } from '../../src/main/coach/bridge'
import { ClaudeCodeBackend, checkInit } from '../../src/main/coach/claude-code'
import { CoachService } from '../../src/main/coach/service'
import { resolveClaude } from '../../src/main/coach/claude-path'
import { START_FEN } from '../../src/shared/chess/game'
import { DEFAULT_SETTINGS, type InitSummary, type ViewState } from '../../src/shared/types'
import type { ChatEvent } from '../../src/shared/ipc'

const ROOT = resolve(__dirname, '../..')
const SERVER = resolve(ROOT, 'out/mcp/server.cjs')
const CACHE = resolve(ROOT, 'tests/.engine-cache')
const electronPath = createRequire(__filename)('electron') as unknown as string
const BLUNDER_FEN = 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4'
const BEFORE = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3'
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

let userData: string
let mgr: EngineManager
let tools: ChessTools
let bridge: McpBridge
let backend: ClaudeCodeBackend
let init: InitSummary | null = null
let rawFile = ''
const raw = { stream: null as ReturnType<typeof createWriteStream> | null }

beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'cc-live-'))
  mgr = new EngineManager(
    userData,
    new PoliteHttp({ allowedHosts: ['api.github.com'] }),
    () => undefined,
    CACHE
  )
  const rec = await mgr.installStockfish('sf_19', () => undefined)
  tools = new ChessTools({
    listEngines: () => mgr.list(),
    poolEngine: (r) => ({
      id: r.id,
      name: r.name,
      spawn: () => mgr.spawnFor(r.id),
      release: (p) => mgr.releaseProcess(p)
    }),
    getLiveView: () => null,
    getGame: async () => null,
    getSettings: async () => ({ ...DEFAULT_SETTINGS, defaultEngineId: rec.id }),
    emitArrows: () => undefined,
    emitSetPosition: () => undefined
  })
  bridge = new McpBridge(tools)
  await bridge.start()
  const out = join(ROOT, 'probe-output')
  mkdirSync(out, { recursive: true })
  rawFile = join(out, `live-stream-${new Date().toISOString().replace(/[:.]/g, '-')}.ndjson`)
  raw.stream = createWriteStream(rawFile)
  backend = new ClaudeCodeBackend({
    userData,
    resolve: () => resolveClaude(''), // the REAL claude, found the way the app finds it
    bridge: () => bridge.connection,
    // the production MCP command: the app's own Electron binary running the bundle as node
    mcpCommand: () => ({ command: electronPath, script: SERVER }),
    engineName: async () => rec.name,
    onInit: (i) => (init = i),
    onRaw: (c) => raw.stream?.write(c),
    timeoutMs: 300_000
  })
}, 3_600_000)

afterAll(async () => {
  raw.stream?.end()
  await bridge?.stop()
  await tools?.pool.shutdown(() => undefined)
  await mgr?.shutdown()
})

describe('LIVE: real Claude Code coach', () => {
  it('explains the blunder at 3...Nf6, using the engine and naming the refutation Qxf7', async () => {
    const launch = await resolveClaude('')
    expect(launch, 'Claude Code must be installed and signed in for this test').not.toBeNull()

    const vs: ViewState = {
      gameId: 'game-livetest',
      fen: BLUNDER_FEN,
      fenBefore: BEFORE,
      nodeId: 'n6',
      ply: 6,
      lastMoveSan: 'Nf6',
      pgnSoFar: '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6',
      sideToMove: 'w',
      startFen: START_FEN,
      headers: { White: 'Fixture White', Black: 'Fixture Black', Result: '1-0' }
    }
    const events: ChatEvent[] = []
    const svc = new CoachService({
      tools,
      getSettings: async () => DEFAULT_SETTINGS,
      getGame: async () => null,
      getViewState: () => vs,
      backendFor: async () => backend,
      emit: (e) => events.push(e)
    })
    await svc.send({
      gameId: vs.gameId as string,
      text: 'Why was this move a blunder?',
      nodeId: 'n6',
      ply: 6,
      fen: BLUNDER_FEN,
      moveLabel: '3... Nf6'
    })
    const t0 = Date.now()
    while (
      !events.some((e) => e.kind === 'done' || e.kind === 'error') &&
      Date.now() - t0 < 300_000
    )
      await sleep(500)

    // what really loaded (also saved in the raw stream for later use as a parser fixture)
    console.log('INIT SUMMARY:', JSON.stringify(init, null, 2))
    console.log('RAW STREAM:', rawFile)
    const err = events.find((e) => e.kind === 'error') as
      Extract<ChatEvent, { kind: 'error' }> | undefined
    expect(err?.text, 'the turn must not be refused or fail').toBeUndefined()
    expect(init, 'an init event must have been received').not.toBeNull()
    expect(checkInit(init as InitSummary)).toBeNull()

    const toolsUsed = events
      .filter((e) => e.kind === 'tool' && e.state === 'start')
      .map((e) => (e as { name: string }).name)
    expect(
      toolsUsed.some((n) => /analyze_position|evaluate_move/.test(n)),
      `engine tools used: ${toolsUsed.join(', ')}`
    ).toBe(true)
    const done = events.find((e) => e.kind === 'done') as Extract<ChatEvent, { kind: 'done' }>
    expect(done.text).toMatch(/Qxf7/)
    console.log('ANSWER:\n' + done.text)
  })
})
