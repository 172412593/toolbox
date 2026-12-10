import { dialog, ipcMain } from 'electron'
import { existsSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import path from 'node:path'
import type {
  AudioExtractRequest,
  FfmpegFrameRequest,
  TranscodeRecordingRequest,
  VideoToGifRequest
} from '@shared/types'
import {
  cancelMediaJob,
  checkFfmpeg,
  extractAudio,
  extractFilmstripFfmpeg,
  extractFrameFfmpeg,
  listDesktopSources,
  probeVideo,
  resolveAudioExtractExt,
  setPendingCaptureSource,
  transcodeRecordingToPath,
  videoToGif
} from '../services/media-service'
import { resolveNonCollidingPath, type IpcContext } from './shared'

export function registerMediaIpc(ctx: IpcContext): void {
  const { getMainWindow, emitMediaProgress } = ctx

  ipcMain.handle('media:checkFfmpeg', async () => {
    return await checkFfmpeg()
  })

  ipcMain.handle('media:probeVideo', async (_e, filePath: string) => {
    return await probeVideo(filePath)
  })

  ipcMain.handle('media:extractFrame', async (_e, request: FfmpegFrameRequest) => {
    return await extractFrameFfmpeg(request)
  })

  ipcMain.handle('media:extractFilmstrip', async (_e, filePath: string, count?: number) => {
    return await extractFilmstripFfmpeg(filePath, count)
  })

  ipcMain.handle('media:listDesktopSources', async () => {
    return await listDesktopSources()
  })

  ipcMain.handle(
    'media:selectCaptureSource',
    (_e, opts: { sourceId: string; includeSystemAudio: boolean }) => {
      setPendingCaptureSource(opts)
    }
  )

  ipcMain.handle('media:videoToGif', async (_e, request: VideoToGifRequest) => {
    return await videoToGif(request, emitMediaProgress)
  })

  ipcMain.handle(
    'media:saveFileCopy',
    async (
      _e,
      opts: {
        sourcePath: string
        defaultName: string
        defaultDir?: string
        silent?: boolean
        filters?: { name: string; extensions: string[] }[]
      }
    ) => {
      try {
        if (!existsSync(opts.sourcePath)) {
          return { ok: false, error: '源文件不存在' }
        }
        if (opts.silent && opts.defaultDir && existsSync(opts.defaultDir)) {
          const target = resolveNonCollidingPath(opts.defaultDir, opts.defaultName)
          await copyFile(opts.sourcePath, target)
          return { ok: true, filePath: target }
        }
        const win = getMainWindow()
        const defaultPath = opts.defaultDir
          ? path.join(opts.defaultDir, opts.defaultName)
          : opts.defaultName
        const dialogOpts = {
          title: '保存文件',
          defaultPath,
          filters: opts.filters
        }
        const picked = win
          ? await dialog.showSaveDialog(win, dialogOpts)
          : await dialog.showSaveDialog(dialogOpts)
        if (picked.canceled || !picked.filePath) {
          return { ok: false, canceled: true }
        }
        await copyFile(opts.sourcePath, picked.filePath)
        return { ok: true, filePath: picked.filePath }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  ipcMain.handle('media:extractAudio', async (_e, request: AudioExtractRequest) => {
    try {
      const ext = await resolveAudioExtractExt(
        request.filePath,
        request.format,
        request.trackIndex ?? 0
      )
      const parsed = path.parse(request.filePath)
      const defaultName = `${parsed.name}_audio.${ext}`
      const defaultDir = request.outputDir || parsed.dir

      let targetPath: string
      if (request.silent && defaultDir && existsSync(defaultDir)) {
        targetPath = resolveNonCollidingPath(defaultDir, defaultName)
      } else {
        const win = getMainWindow()
        const dialogOpts = {
          title: '保存提取的音频',
          defaultPath: path.join(defaultDir, defaultName),
          filters: [{ name: `${ext.toUpperCase()} 音频`, extensions: [ext] }]
        }
        const picked = win
          ? await dialog.showSaveDialog(win, dialogOpts)
          : await dialog.showSaveDialog(dialogOpts)
        if (picked.canceled || !picked.filePath) {
          return { ok: false, canceled: true }
        }
        targetPath = picked.filePath
      }

      return await extractAudio(request, targetPath, emitMediaProgress)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('media:transcodeRecording', async (_e, request: TranscodeRecordingRequest) => {
    try {
      const ext = request.outputFormat
      const win = getMainWindow()
      const dialogOpts = {
        title: '保存录制文件',
        defaultPath: request.defaultName.endsWith(`.${ext}`)
          ? request.defaultName
          : `${request.defaultName}.${ext}`,
        filters: [{ name: `${ext.toUpperCase()} 文件`, extensions: [ext] }]
      }
      const picked = win
        ? await dialog.showSaveDialog(win, dialogOpts)
        : await dialog.showSaveDialog(dialogOpts)
      if (picked.canceled || !picked.filePath) {
        return { ok: false, canceled: true }
      }
      return await transcodeRecordingToPath(request, picked.filePath, emitMediaProgress)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('media:cancelJob', (_e, runId: string) => {
    return cancelMediaJob(runId)
  })
}
