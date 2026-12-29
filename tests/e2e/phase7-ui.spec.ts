// UI paths the final review found without end-to-end coverage: the engine manager dialog and the Import dialog.
import { test, expect, type ElectronApplication } from '@playwright/test'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { basename, join } from 'path'
import { launch, firstRunInstall } from './helpers'

const userData = mkdtempSync(join(tmpdir(), 'chess-coach-e2e-p7-'))

/** Fake the Chess.com / Lichess network inside the app's main process (the app's own HTTP client uses global fetch). */
async function fakeNetwork(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    const real = globalThis.fetch
    const pgn = (w: string, b: string, date: string, link: string): string =>
      `[Event "Live Chess"]\n[Site "Chess.com"]\n[Date "${date}"]\n[White "${w}"]\n[Black "${b}"]\n[Result "1-0"]\n[Link "${link}"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0`
    const lichessPgn = (id: string, w: string): string =>
      `[Event "Rated Blitz game"]\n[Site "https://lichess.org/${id}"]\n[Date "2026.12.02"]\n[White "${w}"]\n[Black "someone"]\n[Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1\n`
    globalThis.fetch = (async (input: unknown, init?: unknown) => {
      const u = String(input)
      const json = (o: unknown, status = 200): Response =>
        new Response(JSON.stringify(o), { status })
      if (u === 'https://api.chess.com/pub/player/alice/games/archives') {
        return json({ archives: ['https://api.chess.com/pub/player/alice/games/2026/12'] })
      }
      if (u === 'https://api.chess.com/pub/player/alice/games/2026/12') {
        return json({
          games: [
            {
              pgn: pgn('alice', 'bob', '2026.12.01', 'https://www.chess.com/game/live/1'),
              url: 'https://www.chess.com/game/live/1',
              rules: 'chess',
              time_control: '600'
            },
            {
              pgn: pgn('bob', 'alice', '2026.12.02', 'https://www.chess.com/game/live/2'),
              url: 'https://www.chess.com/game/live/2',
              rules: 'chess960'
            },
            {
              pgn: pgn('carl', 'alice', '2026.12.03', 'https://www.chess.com/game/live/3'),
              url: 'https://www.chess.com/game/live/3',
              rules: 'chess'
            }
          ]
        })
      }
      if (u.startsWith('https://api.chess.com/pub/player/nobody/')) return json({}, 404)
      if (u.startsWith('https://lichess.org/api/games/user/dana?')) {
        if (!u.includes('finished=true') || !u.includes('ongoing=false'))
          return new Response('live games requested', { status: 400 })
        return new Response(
          lichessPgn('AbCd1234', 'dana') + '\n' + lichessPgn('ZyXw9876', 'dana'),
          { status: 200 }
        )
      }
      if (u.startsWith('https://lichess.org/api/games/user/ghost'))
        return new Response('', { status: 404 })
      if (u.startsWith('https://lichess.org/game/export/AbCd1234'))
        return new Response(lichessPgn('AbCd1234', 'eve'), { status: 200 })
      return real(input as string, init as RequestInit)
    }) as typeof fetch
  })
}

