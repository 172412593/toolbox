import { useEffect, useState } from 'react'
import type { PluginPackagePreview } from '@shared/types'

const MEDIA_DROP_PLUGINS = new Set(['video-cover', 'video-to-gif', 'audio-extractor'])

export function useGlobalFileDrop({
  activePluginId,
  studioOpen,
  onPackageInspected
}: {
  activePluginId: string | null
  studioOpen: boolean
  onPackageInspected: (preview: PluginPackagePreview) => void
}) {
  const [globalPluginDrag, setGlobalPluginDrag] = useState(false)

  useEffect(() => {
    const isMediaDropView = activePluginId !== null && MEDIA_DROP_PLUGINS.has(activePluginId)

    const hasVisibleFileDropPlugin = () =>
      Array.from(document.querySelectorAll('[data-plugin-file-drop="true"]')).some(
        (el) => (el as HTMLElement).offsetParent !== null
      )

    let depth = 0

    const onDragEnter = (e: DragEvent) => {
      e.preventDefault()
      if (!e.dataTransfer?.types?.includes('Files')) return
      depth += 1
      if (!isMediaDropView && !studioOpen && !hasVisibleFileDropPlugin()) {
        setGlobalPluginDrag(true)
      }
    }

    const onDragOver = (e: DragEvent) => {
      e.preventDefault()
    }

    const onDragLeave = () => {
      depth = Math.max(0, depth - 1)
      if (depth === 0) {
        setGlobalPluginDrag(false)
      }
    }

    const onDropCapture = async (e: DragEvent) => {
      depth = 0
      setGlobalPluginDrag(false)
      if (studioOpen) return

      const file = e.dataTransfer?.files?.[0]
      if (!file) return
      const filePath = window.toolbox.app.getFilePath(file)
      if (!filePath) return

      const lower = filePath.toLowerCase()
      const pluginHandlesDrop = hasVisibleFileDropPlugin()
      const isPluginExt = lower.endsWith('.tbplugin') || lower.endsWith('.tbplugin.json')
      const isExplicitPackage = isPluginExt || (!pluginHandlesDrop && lower.endsWith('.zip'))

      if (!isExplicitPackage && (isMediaDropView || pluginHandlesDrop)) {
        return
      }

      if (isExplicitPackage) {
        e.preventDefault()
        e.stopPropagation()
        const inspected = await window.toolbox.plugins.inspectPackagePath(filePath)
        onPackageInspected(inspected)
        return
      }

      const inspected = await window.toolbox.plugins.inspectPackagePath(filePath)
      if (inspected.ok) {
        e.preventDefault()
        e.stopPropagation()
        onPackageInspected(inspected)
      }
    }

    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDropCapture, true)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDropCapture, true)
    }
  }, [activePluginId, studioOpen, onPackageInspected])

  return { globalPluginDrag }
}
