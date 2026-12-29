// UI fixes from the critic's first round: Enter fetches, the AI box says what belongs to which address and
// why it is greyed out, a slow test can be cancelled, the chat is reachable in the smallest window and a
// very long game steps quickly.
import { test, expect } from '@playwright/test'
import { fakeServer, answer, type FakeServer } from '../helpers/fake-ai-server'
import { launch, loadPgn } from './helpers'

let srv: FakeServer
test.beforeAll(async () => {
  srv = await fakeServer()
})
test.afterAll(() => srv.close())

test('Enter in an import field fetches', async () => {
  const { app, page } = await launch()
  try {
    await app.evaluate(() => {
      globalThis.fetch = (async () => new Response('', { status: 404 })) as typeof fetch
    })
    await page.getByTestId('open-import').click()
    await page.getByTestId('import-user').fill('nobody')
    await page.getByTestId('import-user').press('Enter')
    await expect(page.getByTestId('import-error')).toBeVisible()
  } finally {
    await app.close()
  }
})

test('the AI box: greyed-out reason, another address has no stored key, Cancel after 10 seconds', async () => {
  srv.handler = (r) =>
    r.method === 'GET' ? { json: { data: [{ id: 'my-model' }] } } : answer('Fine.')
  const { app, page } = await launch()
  try {
    await page.getByTestId('open-settings').click()
    await page.getByTestId('ai-provider').selectOption('custom')
    await expect(page.getByTestId('ai-blocked')).toContainText('Tick the box')
    await page.getByTestId('ai-url').fill(`${srv.url}/v1`)
    await page.getByTestId('ai-key').fill('sk-' + 'test-invented-key-0123456789')
    await page.getByTestId('ai-consent').check()
    await page.getByTestId('ai-test').click()
    await expect(page.getByTestId('ai-result')).toContainText('It works')
    await expect(page.getByTestId('ai-settings')).toContainText('(a key is stored)')

    await page.getByTestId('ai-url').fill('https://elsewhere.example/v1')
    await expect(page.getByTestId('ai-settings')).not.toContainText('(a key is stored)')
    await expect(page.getByTestId('ai-result')).toBeHidden()

    srv.handler = (r) =>
      r.method === 'GET' ? { json: { data: [{ id: 'my-model' }] } } : { hang: true }
    await page.getByTestId('ai-url').fill(`${srv.url}/v1`)
    await page.getByTestId('ai-test').click()
    await expect(page.getByTestId('ai-waiting')).toBeVisible({ timeout: 15_000 })
    await page.getByTestId('ai-cancel-test').click()
    await expect(page.getByTestId('ai-result')).toContainText('Cancelled. Nothing was saved.')
    await expect(page.getByTestId('ai-waiting')).toBeHidden()
  } finally {
    await app.close()
  }
})

test('smallest window: choosing the Coach tab shows the input and Send', async () => {
  const { app, page } = await launch()
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(980, 640))
    await loadPgn(page, '[White "Ann"]\n[Black "Ben"]\n\n1. e4 e5 2. Nf3 Nc6 *')
    await page.getByTestId('tab-coach').click()
    await expect(page.getByTestId('chat-input')).toBeInViewport({ ratio: 1 })
    await expect(page.getByTestId('chat-send')).toBeInViewport({ ratio: 1 })
  } finally {
    await app.close()
  }
})

test('smallest window: the input stays in view after a message to the coach', async () => {
  const { app, page } = await launch(undefined, { env: { CHESS_COACH_COACH_BACKEND: 'mock' } })
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(980, 640))
    await loadPgn(page, '[White "Ann"]\n[Black "Ben"]\n\n1. e4 e5 2. Nf3 Nc6 *')
    await page.getByTestId('tab-coach').click()
    await page.getByTestId('chat-input').fill('What is the plan?')
    await page.getByTestId('chat-input').press('Enter')
    await expect(page.getByTestId('msg-assistant')).toBeVisible({ timeout: 60_000 })
    await expect(page.getByTestId('chat-input')).toBeEnabled()
    await expect(page.getByTestId('chat-input')).toBeInViewport({ ratio: 1 })
  } finally {
    await app.close()
  }
})

test('a 620-ply game steps in under 100 ms', async () => {
  const shuffle = Array.from(
    { length: 155 },
    (_, i) => `${2 * i + 1}. Nf3 Nf6 ${2 * i + 2}. Ng1 Ng8`
  ).join(' ')
  const { app, page } = await launch()
  try {
    await loadPgn(page, `${shuffle} *`)
    await page.keyboard.press('End')
    await expect(page.getByTestId('move-620')).toHaveClass(/current/)
    const ms = await page.evaluate(async () => {
      const times: number[] = []
      for (let i = 0; i < 40; i++) {
        const key = i < 20 ? 'ArrowLeft' : 'ArrowRight'
        const start = performance.now()
        window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
        await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)))
        times.push(performance.now() - start)
      }
      times.sort((a, b) => a - b)
      return { median: times[20], p90: times[36] }
    })
    console.log(`620-ply step: median ${ms.median.toFixed(0)} ms, p90 ${ms.p90.toFixed(0)} ms`)
    expect(ms.median).toBeLessThan(100)
  } finally {
    await app.close()
  }
})
