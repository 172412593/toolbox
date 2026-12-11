import { app } from 'electron'
import path from 'node:path'
import { PluginDataStore } from './plugin-store-core'

export { PluginDataStore, sanitizeStorageKey, sanitizeStorageScope } from './plugin-store-core'

let singleton: PluginDataStore | null = null

export function getPluginDataStore(): PluginDataStore {
  if (!singleton) {
    const dir = path.join(app.getPath('userData'), 'plugin-storage')
    singleton = new PluginDataStore(dir)
  }
  return singleton
}
