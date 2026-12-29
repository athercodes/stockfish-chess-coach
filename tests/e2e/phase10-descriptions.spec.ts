import { test, expect, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { fakeServer, sse, type FakeServer, type Seen } from '../helpers/fake-ai-server'
import { SHOTS, launch } from './helpers'
import { mainLine, parseGames } from '../../src/shared/chess/game'
import { REVIEW_FORMAT_VERSION } from '../../src/shared/chess/review'

const KEY = 'AIza' + 'FAKEKEYFAKEKEYFAKEKEYFAKEKEY12345'
const userData = mkdtempSync(join(tmpdir(), 'chess-coach-e2e-describe-'))

/** A stored game with a finished review, so no engine is needed. */
function seed(id: string, white: string): void {
  const game = parseGames(`[White "${white}"]\n[Black "Opponent"]\n\n1. e4 e5 2. Nf3 Nc6 *`)[0]
  const moves = mainLine(game.tree).map((nodeId, i) => {
    const n = game.tree.nodes[nodeId]
    return {
      nodeId,
      ply: i + 1,
      color: i % 2 ? 'b' : 'w',
      san: n.san,
      uci: n.uci,
      bestUci: n.uci,
      bestSan: n.san,
      bestPv: [n.san],
      evalBefore: { cp: 20 },
      evalAfter: { cp: 20 },
      drop: 0,
      cls: 'best'
    }
  })
  const now = new Date().toISOString()
  mkdirSync(join(userData, 'games'), { recursive: true })
  writeFileSync(
    join(userData, 'games', `${id}.json`),
    JSON.stringify({
      schemaVersion: 1,
      id,
      headers: game.headers,
      result: '*',
      tree: game.tree,
      source: { type: 'paste' },
      createdAt: now,
      updatedAt: now,
      thread: { messages: [] },
      review: {
        formatVersion: REVIEW_FORMAT_VERSION,
        engineId: 'e',
        engineName: 'Stockfish',
        nodes: 1_000_000,
        createdAt: now,
        complete: true,
        positionEvals: [{ cp: 20 }, ...moves.map(() => ({ cp: 20 }))],
        moves
      }
    })
  )
}

let srv: FakeServer
let behaviour: 'good' | 'invent' | 'limit' | 'stall' | 'slow' = 'good'
/** description questions that reached the fake provider */
const asked: number[][] = []

const answer = (r: Seen): ReturnType<FakeServer['handler']> => {
  if (r.method === 'GET')
    return {
      json: r.url.startsWith('/openai')
        ? { data: [{ id: 'gpt-9-mini', created: 1 }] }
        : {
            models: [
              { name: 'models/gemini-9-flash', supportedGenerationMethods: ['generateContent'] }
            ]
          }
    }
  const body = JSON.parse(r.body)
  if (!String(body.messages[0].content).startsWith('You describe the moves'))
    return { json: { choices: [{ message: { content: 'It takes the centre.' } }] } }
  const plies = (JSON.parse(body.messages[1].content.split('\n\n')[0]) as { ply: number }[]).map(
    (f) => f.ply
  )
  asked.push(plies)
  if (behaviour === 'limit') return { status: 429, headers: { 'retry-after': '120' }, json: {} }
  const moves = plies.map((ply) => ({
    ply,
    text: behaviour === 'invent' && ply === 2 ? 'Qh4 was much better.' : `Plain words ${ply}.`
  }))
  if (behaviour === 'stall')
    return {
      // the first move arrives, then nothing more
      chunks: sse([`{"moves":[${JSON.stringify(moves[0])},`], null).slice(0, 1),
      stall: true
    }
  // many empty pieces first: a few seconds in which another game can be opened
  const lead = behaviour === 'slow' ? Array<string>(600).fill(' ') : []
  const text = JSON.stringify({ moves })
  return { chunks: sse([...lead, text]) }
}

const env = (): Record<string, string> => ({
  CHESS_COACH_AI_BASE_URLS: JSON.stringify({
    gemini: `${srv.url}/v1beta`,
    openai: `${srv.url}/openai/v1`
  })
})

/** Opens a seeded game and selects its n-th move. */
async function open(page: Page, white: string, ply = 1): Promise<void> {
  await page.getByTestId('open-library').click()
  await page.getByTestId('library-list').locator('.list-row', { hasText: white }).click()
  await page.getByTestId('tab-review').click()
  await select(page, ply)
}
async function select(page: Page, ply: number): Promise<void> {
  await page.keyboard.press('Home')
  for (let i = 0; i < ply; i++) await page.keyboard.press('ArrowRight')
}

async function withApp(run: (page: Page) => Promise<void>): Promise<void> {
  const { app, page } = await launch(userData, { env: env() })
  try {
    await run(page)
  } finally {
    await app.close()
  }
}

test.describe.serial('move descriptions', () => {
  test.beforeAll(async () => {
    srv = await fakeServer(answer)
    seed('game-alpha1', 'Alpha')
    seed('game-bravo1', 'Bravo')
    seed('game-charl1', 'Charlie')
    seed('game-delta1', 'Delta')
    seed('game-echo01', 'Echo')
    seed('game-fox001', 'Foxtrot')
  })
  test.afterAll(() => srv.close())

  test('without an AI one small card opens Settings; no template prose', async () => {
    await withApp(async (page) => {
      await open(page, 'Alpha')
      await expect(page.getByTestId('move-detail')).toContainText('Eval')
      await expect(page.getByTestId('no-ai')).toContainText('free Google AI Studio key')
      await expect(page.getByTestId('move-description')).toHaveCount(0)
      await page.screenshot({ path: join(SHOTS, 'v3-no-ai.png') })
      await page.getByTestId('setup-ai').click()
      await expect(page.getByTestId('ai-provider')).toBeInViewport()
      expect(asked).toHaveLength(0)
    })
  })

  test('Gemini describes a reviewed game in one call', async () => {
    await withApp(async (page) => {
      await page.getByTestId('open-settings').click()
      await page.getByTestId('ai-provider').selectOption('gemini')
      await page.getByTestId('ai-key').fill(KEY)
      await page.getByTestId('ai-consent').check()
      await page.getByTestId('ai-test').click()
      await expect(page.getByTestId('ai-result')).toContainText('It works')
      await page.keyboard.press('Escape')
      await open(page, 'Alpha')
      await expect(page.getByTestId('move-description')).toHaveText('Plain words 1.')
      await expect(page.getByTestId('move-detail')).toContainText(
        'Written by gemini-9-flash from engine facts. It can be wrong.'
      )
      await select(page, 4)
      await expect(page.getByTestId('move-description')).toHaveText('Plain words 4.')
      await page.screenshot({ path: join(SHOTS, 'v3-descriptions.png') })
      expect(asked).toEqual([[1, 2, 3, 4]])
    })
  })

  test('after a restart they are still there, with no new request', async () => {
    await withApp(async (page) => {
      await open(page, 'Alpha', 3)
      await expect(page.getByTestId('move-description')).toHaveText('Plain words 3.')
      await page.waitForTimeout(1000)
      expect(asked).toHaveLength(1)
    })
  })

  test('an invented move is asked for once more, then shown as no reliable description', async () => {
    behaviour = 'invent'
    asked.length = 0
    await withApp(async (page) => {
      await open(page, 'Bravo', 2)
      await expect(page.getByTestId('description-failed')).toContainText(
        'No reliable description for this move'
      )
      await expect(page.getByTestId('move-detail')).not.toContainText('Qh4')
      expect(asked).toEqual([[1, 2, 3, 4], [2]])
      await page.waitForTimeout(1500) // the autosave
    })
    // the rejected move is remembered: a restart asks nothing
    await withApp(async (page) => {
      await open(page, 'Bravo', 2)
      await expect(page.getByTestId('description-failed')).toBeVisible()
      await page.waitForTimeout(1000)
      expect(asked).toHaveLength(2)
    })
  })

  test('a rate limit shows Retry, and Retry works', async () => {
    behaviour = 'limit'
    asked.length = 0
    await withApp(async (page) => {
      await open(page, 'Charlie')
      await expect(page.getByTestId('description-error')).toContainText('rate limiting')
      behaviour = 'good'
      await page.getByTestId('describe-retry').click()
      await expect(page.getByTestId('move-description')).toHaveText('Plain words 1.')
    })
  })

  test('cancel keeps what had arrived', async () => {
    behaviour = 'stall'
    asked.length = 0
    await withApp(async (page) => {
      await open(page, 'Delta')
      await expect(page.getByTestId('description-busy')).toContainText('writing')
      await expect.poll(() => asked.length).toBe(1)
      await page.waitForTimeout(500)
      await page.getByTestId('describe-cancel').click()
      await expect(page.getByTestId('move-description')).toHaveText('Plain words 1.')
      await select(page, 3)
      await expect(page.getByTestId('describe-game')).toBeVisible()
    })
  })

  test('a game left while it is being described still gets its texts, from one request', async () => {
    behaviour = 'slow'
    asked.length = 0
    await withApp(async (page) => {
      await open(page, 'Echo')
      await expect.poll(() => asked.length).toBe(1)
      // another game is opened before the answer is there; its own run waits in line
      behaviour = 'good'
      await open(page, 'Alpha')
      await expect(page.getByTestId('move-description')).toHaveText('Plain words 1.')
      await page.waitForTimeout(5000)
      await open(page, 'Echo', 2)
      await expect(page.getByTestId('move-description')).toHaveText('Plain words 2.')
      expect(asked).toHaveLength(1)
    })
  })

  test('a paid provider asks nothing until the box is ticked', async () => {
    behaviour = 'good'
    asked.length = 0
    await withApp(async (page) => {
      await page.getByTestId('open-settings').click()
      await page.getByTestId('ai-provider').selectOption('openai')
      await page.getByTestId('ai-key').fill('sk-' + 'FAKEFAKEFAKEFAKEFAKEFAKE12345')
      await page.getByTestId('ai-consent').check()
      await page.getByTestId('ai-test').click()
      await expect(page.getByTestId('ai-result')).toContainText('Saved')
      await page.keyboard.press('Escape')
      asked.length = 0
      await open(page, 'Foxtrot')
      await expect(page.getByTestId('describe-game')).toBeVisible()
      await expect(page.getByTestId('describe-cost')).toContainText('billed')
      await page.waitForTimeout(1000)
      expect(asked).toHaveLength(0)
      await page.getByTestId('describe-auto').click() // the box then gives way to the run
      await expect(page.getByTestId('move-description')).toHaveText('Plain words 1.')
      expect(asked).toHaveLength(1)
    })
  })
})
