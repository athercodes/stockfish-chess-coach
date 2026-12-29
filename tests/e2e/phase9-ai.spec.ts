import { readFileSync } from 'fs'
import { test, expect } from '@playwright/test'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { fakeServer, sse, type FakeServer } from '../helpers/fake-ai-server'
import { SHOTS, fixture, launch, loadPgn } from './helpers'

const KEY = 'AIza' + 'FAKEKEYFAKEKEYFAKEKEYFAKEKEY12345'
const userData = mkdtempSync(join(tmpdir(), 'chess-coach-e2e-ai-'))
let srv: FakeServer
/** questions that reached the fake provider */
let questions = 0

type Api = { api: { invoke: (c: string, a: unknown) => Promise<unknown> } }

test.describe.serial('Your AI: set up Gemini, restart, ask the coach', () => {
  test.beforeAll(async () => {
    srv = await fakeServer((r) => {
      if (r.method === 'GET')
        return {
          json: {
            models: [
              { name: 'models/gemini-9-flash', supportedGenerationMethods: ['generateContent'] }
            ]
          }
        }
      const body = JSON.parse(r.body)
      if (!body.stream)
        return { json: { choices: [{ message: { content: 'It takes the centre.' } }] } }
      questions++
      // busy for the first ask and both automatic retries, so the error is shown
      return questions <= 3
        ? { status: 503, json: { error: { message: 'busy' } } }
        : { chunks: sse(['Black should ', 'have played g6.']) }
    })
  })
  test.afterAll(() => srv.close())

  const env = (): Record<string, string> => ({
    CHESS_COACH_AI_BASE_URLS: JSON.stringify({ gemini: `${srv.url}/v1beta` })
  })

  test('Save and test sets it up without pressing Save', async () => {
    const { app, page } = await launch(userData, { env: env() })
    try {
      await page.getByTestId('open-settings').click()
      await page.getByTestId('ai-provider').selectOption('gemini')
      await page.getByTestId('ai-key').fill(KEY)
      await page.getByTestId('ai-consent').check()
      await page.getByTestId('ai-test').click()
      await expect(page.getByTestId('ai-result')).toContainText('It works')
      await expect(page.getByTestId('ai-result')).toContainText('gemini-9-flash')
      await expect(page.getByTestId('ai-key')).toHaveValue('')
      await page.screenshot({ path: join(SHOTS, 'v3-ai-setup.png') })
      // closing asks nothing: everything is already saved
      page.on('dialog', (d) => {
        throw new Error(`unexpected prompt: ${d.message()}`)
      })
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('settings-dialog')).toBeHidden()

      // the general Save never replaces the tested setup with an untested one; None can be saved
      page.removeAllListeners('dialog')
      const stored = (): string =>
        JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')).ai.provider
      await page.getByTestId('open-settings').click()
      await page.getByTestId('ai-provider').selectOption('openai')
      await page.getByTestId('settings-save').click()
      await expect(page.getByTestId('ai-warning')).toContainText('not been saved yet')
      expect(stored()).toBe('gemini')
      await page.getByTestId('ai-provider').selectOption('none')
      await page.getByTestId('settings-save').click()
      await expect(page.getByTestId('settings-dialog')).toBeHidden()
      expect(stored()).toBe('none')
      // back to Gemini for the next test
      await page.evaluate(() =>
        (window as unknown as Api).api.invoke('settings:set', { ai: { provider: 'gemini' } })
      )
    } finally {
      await app.close()
    }
  })

  test('after a restart it is still set up; an error stays with Retry, which streams an answer', async () => {
    const { app, page } = await launch(userData, { env: env() })
    try {
      await page.getByTestId('open-settings').click()
      await expect(page.getByTestId('ai-provider')).toHaveValue('gemini')
      await expect(page.getByText('(a key is stored)')).toBeVisible()
      await expect(page.getByTestId('ai-consent')).toBeChecked()
      await page.getByRole('button', { name: 'Cancel' }).click()

      await loadPgn(page, fixture('blunder.pgn'))
      await page.getByTestId('tab-coach').click()
      await expect(page.getByTestId('coach-banner')).toHaveCount(0)
      await page.getByTestId('chat-input').fill('what about g6?')
      await page.getByTestId('chat-send').click()
      await expect(page.getByTestId('msg-assistant').locator('.error')).toContainText(
        'overloaded',
        {
          timeout: 60_000
        }
      )
      await expect(page.getByTestId('msg-user')).toHaveCount(1)

      await page.getByTestId('chat-retry').click()
      await expect(page.getByTestId('msg-assistant')).toContainText(
        'Black should have played g6.',
        {
          timeout: 60_000
        }
      )
      await expect(page.getByTestId('msg-user')).toHaveCount(1)
      await expect(page.getByTestId('msg-assistant')).toHaveCount(1)
      await page.screenshot({ path: join(SHOTS, 'v3-ai-chat.png') })
      const sent = srv.seen.filter((r) => r.method === 'POST').at(-1)!
      expect(sent.headers.authorization).toBe(`Bearer ${KEY}`)
      expect(sent.body).toContain('engine_facts')
      expect(sent.body).not.toContain(KEY)
    } finally {
      await app.close()
    }
  })
})
