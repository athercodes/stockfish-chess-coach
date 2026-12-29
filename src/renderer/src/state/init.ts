import { getState, setState } from './store'
import { flushForClose, refreshLibrary } from './actions'
import { refreshEngines, subscribeInstallEvents } from './engines'
import { subscribeAnalysisEvents } from './analysis'
import { subscribeReviewEvents } from './review'
import { subscribeDescribeEvents } from './describe'
import { subscribeBoardEvents } from './chat'

let started = false

export async function initApp(): Promise<void> {
  if (started) return // React StrictMode runs effects twice in dev
  started = true
  subscribeAnalysisEvents()
  subscribeInstallEvents()
  subscribeReviewEvents()
  subscribeDescribeEvents()
  subscribeBoardEvents()
  window.api.on('app:flush', ({ saveUnsaved }) => {
    void flushForClose(saveUnsaved)
      .then((r) => window.api.invoke('app:flush-done', r))
      .catch(() => window.api.invoke('app:flush-done', { unsaved: false }))
  })
  const [info, settings] = await Promise.all([
    window.api.invoke('app:info'),
    window.api.invoke('settings:get')
  ])
  setState({ info, settings })
  await refreshLibrary()
  const engines = await refreshEngines()
  // first run (engine, username, AI): only for someone with no saved game who has not seen it
  if (!settings.onboarding.engineOffered && getState().library.length === 0)
    setState({ modal: 'first-run', firstRunStep: engines.length ? 2 : 1 })
  setState({ ready: true })
}
