import { ClipboardItem, clipboard, dialog, ipcMain, nativeImage, shell } from 'electron'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type {
  FilePickOptions,
  HotkeyBinding,
  PluginActionRunRequest,
  SaveBinaryFileRequest
} from '@shared/types'
import {
  getHotkeysSnapshot,
  runPluginAction,
  saveHotkeyBindings,
  setHotkeysSuspended,
  triggerHotkeyBinding
} from '../services/hotkey-service'
import { getSystemInfo, listListeningPorts } from '../services/system-service'
import {
  getCachedDragIconForPath,
  resolveNonCollidingPath,
  type IpcContext
} from './shared'

export function registerAppIpc(ctx: IpcContext): void {
  const { getMainWindow } = ctx

  ipcMain.handle('app:getSystemInfo', () => getSystemInfo())

  ipcMain.handle('app:openPath', async (_e, targetPath: string) => {
    return await shell.openPath(targetPath)
  })

  ipcMain.handle('app:showInFolder', (_e, targetPath: string) => {
    shell.showItemInFolder(targetPath)
  })

  ipcMain.handle('app:openExternal', async (_e, url: string) => {
    await shell.openExternal(url)
  })

  ipcMain.handle('app:pickPath', async (_e, options?: FilePickOptions) => {
    const win = getMainWindow()
    const properties: ('openFile' | 'openDirectory')[] =
      options?.mode === 'directory' ? ['openDirectory'] : ['openFile']
    const dialogOpts = {
      title: options?.title || (options?.mode === 'directory' ? '选择文件夹' : '选择文件'),
      properties,
      filters: options?.filters
    }
    const result = win
      ? await dialog.showOpenDialog(win, dialogOpts)
      : await dialog.showOpenDialog(dialogOpts)

    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  ipcMain.handle('app:pickPaths', async (_e, options?: FilePickOptions) => {
    const win = getMainWindow()
    const properties: ('openFile' | 'openDirectory' | 'multiSelections')[] = [
      options?.mode === 'directory' ? 'openDirectory' : 'openFile',
      'multiSelections'
    ]
    const dialogOpts = {
      title: options?.title || (options?.mode === 'directory' ? '选择文件夹' : '选择文件（可多选）'),
      properties,
      filters: options?.filters
    }
    const result = win
      ? await dialog.showOpenDialog(win, dialogOpts)
      : await dialog.showOpenDialog(dialogOpts)
    if (result.canceled || result.filePaths.length === 0) return []
    return result.filePaths
  })

  ipcMain.on('app:startDrag', (event, rawPaths: unknown) => {
    const list = Array.isArray(rawPaths)
      ? rawPaths
          .map((p) => String(p || '').trim())
          .filter((p) => Boolean(p) && existsSync(p))
      : []
    if (list.length === 0) return
    try {
      const icon = getCachedDragIconForPath(list[0])
      event.sender.startDrag({
        file: list[0],
        files: list,
        icon
      })
    } catch {
      // Ignore drag cancellation / OS rejection
    }
  })

  ipcMain.handle('app:focusWindow', () => {
    const win = getMainWindow()
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    if (!win.isVisible()) win.show()
    win.focus()
  })

  ipcMain.handle('app:minimizeWindow', () => {
    const win = getMainWindow()
    if (!win || win.isDestroyed()) return
    win.minimize()
  })

  ipcMain.handle('app:copyText', async (_e, text: string) => {
    await clipboard.writeText(text)
  })

  ipcMain.handle('app:copyImageDataUrl', async (_e, dataUrl: string) => {
    try {
      const image = nativeImage.createFromDataURL(dataUrl)
      if (image.isEmpty()) return false
      const pngBuffer = image.toPNG()
      const blob = new Blob([new Uint8Array(pngBuffer)], { type: 'image/png' })
      await clipboard.write([new ClipboardItem({ 'image/png': blob })])
      return true
    } catch {
      return false
    }
  })

  ipcMain.handle('app:readClipboardImage', async () => {
    try {
      const items = await clipboard.read()
      for (const item of items) {
        const imgType = item.types.find((t) => t.startsWith('image/'))
        if (!imgType) continue
        const payload = await item.getType(imgType)
        if (payload instanceof Blob) {
          const buf = Buffer.from(await payload.arrayBuffer())
          if (buf.length > 0) {
            return `data:${imgType};base64,${buf.toString('base64')}`
          }
        }
      }
      return null
    } catch {
      return null
    }
  })

  ipcMain.handle('app:readTextFile', async (_e, filePath: string) => {
    try {
      const content = await readFile(filePath, 'utf-8')
      return { ok: true, content }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  })

  ipcMain.handle('app:saveBinaryFile', async (_e, request: SaveBinaryFileRequest) => {
    try {
      const rawBase64 = request.dataBase64.includes(',')
        ? request.dataBase64.split(',')[1]
        : request.dataBase64
      const buffer = Buffer.from(rawBase64, 'base64')

      if (request.silent && request.defaultDir && existsSync(request.defaultDir)) {
        const target = resolveNonCollidingPath(request.defaultDir, request.defaultName)
        await writeFile(target, buffer)
        return { ok: true, filePath: target }
      }

      const win = getMainWindow()
      const defaultPath = request.defaultDir
        ? path.join(request.defaultDir, request.defaultName)
        : request.defaultName

      const dialogOpts = {
        title: '保存图片',
        defaultPath,
        filters: request.filters
      }

      const picked = win
        ? await dialog.showSaveDialog(win, dialogOpts)
        : await dialog.showSaveDialog(dialogOpts)

      if (picked.canceled || !picked.filePath) {
        return { ok: false, canceled: true }
      }

      await writeFile(picked.filePath, buffer)
      return { ok: true, filePath: picked.filePath }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  })

  ipcMain.handle('app:setThemeOverlay', (_e, theme: 'dark' | 'light') => {
    const win = getMainWindow()
    if (win && !win.isDestroyed() && process.platform === 'win32') {
      win.setTitleBarOverlay({
        color: theme === 'dark' ? '#09090b' : '#f2f2f4',
        symbolColor: theme === 'dark' ? '#a1a1aa' : '#52525b',
        height: 38
      })
    }
  })

  // Global Hotkeys & Plugin Zero-Param Actions
  ipcMain.handle('hotkeys:getSnapshot', () => getHotkeysSnapshot())

  ipcMain.handle('hotkeys:saveBindings', (_e, nextBindings: HotkeyBinding[]) => {
    return saveHotkeyBindings(nextBindings)
  })

  ipcMain.handle('hotkeys:setSuspended', (_e, suspended: boolean) => {
    setHotkeysSuspended(suspended)
  })

  ipcMain.handle('hotkeys:triggerBinding', async (_e, bindingId: string) => {
    return await triggerHotkeyBinding(bindingId)
  })

  ipcMain.handle('hotkeys:runPluginAction', async (_e, request: PluginActionRunRequest) => {
    return await runPluginAction(request)
  })

  // System tools
  ipcMain.handle('system:listPorts', async () => {
    return await listListeningPorts()
  })
}
