import { test, expect } from '@playwright/test'
import { Chess } from 'chess.js'
import { SHOTS, clickSquare, fixture, launch, loadPgn } from './helpers'
import { join } from 'path'

type ApiWin = { api?: { invoke: (c: string) => Promise<unknown> } }

test.describe('Phase 1: board, PGN, library', () => {
  test('pastes a PGN, steps to move 10 and matches the expected FEN', async () => {
    const { app, page } = await launch()
    try {
      await loadPgn(page, fixture('long-game.pgn'))
      await expect(page.getByTestId('game-title')).toContainText('Adolf Anderssen')

      // expected position from an independent chess.js replay of the first 10 plies
      const chess = new Chess()
      const sans = ['e4', 'e5', 'f4', 'exf4', 'Bc4', 'Qh4+', 'Kf1', 'b5', 'Bxb5', 'Nf6']
      sans.forEach((s) => chess.move(s))

      await page.getByTestId('move-10').click()
      await expect(page.getByTestId('board')).toHaveAttribute('data-fen', chess.fen())

      // keyboard: Home then 10 x ArrowRight reaches the same place
      await page.keyboard.press('Home')
      await expect(page.getByTestId('board')).toHaveAttribute('data-fen', /^rnbqkbnr\/pppppppp/)
      for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowRight')
      await expect(page.getByTestId('board')).toHaveAttribute('data-fen', chess.fen())

      await page.waitForTimeout(700) // let piece animations finish
      await page.screenshot({ path: join(SHOTS, 'phase1-board.png') })
    } finally {
      await app.close()
    }
  })

  test('shows a clear error for invalid input', async () => {
    const { app, page } = await launch()
    try {
      await loadPgn(page, '1. e4 e5 2. Ke3')
      await expect(page.getByTestId('load-error')).toContainText(/Illegal|unreadable/)
      await page.getByTestId('pgn-input').fill('1. e4 {unterminated')
      await page.getByTestId('load-btn').click()
      await expect(page.getByTestId('load-error')).toContainText(/Unterminated/)
      await page.getByTestId('pgn-input').fill('')
      await page.getByTestId('load-btn').click()
      await expect(page.getByTestId('load-error')).toContainText(/paste a PGN or a FEN/)
    } finally {
      await app.close()
    }
  })

  test('plays moves on the board, creates a variation and returns to the main line', async () => {
    const { app, page } = await launch()
    try {
      await loadPgn(page, fixture('variations.pgn'))
      await expect(page.getByTestId('movelist')).toContainText('Bb5')
      // go to start, play d4 as an alternative first move
      await page.getByTestId('nav-first').click()
      await clickSquare(page, 'd2')
      await clickSquare(page, 'd4')
      await expect(page.locator('.variation')).toHaveCount(3) // c5-line, nested Nc6 line, and the new d4
      await expect(page.getByTestId('board')).toHaveAttribute('data-fen', /3P4/)
      // back to main line by clicking e4 in the list
      await page.locator('.mv-flow > .mv-group > .mv', { hasText: /^e4$/ }).click()
      await expect(page.getByTestId('board')).toHaveAttribute('data-fen', /4P3/)
      await page.getByTestId('nav-last').click()
      await expect(page.getByTestId('board')).toHaveAttribute(
        'data-fen',
        /^r1bqkbnr\/1ppp1ppp\/p1n5\/1B2p3/
      )
    } finally {
      await app.close()
    }
  })

  test('flips the board and saves/opens a game from the library', async () => {
    const { app, page } = await launch()
    try {
      await loadPgn(page, fixture('blunder.pgn'))
      await page.getByTestId('flip').click()
      await expect(page.getByTestId('board')).toHaveAttribute('data-orientation', 'black')
      await page.getByTestId('save').click()
      await expect(page.getByTestId('open-library')).toContainText('(1)')
      await page.getByTestId('open-library').click()
      await expect(page.getByTestId('library-list')).toContainText('Fixture White')
      await page.screenshot({ path: join(SHOTS, 'phase1-library.png') })
      await page.getByTestId('library-list').locator('.list-row').first().click()
      await expect(page.getByTestId('game-title')).toContainText('Fixture White')
    } finally {
      await app.close()
    }
  })

  test('loads a FEN directly', async () => {
    const { app, page } = await launch()
    try {
      await loadPgn(page, '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1')
      await expect(page.getByTestId('board')).toHaveAttribute(
        'data-fen',
        '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1'
      )
    } finally {
      await app.close()
    }
  })

  test('main window is locked down (no node, isolated, sandboxed)', async () => {
    const { app, page } = await launch()
    try {
      const probe = await page.evaluate(() => ({
        hasRequire: typeof (window as unknown as { require?: unknown }).require,
        hasProcess: typeof (window as unknown as { process?: unknown }).process,
        hasApi: typeof (window as unknown as ApiWin).api?.invoke
      }))
      expect(probe).toEqual({
        hasRequire: 'undefined',
        hasProcess: 'undefined',
        hasApi: 'function'
      })
      await expect(
        page.evaluate(() => (window as unknown as ApiWin).api!.invoke('nope'))
      ).rejects.toThrow(/Unknown channel/)
    } finally {
      await app.close()
    }
  })
})

test.describe('Phase 1: highlights and editing', () => {
  test('highlights the last move and check, and ArrowLeft steps back', async () => {
    const { app, page } = await launch()
    try {
      await loadPgn(page, fixture('long-game.pgn'))
      await page.getByTestId('move-6').click() // 3... Qh4+
      await expect(page.locator('.cg-wrap square.last-move:visible')).toHaveCount(2)
      await expect(page.locator('.cg-wrap square.check:visible')).toHaveCount(1)
      const fen6 = await page.getByTestId('board').getAttribute('data-fen')
      await page.keyboard.press('ArrowLeft')
      await expect(page.locator('.cg-wrap square.check:visible')).toHaveCount(0)
      await expect(page.getByTestId('board')).not.toHaveAttribute('data-fen', fen6 ?? '')
      await page.keyboard.press('ArrowRight')
      await expect(page.getByTestId('board')).toHaveAttribute('data-fen', fen6 ?? '')
      await page.keyboard.press('End')
      const full = new Chess()
      full.loadPgn(fixture('long-game.pgn'))
      await expect(page.getByTestId('board')).toHaveAttribute('data-fen', full.fen())
    } finally {
      await app.close()
    }
  })

  test('a variation can be promoted to the main line or deleted', async () => {
    const { app, page } = await launch()
    try {
      await loadPgn(page, fixture('variations.pgn'))
      await page.getByTestId('nav-first').click()
      await clickSquare(page, 'd2')
      await clickSquare(page, 'd4')
      await expect(page.locator('.variation')).toHaveCount(3)
      await page.getByRole('button', { name: 'Make main line' }).click()
      // d4 is now the first move of the main line
      await expect(page.locator('.mv-flow > .mv-group > .mv').first()).toHaveText('d4')
      await page.getByRole('button', { name: 'Delete from here' }).click()
      await expect(page.locator('.mv-flow > .mv-group > .mv').first()).toHaveText('e4')
      await expect(page.locator('.variation')).toHaveCount(2)
    } finally {
      await app.close()
    }
  })

  test('a promotion offers a piece choice', async () => {
    const { app, page } = await launch()
    try {
      await loadPgn(page, '8/P6k/8/8/8/8/8/K7 w - - 0 1')
      await clickSquare(page, 'a7')
      await clickSquare(page, 'a8')
      await page.getByTestId('promo-n').click()
      await expect(page.getByTestId('movelist')).toContainText('a8=N')
    } finally {
      await app.close()
    }
  })
})
