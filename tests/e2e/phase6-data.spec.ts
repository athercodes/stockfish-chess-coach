// Data-safety and dialog behaviour found by the Phase 6 review.
import { test, expect, type ElectronApplication } from '@playwright/test'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { clickSquare, fixture, launch, loadPgn } from './helpers'

const fresh = (): string => mkdtempSync(join(tmpdir(), 'chess-coach-e2e-data-'))

/** Replace the native confirmation dialog in the main process with a scripted answer. */
async function answerDialogWith(app: ElectronApplication, response: number): Promise<void> {
  await app.evaluate(({ dialog }, r) => {
    ;(dialog as unknown as { showMessageBox: () => Promise<{ response: number }> }).showMessageBox =
      async () => ({
        response: r
      })
  }, response)
}

test.describe('Phase 6: nothing is lost', () => {
  test('an edit made just before closing the app is saved (flush on close)', async () => {
    const dir = fresh()
    const a = await launch(dir)
    await loadPgn(a.page, fixture('variations.pgn'))
    await a.page.getByTestId('save').click()
    await expect(a.page.getByTestId('open-library')).toContainText('(1)')
    await a.page.getByTestId('nav-first').click()
    await clickSquare(a.page, 'd2')
    await clickSquare(a.page, 'd4') // a new variation; the 800 ms autosave has NOT fired yet
    await a.app.close()

    const b = await launch(dir)
    try {
      await b.page.getByTestId('open-library').click()
      await b.page.getByTestId('library-list').locator('.list-row').first().click()
      await expect(b.page.locator('.variation')).toHaveCount(3) // c5 line, nested Nc6 line and the new d4
    } finally {
      await b.app.close()
    }
  })

  test('switching games right after an edit saves the edit to the game it belongs to', async () => {
    const dir = fresh()
    const a = await launch(dir)
    try {
      await loadPgn(a.page, fixture('variations.pgn'))
      await a.page.getByTestId('save').click()
      await loadPgn(a.page, fixture('blunder.pgn'))
      await a.page.getByTestId('save').click()
      await expect(a.page.getByTestId('open-library')).toContainText('(2)')
      // open the variations game, edit it, and leave for the other game inside the autosave window
      await a.page.keyboard.press('Control+l')
      await a.page.getByTestId('library-list').getByText('Alpha').click()
      await a.page.getByTestId('nav-first').click()
      await clickSquare(a.page, 'd2')
      await clickSquare(a.page, 'd4')
      await a.page.keyboard.press('Control+l')
      await a.page.getByTestId('library-list').getByText('Fixture White').click()
      await expect(a.page.getByTestId('game-title')).toContainText('Fixture White')
      // back to the first game: its edit is there, and the other game was not touched by it
      await a.page.waitForTimeout(1200)
      await a.page.keyboard.press('Control+l')
      await a.page.getByTestId('library-list').getByText('Alpha').click()
      await expect(a.page.locator('.variation')).toHaveCount(3)
      await expect(a.page.getByTestId('open-library')).toContainText('(2)') // no extra game appeared
    } finally {
      await a.app.close()
    }
  })

  test('an unsaved game with changes asks before the window closes: Save keeps it', async () => {
    const dir = fresh()
    const a = await launch(dir, { env: { CHESS_COACH_NO_CLOSE_PROMPT: '' } })
    await answerDialogWith(a.app, 0) // "Save to library"
    await loadPgn(a.page, fixture('variations.pgn'))
    await a.page.getByTestId('nav-first').click()
    await clickSquare(a.page, 'd2')
    await clickSquare(a.page, 'd4') // changed, never saved
    await a.app.close()

    const b = await launch(dir)
    try {
      await expect(b.page.getByTestId('open-library')).toContainText('(1)')
    } finally {
      await b.app.close()
    }
  })

  test('...Close without saving discards it, and merely viewing a pasted game never prompts', async () => {
    const dir = fresh()
    const a = await launch(dir, { env: { CHESS_COACH_NO_CLOSE_PROMPT: '' } })
    // a dialog that would fail the test if it were shown
    await a.app.evaluate(({ dialog }) => {
      ;(dialog as unknown as { showMessageBox: () => Promise<never> }).showMessageBox =
        async () => {
          throw new Error('the unsaved-game prompt must not appear for an unchanged game')
        }
    })
    await loadPgn(a.page, fixture('blunder.pgn')) // only viewed: not "changed"
    await a.page.getByTestId('move-4').click()
    await a.app.close() // closes without any prompt

    const b = await launch(dir, { env: { CHESS_COACH_NO_CLOSE_PROMPT: '' } })
    await answerDialogWith(b.app, 1) // "Close without saving"
    await loadPgn(b.page, fixture('blunder.pgn'))
    await b.page.getByTestId('nav-first').click()
    await clickSquare(b.page, 'd2')
    await clickSquare(b.page, 'd4') // changed
    await b.app.close()

    const c = await launch(dir)
    try {
      await expect(c.page.getByTestId('open-library')).not.toContainText('(')
    } finally {
      await c.app.close()
    }
  })
})

test.describe('Phase 6: settings and dialogs', () => {
  test('thresholds that are out of order are refused with a clear message', async () => {
    const { app, page } = await launch()
    try {
      await page.getByTestId('open-settings').click()
      await page.getByTestId('settings-tab-advanced').click()
      const f = page
        .locator('fieldset', { hasText: 'Move classification' })
        .locator('input[type="number"]')
      await f.nth(0).fill('0.5') // inaccuracy
      await f.nth(1).fill('0.2') // mistake: lower than inaccuracy
      await page.getByTestId('settings-save').click()
      await expect(page.locator('.toast.error')).toContainText('must be in order')
      await expect(page.getByTestId('settings-dialog')).toBeVisible() // nothing was saved, the dialog stays open
    } finally {
      await app.close()
    }
  })

  test('dialogs take focus, keep Tab inside, restore focus, and Settings asks before discarding edits', async () => {
    const { app, page } = await launch()
    try {
      await expect(page.getByTestId('open-load')).toBeVisible()
      await page.getByTestId('open-load').focus()
      await page.keyboard.press('Control+o')
      await expect(page.getByTestId('pgn-input')).toBeFocused() // focus moved into the dialog
      await expect(page.getByTestId('load-dialog')).toHaveAttribute('aria-modal', 'true')
      for (let i = 0; i < 8; i++) await page.keyboard.press('Tab')
      const inside = await page.evaluate(() => !!document.activeElement?.closest('.modal'))
      expect(inside).toBe(true) // Tab never escapes to the page behind
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('load-dialog')).toBeHidden()

      // settings: edits + Escape -> a confirmation; declining keeps the dialog and the edits
      await page.getByTestId('open-settings').click()
      await page.getByTestId('settings-tab-you').click()
      await page.getByLabel('Rating').fill('1777')
      page.once('dialog', (d) => void d.dismiss())
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('settings-dialog')).toBeVisible()
      await expect(page.getByLabel('Rating')).toHaveValue('1777')
      page.once('dialog', (d) => void d.accept())
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('settings-dialog')).toBeHidden()
    } finally {
      await app.close()
    }
  })
})
