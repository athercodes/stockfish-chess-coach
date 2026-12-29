import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { Chess } from 'chess.js'
import { SHOTS, fixture, launch, loadPgn, firstRunInstall } from './helpers'

const userData = mkdtempSync(join(tmpdir(), 'chess-coach-e2e-p4-'))
const mock = { CHESS_COACH_COACH_BACKEND: 'mock' }

async function ask(page: Page, q: string): Promise<void> {
  await expect(page.getByTestId('game-title')).toContainText('Fixture') // the game must be loaded first
  await page.getByTestId('tab-coach').click()
  await page.getByTestId('chat-input').fill(q)
  await page.getByTestId('chat-send').click()
}

test.describe.serial('Phase 4: coach chat (mock backend, real tools and engine)', () => {
  test.beforeAll(async () => {
    test.setTimeout(900_000)
    const { app, page } = await launch(userData, { firstRun: true })
    await firstRunInstall(page, 800_000)
    await app.close()
  })

  test('asks about a move: streams an answer that used the engine, shows tool lines and a move chip', async () => {
    const { app, page } = await launch(userData, { env: mock })
    try {
      await loadPgn(page, fixture('blunder.pgn'))
      await page.getByTestId('move-6').click() // 3... Nf6
      await ask(page, 'Why was this move a blunder?')

      await expect(page.getByTestId('msg-user')).toContainText('Why was this move a blunder?')
      await expect(page.getByTestId('msg-user').getByTestId('move-chip')).toHaveText('3... Nf6')
      const answer = page.getByTestId('msg-assistant').first()
      await expect(answer).toContainText('Mock coach here', { timeout: 60_000 })
      await expect(answer).toContainText('Qxf7#') // the real engine found the refutation
      await expect(answer).toContainText('context received') // the context block reached the backend
      await expect(answer.getByTestId('tool-lines')).toContainText(
        'analysing a position with Stockfish'
      )
      await expect(answer.getByTestId('tool-lines')).toContainText('drawing on the board')
      await expect(page.getByTestId('msg-streaming')).toHaveCount(0)
      await page.waitForTimeout(500)
      await page.screenshot({ path: join(SHOTS, 'phase4-chat.png') })

      // the chip jumps back to the move it was asked about
      await page.getByTestId('nav-first').click()
      const start = new Chess().fen()
      await expect(page.getByTestId('board')).toHaveAttribute('data-fen', start)
      await page.getByTestId('msg-user').getByTestId('move-chip').click()
      const g = new Chess()
      for (const s of ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6']) g.move(s)
      await expect(page.getByTestId('board')).toHaveAttribute('data-fen', g.fen())
    } finally {
      await app.close()
    }
  })

  test('the thread is saved with the game and survives a restart; follow-ups continue the session', async () => {
    const { app, page } = await launch(userData, { env: mock })
    try {
      await page.getByTestId('open-library').click()
      await page.getByTestId('library-list').locator('.list-row').first().click()
      await page.getByTestId('tab-coach').click()
      await expect(page.getByTestId('msg-user')).toHaveCount(1)
      await expect(page.getByTestId('msg-assistant')).toHaveCount(1)
      await expect(page.getByTestId('msg-user').getByTestId('move-chip')).toHaveText('3... Nf6')

      await page.getByTestId('move-4').click() // a different move: the new message is tagged with it
      await page.getByTestId('chat-input').fill('And here?')
      await page.keyboard.press('Enter') // Enter sends
      await expect(page.getByTestId('msg-assistant').nth(1)).toContainText('session continued', {
        timeout: 60_000
      })
      await expect(page.getByTestId('msg-assistant').nth(1)).toContainText('2 earlier messages')
      await expect(page.getByTestId('msg-user').nth(1).getByTestId('move-chip')).toHaveText(
        '2... Nc6'
      )
    } finally {
      await app.close()
    }
  })

  test('Shift+Enter makes a new line instead of sending', async () => {
    const { app, page } = await launch(userData, { env: mock })
    try {
      await loadPgn(page, fixture('blunder.pgn'))
      await page.getByTestId('tab-coach').click()
      await page.getByTestId('chat-input').fill('line one')
      await page.keyboard.press('Shift+Enter')
      await page.keyboard.type('line two')
      await expect(page.getByTestId('chat-input')).toHaveValue('line one\nline two')
      await expect(page.getByTestId('msg-user')).toHaveCount(0)
    } finally {
      await app.close()
    }
  })

  test('Stop cancels a slow answer and keeps the partial text', async () => {
    const { app, page } = await launch(userData, { env: mock })
    try {
      await loadPgn(page, fixture('blunder.pgn'))
      await ask(page, 'slow-test please')
      await expect(page.getByTestId('msg-streaming')).toBeVisible({ timeout: 60_000 })
      await expect(page.getByTestId('msg-streaming')).toContainText('Mock coach', {
        timeout: 30_000
      })
      await page.getByTestId('chat-cancel').click()
      await expect(page.getByTestId('msg-streaming')).toHaveCount(0)
      await expect(page.getByTestId('msg-assistant').first()).toContainText('(cancelled)')
      await expect(page.getByTestId('chat-send')).toBeVisible()
    } finally {
      await app.close()
    }
  })

  test('a coach error is shown clearly and the chat stays usable', async () => {
    const { app, page } = await launch(userData, { env: mock })
    try {
      await loadPgn(page, fixture('blunder.pgn'))
      await ask(page, 'error-test')
      await expect(page.getByTestId('msg-assistant').first().locator('.error')).toContainText(
        'Mock error'
      )
      await page.getByTestId('chat-input').fill('hello again')
      await expect(page.getByTestId('chat-send')).toBeEnabled()
    } finally {
      await app.close()
    }
  })

  test('the real Claude Code backend reports its status without any model call', async () => {
    const { app, page } = await launch(userData) // no mock
    try {
      await page.getByTestId('open-settings').click()
      await page.getByTestId('ai-provider').selectOption('claude-code')
      // checks that it starts and saves the choice; no question is sent
      await page.getByTestId('ai-test').click()
      const s = page.getByTestId('coach-status').or(page.getByTestId('ai-result'))
      await expect(s).toBeVisible({ timeout: 30_000 })
      await expect(s).toContainText(
        /Claude Code .* is ready and signed in|not signed in|was not found/
      )
      await page.screenshot({ path: join(SHOTS, 'phase4-coach-status.png') })
    } finally {
      await app.close()
    }
  })

  test('quitting leaves no engine process behind (claude/MCP orphans are covered in the integration test)', async () => {
    const { app, page } = await launch(userData, { env: mock })
    await loadPgn(page, fixture('blunder.pgn'))
    await ask(page, 'quick one')
    await expect(page.getByTestId('msg-assistant').first()).toContainText('Mock coach here', {
      timeout: 60_000
    })
    await app.close()
    await new Promise((r) => setTimeout(r, 1500))
    const { execFileSync } = await import('child_process')
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and ($_.ExecutablePath.StartsWith('${userData.replace(/'/g, "''")}') ) } | Measure-Object).Count`
      ],
      { encoding: 'utf8' }
    )
    expect(Number(out.trim())).toBe(0)
  })
})
