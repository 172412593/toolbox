import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './pet.css'
import { PetApp } from './PetApp'
import { PetBubbleWindow } from './PetBubbleWindow'
import { PetChatWindow } from './PetChatWindow'
import { PetMenuWindow } from './PetMenuWindow'

const hashView = window.location.hash.replace(/^#\/?/, '').trim()
const queryView = new URLSearchParams(window.location.search).get('view')
const view = hashView || queryView

function renderView() {
  if (view === 'chat') return <PetChatWindow />
  if (view === 'menu') return <PetMenuWindow />
  if (view === 'bubble') return <PetBubbleWindow />
  return <PetApp />
}

createRoot(document.getElementById('pet-root')!).render(
  <StrictMode>{renderView()}</StrictMode>
)
