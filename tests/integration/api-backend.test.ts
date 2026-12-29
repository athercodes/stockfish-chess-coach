// API backend + real tools + real Stockfish, through the production CoachService. The API itself is faked
// (no network, no credit): it asks for an analysis, reads the real tool result, and answers from it.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { EngineManager } from '../../src/main/engines/manager'
import { PoliteHttp } from '../../src/main/importers/http'
import { ChessTools } from '../../src/main/coach/tools'
import { CoachService } from '../../src/main/coach/service'
import {
  AnthropicApiBackend,
  type ApiClient,
  type ApiStream
} from '../../src/main/coach/anthropic-api'
import { START_FEN } from '../../src/shared/chess/game'
import { DEFAULT_SETTINGS, type ViewState } from '../../src/shared/types'
import type { ChatEvent } from '../../src/shared/ipc'

const CACHE = resolve(__dirname, '../.engine-cache')
const BLUNDER_FEN = 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4'
const BEFORE = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3'
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

let mgr: EngineManager
let tools: ChessTools
const requests: { system: string; messages: { role: string; content: unknown }[] }[] = []

function fakeApi(): ApiClient {
  let call = 0
  return {
    messages: {
      stream(params: Record<string, unknown>): ApiStream {
        requests.push(JSON.parse(JSON.stringify(params)))
        const n = call++
        const stream: ApiStream = {
          on: () => stream,
          async finalMessage() {
            if (n === 0) {
              // the model asks for evaluate_move on the position BEFORE the move (as the prompt tells it to)
              return {
                stop_reason: 'tool_use',
                content: [
                  {
                    type: 'tool_use',
                    id: 'tu_1',
                    name: 'evaluate_move',
                    input: { fen: BEFORE, move: 'Nf6' }
                  }
                ]
              }
            }
            // second call: read the real tool result and answer from it
            const msgs = params['messages'] as { role: string; content: unknown }[]
            const last = msgs[msgs.length - 1].content as { content: string }[]
            const r = JSON.parse(last[0].content) as {
              classification: string
              bestMove: { san: string }
              evalAfter: string
            }
            return {
              stop_reason: 'end_turn',
              content: [
                {
                  type: 'text',
                  text: `Nf6 is a ${r.classification}. The engine preferred ${r.bestMove.san}. After Nf6 the evaluation is ${r.evalAfter}.`
                }
              ]
            }
          },
          abort() {
            /* nothing to cancel in the fake */
          }
        }
        return stream
      }
    }
  }
}

beforeAll(async () => {
  const userData = mkdtempSync(join(tmpdir(), 'cc-api-'))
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
}, 3_600_000)

afterAll(async () => {
  await tools?.pool.shutdown(() => undefined)
  await mgr?.shutdown()
})

describe('API backend with the real tools', () => {
  it('evaluates the move with the real engine and answers from the result', async () => {
    const vs: ViewState = {
      gameId: 'game-apitest',
      fen: BLUNDER_FEN,
      fenBefore: BEFORE,
      nodeId: 'n6',
      ply: 6,
      lastMoveSan: 'Nf6',
      pgnSoFar: '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6',
      sideToMove: 'w',
      startFen: START_FEN,
      headers: { White: 'Fixture White', Black: 'Fixture Black' }
    }
    const events: ChatEvent[] = []
    const svc = new CoachService({
      tools,
      getSettings: async () => ({
        ...DEFAULT_SETTINGS,
        ai: {
          ...DEFAULT_SETTINGS.ai,
          provider: 'anthropic' as const,
          models: { anthropic: 'claude-sonnet-5-5' }
        }
      }),
      getGame: async () => null,
      getViewState: () => vs,
      backendFor: async () =>
        new AnthropicApiBackend({
          getKey: async () => 'sk-' + 'ant-api03-FAKE0123456789012345',
          engineName: async () => 'Stockfish 19',
          tools,
          clientFactory: () => fakeApi()
        }),
      emit: (e) => events.push(e)
    })
    await svc.send({
      gameId: vs.gameId as string,
      text: 'Why was Nf6 bad?',
      nodeId: 'n6',
      ply: 6,
      fen: BLUNDER_FEN,
      moveLabel: '3... Nf6'
    })
    const t0 = Date.now()
    while (!events.some((e) => e.kind === 'done' || e.kind === 'error') && Date.now() - t0 < 90_000)
      await sleep(100)

    expect(events.find((e) => e.kind === 'error')).toBeUndefined()
    const done = events.find((e) => e.kind === 'done') as Extract<ChatEvent, { kind: 'done' }>
    expect(done.text).toMatch(/Nf6 is a blunder/)
    expect(done.text).toMatch(/preferred g6|preferred Nxe5|preferred/)
    expect(done.text).toMatch(/#1/) // the real engine saw the mate after Nf6
    expect(
      events.some(
        (e) =>
          e.kind === 'tool' &&
          e.state === 'start' &&
          /checking Nf6 with Stockfish 19/.test(e.summary)
      )
    ).toBe(true)

    // the production context (with the position BEFORE the move) was what the model was given
    const first = requests[0]
    expect(first.system).toMatch(/engine decides what is true/i)
    const userText = JSON.stringify(first.messages)
    expect(userText).toContain(BEFORE)
    expect(userText).toContain('Student: rating about 1200')
  })
})
