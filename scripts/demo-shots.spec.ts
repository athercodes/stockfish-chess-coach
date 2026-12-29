// The pictures in docs/images: the built app with a temporary data folder, the invented games in
// demo/games.pgn, a real Stockfish and a fake AI server on this computer. Every AI text in the pictures
// is sample text written here. Run: npm run shots
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ROOT_DIR, firstRunInstall, launch } from '../tests/e2e/helpers'
import {
  fakeServer,
  sse,
  type FakeServer,
  type Reply,
  type Seen
} from '../tests/helpers/fake-ai-server'
import { parseGames } from '../src/shared/chess/game'
import type { MoveFacts } from '../src/shared/chess/explain'

const OUT = join(ROOT_DIR, 'docs', 'images')
const PLAYER = 'Robin Vale'
/** the move shown in the pictures: 19. Nxf7 in the first demo game */
const PLY = 37

const DESCRIPTIONS: Record<number, string> = {
  33: 'Bxh6 takes a pawn but gives up the bishop, because gxh6 wins it. a5 was the calmer choice.',
  36: 'Black was in check from the knight on h6. The king steps to g7 and attacks that knight too.',
  37: 'Nxf7 takes a pawn and attacks the queen, but nothing protects the knight and Kxf7 wins it. Nf5+ was far better: it gives check and keeps the knight.',
  38: 'Black attacks the knight but lets the chance slip: Kxf7 would have won it at once.'
}

const QUESTION = 'Why was Nxf7 so bad?'
const ANSWER = [
  'Nxf7 grabs a pawn and hits the queen, but **nothing protects the knight**. ',
  'Black simply answers **Kxf7** and you have given a knight for a pawn.\n\n',
  'The better idea was **Nf5+**. It gives check, so Black must deal with that first, ',
  'and your knight stays on the board.\n\n',
  'A habit worth keeping: before you take something, look at what can take your piece back.'
]

function reply(r: Seen): Reply {
  if (r.method === 'GET')
    return {
      json: {
        models: [{ name: 'models/demo-model', supportedGenerationMethods: ['generateContent'] }]
      }
    }
  const body = JSON.parse(r.body)
  if (!body.stream)
    return {
      json: { choices: [{ message: { content: 'It develops a piece and takes the centre.' } }] }
    }
  if (!String(body.messages[0].content).startsWith('You describe the moves'))
    return { chunks: sse(ANSWER) }
  const facts = JSON.parse(body.messages[1].content.split('\n\n')[0]) as MoveFacts[]
  const moves = facts.map((f) => ({
    ply: f.ply,
    text: DESCRIPTIONS[f.ply] ?? `${f.side} ${f.does?.[0] ?? `plays ${f.move}`}.`
  }))
  return { chunks: sse([JSON.stringify({ moves })]) }
}

const temp = (): string => mkdtempSync(join(tmpdir(), 'chess-coach-demo-'))

const writeSettings = (userData: string, settings: object): void => {
  mkdirSync(userData, { recursive: true })
  writeFileSync(join(userData, 'settings.json'), JSON.stringify(settings))
}

function seedGames(userData: string): void {
  const games = parseGames(readFileSync(join(ROOT_DIR, 'demo', 'games.pgn'), 'utf8'))
  mkdirSync(join(userData, 'games'), { recursive: true })
  games.forEach((g, i) => {
    const at = `${g.headers['Date'].replaceAll('.', '-')}T12:00:00.000Z`
    writeFileSync(
      join(userData, 'games', `demo-game-${i + 1}.json`),
      JSON.stringify({
        schemaVersion: 1,
        id: `demo-game-${i + 1}`,
        headers: g.headers,
        result: g.result,
        tree: g.tree,
        source: { type: 'paste' },
        createdAt: at,
        updatedAt: at,
        thread: { messages: [] }
      })
    )
  })
}

const size = (app: ElectronApplication): Promise<void> =>
  app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setContentSize(1266, 683)
  })

async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(1500)
  await page.screenshot({
    path: join(OUT, `${name}.png`),
    scale: 'css',
    // at 150% scaling the window is a pixel taller than asked
    clip: { x: 0, y: 0, width: 1266, height: 683 }
  })
}

/** Opens the first demo game at the move the pictures are about. */
async function openGame(page: Page): Promise<void> {
  await page.getByTestId('open-library').click()
  await page
    .getByTestId('library-list')
    .locator('.list-row', { hasText: 'Mara Linden' })
    .filter({ hasText: PLAYER })
    .click()
  await page.getByTestId('tab-review').click()
}

async function goToMove(page: Page): Promise<void> {
  await page.keyboard.press('Home')
  for (let i = 0; i < PLY; i++) await page.keyboard.press('ArrowRight')
}

let srv: FakeServer

test.beforeAll(async () => {
  mkdirSync(OUT, { recursive: true })
  srv = await fakeServer(reply)
})
test.afterAll(() => srv.close())

test('the pictures for the README', async () => {
  const env = { CHESS_COACH_AI_BASE_URLS: JSON.stringify({ gemini: `${srv.url}/v1beta` }) }
  const userData = temp()
  writeSettings(userData, { appearance: { mode: 'dark' } })

  // first run, and the engine for everything after it
  const first = await launch(userData, { firstRun: true, env })
  await size(first.app)
  await expect(first.page.getByTestId('first-run-dialog')).toBeVisible()
  await shot(first.page, 'first-run')
  await firstRunInstall(first.page)
  await first.app.close()

  seedGames(userData)
  const settings = JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8'))
  writeSettings(userData, { ...settings, import: { chesscomUser: PLAYER, lichessUser: '' } })

  const dark = await launch(userData, { quality: true, env })
  let { page } = dark
  await size(dark.app)

  await page.getByTestId('open-settings').click()
  await page.getByTestId('ai-provider').selectOption('gemini')
  await page.getByTestId('ai-key').fill('AIza' + 'FAKEKEYFAKEKEYFAKEKEYFAKEKEY12345')
  await page.getByTestId('ai-consent').check()
  await page.getByTestId('ai-test').click()
  await expect(page.getByTestId('ai-result')).toContainText('It works')
  await page.getByTestId('ai-result').scrollIntoViewIfNeeded()
  await shot(page, 'ai-setup')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('settings-dialog')).toBeHidden()

  await openGame(page)
  await page.getByTestId('review-run').click()
  await expect(page.getByTestId('review-summary')).toBeVisible({ timeout: 300_000 })
  await goToMove(page)
  await expect(page.getByTestId('move-description')).toContainText('Nxf7', { timeout: 120_000 })
  await page.getByTestId('move-description').scrollIntoViewIfNeeded()
  await shot(page, 'review')

  await page.getByTestId('tab-coach').click()
  await page.getByTestId('chat-input').fill(QUESTION)
  await page.getByTestId('chat-send').click()
  await expect(page.getByTestId('msg-assistant')).toContainText('A habit worth keeping', {
    timeout: 120_000
  })
  await shot(page, 'coach')

  await page.getByTestId('open-library').click()
  await expect(page.getByTestId('library-list')).toContainText('Juno Hale')
  await shot(page, 'library')
  await dark.app.close()

  const now = JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8'))
  writeSettings(userData, { ...now, appearance: { ...now.appearance, mode: 'light' } })
  const light = await launch(userData, { quality: true, env })
  page = light.page
  await size(light.app)
  await openGame(page)
  await goToMove(page)
  await page.getByTestId('move-description').scrollIntoViewIfNeeded()
  await shot(page, 'review-light')
  await light.app.close()
})
