import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { SHOTS, fixture, launch, loadPgn, firstRunInstall } from './helpers'

const userData = mkdtempSync(join(tmpdir(), 'chess-coach-e2e-p6-'))
const mock = { CHESS_COACH_COACH_BACKEND: 'mock' }
const shot = (page: Page, name: string): Promise<Buffer> =>
  page.screenshot({ path: join(SHOTS, `tour-${name}.png`) })

test.describe.serial('Phase 6: settings, persistence, polish', () => {
  test.beforeAll(async () => {
    test.setTimeout(900_000)
    const { app, page } = await launch(userData, { firstRun: true })
    await firstRunInstall(page, 800_000)
    await app.close()
  })

  test('session 1: change settings, save a game, review it and ask the coach', async () => {
    const { app, page } = await launch(userData, { env: mock })
    try {
      // settings
      await page.getByTestId('open-settings').click()
      await page.getByTestId('settings-tab-you').click()
      await page.getByLabel('Rating').fill('1500')
      await page.getByLabel('Goals').fill('Stop hanging pieces.')
      await page.getByTestId('settings-tab-appearance').click()
      await page.getByTestId('theme-mode').selectOption('dark')
      await page.getByLabel('Board colours').selectOption('blue')
      await page.getByTestId('settings-save').click()
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      await expect(page.locator('html')).toHaveAttribute('data-board', 'blue')

      // game, review, coach
      await loadPgn(page, fixture('blunder.pgn'))
      await page.getByTestId('save').click()
      await page.getByTestId('tab-review').click()
      await page.getByTestId('review-depth').fill('10')
      await page.getByTestId('review-run').click()
      await expect(page.getByTestId('review-summary')).toBeVisible({ timeout: 120_000 })
      await page.getByTestId('move-6').click()
      await page.getByTestId('tab-coach').click()
      await page.getByTestId('chat-input').fill('Why was this a blunder?')
      await page.getByTestId('chat-send').click()
      await expect(page.getByTestId('msg-assistant').first()).toContainText('Mock coach here', {
        timeout: 60_000
      })
      await page.waitForTimeout(700) // wait for the autosave
    } finally {
      await app.close()
    }
  })

  test('session 2 (after a restart): settings, game, review and chat are all still there', async () => {
    const { app, page } = await launch(userData, { env: mock })
    try {
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      await expect(page.locator('html')).toHaveAttribute('data-board', 'blue')
      await page.getByTestId('open-settings').click()
      await page.getByTestId('settings-tab-you').click()
      await expect(page.getByLabel('Rating')).toHaveValue('1500')
      await expect(page.getByLabel('Goals')).toHaveValue('Stop hanging pieces.')
      await page.keyboard.press('Escape')

      await page.getByTestId('open-library').click()
      await expect(page.getByTestId('library-list')).toContainText('Fixture White')
      await expect(page.getByTestId('library-list')).toContainText('reviewed')
      await page.getByTestId('library-list').locator('.list-row').first().click()
      await expect(page.locator('.mv.blunder')).toHaveCount(1) // the review came back
      await page.getByTestId('tab-coach').click()
      await expect(page.getByTestId('msg-user')).toContainText('Why was this a blunder?')
      await expect(page.getByTestId('msg-assistant').first()).toContainText('Mock coach here')
      await expect(page.getByTestId('msg-user').getByTestId('move-chip')).toHaveText('3... Nf6')
    } finally {
      await app.close()
    }
  })

  test('keyboard shortcuts', async () => {
    const { app, page } = await launch(userData, { env: mock })
    try {
      await page.keyboard.press('Control+o')
      await expect(page.getByTestId('load-dialog')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('load-dialog')).toBeHidden()
      await page.keyboard.press('Control+l')
      await expect(page.getByTestId('library-dialog')).toBeVisible()
      await page.keyboard.press('Escape')
      await page.keyboard.press('Control+i')
      await expect(page.getByTestId('import-dialog')).toBeVisible()
      await page.keyboard.press('Escape')
      await page.keyboard.press('Control+,')
      await expect(page.getByTestId('settings-dialog')).toBeVisible()
      await page.keyboard.press('Escape')
      await page.keyboard.press('Shift+?')
      await expect(page.getByTestId('shortcuts-dialog')).toBeVisible()
      await page.keyboard.press('Escape')

      await loadPgn(page, fixture('blunder.pgn'))
      await page.keyboard.press('3')
      await expect(page.getByTestId('chat-panel')).toBeVisible()
      await page.keyboard.press('2')
      await expect(page.getByTestId('review-panel')).toBeVisible()
      await page.keyboard.press('1')
      await expect(page.getByTestId('tab-analysis')).toHaveAttribute('aria-selected', 'true')
      await page.keyboard.press('Control+s')
      await expect(page.getByTestId('save')).toContainText('Saved')
    } finally {
      await app.close()
    }
  })

  test('screenshot tour (light and dark, board themes, every main screen)', async () => {
    test.setTimeout(240_000)
    // fresh app: welcome and load dialog
    const fresh = await launch(undefined, { env: mock })
    try {
      await shot(fresh.page, '01-welcome')
      await fresh.page.getByTestId('open-load').click()
      await shot(fresh.page, '02-load-dialog')
      await fresh.page.getByTestId('pgn-input').fill('1. e4 e5 2. Ke3')
      await fresh.page.getByTestId('load-btn').click()
      await shot(fresh.page, '03-load-error')
    } finally {
      await fresh.app.close()
    }

    const { app, page } = await launch(userData, { env: mock })
    try {
      await page.getByTestId('open-library').click()
      await shot(page, '04-library')
      await page.getByTestId('library-list').locator('.list-row').first().click()
      await page.getByTestId('move-6').click()
      await page.waitForTimeout(900)
      await shot(page, '05-analysis-dark-blue')
      await page.getByTestId('tab-review').click()
      await shot(page, '06-review')
      await page.getByTestId('tab-coach').click()
      await shot(page, '07-coach')
      await page.getByTestId('open-engines').click()
      await shot(page, '08-engines')
      await page.keyboard.press('Escape')
      await page.getByTestId('open-settings').click()
      await shot(page, '09-settings')
      await page.keyboard.press('Escape')
      await page.getByTestId('open-import').click()
      await shot(page, '10-import')
      await page.keyboard.press('Escape')
      await page.getByTestId('open-shortcuts').click()
      await shot(page, '11-shortcuts')
      await page.keyboard.press('Escape')

      // light mode with the default brown board
      await page.getByTestId('open-settings').click()
      await page.getByTestId('settings-tab-appearance').click()
      await page.getByTestId('theme-mode').selectOption('light')
      await page.getByLabel('Board colours').selectOption('brown')
      await page.getByTestId('settings-save').click()
      await page.getByTestId('tab-analysis').click()
      await page.waitForTimeout(500)
      await shot(page, '12-light-brown')
      // a narrower window still works (laptop split-screen)
      await page.setViewportSize({ width: 1000, height: 700 })
      await page.waitForTimeout(300)
      await shot(page, '13-narrow')
    } finally {
      await app.close()
    }
  })
})
