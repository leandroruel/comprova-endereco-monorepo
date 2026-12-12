import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RelayEnvironmentProvider } from 'react-relay'
import './index.css'
import App from './App'
import { BoardUIThemeProvider } from '@/components/ui/boardui-theme-provider'
import { THEME_STORAGE_KEY } from '@/components/application/theme/theme-toggle'
import { relayEnvironment } from './relay/environment'

// The dashboard ships dark by default; an explicit stored preference wins so
// the first paint matches what the user picked in the theme control.
let defaultDark = true
try {
  const storedTheme = window.localStorage.getItem(THEME_STORAGE_KEY)
  if (storedTheme !== null) defaultDark = storedTheme === 'dark'
} catch {
  // Storage may be unavailable; the dark default remains usable.
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RelayEnvironmentProvider environment={relayEnvironment}>
      <BoardUIThemeProvider defaultDark={defaultDark}>
        <App />
      </BoardUIThemeProvider>
    </RelayEnvironmentProvider>
  </StrictMode>,
)
