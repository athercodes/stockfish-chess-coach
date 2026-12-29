import { test, expect } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { SHOTS, fixture, launch, loadPgn, firstRunInstall } from './helpers'

/** Count running processes whose executable path is inside `folder` (Windows). */
function enginesRunning(folder: string): number {
  try {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${folder.replace(/'/g, "''")}') } | Measure-Object).Count`
      ],
      { encoding: 'utf8' }
    )
    return Number(out.trim())
  } catch {
    return -1
  }
}

test.describe('Phase 2: engines', () => {
  test('first run offers Stockfish; installing it works from the UI, analysis runs, and quitting leaves no engine running', async () => {
    test.setTimeout(900_000)
    const { app, page, userData } = await launch(undefined, { firstRun: true })
    try {
      // first-run offer
      await expect(page.getByTestId('first-run-dialog')).toBeVisible()
      // (re-uses the cached official archive when its checksum matches; otherwise downloads it)
      await firstRunInstall(page)

      // engine is listed in the Engines dialog
      await page.getByTestId('open-engines').click()
      await expect(page.getByTestId('engine-item')).toHaveCount(1)
      await expect(page.getByTestId('engine-name')).toContainText(/Stockfish/)
      await page.getByTestId('engine-options-btn').click()
      await expect(page.getByTestId('opt-Threads')).toBeVisible()
      await expect(page.getByTestId('opt-Hash')).toBeVisible()
      await expect(page.getByTestId('opt-MultiPV')).toBeVisible()
      await page.screenshot({ path: join(SHOTS, 'phase2-engines.png') })
      await page.keyboard.press('Escape')

      // live analysis of the mate-in-1 fixture shows Ra8# and a mate score
      await loadPgn(page, '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1')
      await expect(page.getByTestId('eng-line').first()).toContainText('Ra8#', { timeout: 60_000 })
      await expect(page.getByTestId('eng-line').first()).toContainText('#1')
      await expect(page.getByTestId('evalbar')).toHaveAttribute('title', '#1')

      // a real game: lines update when stepping through moves
      await loadPgn(page, fixture('blunder.pgn'))
      await page.getByTestId('move-6').click() // after 3...Nf6??
      await expect(page.getByTestId('eng-line').first()).toContainText('Qxf7#', { timeout: 60_000 })
      await page.waitForTimeout(600)
      await page.screenshot({ path: join(SHOTS, 'phase2-analysis.png') })
      const engineFolder = join(userData, 'engines')
      expect(enginesRunning(engineFolder)).toBeGreaterThan(0)

      await app.close()
      await new Promise((r) => setTimeout(r, 1500))
      expect(enginesRunning(engineFolder)).toBe(0)
    } finally {
      await app.close().catch(() => undefined)
    }
  })

  test('a path that is not an engine is rejected with a clear message', async () => {
    const { app, page, userData } = await launch()
    try {
      await page.getByTestId('open-engines').click()
      await page.getByTestId('engine-path').fill(join(userData, 'settings.json'))
      await page.getByTestId('engine-add').click()
      await expect(page.getByTestId('engines-error')).toContainText(
        /executable|UCI|start|handshake/i
      )
      await expect(page.getByTestId('engines-empty')).toBeVisible()
    } finally {
      await app.close()
    }
  })

  test('without an engine the analysis tab offers setup', async () => {
    const { app, page } = await launch()
    try {
      await expect(page.getByTestId('no-engine')).toBeVisible()
      await page.getByTestId('open-engines-cta').click()
      await expect(page.getByTestId('engines-dialog')).toBeVisible()
    } finally {
      await app.close()
    }
  })
})
