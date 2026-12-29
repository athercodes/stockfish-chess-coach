import { test, expect, type Page } from '@playwright/test'
import { Chess } from 'chess.js'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { SHOTS, fixture, launch, loadPgn, firstRunInstall } from './helpers'

type ApiWin = { api?: { invoke: (c: string) => Promise<unknown> } }
void (null as unknown as ApiWin)

const userData = mkdtempSync(join(tmpdir(), 'chess-coach-e2e-p3-'))

async function runReview(page: Page, depth = 10): Promise<void> {
  await page.getByTestId('tab-review').click()
  await page.getByTestId('review-depth').fill(String(depth))
  await page.getByTestId('review-run').click()
}

test.describe.serial('Phase 3: analysis and game review', () => {
  test.beforeAll(async () => {
    test.setTimeout(900_000)
    // one-time setup: install Stockfish through the UI into the shared data folder
    const { app, page } = await launch(userData, { firstRun: true })
    await firstRunInstall(page, 800_000)
    await app.close()
  })

  test('reviews the blunder fixture: exactly the known blunder is marked, with the engine alternative', async () => {
    const { app, page } = await launch(userData)
    try {
      await loadPgn(page, fixture('blunder.pgn'))
      await runReview(page)
      await expect(page.getByTestId('review-summary')).toBeVisible({ timeout: 120_000 })

      // exactly one blunder, by Black, at 3...Nf6
      // spec v2: one row per move class; columns are White's count, label, spacer, Black's count
      const blunders = page.getByTestId('count-blunder')
      await expect(page.getByTestId('review-summary')).toContainText('Fixture Black')
      await expect(blunders.locator('td').first()).toHaveText('0') // White
      await expect(blunders.locator('td').last()).toHaveText('1') // Black
      await expect(page.getByTestId('review-accuracy')).toBeVisible()
      await expect(page.getByTestId('review-rating')).toContainText('Est. rating')
      await expect(page.locator('.mv.blunder')).toHaveCount(1)
      await expect(page.locator('.mv.blunder')).toContainText('Nf6')
      await expect(page.locator('.mv.blunder .glyph')).toHaveText('??')

      // key moment jumps to the move and shows the engine's preferred move
      await page.getByTestId('key-moments').getByRole('button', { name: /Nf6/ }).click()
      await expect(page.getByTestId('move-detail')).toContainText('Nf6')
      await expect(page.getByTestId('move-detail')).toContainText('Best was g6') // 0.3.0 card wording of the engine's alternative
      await expect(page.getByTestId('move-detail')).toContainText('#')
      await page.waitForTimeout(600)
      await page.screenshot({ path: join(SHOTS, 'phase3-review.png') })
    } finally {
      await app.close()
    }
  })

  test('the saved review is still there after a restart, and the eval graph jumps to moves', async () => {
    const { app, page } = await launch(userData)
    try {
      await page.getByTestId('open-library').click()
      await page.getByTestId('library-list').locator('.list-row').first().click()
      await expect(page.locator('.mv.blunder')).toHaveCount(1) // review restored with the game
      await page.getByTestId('tab-review').click()
      await expect(page.getByTestId('review-summary')).toBeVisible()

      const full = new Chess()
      full.loadPgn(fixture('blunder.pgn'))
      const graph = page.getByTestId('eval-graph')
      const box = await graph.boundingBox()
      if (!box) throw new Error('no graph')
      await page.mouse.click(box.x + box.width * 0.99, box.y + box.height / 2)
      await expect(page.getByTestId('board')).toHaveAttribute('data-fen', full.fen())
      await page.mouse.click(box.x + box.width * 0.01, box.y + box.height / 2)
      await expect(page.getByTestId('board')).toHaveAttribute(
        'data-fen',
        'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
      )
      await expect(page.getByTestId('graph-cursor')).toHaveCount(1)
      await expect(page.getByTestId('graph-cursor')).toHaveAttribute('x1', '4')
    } finally {
      await app.close()
    }
  })

  test('changing the thresholds reclassifies moves without re-running the engine', async () => {
    const { app, page } = await launch(userData)
    try {
      await page.getByTestId('open-library').click()
      await page.getByTestId('library-list').locator('.list-row').first().click()
      await expect(page.locator('.mv.blunder')).toHaveCount(1)
      await page.getByTestId('open-settings').click()
      await page.getByTestId('settings-tab-advanced').click()
      const fields = page
        .locator('fieldset', { hasText: 'Move classification' })
        .locator('input[type="number"]')
      await fields.nth(0).fill('1.7')
      await fields.nth(1).fill('1.8')
      await fields.nth(2).fill('1.9')
      await page.getByTestId('settings-save').click()
      await expect(page.locator('.mv.blunder')).toHaveCount(0)
      await expect(page.locator('.mv.mistake, .mv.inaccuracy')).toHaveCount(0)
      // back to the defaults
      await page.getByTestId('open-settings').click()
      await page.getByTestId('settings-tab-advanced').click()
      await page.getByRole('button', { name: /Reset to/ }).click()
      await page.getByTestId('settings-save').click()
      await expect(page.locator('.mv.blunder')).toHaveCount(1)
    } finally {
      await app.close()
    }
  })

  test('a long review can be cancelled and leaves a partial result', async () => {
    test.setTimeout(240_000)
    const { app, page } = await launch(userData)
    try {
      await loadPgn(page, fixture('long-game.pgn'))
      await runReview(page, 20)
      // several positions, so that the kept part (from the start, without gaps) holds at least one move
      await expect(page.getByTestId('review-progress')).toContainText(/Position ([6-9]|\d\d)/, {
        timeout: 60_000
      })
      await page.getByTestId('review-cancel').click()
      await expect(page.getByText('Review cancelled.')).toBeVisible({ timeout: 30_000 })
      await expect(page.getByTestId('review-meta')).toContainText('partial')
      await expect(page.getByTestId('review-run')).toBeEnabled()
    } finally {
      await app.close()
    }
  })

  test('eval bar follows the analysis and the stored review', async () => {
    const { app, page } = await launch(userData)
    try {
      await loadPgn(page, '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1')
      await expect(page.getByTestId('evalbar')).toHaveAttribute('title', '#1', { timeout: 60_000 })
      await page.getByTestId('analysis-toggle').uncheck()
      await loadPgn(page, fixture('blunder.pgn'))
      await page.getByTestId('nav-last').click()
      await expect(page.getByTestId('evalbar')).toHaveAttribute('title', '1-0')
    } finally {
      await app.close()
    }
  })
})
