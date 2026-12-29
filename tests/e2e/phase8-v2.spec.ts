import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { SHOTS, fixture, launch, loadPgn, firstRunInstall } from './helpers'

const userData = mkdtempSync(join(tmpdir(), 'chess-coach-e2e-v2-'))
const CLASSES = [
  'brilliant',
  'great',
  'best',
  'excellent',
  'good',
  'inaccuracy',
  'mistake',
  'miss',
  'blunder'
]

async function runReview(page: Page, depth = 10): Promise<void> {
  await page.getByTestId('tab-review').click()
  await page.getByTestId('review-depth').fill(String(depth))
  await page.getByTestId('review-run').click()
}

test.describe.serial('v2: move classes, badges, line circles', () => {
  test.beforeAll(async () => {
    test.setTimeout(900_000)
    const { app, page } = await launch(userData, { firstRun: true })
    await firstRunInstall(page, 800_000)
    await app.close()
  })

  test('review shows all nine classes, accuracy and an estimated rating; a badge sits on the moved piece', async () => {
    test.setTimeout(300_000)
    const { app, page } = await launch(userData)
    try {
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].setSize(1266, 760)
      })
      await loadPgn(page, fixture('blunder.pgn'))
      await runReview(page)
      await expect(page.getByTestId('review-summary')).toBeVisible({ timeout: 120_000 })
      for (const c of CLASSES) await expect(page.getByTestId(`count-${c}`)).toBeAttached()
      await expect(page.getByTestId('review-accuracy')).toContainText(/\d/)
      await expect(page.getByTestId('review-rating')).toContainText('Est. rating') // '-' on a 3-move game

      // Black's 3...Nf6?? gets a red ?? badge on f6
      await page.getByTestId('key-moments').getByRole('button', { name: /Nf6/ }).click()
      const badge = page.locator('svg.cg-custom-svgs g[data-mark="move"] text', { hasText: '??' })
      await expect(badge).toHaveCount(1)
      // the card under the graph shows the engine's facts, and without an AI no description at all
      await expect(page.getByTestId('move-detail')).toContainText('Best was g6')
      await expect(page.getByTestId('move-description')).toHaveCount(0)
      await expect(page.getByTestId('no-ai')).toContainText('free Google AI Studio key')
      await page.waitForTimeout(500)
      await page.screenshot({ path: join(SHOTS, 'v2-review-badge.png') })

      // Settings: choosing Gemini shows the key field, the model field and the privacy notice
      await page.getByTestId('open-settings').click()
      await page.getByTestId('ai-provider').selectOption('gemini')
      await expect(page.getByTestId('ai-key')).toBeVisible()
      await expect(page.getByTestId('ai-consent')).not.toBeChecked()
      // the setup is visible without scrolling, and the test button waits for the notice and a key
      await expect(page.getByTestId('ai-provider')).toBeInViewport()
      await expect(page.getByTestId('ai-key')).toBeInViewport()
      await expect(page.getByTestId('ai-test')).toBeDisabled()
      await page.getByTestId('ai-consent').check()
      await expect(page.getByTestId('ai-test')).toBeDisabled() // still no key
      await page.getByTestId('ai-key').fill('AIza' + 'SyFAKEFAKEFAKEFAKEFAKEFAKEFAKE12345')
      await expect(page.getByTestId('ai-test')).toBeEnabled()
      await page.getByTestId('ai-consent').uncheck()
      await page.getByTestId('ai-key').fill('')
      await page.screenshot({ path: join(SHOTS, 'v2-settings-ai.png') })
      // Ollama chosen without a test: stored directly, then Save (with nothing changed) reloads it
      await page.getByTestId('ai-provider').selectOption('none')
      await page.evaluate(() =>
        (
          window as unknown as { api: { invoke: (c: string, a: unknown) => Promise<unknown> } }
        ).api.invoke('settings:set', { ai: { provider: 'ollama' } })
      )
      await page.getByTestId('settings-save').click()
      // Ollama without a model: nothing starts by itself, and the card offers a button
      await expect(page.getByTestId('describe-game')).toBeVisible()
      await expect(page.getByTestId('description-error')).toHaveCount(0)

      // turning the badges off in Settings removes it
      await page.getByTestId('open-settings').click()
      await page.getByTestId('settings-tab-appearance').click()
      await page.getByTestId('move-badges').uncheck()
      await page.getByTestId('settings-save').click()
      await expect(page.locator('svg.cg-custom-svgs g[data-mark="move"]')).toHaveCount(0)
    } finally {
      await app.close()
    }
  })

  test('live analysis marks the top lines with class circles instead of arrows', async () => {
    test.setTimeout(300_000)
    const { app, page } = await launch(userData)
    try {
      await page.getByTestId('open-library').click()
      await page.getByTestId('library-list').locator('.list-row').first().click()
      await page.getByTestId('tab-analysis').click()
      const toggle = page.getByTestId('analysis-toggle')
      if (!(await toggle.isChecked().catch(() => false))) await toggle.click()
      await expect(page.locator('svg.cg-custom-svgs g[data-mark="line"]').first()).toBeVisible({
        timeout: 60_000
      })
      await page.waitForTimeout(800)
      await page.screenshot({ path: join(SHOTS, 'v2-line-circles.png') })
    } finally {
      await app.close()
    }
  })

  test('opening a game reviews it by itself, with all the new classes and no button press', async () => {
    test.setTimeout(300_000)
    const { app, page } = await launch(userData, { auto: true })
    try {
      await loadPgn(page, fixture('blunder.pgn'))
      await page.getByTestId('tab-review').click()
      await expect(page.getByTestId('review-summary')).toBeVisible({ timeout: 200_000 })
      await expect(page.getByTestId('count-blunder').locator('td').last()).toHaveText('1')
      await expect(page.getByTestId('review-meta')).not.toContainText('older review')
      await expect(page.getByTestId('count-great')).toBeAttached()
    } finally {
      await app.close()
    }
  })

  test('reviews by quality by default, and the rating with its range fits the summary table', async () => {
    test.setTimeout(400_000)
    const data = mkdtempSync(join(tmpdir(), 'chess-coach-e2e-q-'))
    const first = await launch(data, { firstRun: true })
    await firstRunInstall(first.page, 300_000)
    await first.app.close()
    const { app, page } = await launch(data, { quality: true })
    try {
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].setContentSize(1266, 683)
      })
      await loadPgn(page, fixture('long-game.pgn'))
      await page.getByTestId('tab-review').click()
      await expect(page.getByTestId('review-depth')).toHaveCount(0)
      await expect(page.getByTestId('review-quality')).toHaveValue('1000000')
      await page.getByTestId('review-quality').selectOption('200000')
      await page.getByTestId('review-run').click()
      await expect(page.getByTestId('review-meta')).toContainText('Fast quality', {
        timeout: 200_000
      })
      const row = page.getByTestId('review-rating')
      await expect(row).toContainText(/about \d+ \(\d+ to \d+\)/)
      await row.scrollIntoViewIfNeeded()
      const overflow = await page.getByTestId('review-summary').evaluate((t) => {
        const host = t.parentElement as HTMLElement
        const cells = [...t.querySelectorAll('td')]
        return (
          host.scrollWidth > host.clientWidth + 1 ||
          t.getBoundingClientRect().right > host.getBoundingClientRect().right + 1 ||
          cells.some((c) => c.scrollWidth > c.clientWidth + 1)
        )
      })
      expect(overflow).toBe(false)
      await page.screenshot({ path: join(SHOTS, 'v3-rating.png') })
    } finally {
      await app.close()
    }

    // the same review marked as made by an older version: a banner, and none of its numbers
    const dir = join(data, 'games')
    const file = join(dir, readdirSync(dir).find((f) => f.endsWith('.json')) as string)
    const game = JSON.parse(readFileSync(file, 'utf8')) as { review: { formatVersion?: number } }
    delete game.review.formatVersion
    writeFileSync(file, JSON.stringify(game))
    const old = await launch(data, { quality: true })
    try {
      await old.page.getByTestId('open-library').click()
      await old.page.getByTestId('library-list').locator('.list-row').first().click()
      await old.page.getByTestId('tab-review').click()
      await expect(old.page.getByTestId('old-review')).toContainText('older version')
      await expect(old.page.getByTestId('review-summary')).toHaveCount(0)
      await expect(old.page.getByTestId('key-moments')).toHaveCount(0)
      await expect(old.page.getByTestId('eval-graph')).toHaveCount(0)
      await expect(old.page.locator('.movelist .glyph')).toHaveCount(0)
      await old.page.getByTestId('nav-last').click()
      await expect(old.page.locator('svg.cg-custom-svgs g[data-mark="move"]')).toHaveCount(0)
      await old.page.screenshot({ path: join(SHOTS, 'v3-old-review.png') })
    } finally {
      await old.app.close()
    }
  })
})
