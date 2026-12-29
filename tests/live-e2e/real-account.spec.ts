// OPT-IN, LIVE: the installed app, the real Chess.com public API for a real account, real Stockfish and the
// REAL Claude Code coach (uses a little of your Claude plan). Run: npm run e2e:live
// Env: CHESS_USER (Chess.com username, required), CHESS_COACH_EXE (installed Chess Coach.exe, optional).
import { test, expect, _electron as electron } from '@playwright/test'
import { firstRunInstall } from '../e2e/helpers'
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'

const ROOT = resolve(__dirname, '../..')
const OUT = join(ROOT, 'probe-output') // git-ignored: the screenshots show real games and opponent names
const CACHE = join(ROOT, 'tests', '.engine-cache')
const USER = process.env['CHESS_USER'] ?? ''
const EXE =
  process.env['CHESS_COACH_EXE'] ??
  join(process.env['LOCALAPPDATA'] ?? '', 'Programs', 'Chess Coach', 'Chess Coach.exe')

/** Screenshots are best effort (a window without a visible desktop cannot always render one). */
async function shot(page: import('@playwright/test').Page, name: string): Promise<void> {
  await page.screenshot({ path: join(OUT, name), timeout: 8000 }).catch(() => undefined)
}

test('real Chess.com account: import, review with Stockfish, ask the real coach', async () => {
  test.setTimeout(900_000)
  expect(USER, 'set CHESS_USER').not.toBe('')
  mkdirSync(OUT, { recursive: true })
  const userData = mkdtempSync(join(tmpdir(), 'chess-coach-live-'))
  const app = await electron.launch({
    executablePath: EXE,
    env: {
      ...(process.env as Record<string, string>),
      CHESS_COACH_USER_DATA: userData, // a separate profile: the user's own app data is never touched
      CHESS_COACH_DOWNLOAD_CACHE: CACHE
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForSelector('.app[data-ready="1"]')

    // engine from inside the app (re-uses the cached official archive)
    await firstRunInstall(page, 600_000)

    // the coach is off until an AI is chosen
    await page.getByTestId('open-settings').click()
    await page.getByTestId('ai-provider').selectOption('claude-code')
    await page.getByTestId('ai-test').click()
    await expect(page.getByTestId('ai-result')).toContainText('Saved', { timeout: 60_000 })
    await page.keyboard.press('Escape')

    // import the account's latest finished games from the real public API
    await page.getByTestId('open-import').click()
    await page.getByTestId('import-user').fill(USER)
    await page.getByTestId('import-fetch').click()
    const rows = page.getByTestId('import-list').locator('li')
    await expect(rows.first()).toBeVisible({ timeout: 120_000 })
    const found = await rows.count()
    console.log(`LIVE: ${found} finished games found for the account`)
    expect(found).toBeGreaterThan(0)
    await page.getByTestId('import-selected').click() // all of them (month list)
    await expect(page.getByTestId('library-dialog')).toBeVisible({ timeout: 120_000 })
    const imported = await page.getByTestId('library-list').locator('.list-item').count()
    console.log(`LIVE: ${imported} games imported into the library`)
    expect(imported).toBeGreaterThan(0)
    await shot(page, 'real-1-library.png')

    // open the most recent game
    await page.getByTestId('library-list').locator('.list-row').first().click()
    await expect(page.getByTestId('game-title')).toBeVisible()
    console.log(`LIVE: opened ${await page.getByTestId('game-title').innerText()}`)

    // analyse it with Stockfish
    await page.getByTestId('nav-last').click()
    await page.getByTestId('nav-prev').click()
    await expect(page.getByTestId('eng-line').first()).toBeVisible({ timeout: 90_000 })

    // full review
    await page.getByTestId('tab-review').click()
    await page.getByTestId('review-depth').fill('12')
    await page.getByTestId('review-run').click()
    await expect(page.getByTestId('review-summary')).toBeVisible({ timeout: 600_000 })
    console.log(
      'LIVE: review summary:\n' +
        (await page.getByTestId('review-summary').innerText()).replace(/\s+/g, ' ')
    )
    await shot(page, 'real-2-review.png')

    // jump to the worst moment and ask the REAL coach about it
    const moments = page.getByTestId('key-moments').getByRole('button')
    if ((await moments.count()) > 0) await moments.first().click()
    await page.getByTestId('tab-coach').click()
    await expect(page.getByTestId('coach-banner')).toHaveCount(0) // Claude Code is ready and signed in
    await page
      .getByTestId('chat-input')
      .fill('Why was my move here a mistake, and what should I have done instead?')
    await page.getByTestId('chat-send').click()
    const answer = page.getByTestId('msg-assistant').first()
    await expect(answer).toBeVisible({ timeout: 300_000 })
    await expect(page.getByTestId('msg-streaming')).toHaveCount(0, { timeout: 300_000 })
    const text = await answer.innerText()
    writeFileSync(join(OUT, 'real-coach-answer.txt'), text)
    console.log('LIVE: coach answer (first 700 chars):\n' + text.slice(0, 700))
    expect(await answer.locator('.error').count()).toBe(0)
    expect(text.length).toBeGreaterThan(80)
    await expect(answer.getByTestId('tool-lines')).toContainText(/engine|Stockfish|position/i) // it used the engine tools
    await shot(page, 'real-3-coach.png')

    // a follow-up continues the same conversation
    await page
      .getByTestId('chat-input')
      .fill('And what is the one thing I should practise from this game?')
    await page.getByTestId('chat-send').click()
    await expect(page.getByTestId('msg-assistant')).toHaveCount(2, { timeout: 300_000 })
    await expect(page.getByTestId('msg-streaming')).toHaveCount(0, { timeout: 300_000 })
    const second = await page.getByTestId('msg-assistant').nth(1).innerText()
    console.log('LIVE: follow-up (first 400 chars):\n' + second.slice(0, 400))
    expect(await page.getByTestId('msg-assistant').nth(1).locator('.error').count()).toBe(0)
  } finally {
    await app.close()
  }
})
