import { useEffect } from 'react'
import type { HotkeyBinding } from '@shared/types'
import { matchesAcceleratorEvent } from '../lib/hotkeys'

export function useAppShortcuts({
  activePluginId,
  bindings,
  onTogglePalette,
  onToggleSidebar,
  onOpenSettings,
  onClosePluginTab,
  onGoHome,
  onTriggerHotkeyBinding
}: {
  activePluginId: string | null
  bindings: HotkeyBinding[]
  onTogglePalette: () => void
  onToggleSidebar: () => void
  onOpenSettings: () => void
  onClosePluginTab: (pluginId: string) => void
  onGoHome: () => void
  onTriggerHotkeyBinding: (bindingId: string) => Promise<void> | void
}) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        onTogglePalette()
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        onToggleSidebar()
      } else if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault()
        onOpenSettings()
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'w') {
        if (activePluginId) {
          e.preventDefault()
          onClosePluginTab(activePluginId)
        }
      } else if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault()
        onGoHome()
      } else {
        for (const binding of bindings) {
          if (!binding.enabled || binding.scope !== 'app' || !binding.accelerator) continue
          if (matchesAcceleratorEvent(e, binding.accelerator)) {
            e.preventDefault()
            void onTriggerHotkeyBinding(binding.id)
            break
          }
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    activePluginId,
    bindings,
    onTogglePalette,
    onToggleSidebar,
    onOpenSettings,
    onClosePluginTab,
    onGoHome,
    onTriggerHotkeyBinding
  ])
}
