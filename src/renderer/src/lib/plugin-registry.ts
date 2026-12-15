import { lazy, type ComponentType, type LazyExoticComponent } from 'react'
import type { PluginCategory, PluginManifest, TransferPayload } from '@shared/types'

export interface PluginActionTrigger {
  actionId: string
  seq: number
  payload?: Record<string, unknown>
}

export interface PluginTransferTrigger {
  payload: TransferPayload
  actionId?: string
  seq: number
}

export interface BuiltinPluginComponentProps {
  manifest: PluginManifest
  actionTrigger?: PluginActionTrigger | null
  incomingTransfer?: PluginTransferTrigger | null
}

export interface RegisteredPlugin {
  manifest: PluginManifest
  component?:
    | ComponentType<BuiltinPluginComponentProps>
    | LazyExoticComponent<ComponentType<BuiltinPluginComponentProps>>
}

export const CATEGORY_META: Record<
  PluginCategory,
  { label: string; order: number }
> = {
  media: { label: '音视频媒体', order: 1 },
  developer: { label: '开发工具', order: 2 },
  python: { label: 'Python 工具', order: 3 },
  system: { label: '系统与网络', order: 4 },
  text: { label: '文本与编码', order: 5 },
  utility: { label: '实用工具', order: 6 }
}

interface ManifestModule {
  default: PluginManifest
}

interface ComponentModule {
  default: ComponentType<BuiltinPluginComponentProps>
}

const manifestModules = import.meta.glob<ManifestModule>('@plugins/*/manifest.ts', {
  eager: true
})

const componentLoaders = import.meta.glob<ComponentModule>('@plugins/*/index.tsx')

function extractFolderKey(modulePath: string): string {
  const parts = modulePath.split('/')
  return parts[parts.length - 2] ?? modulePath
}

export function loadBuiltinPlugins(): RegisteredPlugin[] {
  const componentByFolder = new Map<
    string,
    LazyExoticComponent<ComponentType<BuiltinPluginComponentProps>>
  >()

  for (const [modPath, loader] of Object.entries(componentLoaders)) {
    if (loader) {
      componentByFolder.set(extractFolderKey(modPath), lazy(loader))
    }
  }

  const plugins: RegisteredPlugin[] = []
  for (const [modPath, mod] of Object.entries(manifestModules)) {
    const manifest = mod?.default
    if (!manifest) continue
    const folderKey = extractFolderKey(modPath)
    const component = componentByFolder.get(folderKey)
    if (!component) continue

    plugins.push({
      manifest: {
        ...manifest,
        source: 'builtin'
      },
      component
    })
  }

  return plugins.sort((a, b) => {
    const catDiff =
      (CATEGORY_META[a.manifest.category]?.order ?? 99) -
      (CATEGORY_META[b.manifest.category]?.order ?? 99)
    if (catDiff !== 0) return catDiff
    return a.manifest.name.localeCompare(b.manifest.name, 'zh-CN')
  })
}