test.describe.serial('Phase 7: engine manager UI', () => {
  test('first-run install, rename, options, disable/enable, add by path, install another release, confirmed removal', async () => {
    test.setTimeout(900_000)
    const first = await launch(userData, { firstRun: true })
    await firstRunInstall(first.page, 800_000)
    await first.app.close()

    const { app, page } = await launch(userData)
    try {
      await page.getByTestId('open-engines').click()
      const items = page.getByTestId('engine-item')
      await expect(items).toHaveCount(1)

      // rename
      await items.first().getByRole('button', { name: 'Rename' }).click()
      await page.keyboard.press('Control+a')
      await page.keyboard.type('My Stockfish')
      await page.keyboard.press('Enter')
      await expect(page.getByTestId('engine-name').first()).toHaveText('My Stockfish')

      // options: a valid change is kept, an out-of-range value is refused with a message
      await page.getByTestId('engine-options-btn').click()
      const threads = page.getByTestId('opt-Threads').locator('input')
      await threads.fill('2')
      await threads.press('Enter')
      await expect(page.getByTestId('opt-Threads').locator('input')).toHaveValue('2')
      await page.getByTestId('opt-Threads').locator('input').fill('999999')
      await page.getByTestId('opt-Threads').locator('input').press('Enter')
      await expect(page.getByTestId('opt-Threads')).toContainText(/at most/)
      await expect(page.getByTestId('opt-Threads').locator('input')).toHaveValue('2') // reverted
      // a string option that holds a file path has a Browse button
      await expect(
        page.getByTestId('opt-EvalFile').getByRole('button', { name: 'Browse…' })
      ).toBeVisible()
      await page.getByTestId('engine-options-btn').click()

      // disable: the analysis tab says so; enable again
      await items
        .first()
        .getByRole('checkbox', { name: /Enable/ })
        .click()
      await expect(items.first().getByRole('checkbox', { name: /Enable/ })).not.toBeChecked()
      await page.keyboard.press('Escape')
      await expect(page.getByText('All engines are disabled')).toBeVisible()
      await page.getByTestId('open-engines').click()
      await items
        .first()
        .getByRole('checkbox', { name: /Enable/ })
        .click()
      await expect(items.first().getByRole('checkbox', { name: /Enable/ })).toBeChecked()

      // add the same engine again by path, from another folder
      const record = JSON.parse(readFileSync(join(userData, 'engines.json'), 'utf8'))[0] as {
        path: string
      }
      const elsewhere = join(mkdtempSync(join(tmpdir(), 'cc-ext-ui-')), 'my engine')
      mkdirSync(elsewhere)
      const copy = join(elsewhere, basename(record.path))
      copyFileSync(record.path, copy)
      await page.getByTestId('engine-path').fill(copy)
      await page.getByTestId('engine-add').click()
      await expect(items).toHaveCount(2, { timeout: 60_000 })
      await expect(items.nth(1)).toContainText('added by path')

      // removing the engine added by path only un-registers it, after a confirmation that says so
      await items.nth(1).getByTestId('engine-remove').click()
      await expect(page.getByText('only removed from this list')).toBeVisible()
      await items.nth(1).getByRole('button', { name: 'Keep' }).click()
      await expect(items).toHaveCount(2)
      await items.nth(1).getByTestId('engine-remove').click()
      await items.nth(1).getByTestId('engine-remove-confirm').click()
      await expect(items).toHaveCount(1)
      expect(existsSync(copy)).toBe(true) // the user's file is untouched

      // install a specific release tag from the list (re-uses the cached official archive)
      await page.getByTestId('release-select').focus()
      await expect(page.getByTestId('release-select').locator('option[value="sf_19"]')).toHaveCount(
        1,
        { timeout: 60_000 }
      )
      await page.getByTestId('release-select').selectOption('sf_19')
      await page.getByTestId('install-stockfish').click()
      await expect(items).toHaveCount(2, { timeout: 280_000 })
      await expect(items.nth(1)).toContainText('sf_19')

      // removing an engine installed by the app asks first, says what is deleted, and deletes only its own folder
      await items.nth(1).getByTestId('engine-remove').click()
      await expect(page.getByText('deletes the engine files the app installed')).toBeVisible()
      await items.nth(1).getByTestId('engine-remove-confirm').click()
      await expect(items).toHaveCount(1)
      expect(existsSync(join(userData, 'engines'))).toBe(true)
    } finally {
      await app.close()
    }
  })
})

