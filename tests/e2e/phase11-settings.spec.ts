import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { launch, loadPgn } from './helpers'
import { parseGames } from '../../src/shared/chess/game'

const TABS = ['ai', 'review', 'appearance', 'you', 'advanced']
const temp = (): string => mkdtempSync(join(tmpdir(), 'chess-coach-e2e-p11-'))
const shots = temp()

/** A stored game with invented players. */
function seed(userData: string, id: string, pgn: string, createdAt: string): void {
  const game = parseGames(pgn)[0]
  mkdirSync(join(userData, 'games'), { recursive: true })
  writeFileSync(
    join(userData, 'games', `${id}.json`),
    JSON.stringify({
      schemaVersion: 1,
      id,
      headers: game.headers,
      result: game.result,
      tree: game.tree,
      source: { type: 'paste' },
      createdAt,
      updatedAt: createdAt,
      thread: { messages: [] }
    })
  )
}

const size = (app: ElectronApplication): Promise<void> =>
  app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setContentSize(1266, 683)
  })

const noSideScroll = (page: Page): Promise<boolean> =>
  page
    .locator('[data-testid="settings-dialog"] .modal-body')
    .evaluate((e) => e.scrollWidth <= e.clientWidth)

test.describe('Phase 11: settings, first run, small things', () => {
  test('every Settings tab fits 1266x683 with Save visible; arrow keys move between tabs', async () => {
    const userData = temp()
    mkdirSync(userData, { recursive: true })
    const { app, page } = await launch(userData)
    try {
      await size(app)
      await page.getByTestId('open-settings').click()
      await expect(page.getByTestId('settings-tab-ai')).toHaveAttribute('aria-selected', 'true')
      await expect(page.getByTestId('settings-tab-ai')).toBeFocused()
      for (const t of TABS) {
        await page.getByTestId(`settings-tab-${t}`).click()
        await expect(page.getByTestId(`settings-panel-${t}`)).toBeVisible()
        await expect(page.getByTestId('settings-save')).toBeInViewport({ ratio: 1 })
        await expect(page.getByTestId('settings-tab-ai')).toBeInViewport({ ratio: 1 })
        expect(await noSideScroll(page), t).toBe(true)
        // no Claude wording unless a Claude option is chosen (the AI list names it)
        const text = await page.getByTestId(`settings-panel-${t}`).innerText()
        if (t !== 'ai') expect(text).not.toMatch(/claude/i)
      }
      await expect(page.getByTestId('about')).toContainText(
        'Not affiliated with Chess.com or Lichess'
      )
      await page.getByTestId('settings-tab-ai').click()
      await page.getByTestId('ai-provider').selectOption('gemini')
      expect(await noSideScroll(page)).toBe(true)
      await expect(page.getByTestId('settings-save')).toBeInViewport({ ratio: 1 })

      await page.getByTestId('settings-tab-ai').focus()
      await page.keyboard.press('ArrowRight')
      await expect(page.getByTestId('settings-tab-review')).toBeFocused()
      await expect(page.getByTestId('settings-panel-review')).toBeVisible()
      await expect(page.getByTestId('settings-panel-ai')).toBeHidden()
      await page.keyboard.press('End')
      await expect(page.getByTestId('settings-tab-advanced')).toBeFocused()
      await page.keyboard.press('ArrowRight')
      await expect(page.getByTestId('settings-tab-ai')).toBeFocused()
      await page.keyboard.press('ArrowLeft')
      await expect(page.getByTestId('settings-tab-advanced')).toBeFocused()
    } finally {
      await app.close()
    }
  })

  test('first run: engine, username, AI, each skippable; it is shown once', async () => {
    const userData = temp()
    const first = await launch(userData, { firstRun: true })
    try {
      await size(first.app)
      const { page } = first
      await expect(page.getByTestId('first-run-dialog')).toBeVisible()
      await expect(page.getByTestId('first-run-install')).toBeFocused()
      await page.screenshot({ path: join(shots, 'first-run-1.png') })
      await page.getByTestId('first-run-have-engine').click()
      await expect(page.getByTestId('engines-dialog')).toBeVisible()
      await page.keyboard.press('Escape')
      // back in the first run, at the username
      await page.getByTestId('first-run-chesscom').fill('Robin')
      await page.getByTestId('first-run-next').click()
      await expect(page.getByTestId('ai-steps')).toContainText('Google AI Studio')
      await expect(page.getByTestId('first-run-finish')).toContainText('engine only')
      await expect(page.getByTestId('first-run-finish')).toBeInViewport({ ratio: 1 })
      await page.getByTestId('first-run-finish').click()
      await expect(page.getByTestId('first-run-dialog')).toBeHidden()
      await page.getByTestId('open-settings').click()
      await page.getByTestId('settings-tab-you').click()
      await expect(page.getByTestId('chesscom-user')).toHaveValue('Robin')
    } finally {
      await first.app.close()
    }
    const again = await launch(userData, { firstRun: true })
    try {
      await expect(again.page.getByTestId('first-run-dialog')).toHaveCount(0)
    } finally {
      await again.app.close()
    }

    const other = await launch(temp(), { firstRun: true })
    try {
      await other.page.getByTestId('first-run-later').click()
      await other.page.getByTestId('first-run-skip-user').click()
      await other.page.getByTestId('first-run-other-ai').click()
      await expect(other.page.getByTestId('ai-provider')).toBeVisible()
    } finally {
      await other.app.close()
    }

    // closing at any step counts as seen
    const closed = temp()
    const a = await launch(closed, { firstRun: true })
    await a.page.keyboard.press('Escape')
    await expect(a.page.getByTestId('first-run-dialog')).toBeHidden()
    await a.app.close()
    const b = await launch(closed, { firstRun: true })
    try {
      await expect(b.page.getByTestId('first-run-dialog')).toHaveCount(0)
    } finally {
      await b.app.close()
    }
  })

  test('library order, dates, board colour of the user, hidden clock comments, dark theme', async () => {
    const userData = temp()
    // imported in the "wrong" order on purpose: the date of play decides
    seed(
      userData,
      'game-newer1',
      '[White "Sam"]\n[Black "Robin"]\n[Date "2026.12.24"]\n[BlackElo "940"]\n\n1. e4 {[%clk 0:09:58]} e5 {[%clk 0:09:50] solid} *',
      '2026-12-01T00:00:00.000Z'
    )
    seed(
      userData,
      'game-older1',
      '[White "Robin"]\n[Black "Ann"]\n[Date "2026.12.23"]\n[WhiteElo "960"]\n\n1. d4 d5 *',
      '2026-12-02T00:00:00.000Z'
    )
    seed(
      userData,
      'game-undat1',
      '[White "Pat"]\n[Black "Lee"]\n[Date "????.??.??"]\n\n1. c4 *',
      '2026-12-03T00:00:00.000Z'
    )
    writeFileSync(
      join(userData, 'settings.json'),
      JSON.stringify({
        profile: { rating: 1200 },
        import: { chesscomUser: 'robin' },
        appearance: { mode: 'dark' }
      })
    )
    // never offered, but there are games: an existing user sees no first run
    const { app, page } = await launch(userData, { firstRun: true })
    try {
      await size(app)
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      await expect(page.getByTestId('first-run-dialog')).toHaveCount(0)
      const open = async (name: string): Promise<void> => {
        await page.getByTestId('open-library').click()
        await page.getByTestId('library-list').locator('.list-row', { hasText: name }).click()
      }
      await page.getByTestId('open-library').click()
      const rows = page.getByTestId('library-list').locator('.list-row')
      await expect(rows).toHaveText([/Sam.*24 Dec 2026/, /Ann.*23 Dec 2026/, /Pat.*no date/])
      await page.keyboard.press('Escape')

      const board = page.getByTestId('board')
      await open('Sam')
      await expect(board).toHaveAttribute('data-orientation', 'black')
      await expect(page.getByTestId('movelist')).toContainText('solid')
      await expect(page.getByTestId('movelist')).not.toContainText('%clk')
      await page.getByTestId('flip').click()
      await page.getByTestId('move-1').click()
      await expect(board).toHaveAttribute('data-orientation', 'white')
      await open('Ann')
      await expect(board).toHaveAttribute('data-orientation', 'white')
      await open('Sam')
      await expect(board).toHaveAttribute('data-orientation', 'black')
      await open('Pat')
      await expect(board).toHaveAttribute('data-orientation', 'white')
      await loadPgn(page, '[White "Zed"]\n[Black "ROBIN"]\n\n1. e4 *')
      await expect(board).toHaveAttribute('data-orientation', 'black')

      await page.getByTestId('open-settings').click()
      await page.getByTestId('settings-tab-you').click()
      await expect(page.getByTestId('rating-hint')).toContainText(
        'About 950, from your last 2 games'
      )
      await expect(page.getByLabel('Rating')).toHaveValue('950')
      await page.screenshot({ path: join(shots, 'dark-you.png') })
    } finally {
      await app.close()
    }
  })
})
