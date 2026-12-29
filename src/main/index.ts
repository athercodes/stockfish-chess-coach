import { app, BrowserWindow, nativeTheme, shell } from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { GameStore } from './storage/games'
import { SettingsStore } from './storage/settings'
import { PoliteHttp } from './importers/http'
import { EngineManager } from './engines/manager'
import { registerEngineHandlers } from './handlers-engines'
import { registerCoachHandlers } from './handlers-coach'
import { setupCoach } from './coach/setup'
import { registerCloseFlow } from './close-flow'
import type { CoachService } from './coach/service'
import type { ChessTools } from './coach/tools'
import type { McpBridge } from './coach/bridge'
import type { SecretStore } from './secrets'
import type { AiDeps } from './ai/setup'
import type { DescribeService } from './ai/describe'
import { ReviewService } from './review'
import { registerCoreHandlers, isAllowedExternalUrl } from './handlers'
import type { AppContext } from './context'
import type { EventChannel, IpcEventMap } from '../shared/ipc'

// Tests (and portable use) can point the app at a different data folder.
if (process.env['CHESS_COACH_USER_DATA']) {
  app.setPath('userData', process.env['CHESS_COACH_USER_DATA'])
}

let mainWindow: BrowserWindow | null = null
let attachCloseFlow: (win: BrowserWindow) => void = () => undefined
const quitHooks: (() => Promise<void> | void)[] = []

const ctx: AppContext = {
  userData: '',
  games: undefined as unknown as GameStore,
  settings: undefined as unknown as SettingsStore,
  http: new PoliteHttp(),
  engines: undefined as unknown as EngineManager,
  reviews: undefined as unknown as ReviewService,
  coach: undefined as unknown as CoachService,
  tools: undefined as unknown as ChessTools,
  bridge: undefined as unknown as McpBridge,
  secrets: undefined as unknown as SecretStore,
  ai: undefined as unknown as AiDeps,
  describe: undefined as unknown as DescribeService,
  viewState: null,
  getWindow: () => mainWindow,
  emit: <C extends EventChannel>(channel: C, payload: IpcEventMap[C]): void => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send(channel, payload)
    }
  },
  onQuit: (fn) => {
    quitHooks.push(fn)
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 980,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    title: 'Chess Coach',
    icon,
    // the same as --bg in styles.css, so the window does not flash white in dark mode
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1f1e1d' : '#f4f2ee',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false
    }
  })

  attachCloseFlow(mainWindow)
  mainWindow.on('ready-to-show', () => mainWindow?.show())
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  // Links never open inside the app; allowed ones go to the default browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (e, url) => {
    const dev = process.env['ELECTRON_RENDERER_URL']
    if (!(dev && url.startsWith(dev))) e.preventDefault()
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock && !process.env['CHESS_COACH_USER_DATA']) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  void app.whenReady().then(async () => {
    electronApp.setAppUserModelId('com.chesscoach.app')
    app.on('browser-window-created', (_, window) => optimizer.watchWindowShortcuts(window))

    ctx.userData = app.getPath('userData')
    ctx.games = new GameStore(ctx.userData)
    ctx.settings = new SettingsStore(ctx.userData)
    ctx.engines = new EngineManager(
      ctx.userData,
      new PoliteHttp({ allowedHosts: ['api.github.com'] }),
      (u) => ctx.emit('analysis:update', u),
      process.env['CHESS_COACH_DOWNLOAD_CACHE']
    )
    ctx.reviews = new ReviewService(
      ctx.engines,
      async () => (await ctx.settings.get()).thresholds,
      (p) => ctx.emit('review:progress', p),
      (gameId, review) => ctx.emit('review:done', { gameId, review })
    )
    ctx.onQuit(async () => {
      await ctx.reviews.cancelAll()
      await ctx.engines.shutdown()
    })
    registerCoreHandlers(ctx)
    registerEngineHandlers(ctx)
    await setupCoach(ctx)
    registerCoachHandlers(ctx)
    attachCloseFlow = registerCloseFlow(ctx)

    nativeTheme.themeSource = (await ctx.settings.get()).appearance.mode
    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  let quitting = false
  app.on('before-quit', (e) => {
    if (quitting) return
    quitting = true
    if (quitHooks.length === 0) return
    e.preventDefault()
    void Promise.allSettled(quitHooks.map((h) => h())).finally(() => app.quit())
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
