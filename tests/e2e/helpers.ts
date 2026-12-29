import {
  _electron as electron,
  expect,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'

export const ROOT_DIR = resolve(__dirname, '../..')
/** Screenshots the tests take to look at afterwards; git-ignored. */
export const SHOTS = join(ROOT_DIR, 'test-results', 'shots')
export const fixture = (name: string): string =>
  readFileSync(join(ROOT_DIR, 'tests', 'fixtures', name), 'utf8')

export interface Launched {
  app: ElectronApplication
  page: Page
  userData: string
}

export const ENGINE_CACHE = join(ROOT_DIR, 'tests', '.engine-cache')

/** Launch the built app (run `npm run build:only` first) with a fresh or given data folder. */
export async function launch(
  userData: string = mkdtempSync(join(tmpdir(), 'chess-coach-e2e-')),
  opts: {
    firstRun?: boolean
    env?: Record<string, string>
    auto?: boolean
    /** review by node budget (the app's default) instead of by depth */
    quality?: boolean
  } = {}
): Promise<Launched> {
  if (!opts.firstRun) {
    // keep the first-run engine offer out of the way of tests that are about something else
    mkdirSync(userData, { recursive: true })
    // only the first time: later launches must see the settings the previous session saved
    if (!existsSync(join(userData, 'settings.json'))) {
      writeFileSync(
        join(userData, 'settings.json'),
        JSON.stringify({ onboarding: { engineOffered: true } })
      )
    }
    // the automatic review would start by itself and fight the tests that press the Review button:
    // it is off in every test launch unless the test asks for it (opts.auto)
    const f = join(userData, 'settings.json')
    const s = JSON.parse(readFileSync(f, 'utf8')) as { review?: Record<string, unknown> }
    // most tests choose a search depth, which is only offered when depth is the saved review mode
    s.review = {
      ...(s.review ?? {}),
      mode: opts.quality ? 'nodes' : 'depth',
      depth: 16,
      nodes: 1_000_000,
      auto: opts.auto ?? false
    }
    writeFileSync(f, JSON.stringify(s))
  }
  const app = await electron.launch({
    args: [ROOT_DIR],
    cwd: ROOT_DIR,
    env: {
      ...(process.env as Record<string, string>),
      CHESS_COACH_USER_DATA: userData,
      CHESS_COACH_DOWNLOAD_CACHE: ENGINE_CACHE,
      CHESS_COACH_NO_CLOSE_PROMPT: '1',
      ELECTRON_RENDERER_URL: '',
      ...(opts.env ?? {})
    }
  })
  const page = await app.firstWindow()
  await page.waitForSelector('.app[data-ready="1"]')
  return { app, page, userData }
}
/** First run: download the engine, wait until it is ready, then close (which counts as seen). */
export async function firstRunInstall(page: Page, timeout = 800_000): Promise<void> {
  await page.getByTestId('first-run-install').click()
  await expect(page.getByTestId('first-run-engine-ready')).toBeVisible({ timeout })
  await page.getByTestId('first-run-dialog').getByRole('button', { name: 'Close' }).click()
  await expect(page.getByTestId('first-run-dialog')).toBeHidden()
}

/** Click a board square (works for both orientations). */
export async function clickSquare(page: Page, sq: string): Promise<void> {
  const box = await page.locator('.cg-host cg-board').boundingBox()
  if (!box) throw new Error('board not found')
  const orientation =
    (await page.locator('[data-testid="board"]').getAttribute('data-orientation')) ?? 'white'
  const file = sq.charCodeAt(0) - 97
  const rank = Number(sq[1]) - 1
  const col = orientation === 'white' ? file : 7 - file
  const row = orientation === 'white' ? 7 - rank : rank
  const s = box.width / 8
  await page.mouse.click(box.x + col * s + s / 2, box.y + row * s + s / 2)
}

export async function loadPgn(page: Page, text: string): Promise<void> {
  await page.getByTestId('open-load').click()
  await page.getByTestId('pgn-input').fill(text)
  await page.getByTestId('load-btn').click()
}
