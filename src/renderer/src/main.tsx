import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'
import { LauncherWindow } from './launcher/LauncherWindow'

const hashRoute = window.location.hash.replace(/^#\/?/, '').split('?')[0].trim()

function renderRoot() {
  if (hashRoute === 'launcher') return <LauncherWindow />
  return <App />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>{renderRoot()}</StrictMode>
)