test.describe('Phase 7: import dialog (network faked inside the app)', () => {
  test('Chess.com: lists finished normal games, imports the chosen ones into the library, skips duplicates next time', async () => {
    const { app, page } = await launch()
    try {
      await fakeNetwork(app)
      await page.getByTestId('open-import').click()
      await page.getByTestId('import-user').fill('alice')
      await page.getByTestId('import-fetch').click()
      const list = page.getByTestId('import-list')
      await expect(list.locator('li')).toHaveCount(2) // the chess960 game is skipped
      await expect(list).toContainText('alice')
      await expect(list).toContainText('carl')
      // nothing is ticked by default: one game can be picked without un-ticking the others
      await expect(page.getByTestId('import-selected')).toBeDisabled()
      await expect(page.getByTestId('import-selected')).toContainText('Import 0 selected')
      await list.locator('li').first().locator('input[type="checkbox"]').check()
      await expect(page.getByTestId('import-selected')).toContainText('Import 1 selected')
      await page.getByTestId('import-select-new').click()
      await expect(page.getByTestId('import-selected')).toContainText('Import 2 selected')
      await page.getByTestId('import-clear').click()
      await expect(page.getByTestId('import-selected')).toContainText('Import 0 selected')
      await page.getByTestId('import-select-new').click()
      await page.getByTestId('import-selected').click()
      await expect(page.getByTestId('library-dialog')).toBeVisible()
      await expect(page.getByTestId('library-list').locator('.list-item')).toHaveCount(2)

      // a second import marks them as already there and selects nothing by default
      await page.keyboard.press('Escape')
      await page.getByTestId('open-import').click()
      await page.getByTestId('import-user').fill('alice')
      await page.getByTestId('import-fetch').click()
      await expect(page.getByTestId('import-list')).toContainText('already in library')
      await expect(page.getByTestId('import-selected')).toBeDisabled()
      await expect(page.getByTestId('import-select-new')).toBeDisabled() // nothing new to select

      // the first name is the user's own and works at once; fetching another player keeps it
      const saved = (): Promise<string> =>
        page.evaluate(async () => (await window.api.invoke('settings:get')).import.chesscomUser)
      expect(await saved()).toBe('alice')
      await page.getByTestId('import-user').fill('Alice')
      await page.getByTestId('import-fetch').click()
      await expect(page.getByTestId('import-list')).toContainText('already in library')
      expect(await saved()).toBe('alice')
      await page.keyboard.press('Escape')
      await page.getByTestId('open-import').click()
      await expect(page.getByTestId('import-user')).toHaveValue('alice')
    } finally {
      await app.close()
    }
  })

  test('Lichess: only finished games are requested; a single game by link opens directly; errors are readable', async () => {
    const { app, page } = await launch()
    try {
      await fakeNetwork(app)
      await page.getByTestId('open-import').click()
      await page.getByTestId('import-tab-lichess').click()
      await page.getByTestId('import-user').fill('dana')
      await page.getByTestId('import-fetch').click()
      await expect(page.getByTestId('import-list').locator('li')).toHaveCount(2) // the fake refuses requests without finished=true&ongoing=false
      await page.getByTestId('import-fetch').click() // the user name is remembered

      await page.getByTestId('import-user').fill('ghost')
      await page.getByTestId('import-fetch').click()
      await expect(page.getByTestId('import-error')).toContainText('Not found')

      await page.getByTestId('import-tab-lichess-game').click()
      await page.getByTestId('import-game-ref').fill('https://lichess.org/AbCd1234/black')
      await page.getByTestId('import-fetch').click()
      await page.getByTestId('import-selected').click()
      await expect(page.getByTestId('import-dialog')).toBeHidden() // one game: opened directly
      await expect(page.getByTestId('game-title')).toContainText('eve')

      // an invalid username never reaches the network
      await page.getByTestId('open-import').click()
      await page.getByTestId('import-tab-chesscom').click()
      await page.getByTestId('import-user').fill('../etc')
      await page.getByTestId('import-fetch').click()
      await expect(page.getByTestId('import-error')).toContainText(/valid username/)
    } finally {
      await app.close()
    }
  })
})
