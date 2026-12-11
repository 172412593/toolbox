import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type {
  BackgroundJobArtifact,
  BackgroundJobCreateInput,
  BackgroundJobRecord,
  BackgroundJobUpdatePatch,
  JobsSnapshot
} from '@shared/types'

const MAX_HISTORY_JOBS = 100

type SnapshotListener = (snapshot: JobsSnapshot) => void
type CompletionListener = (job: BackgroundJobRecord) => void

export class JobManager {
  private historyPath: string | null
  private jobs: BackgroundJobRecord[] = []
  private cancelers = new Map<string, () => void | Promise<void>>()
  private onChange: SnapshotListener
  private onFinish?: CompletionListener
  private seq = 0

  constructor(options: {
    historyPath?: string | null
    onChange?: SnapshotListener
    onFinish?: CompletionListener
  } = {}) {
    this.historyPath = options.historyPath ?? null
    this.onChange = options.onChange ?? (() => undefined)
    this.onFinish = options.onFinish
    this.loadHistory()
  }

  private loadHistory(): void {
    if (!this.historyPath || !existsSync(this.historyPath)) return
    try {
      const parsed = JSON.parse(readFileSync(this.historyPath, 'utf-8')) as unknown
      if (!Array.isArray(parsed)) return
      this.jobs = parsed
        .filter((j): j is BackgroundJobRecord => Boolean(j && typeof j === 'object' && typeof (j as BackgroundJobRecord).id === 'string'))
        .map((j) =>
          // Any previously running/queued job left from a prior app session becomes canceled
          j.status === 'running' || j.status === 'queued'
            ? { ...j, status: 'canceled' as const, stage: '上次会话未完成', endedAt: j.updatedAt }
            : j
        )
        .slice(0, MAX_HISTORY_JOBS)
    } catch {
      this.jobs = []
    }
  }

  private saveHistory(): void {
    if (!this.historyPath) return
    try {
      mkdirSync(path.dirname(this.historyPath), { recursive: true })
      const tmp = `${this.historyPath}.tmp.${process.pid}.${Date.now()}`
      writeFileSync(tmp, JSON.stringify(this.jobs.slice(0, MAX_HISTORY_JOBS), null, 2), 'utf-8')
      renameSync(tmp, this.historyPath)
    } catch {
      // Ignore write failures
    }
  }

  private emit(): void {
    this.onChange(this.getSnapshot())
  }

  public getSnapshot(): JobsSnapshot {
    const activeCount = this.jobs.filter((j) => j.status === 'running' || j.status === 'queued').length
    return {
      activeCount,
      totalCount: this.jobs.length,
      jobs: this.jobs.map((j) => ({ ...j }))
    }
  }

  public createJob(input: BackgroundJobCreateInput): BackgroundJobRecord {
    const now = Date.now()
    const id = input.id?.trim() || `job_${now}_${++this.seq}`
    const job: BackgroundJobRecord = {
      id,
      title: String(input.title || '后台任务').trim().slice(0, 120),
      pluginId: input.pluginId,
      kind: input.kind || 'general',
      status: input.status || 'running',
      progress: typeof input.progress === 'number' ? Math.max(0, Math.min(100, Math.round(input.progress))) : 0,
      stage: input.stage ? String(input.stage).slice(0, 160) : undefined,
      cancelable: Boolean(input.cancelable),
      createdAt: now,
      updatedAt: now,
      startedAt: input.status === 'queued' ? undefined : now
    }
    this.jobs.unshift(job)
    if (this.jobs.length > MAX_HISTORY_JOBS) {
      this.jobs = this.jobs.slice(0, MAX_HISTORY_JOBS)
    }
    this.saveHistory()
    this.emit()
    return { ...job }
  }

  public registerCanceler(jobId: string, fn: () => void | Promise<void>): void {
    this.cancelers.set(jobId, fn)
    const job = this.jobs.find((j) => j.id === jobId)
    if (job && !job.cancelable) {
      job.cancelable = true
      this.emit()
    }
  }

  public updateJob(jobId: string, patch: BackgroundJobUpdatePatch): BackgroundJobRecord | null {
    const job = this.jobs.find((j) => j.id === jobId)
    if (!job) return null
    if (job.status === 'completed' || job.status === 'failed' || job.status === 'canceled') {
      return { ...job }
    }
    const now = Date.now()
    if (patch.status) {
      job.status = patch.status
      if (patch.status === 'running' && !job.startedAt) job.startedAt = now
    }
    if (typeof patch.progress === 'number' && Number.isFinite(patch.progress)) {
      job.progress = Math.max(0, Math.min(100, Math.round(patch.progress)))
    }
    if (patch.stage !== undefined) {
      job.stage = patch.stage ? String(patch.stage).slice(0, 160) : undefined
    }
    if (patch.summary !== undefined) {
      job.summary = patch.summary ? String(patch.summary).slice(0, 260) : undefined
    }
    if (patch.artifacts) {
      job.artifacts = patch.artifacts
    }
    job.updatedAt = now
    this.emit()
    return { ...job }
  }

  public completeJob(
    jobId: string,
    result?: { summary?: string; artifacts?: BackgroundJobArtifact[] }
  ): BackgroundJobRecord | null {
    const job = this.jobs.find((j) => j.id === jobId)
    if (!job) return null
    if (job.status === 'canceled') return { ...job }
    const now = Date.now()
    job.status = 'completed'
    job.progress = 100
    job.stage = '已完成'
    if (result?.summary) job.summary = String(result.summary).slice(0, 260)
    if (result?.artifacts) job.artifacts = result.artifacts
    job.updatedAt = now
    job.endedAt = now
    this.cancelers.delete(jobId)
    this.saveHistory()
    this.emit()
    this.onFinish?.({ ...job })
    return { ...job }
  }

  public failJob(jobId: string, error: string): BackgroundJobRecord | null {
    const job = this.jobs.find((j) => j.id === jobId)
    if (!job) return null
    if (job.status === 'canceled') return { ...job }
    const now = Date.now()
    job.status = 'failed'
    job.error = String(error || '任务执行失败').slice(0, 300)
    job.stage = '执行失败'
    job.updatedAt = now
    job.endedAt = now
    this.cancelers.delete(jobId)
    this.saveHistory()
    this.emit()
    this.onFinish?.({ ...job })
    return { ...job }
  }

  public async cancelJob(jobId: string): Promise<boolean> {
    const job = this.jobs.find((j) => j.id === jobId)
    if (!job || (job.status !== 'running' && job.status !== 'queued')) return false
    const canceler = this.cancelers.get(jobId)
    this.cancelers.delete(jobId)
    if (canceler) {
      try {
        await canceler()
      } catch {
        // Ignore cancel hook error
      }
    }
    const now = Date.now()
    job.status = 'canceled'
    job.stage = '已取消'
    job.updatedAt = now
    job.endedAt = now
    this.saveHistory()
    this.emit()
    return true
  }

  public clearFinished(): JobsSnapshot {
    this.jobs = this.jobs.filter((j) => j.status === 'running' || j.status === 'queued')
    this.saveHistory()
    this.emit()
    return this.getSnapshot()
  }
}
