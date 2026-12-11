import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'
import { LauncherWindow } from './launcher/LauncherWindow'
import { PinImageWindow } from './screenshot/PinImageWindow'
import { ScreenshotOverlay } from './screenshot/ScreenshotOverlay'
import { SelectionPopover } from './selection/SelectionPopover'

const hashRoute = window.location.hash.replace(/^#\/?/, '').split('?')[0].trim()

function renderRoot() {
  if (hashRoute === 'launcher') return <LauncherWindow />
  if (hashRoute === 'screenshot') return <ScreenshotOverlay />
  if (hashRoute === 'pin') return <PinImageWindow />
  if (hashRoute === 'selection') return <SelectionPopover />
  return <App />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>{renderRoot()}</StrictMode>
)
