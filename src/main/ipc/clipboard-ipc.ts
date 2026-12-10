import { dialog, ipcMain } from 'electron'
import { writeFile } from 'node:fs/promises'
import type { ClipboardConfig } from '@shared/types'
import {
  clearAllClipboard,
  clearUnpinnedClipboard,
  copyClipboardItem,
  deleteClipboardItem,
  getClipboardFileSnapshotForRestore,
  getClipboardImageBuffer,
  getClipboardImageDataUrl,
  getClipboardSnapshot,
  refreshClipboardFileStates,
  toggleClipboardPin,
  updateClipboardConfig
} from '../services/clipboard-service'
import type { IpcContext } from './shared'

export function registerClipboardIpc(ctx: IpcContext): void {
  const { getMainWindow } = ctx

  ipcMain.handle('clipboard:getSnapshot', () => getClipboardSnapshot())

  ipcMain.handle('clipboard:updateConfig', (_e, patch: Partial<ClipboardConfig>) => {
    return updateClipboardConfig(patch || {})
  })

  ipcMain.handle('clipboard:copyItem', async (_e, id: string) => {
    return await copyClipboardItem(String(id || ''))
  })

  ipcMain.handle('clipboard:togglePin', (_e, id: string) => {
    return toggleClipboardPin(String(id || ''))
  })

  ipcMain.handle('clipboard:deleteItem', (_e, id: string) => {
    return deleteClipboardItem(String(id || ''))
  })

  ipcMain.handle('clipboard:clearUnpinned', () => clearUnpinnedClipboard())

  ipcMain.handle('clipboard:clearAll', () => clearAllClipboard())

  ipcMain.handle('clipboard:getImageDataUrl', (_e, id: string) => {
    return getClipboardImageDataUrl(String(id || ''))
  })

  ipcMain.handle('clipboard:saveImage', async (_e, id: string) => {
    try {
      const data = getClipboardImageBuffer(String(id || ''))
      if (!data) {
        return { ok: false, error: '图片缓存已失效' }
      }
      const win = getMainWindow()
      const dialogOpts = {
        title: '保存剪贴板图片',
        defaultPath: data.defaultName,
        filters: [{ name: 'PNG 图片 (*.png)', extensions: ['png'] }]
      }
      const picked = win
        ? await dialog.showSaveDialog(win, dialogOpts)
        : await dialog.showSaveDialog(dialogOpts)
      if (picked.canceled || !picked.filePath) {
        return { ok: false, canceled: true }
      }
      await writeFile(picked.filePath, data.buffer)
      return { ok: true, filePath: picked.filePath }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('clipboard:restoreFileSnapshot', async (_e, id: string, fileIndex: number) => {
    try {
      const snap = getClipboardFileSnapshotForRestore(String(id || ''), Number(fileIndex) || 0)
      if (!snap) {
        return { ok: false, error: '该文件没有可用的内存快照' }
      }
      const win = getMainWindow()
      const dialogOpts = {
        title: '从内存快照另存为文件',
        defaultPath: snap.fileName
      }
      const picked = win
        ? await dialog.showSaveDialog(win, dialogOpts)
        : await dialog.showSaveDialog(dialogOpts)
      if (picked.canceled || !picked.filePath) {
        return { ok: false, canceled: true }
      }
      await writeFile(picked.filePath, snap.buffer)
      return { ok: true, filePath: picked.filePath }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('clipboard:refreshFileStates', () => refreshClipboardFileStates())
}
