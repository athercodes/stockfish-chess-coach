// Smoke test of the installed app: silent install -> run the bundled MCP server with the app's own Electron
// binary -> first run, engine install, analysis, one mock-backend chat message -> quit -> uninstall.
import { test, expect } from '@playwright/test'
import { firstRunInstall } from '../e2e/helpers'
import { _electron as electron } from '@playwright/test'
import { execFileSync, spawnSync } from 'child_process'
import { existsSync, mkdtempSync, readdirSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'

const ROOT = resolve(__dirname, '../..')
const RELEASE = join(ROOT, 'release')
const INSTALL_DIR = join(RELEASE, 'installed')
const SHOTS = join(ROOT, 'test-results', 'shots')
const CACHE = join(ROOT, 'tests', '.engine-cache')
const BLUNDER = '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0'

function installer(): string {
  const f = existsSync(RELEASE)
    ? readdirSync(RELEASE).find((n) => /^Chess-Coach-.*-setup\.exe$/.test(n))
    : undefined
  if (!f) throw new Error('No installer in release\\ : run `npm run package` first')
  return join(RELEASE, f)
}

// The installer uses one app id: running it replaces, and the last test uninstalls, the user's real
// install. So this suite refuses to run when a real install exists, unless explicitly allowed.
const REAL_INSTALL = join(
  process.env['LOCALAPPDATA'] ?? '',
  'Programs',
  'Chess Coach',
  'Chess Coach.exe'
)

test.describe.serial('Installed app smoke test', () => {
  test.skip(
    existsSync(REAL_INSTALL) && process.env['CHESS_COACH_ALLOW_PACKAGED'] !== '1',
    'A real Chess Coach install exists; this suite would replace and then uninstall it. Set CHESS_COACH_ALLOW_PACKAGED=1 to run anyway.'
  )
  const exe = join(INSTALL_DIR, 'Chess Coach.exe')

  test('silent install puts the app, the asar and the MCP bundle in place', async () => {
    const setup = installer()
    console.log(`installer: ${setup} (${(statSync(setup).size / 1e6).toFixed(1)} MB)`)
    // NSIS: /S = silent, /D= must be the last argument and unquoted
    const r = spawnSync(setup, ['/S', `/D=${INSTALL_DIR}`], { windowsHide: true, timeout: 240_000 })
    expect(r.status).toBe(0)
    const t0 = Date.now()
    while (!existsSync(exe) && Date.now() - t0 < 60_000)
      await new Promise((res) => setTimeout(res, 500))
    expect(existsSync(exe)).toBe(true)
    expect(existsSync(join(INSTALL_DIR, 'resources', 'app.asar'))).toBe(true)
    expect(existsSync(join(INSTALL_DIR, 'resources', 'mcp', 'server.cjs'))).toBe(true)
  })

  test('the bundled MCP server runs under the installed app binary (RunAsNode) and refuses to start without a bridge', async () => {
    const r = spawnSync(exe, [join(INSTALL_DIR, 'resources', 'mcp', 'server.cjs')], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        CHESS_BRIDGE_URL: '',
        CHESS_BRIDGE_TOKEN: ''
      },
      encoding: 'utf8',
      timeout: 30_000,
      windowsHide: true
    })
    expect(r.status).toBe(2) // exit code of our own "missing CHESS_BRIDGE_URL" check, so the bundle really ran
    expect(r.stderr).toMatch(/CHESS_BRIDGE_URL/)
  })

  test('first run, engine install, analysis, and one mock-backend chat message work in the installed app', async () => {
    const userData = mkdtempSync(join(tmpdir(), 'chess-coach-packaged-'))
    const app = await electron.launch({
      executablePath: exe,
      args: [],
      env: {
        ...(process.env as Record<string, string>),
        CHESS_COACH_USER_DATA: userData,
        CHESS_COACH_DOWNLOAD_CACHE: CACHE,
        CHESS_COACH_COACH_BACKEND: 'mock'
      }
    })
    try {
      const page = await app.firstWindow()
      await page.waitForSelector('.app[data-ready="1"]')
      await expect(page.getByTestId('first-run-dialog')).toBeVisible()
      await firstRunInstall(page, 280_000)

      await page.getByTestId('open-load').click()
      await page.getByTestId('pgn-input').fill(BLUNDER)
      await page.getByTestId('load-btn').click()
      await page.getByTestId('move-6').click()
      await expect(page.getByTestId('eng-line').first()).toContainText('Qxf7#', { timeout: 90_000 })

      await page.getByTestId('tab-coach').click()
      await page.getByTestId('chat-input').fill('Why was this a blunder?')
      await page.getByTestId('chat-send').click()
      await expect(page.getByTestId('msg-assistant').first()).toContainText('Mock coach here', {
        timeout: 90_000
      })
      await expect(page.getByTestId('msg-assistant').first()).toContainText('Qxf7#')
      await page.waitForTimeout(600)
      await page.screenshot({ path: join(SHOTS, 'packaged-smoke.png') })
    } finally {
      await app.close()
    }
    await new Promise((r) => setTimeout(r, 1500))
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and ($_.ExecutablePath.StartsWith('${userData.replace(/'/g, "''")}') -or $_.ExecutablePath.StartsWith('${INSTALL_DIR.replace(/'/g, "''")}')) } | Measure-Object).Count`
      ],
      { encoding: 'utf8' }
    )
    expect(Number(out.trim())).toBe(0) // neither the app nor any engine is left running
  })

  test('the app can be uninstalled', async () => {
    const un = join(INSTALL_DIR, 'Uninstall Chess Coach.exe')
    expect(existsSync(un)).toBe(true)
    spawnSync(un, ['/S'], { windowsHide: true, timeout: 120_000 })
    const t0 = Date.now()
    while (existsSync(exe) && Date.now() - t0 < 90_000)
      await new Promise((res) => setTimeout(res, 1000))
    expect(existsSync(exe)).toBe(false)
  })
})
