import { test, expect } from '@playwright/test'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { fakeServer } from '../helpers/fake-ai-server'
import { SHOTS, fixture, launch, loadPgn } from './helpers'

const FAKE_KEY = 'sk-' + 'ant-api03-FAKEKEYFAKEKEYFAKEKEY0123456789'

type Api = { api: { invoke: (c: string, a: unknown) => Promise<unknown> } }

test.describe('Phase 5: API keys in Settings', () => {
  test('the key is stored encrypted, never shown back, and can be removed', async () => {
    // a fake Anthropic: the model list answers, the question fails
    const srv = await fakeServer((r) =>
      r.method === 'GET'
        ? { json: { data: [{ id: 'claude-test-sonnet', type: 'model' }], has_more: false } }
        : { status: 400, json: { error: { message: 'test server' } } }
    )
    const env = { CHESS_COACH_AI_BASE_URLS: JSON.stringify({ anthropic: srv.url }) }
    const { app, page, userData } = await launch(undefined, { env })
    try {
      await page.getByTestId('open-settings').click()
      await page.getByTestId('ai-provider').selectOption('anthropic')
      await expect(page.getByTestId('ai-steps')).toContainText('spending limit')
      await page.getByTestId('ai-key').fill(FAKE_KEY)
      await page.getByTestId('ai-consent').check()
      await page.screenshot({ path: join(SHOTS, 'phase5-api-settings.png') })
      await page.getByTestId('ai-test').click()
      await expect(page.getByTestId('ai-result')).toContainText('accepted and saved')

      // encrypted at rest: the file exists and does not contain the key in any readable form
      const file = join(userData, 'secrets.json')
      expect(existsSync(file)).toBe(true)
      const raw = readFileSync(file, 'utf8')
      expect(raw).not.toContain(FAKE_KEY)
      expect(raw).not.toContain('FAKEKEYFAKEKEY')
      expect(
        Buffer.from(JSON.parse(raw).keys.anthropic.enc, 'base64').toString('latin1')
      ).not.toContain('FAKEKEY')
      expect(readFileSync(join(userData, 'settings.json'), 'utf8')).not.toContain('FAKEKEY')

      // reopening Settings: the choice is there, a key is stored, but the key itself is never shown
      await page.getByRole('button', { name: 'Cancel' }).click()
      await page.getByTestId('open-settings').click()
      await expect(page.getByTestId('ai-provider')).toHaveValue('anthropic')
      await expect(page.getByText('(a key is stored)')).toBeVisible()
      await expect(page.locator('input[type="password"]')).toHaveValue('')
      expect(await page.content()).not.toContain('FAKEKEYFAKEKEY')

      await page.getByTestId('ai-remove-key').click()
      await expect(page.getByText('(a key is stored)')).toBeHidden()
      expect(JSON.parse(readFileSync(file, 'utf8')).keys.anthropic).toBeUndefined()
    } finally {
      await app.close()
      await srv.close()
    }
  })

  test('a junk key is refused with a clear message and nothing is stored', async () => {
    const { app, page, userData } = await launch()
    try {
      await page.getByTestId('open-settings').click()
      await page.getByTestId('ai-provider').selectOption('anthropic')
      await page.getByTestId('ai-key').fill('short')
      await page.getByTestId('ai-consent').check()
      await page.getByTestId('ai-test').click()
      await expect(page.getByTestId('ai-result')).toContainText(
        'does not look like a whole API key'
      )
      // the general Save button never drops a typed key silently
      await page.getByTestId('settings-save').click()
      await expect(page.getByTestId('ai-warning')).toContainText('not been saved yet')
      expect(existsSync(join(userData, 'secrets.json'))).toBe(false)
    } finally {
      await app.close()
    }
  })

  test('an invalid model name is refused by the settings validation', async () => {
    const { app, page } = await launch()
    try {
      await page.getByTestId('open-settings').click()
      await page.getByTestId('ai-provider').selectOption('anthropic')
      await page.getByTestId('ai-model').fill('--dangerous flag')
      await expect(
        page.evaluate(() =>
          (window as unknown as Api).api.invoke('settings:set', {
            ai: { models: { anthropic: '--dangerous flag' } }
          })
        )
      ).rejects.toThrow(/Invalid request|model/i)
    } finally {
      await app.close()
    }
  })

  test('with no AI chosen the coach tab offers the setup; with no key it says what to do', async () => {
    const { app, page } = await launch()
    try {
      await loadPgn(page, fixture('blunder.pgn'))
      await page.getByTestId('tab-coach').click()
      await expect(page.getByTestId('coach-setup')).toContainText('The coach needs an AI')
      await expect(page.getByTestId('chat-input')).toBeDisabled()

      for (const [provider, name, before] of [
        ['anthropic', 'Anthropic', 'none'],
        ['gemini', 'Gemini', 'anthropic']
      ]) {
        await page.getByTestId('open-settings').click()
        await page.getByTestId('ai-provider').selectOption(provider)
        await expect(page.getByTestId('ai-test')).toBeDisabled()
        // chosen without a test: stored directly, then Save (with nothing changed) reloads it
        await page.evaluate(
          (p) => (window as unknown as Api).api.invoke('settings:set', { ai: { provider: p } }),
          provider
        )
        // the dialog goes back to what it opened with, so that Save changes nothing itself
        await page.getByTestId('ai-provider').selectOption(before)
        await page.getByTestId('settings-save').click()
        await expect(page.getByTestId('settings-dialog')).toBeHidden()
        await expect(page.getByTestId('coach-banner')).toContainText(`${name} is not set up yet`)
      }
    } finally {
      await app.close()
    }
  })
})
