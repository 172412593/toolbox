import { app, BrowserWindow, Notification } from 'electron'
import path from 'node:path'
import type {
  BackgroundJobArtifact,
  BackgroundJobCreateInput,
  BackgroundJobRecord,
  BackgroundJobUpdatePatch,
  JobsSnapshot,
  PetBubbleAction
} from '@shared/types'
import { JobManager } from './job-store'
import { getPetSnapshot, notifyPetFromPlugin } from './pet-service'

let manager: JobManager | null = null
let getMainWindowRef: () => BrowserWindow | null = () => null
let onChangeRef: (snapshot: JobsSnapshot) => void = () => undefined

function maybeNotifyBackgroundFinish(job: BackgroundJobRecord): void {
  const win = getMainWindowRef()
  const isForeground = Boolean(
    win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused()
  )
  if (isForeground) return

  const title = job.status === 'completed' ? `任务已完成 · ${job.title}` : `任务失败 · ${job.title}`
  const body =
    job.status === 'completed'
      ? job.summary || '后台处理已完成，点击查看结果产物'
      : job.error || '请打开 ToolBox 任务中心查看详情'

  // Prefer Desktop Pet interactive announcement when Pet & job announcements are enabled
  try {
    const petCfg = getPetSnapshot().config
    if (petCfg.enabled && petCfg.notifyBackgroundJobs !== false) {
      const actions: PetBubbleAction[] = []
      const firstArtifact = job.artifacts?.[0]
      if (job.status === 'completed' && firstArtifact?.kind === 'file' && firstArtifact.value) {
        actions.push({
          id: 'open-artifact',
          label: '打开文件',
          kind: 'open-path',
          targetPath: firstArtifact.value,
          primary: true
        })
        actions.push({
          id: 'reveal-artifact',
          label: '查看目录',
          kind: 'show-in-folder',
          targetPath: firstArtifact.value
        })
      } else if (job.status === 'completed' && firstArtifact?.kind === 'url' && firstArtifact.value) {
        actions.push({
          id: 'open-url',
          label: '打开链接',
          kind: 'open-url',
          url: firstArtifact.value,
          primary: true
        })
      } else if (job.pluginId) {
        actions.push({
          id: 'open-plugin',
          label: '查看插件',
          kind: 'open-plugin',
          pluginId: job.pluginId,
          primary: true
        })
      }

      notifyPetFromPlugin({
        pluginId: job.pluginId || '__toolbox_jobs__',
        pluginName: '后台任务中心',
        title,
        text: body,
        tone: job.status === 'completed' ? 'success' : 'error',
        priority: 'high',
        durationMs: 9000,
        collapseKey: `job:${job.id}`,
        fallbackToSystemNotification: true,
        actions
      })
      return
    }
  } catch {
    // Fall back to OS notification below
  }

  try {
    if (!Notification.isSupported()) return
    const n = new Notification({ title, body })
    n.on('click', () => {
      const target = getMainWindowRef()
      if (target && !target.isDestroyed()) {
        if (target.isMinimized()) target.restore()
        target.show()
        target.focus()
      }
    })
    n.show()
  } catch {
    // Ignore OS notification errors
  }
}

export function initJobService(options: {
  getMainWindow: () => BrowserWindow | null
  onChange: (snapshot: JobsSnapshot) => void
}): void {
  getMainWindowRef = options.getMainWindow
  onChangeRef = options.onChange
  if (!manager) {
    manager = new JobManager({
      historyPath: path.join(app.getPath('userData'), 'jobs-history.json'),
      onChange: (snap) => onChangeRef(snap),
      onFinish: maybeNotifyBackgroundFinish
    })
  }
}

function getManager(): JobManager {
  if (!manager) {
    manager = new JobManager({
      historyPath: path.join(app.getPath('userData'), 'jobs-history.json'),
      onChange: (snap) => onChangeRef(snap),
      onFinish: maybeNotifyBackgroundFinish
    })
  }
  return manager
}

export function getJobsSnapshot(): JobsSnapshot {
  return getManager().getSnapshot()
}

export function createBackgroundJob(input: BackgroundJobCreateInput): BackgroundJobRecord {
  return getManager().createJob(input)
}

export function registerBackgroundJobCanceler(
  jobId: string,
  fn: () => void | Promise<void>
): void {
  getManager().registerCanceler(jobId, fn)
}

export function updateBackgroundJob(
  jobId: string,
  patch: BackgroundJobUpdatePatch
): BackgroundJobRecord | null {
  return getManager().updateJob(jobId, patch)
}

export function completeBackgroundJob(
  jobId: string,
  result?: { summary?: string; artifacts?: BackgroundJobArtifact[] }
): BackgroundJobRecord | null {
  return getManager().completeJob(jobId, result)
}

export function failBackgroundJob(jobId: string, error: string): BackgroundJobRecord | null {
  return getManager().failJob(jobId, error)
}

export function cancelBackgroundJob(jobId: string): Promise<boolean> {
  return getManager().cancelJob(jobId)
}

export function clearFinishedBackgroundJobs(): JobsSnapshot {
  return getManager().clearFinished()
}
