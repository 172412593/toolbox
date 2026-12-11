import {
  CheckCircle2,
  Copy,
  FolderOpen,
  Layers,
  Loader2,
  StopCircle,
  Trash2,
  X,
  XCircle
} from 'lucide-react'
import type { BackgroundJobRecord, JobsSnapshot } from '@shared/types'
import { cn } from '../lib/cn'
import { Button } from './ui'

interface JobsDrawerProps {
  open: boolean
  snapshot: JobsSnapshot | null
  onClose: () => void
}

function formatTime(ts?: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}

function StatusIcon({ status }: { status: BackgroundJobRecord['status'] }) {
  if (status === 'running' || status === 'queued') {
    return <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-500 shrink-0" />
  }
  if (status === 'completed') {
    return <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
  }
  if (status === 'failed') {
    return <XCircle className="h-3.5 w-3.5 text-rose-500 shrink-0" />
  }
  return <StopCircle className="h-3.5 w-3.5 text-[var(--text-3)] shrink-0" />
}

export function JobsDrawer({ open, snapshot, onClose }: JobsDrawerProps) {
  if (!open) return null
  const jobs = snapshot?.jobs || []

  return (
    <div className="fixed bottom-9 left-5 z-50 w-[390px] max-w-[calc(100vw-40px)] overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--surface-1)] shadow-[0_20px_50px_-10px_rgba(0,0,0,0.65),var(--specular-top)]">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <Layers className="h-3.5 w-3.5 text-amber-500" />
          <span className="text-xs font-semibold text-[var(--text-1)]">后台任务中心</span>
          <span className="rounded-full bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-3)]">
            {snapshot?.activeCount ?? 0} 运行中 / {jobs.length} 总计
          </span>
        </div>
        <div className="flex items-center gap-1">
          {jobs.some((j) => j.status !== 'running' && j.status !== 'queued') && (
            <Button
              size="xs"
              variant="ghost"
              title="清空已结束任务"
              onClick={() => void window.toolbox.jobs.clearFinished()}
            >
              <Trash2 className="h-3 w-3" />
            </Button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[var(--text-3)] hover:bg-[var(--surface-2)] hover:text-[var(--text-1)] cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="max-h-[340px] space-y-2 overflow-y-auto p-3">
        {jobs.length === 0 ? (
          <div className="py-8 text-center text-xs text-[var(--text-3)]">
            暂无后台任务记录 · 音视频转码、自动化流程和插件长任务都会在此实时追踪
          </div>
        ) : (
          jobs.map((job) => {
            const isActive = job.status === 'running' || job.status === 'queued'
            return (
              <div
                key={job.id}
                className="space-y-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] p-2.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <StatusIcon status={job.status} />
                    <span className="truncate font-medium text-[var(--text-1)]">{job.title}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className="font-mono text-[10px] text-[var(--text-3)]">
                      {isActive ? `${job.progress}%` : formatTime(job.endedAt || job.updatedAt)}
                    </span>
                    {isActive && job.cancelable && (
                      <Button
                        size="xs"
                        variant="ghost"
                        title="取消任务"
                        onClick={() => void window.toolbox.jobs.cancel(job.id)}
                      >
                        取消
                      </Button>
                    )}
                  </div>
                </div>

                {isActive && (
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-2)]">
                    <div
                      className="h-full rounded-full bg-amber-500 transition-all duration-200"
                      style={{ width: `${Math.max(4, Math.min(100, job.progress))}%` }}
                    />
                  </div>
                )}

                {(job.stage || job.summary || job.error) && (
                  <div
                    className={cn(
                      'line-clamp-2 text-[11px]',
                      job.error ? 'text-rose-400' : 'text-[var(--text-3)]'
                    )}
                  >
                    {job.error || job.summary || job.stage}
                  </div>
                )}

                {job.artifacts && job.artifacts.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {job.artifacts.map((art, idx) => (
                      <div key={idx} className="inline-flex items-center gap-1">
                        {art.kind === 'file' ? (
                          <Button
                            size="xs"
                            variant="secondary"
                            onClick={() => void window.toolbox.app.showInFolder(art.value)}
                          >
                            <FolderOpen className="h-3 w-3" />
                            {art.label}
                          </Button>
                        ) : (
                          <Button
                            size="xs"
                            variant="secondary"
                            onClick={() => void window.toolbox.app.copyText(art.value)}
                          >
                            <Copy className="h-3 w-3" />
                            {art.label}
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
