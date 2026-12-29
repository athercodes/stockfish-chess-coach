import '@lichess-org/chessground/assets/chessground.base.css'
import '@lichess-org/chessground/assets/chessground.cburnett.css'
import './styles.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { applyTheme } from './state/theme'

function render(): void {
  createRoot(document.getElementById('root') as HTMLElement).render(
    <StrictMode>
      <App />
    </StrictMode>
  )
}

// the saved theme is set before the first paint, so dark mode does not flash light
void window.api
  .invoke('settings:get')
  .then((s) => applyTheme(s.appearance.mode, s.appearance.boardTheme))
  .finally(render)
