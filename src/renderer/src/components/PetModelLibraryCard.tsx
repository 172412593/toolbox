import { useState } from 'react'
import { Box, Check, Compass, RotateCcw, Share2, Sparkles, Store, Trash2, Upload } from 'lucide-react'
import type { PetConfig, PetCustomModelEntry, PetModelImportResult } from '@shared/types'
import { cn } from '../lib/cn'
import { Button, Card } from './ui'

interface PetModelLibraryCardProps {
  config: PetConfig
  customModels: PetCustomModelEntry[]
  onPatchConfig: (patch: Partial<PetConfig>, toastMsg?: string) => Promise<void>
  onNotify: (msg: string) => void
  onOpenMarket: () => void
  onPublishModel: (entry: PetCustomModelEntry) => void
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatShortDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mi = String(d.getMinutes()).padStart(2, '0')
  return `${mm}-${dd} ${hh}:${mi}`
}

const YAW_PRESETS = [-90, 0, 90, 180] as const

export function PetModelLibraryCard({
  config,
  customModels,
  onPatchConfig,
  onNotify,
  onOpenMarket,
  onPublishModel
}: PetModelLibraryCardProps) {
  const [importing, setImporting] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const handleImportResult = (res: PetModelImportResult) => {
    if (res.canceled) return
    if (!res.ok) {
      setErrorMsg(res.error || '导入 .glb 模型失败')
      return
    }
    setErrorMsg(null)
    const name = res.entry?.name || '自定义模型'
    onNotify(
      res.deduplicated
        ? `模型「${name}」已在缓存列表中，已直接切换`
        : `已上传并切换桌宠形象：${name}`
    )
  }

  const handlePickGlb = async () => {
    setImporting(true)
    setErrorMsg(null)
    try {
      const res = await window.toolbox.pet.pickAndImportGlb()
      handleImportResult(res)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setImporting(false)
    }
  }

  const handleDropFiles = async (files: FileList | null) => {
    setDragOver(false)
    if (!files || files.length === 0) return

    const glbFile = Array.from(files).find((f) => f.name.toLowerCase().endsWith('.glb'))
    if (!glbFile) {
      setErrorMsg('请拖入扩展名为 .glb 的二进制 glTF 2.0 模型文件')
      return
    }

    setImporting(true)
    setErrorMsg(null)
    try {
      const localPath = window.toolbox.app.getFilePath(glbFile)
      const res = localPath
        ? await window.toolbox.pet.importGlbFromPath(localPath, glbFile.name)
        : await window.toolbox.pet.importGlbFromBytes(
            new Uint8Array(await glbFile.arrayBuffer()),
            glbFile.name
          )
      handleImportResult(res)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setImporting(false)
    }
  }

  const handleSelectModel = async (modelId: string | null, label: string) => {
    if (config.activeModelId === modelId || busyId) return
    setBusyId(modelId ?? '__builtin__')
    setErrorMsg(null)
    try {
      await window.toolbox.pet.selectModel(modelId)
      onNotify(`已切换桌宠形象：${label}`)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  const handleDeleteModel = async (entry: PetCustomModelEntry) => {
    if (busyId) return
    setBusyId(entry.id)
    setErrorMsg(null)
    try {
      const wasActive = config.activeModelId === entry.id
      await window.toolbox.pet.deleteModel(entry.id)
      onNotify(
        wasActive
          ? `已删除「${entry.name}」并自动切回默认曼波`
          : `已从缓存列表删除「${entry.name}」`
      )
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  const isBuiltinActive = !config.activeModelId

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault()
        if (!dragOver) setDragOver(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragOver(false)
        }
      }}
      onDrop={(e) => {
        e.preventDefault()
        void handleDropFiles(e.dataTransfer?.files ?? null)
      }}
    >
      <Card
        className={cn(
          'p-4 space-y-4 transition-colors',
          dragOver && 'border-amber-500/70 bg-amber-500/5'
        )}
      >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Box className="h-4 w-4 text-amber-500" />
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-[13px] font-semibold text-[var(--text-1)]">
                桌宠形象与 GLB 模型库
              </h3>
              <span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-3)]">
                已缓存 {customModels.length} 个 GLB
              </span>
            </div>
            <p className="text-[11px] text-[var(--text-3)]">
              上传或拖入 `.glb` 模型后自动缓存到列表，点击任意卡片即可实时切换（支持自带动画、自动缩放与静态呼吸兜底）
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="xs" variant="secondary" onClick={onOpenMarket}>
            <Store className="h-3 w-3 text-amber-400" />
            宠物市场
          </Button>
          <Button
            size="xs"
            variant="primary"
            disabled={importing}
            onClick={() => void handlePickGlb()}
          >
            <Upload className="h-3 w-3" />
            {importing ? '导入中...' : '上传 .glb 模型'}
          </Button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">
          {errorMsg}
        </div>
      )}

      {dragOver && (
        <div className="flex items-center justify-center rounded-xl border border-dashed border-amber-500/70 bg-amber-500/10 py-5 text-xs font-medium text-amber-400">
          松开鼠标即可导入该 `.glb` 模型并切换桌宠形象
        </div>
      )}

      {/* Cached Model Grid: Built-in Manbo + Uploaded GLB models */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {/* Built-in Default Manbo */}
        <div
          role="button"
          tabIndex={0}
          onClick={() => void handleSelectModel(null, '曼波 (内置)')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              void handleSelectModel(null, '曼波 (内置)')
            }
          }}
          className={cn(
            'group relative flex items-start gap-2.5 rounded-xl border p-3 text-left transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60',
            isBuiltinActive
              ? 'border-amber-500/60 bg-amber-500/10 shadow-xs'
              : 'border-[var(--border-hairline)] bg-[var(--code-bg)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-2)]/70'
          )}
        >
          <div
            className={cn(
              'mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border',
              isBuiltinActive
                ? 'border-amber-500/45 bg-amber-500/20 text-amber-400'
                : 'border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-3)]'
            )}
          >
            <Sparkles className="h-4 w-4" />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-xs font-semibold text-[var(--text-1)]">
                曼波 (Manbo)
              </span>
              <span className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--text-3)]">
                内置
              </span>
              {isBuiltinActive && (
                <span className="ml-auto inline-flex items-center gap-0.5 rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-400">
                  <Check className="h-2.5 w-2.5" />
                  使用中
                </span>
              )}
            </div>
            <div className="mt-1 text-[10.5px] text-[var(--text-3)]">
              官方默认 · 13 套原画表情 &amp; MMD 舞蹈
            </div>
          </div>
        </div>

        {/* Uploaded Cached GLB Models */}
        {customModels.map((entry) => {
          const isActive = config.activeModelId === entry.id
          const isBusy = busyId === entry.id
          return (
            <div
              key={entry.id}
              role="button"
              tabIndex={0}
              onClick={() => void handleSelectModel(entry.id, entry.name)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  void handleSelectModel(entry.id, entry.name)
                }
              }}
              className={cn(
                'group relative flex items-start gap-2.5 rounded-xl border p-3 text-left transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60',
                isActive
                  ? 'border-amber-500/60 bg-amber-500/10 shadow-xs'
                  : 'border-[var(--border-hairline)] bg-[var(--code-bg)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-2)]/70',
                isBusy && 'opacity-60 pointer-events-none'
              )}
            >
              <div
                className={cn(
                  'mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border',
                  isActive
                    ? 'border-amber-500/45 bg-amber-500/20 text-amber-400'
                    : 'border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-3)]'
                )}
              >
                <Box className="h-4 w-4" />
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 pr-12">
                  <span
                    className="truncate text-xs font-semibold text-[var(--text-1)]"
                    title={entry.name}
                  >
                    {entry.name}
                  </span>
                  <span className="shrink-0 rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-sky-400">
                    GLB
                  </span>
                </div>
                <div className="mt-1 flex items-center gap-2 font-mono text-[10px] text-[var(--text-3)]">
                  <span>{formatFileSize(entry.sizeBytes)}</span>
                  {entry.addedAt && <span>· {formatShortDate(entry.addedAt)}</span>}
                  {isActive && (
                    <span className="ml-auto inline-flex items-center gap-0.5 font-sans text-[10px] font-medium text-amber-400">
                      <Check className="h-2.5 w-2.5" />
                      使用中
                    </span>
                  )}
                </div>
              </div>

              <div className="absolute right-2 top-2 flex items-center gap-0.5">
                <button
                  type="button"
                  title={`发布「${entry.name}」到宠物市场`}
                  aria-label={`发布 ${entry.name}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    onPublishModel(entry)
                  }}
                  className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-3)] opacity-60 transition-colors hover:bg-amber-500/15 hover:text-amber-400 hover:opacity-100 cursor-pointer"
                >
                  <Share2 className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  title={`删除缓存模型「${entry.name}」`}
                  aria-label={`删除 ${entry.name}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    void handleDeleteModel(entry)
                  }}
                  className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-3)] opacity-60 transition-colors hover:bg-rose-500/15 hover:text-rose-400 hover:opacity-100 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )
        })}
      </div>

      {/* Orientation adjustment bar when a custom GLB is active */}
      {!isBuiltinActive && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--code-bg)] px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <Compass className="h-3.5 w-3.5 text-sky-400" />
            <div>
              <div className="text-xs font-medium text-[var(--text-1)]">
                自定义模型水平朝向（{config.customModelYawDeg ?? 0}°）
              </div>
              <div className="text-[10.5px] text-[var(--text-3)]">
                若导入的 `.glb` 侧身或背对屏幕，可一键旋转修正正面朝向
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="range"
              min={-180}
              max={180}
              step={5}
              value={config.customModelYawDeg ?? 0}
              onChange={(e) =>
                void onPatchConfig({ customModelYawDeg: Number.parseInt(e.target.value, 10) || 0 })
              }
              className="w-28 accent-amber-500 cursor-pointer"
            />
            <div className="flex items-center gap-1">
              {YAW_PRESETS.map((deg) => (
                <button
                  key={deg}
                  type="button"
                  onClick={() => void onPatchConfig({ customModelYawDeg: deg })}
                  className={cn(
                    'rounded px-1.5 py-0.5 font-mono text-[10.5px] transition-colors cursor-pointer',
                    (config.customModelYawDeg ?? 0) === deg
                      ? 'bg-amber-500/20 text-amber-400'
                      : 'bg-[var(--surface-2)] text-[var(--text-3)] hover:text-[var(--text-1)]'
                  )}
                >
                  {deg > 0 ? `+${deg}°` : `${deg}°`}
                </button>
              ))}
              <button
                type="button"
                title="重置朝向为 0°"
                onClick={() => void onPatchConfig({ customModelYawDeg: 0 })}
                className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-3)] hover:bg-[var(--surface-2)] hover:text-[var(--text-1)] cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            </div>
          </div>
        </div>
      )}
      </Card>
    </div>
  )
}
