import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './thai-fonts.css'
import { setLanguage } from './libs/i18n'
import App from './App.tsx'

// The mock client lets the browser tests switch language the same way the app's picker does.
if (import.meta.env.VITE_DATA_MODE === 'mock') Object.assign(window, { __zentraI18n: { setLanguage } })

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
