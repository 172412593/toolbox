import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Box,
  Check,
  Compass,
  Download,
  ImagePlus,
  LogIn,
  LogOut,
  RefreshCw,
  Search,
  Sparkles,
  Store,
  Trash2,
  Upload,
  User,
  X
} from 'lucide-react'
import type {
  HubAuthState,
  MarketPetItem,
  PetConfig,
  PetCustomModelEntry
} from '@shared/types'
import { cn } from '../lib/cn'
import { renderGlbThumbnailDataUrl } from '../lib/glb-thumbnail'
import { Button, Input } from './ui'

interface PetMarketModalProps {
  open: boolean
  initialTab?: 'browse' | 'publish'
  initialPublishModel?: PetCustomModelEntry | null
  config: PetConfig
  customModels: PetCustomModelEntry[]
  onClose: () => void
  onNotify: (msg: string) => void
}

const PRESET_TAGS = ['二次元', '萌宠', '赛马娘', '动物', '机甲', '像素', '抽象']
const YAW_PRESETS = [-90, 0, 90, 180] as const

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getMonth() + 1}/${d.getDate()}`
}

export function PetMarketModal({
  open,
  initialTab = 'browse',
  initialPublishModel = null,
  config,
  customModels,
  onClose,
  onNotify
}: PetMarketModalProps) {
  const [tab, setTab] = useState<'browse' | 'publish'>(initialTab)
  const [auth, setAuth] = useState<HubAuthState | null>(null)
  const [pets, setPets] = useState<MarketPetItem[]>([])
  const [loading, setLoading] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  // Browse filters
  const [search, setSearch] = useState('')
  const [selectedTag, setSelectedTag] = useState<string>('all')
  const [sort, setSort] = useState<'newest' | 'popular'>('newest')
  const [onlyMine, setOnlyMine] = useState(false)
  const [busyPetId, setBusyPetId] = useState<string | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)

  // Inline Auth Form (when not logged in)
  const [showAuthBox, setShowAuthBox] = useState(false)
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login')
  const [authUser, setAuthUser] = useState('')
  const [authPass, setAuthPass] = useState('')
  const [authDisplay, setAuthDisplay] = useState('')
  const [authSubmitting, setAuthSubmitting] = useState(false)
  const [authErr, setAuthErr] = useState<string | null>(null)

  // Publish Form
  const [pubSourceType, setPubSourceType] = useState<'cached' | 'file'>('cached')
  const [pubModelId, setPubModelId] = useState<string>('')
  const [pubFilePath, setPubFilePath] = useState<string>('')
  const [pubName, setPubName] = useState('')
  const [pubDesc, setPubDesc] = useState('')
  const [pubTagsInput, setPubTagsInput] = useState('')
  const [pubYawDeg, setPubYawDeg] = useState<number>(0)
  const [pubThumbDataUrl, setPubThumbDataUrl] = useState<string | null>(null)
  const [pubThumbManual, setPubThumbManual] = useState(false)
  const [renderingThumb, setRenderingThumb] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [pubErr, setPubErr] = useState<string | null>(null)
  const coverInputRef = useRef<HTMLInputElement | null>(null)

  const localBySha = useMemo(() => {
    const map = new Map<string, PetCustomModelEntry>()
    for (const m of customModels) {
      if (m.sha256) map.set(m.sha256.toLowerCase(), m)
    }
    return map
  }, [customModels])

  const allTags = useMemo(() => {
    const counts = new Map<string, number>()
    for (const p of pets) {
      for (const t of p.tags || []) {
        counts.set(t, (counts.get(t) ?? 0) + 1)
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([t]) => t)
  }, [pets])

  const refreshAuth = useCallback(async () => {
    try {
      const a = await window.toolbox.hub.getAuth()
      setAuth(a)
    } catch {
      // ignore
    }
  }, [])

  const refreshPets = useCallback(async () => {
    setLoading(true)
    setErrorMsg(null)
    try {
      const res = await window.toolbox.hub.listMarketPets({ sort })
      if (!res.ok) {
        setErrorMsg(res.error || '加载宠物市场失败')
      } else {
        setPets(res.pets)
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [sort])

  // Sync open state & initial target model
  useEffect(() => {
    if (!open) return
    setTab(initialTab)
    setConfirmDeleteId(null)
    setPubErr(null)
    setAuthErr(null)
    void refreshAuth()
    void refreshPets()

    if (initialPublishModel) {
      setPubSourceType('cached')
      setPubModelId(initialPublishModel.id)
      setPubFilePath(initialPublishModel.filePath)
      setPubName(initialPublishModel.name)
      setPubYawDeg(
        config.activeModelId === initialPublishModel.id ? (config.customModelYawDeg ?? 0) : 0
      )
      setPubThumbManual(false)
      setPubThumbDataUrl(null)
    } else if (customModels.length > 0 && !pubModelId && !pubFilePath) {
      const active =
        customModels.find((m) => m.id === config.activeModelId) ?? customModels[0]
      setPubSourceType('cached')
      setPubModelId(active.id)
      setPubFilePath(active.filePath)
      setPubName(active.name)
      setPubYawDeg(config.activeModelId === active.id ? (config.customModelYawDeg ?? 0) : 0)
      setPubThumbManual(false)
    }
  }, [open, initialTab, initialPublishModel]) // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-render 3D cover thumbnail when publish source or yaw angle changes
  const activePubFilePath = useMemo(() => {
    if (pubSourceType === 'file') return pubFilePath
    return customModels.find((m) => m.id === pubModelId)?.filePath || ''
  }, [pubSourceType, pubFilePath, pubModelId, customModels])

  useEffect(() => {
    if (!open || tab !== 'publish' || !activePubFilePath || pubThumbManual) return
    let cancelled = false
    setRenderingThumb(true)
    const timer = setTimeout(() => {
      void renderGlbThumbnailDataUrl(activePubFilePath, pubYawDeg, 320)
        .then((dataUrl) => {
          if (!cancelled) setPubThumbDataUrl(dataUrl)
        })
        .finally(() => {
          if (!cancelled) setRenderingThumb(false)
        })
    }, 120)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [open, tab, activePubFilePath, pubYawDeg, pubThumbManual])

  // Escape to close
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const filteredPets = useMemo(() => {
    const q = search.trim().toLowerCase()
    return pets.filter((p) => {
      if (onlyMine && (!auth?.user || p.authorId !== auth.user.id)) return false
      if (selectedTag !== 'all' && !(p.tags || []).includes(selectedTag)) return false
      if (!q) return true
      return [p.name, p.description, p.authorName, p.authorUsername, ...(p.tags || [])]
        .join(' ')
        .toLowerCase()
        .includes(q)
    })
  }, [pets, search, selectedTag, onlyMine, auth])

  const handleInstallPet = async (pet: MarketPetItem) => {
    const local = localBySha.get(pet.sha256.toLowerCase())
    if (local) {
      setBusyPetId(pet.id)
      try {
        await window.toolbox.pet.selectModel(local.id)
        if (typeof pet.yawOffsetDeg === 'number') {
          await window.toolbox.pet.updateConfig({ customModelYawDeg: pet.yawOffsetDeg })
        }
        onNotify(`已切换桌面宠物：${pet.name}`)
      } finally {
        setBusyPetId(null)
      }
      return
    }

    setBusyPetId(pet.id)
    setErrorMsg(null)
    try {
      const res = await window.toolbox.hub.installMarketPet(pet.id, { activate: true })
      if (!res.ok) {
        setErrorMsg(res.error || '下载宠物失败')
      } else {
        onNotify(`已下载并切换桌面宠物：${pet.name}`)
        void refreshPets()
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyPetId(null)
    }
  }

  const handleDeletePet = async (pet: MarketPetItem) => {
    setBusyPetId(pet.id)
    setErrorMsg(null)
    try {
      const res = await window.toolbox.hub.deleteMarketPet(pet.id)
      if (!res.ok) {
        setErrorMsg(res.error || '下架宠物失败')
      } else {
        setConfirmDeleteId(null)
        setPets((prev) => prev.filter((x) => x.id !== pet.id))
        onNotify(`已从宠物市场下架「${pet.name}」`)
      }
    } finally {
      setBusyPetId(null)
    }
  }

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setAuthSubmitting(true)
    setAuthErr(null)
    try {
      const res =
        authMode === 'login'
          ? await window.toolbox.hub.login({ username: authUser.trim(), password: authPass })
          : await window.toolbox.hub.register({
              username: authUser.trim(),
              password: authPass,
              displayName: authDisplay.trim() || undefined
            })
      if (!res.ok) {
        setAuthErr(res.error || '认证失败')
      } else {
        await refreshAuth()
        setShowAuthBox(false)
        setAuthPass('')
        onNotify(`欢迎，${res.user?.displayName || authUser}`)
      }
    } finally {
      setAuthSubmitting(false)
    }
  }

  const handlePickGlbFile = async () => {
    const picked = await window.toolbox.app.pickPath({
      title: '选择要发布到市场的 3D 宠物模型 (.glb)',
      mode: 'file',
      filters: [{ name: 'glTF Binary 3D 模型', extensions: ['glb'] }]
    })
    if (!picked) return
    setPubSourceType('file')
    setPubFilePath(picked)
    setPubModelId('')
    setPubThumbManual(false)
    const base = picked.replace(/\\/g, '/').split('/').pop()?.replace(/\.glb$/i, '') || ''
    if (base) setPubName(base)
  }

  const handlePickCustomCover = (file: File | null) => {
    if (!file) return
    if (file.size > 4 * 1024 * 1024) {
      setPubErr('自定义封面图大小不能超过 4 MB')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string' && reader.result.startsWith('data:image/')) {
        setPubThumbManual(true)
        setPubThumbDataUrl(reader.result)
        setPubErr(null)
      }
    }
    reader.readAsDataURL(file)
  }

  const togglePresetTag = (tag: string) => {
    const list = pubTagsInput
      .split(/[,，、;；]/)
      .map((s) => s.trim())
      .filter(Boolean)
    const exists = list.includes(tag)
    const next = exists ? list.filter((t) => t !== tag) : [...list, tag].slice(0, 6)
    setPubTagsInput(next.join(', '))
  }

  const handlePublishSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!auth?.loggedIn) {
      setShowAuthBox(true)
      return
    }
    if (!pubName.trim()) {
      setPubErr('请填写宠物名称')
      return
    }
    if (!activePubFilePath) {
      setPubErr('请先选择一个本地 .glb 宠物模型')
      return
    }

    setPublishing(true)
    setPubErr(null)
    try {
      const tags = pubTagsInput
        .split(/[,，、;；]/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 6)
      const res = await window.toolbox.hub.publishMarketPet({
        modelId: pubSourceType === 'cached' ? pubModelId : undefined,
        filePath: pubSourceType === 'file' ? pubFilePath : undefined,
        name: pubName.trim(),
        description: pubDesc.trim(),
        tags,
        yawOffsetDeg: pubYawDeg,
        thumbnailDataUrl: pubThumbDataUrl || undefined
      })
      if (!res.ok) {
        setPubErr(res.error || '发布失败')
      } else {
        onNotify(`宠物「${res.pet?.name || pubName.trim()}」已成功发布到宠物市场！`)
        setPubDesc('')
        setPubTagsInput('')
        setTab('browse')
        await refreshPets()
      }
    } catch (err) {
      setPubErr(err instanceof Error ? err.message : String(err))
    } finally {
      setPublishing(false)
    }
  }

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="flex h-[84vh] w-full max-w-[980px] flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-1)] shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-amber-500/35 bg-amber-500/15 text-amber-400">
              <Store className="h-4.5 w-4.5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-[15px] font-semibold text-[var(--text-1)]">
                  3D 桌面宠物市场
                </h2>
                <span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-3)]">
                  共 {pets.length} 只宠物
                </span>
              </div>
              <p className="text-[11px] text-[var(--text-3)]">
                浏览并一键下载团队分享的 `.glb` 3D 桌宠，或把自己的桌宠模型发布到市场
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Tab switcher */}
            <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-2)] p-0.5">
              <button
                type="button"
                onClick={() => setTab('browse')}
                className={cn(
                  'rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer',
                  tab === 'browse'
                    ? 'bg-[var(--surface-1)] text-[var(--text-1)] shadow-xs'
                    : 'text-[var(--text-3)] hover:text-[var(--text-1)]'
                )}
              >
                浏览市场
              </button>
              <button
                type="button"
                onClick={() => setTab('publish')}
                className={cn(
                  'rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer',
                  tab === 'publish'
                    ? 'bg-amber-500/20 text-amber-400 shadow-xs'
                    : 'text-[var(--text-3)] hover:text-[var(--text-1)]'
                )}
              >
                + 发布宠物
              </button>
            </div>

            {/* Account Chip */}
            {auth?.loggedIn && auth.user ? (
              <div className="flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] px-2.5 py-1 text-[11px]">
                <User className="h-3 w-3 text-emerald-400" />
                <span className="font-medium text-[var(--text-1)]">{auth.user.displayName}</span>
                <span className="font-mono text-[10px] text-[var(--text-3)]">
                  @{auth.user.username}
                </span>
                <button
                  type="button"
                  title="退出账号"
                  onClick={async () => {
                    await window.toolbox.hub.logout()
                    await refreshAuth()
                    onNotify('已退出团队账号')
                  }}
                  className="ml-1 text-[var(--text-3)] hover:text-rose-400 cursor-pointer"
                >
                  <LogOut className="h-3 w-3" />
                </button>
              </div>
            ) : (
              <Button size="xs" variant="secondary" onClick={() => setShowAuthBox((v) => !v)}>
                <LogIn className="h-3 w-3" />
                登录账号
              </Button>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="关闭宠物市场"
              className="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border-hairline)] text-[var(--text-3)] hover:bg-[var(--surface-2)] hover:text-[var(--text-1)] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Inline Hub Auth Drawer */}
        {showAuthBox && !auth?.loggedIn && (
          <form
            onSubmit={handleAuthSubmit}
            className="flex flex-wrap items-center gap-2 border-b border-amber-500/25 bg-amber-500/5 px-5 py-3"
          >
            <span className="text-xs font-medium text-[var(--text-1)]">
              {authMode === 'login' ? '登录团队账号' : '注册团队账号'}：
            </span>
            <Input
              value={authUser}
              onChange={(e) => setAuthUser(e.target.value)}
              placeholder="用户名"
              className="w-36 text-xs"
              required
            />
            <Input
              type="password"
              value={authPass}
              onChange={(e) => setAuthPass(e.target.value)}
              placeholder="密码（至少 6 位）"
              className="w-36 text-xs"
              required
            />
            {authMode === 'register' && (
              <Input
                value={authDisplay}
                onChange={(e) => setAuthDisplay(e.target.value)}
                placeholder="昵称（可选）"
                className="w-32 text-xs"
              />
            )}
            <Button size="xs" variant="primary" type="submit" disabled={authSubmitting}>
              {authSubmitting ? '处理中…' : authMode === 'login' ? '登录' : '注册并登录'}
            </Button>
            <button
              type="button"
              onClick={() => {
                setAuthMode((m) => (m === 'login' ? 'register' : 'login'))
                setAuthErr(null)
              }}
              className="text-[11px] text-amber-400 hover:underline cursor-pointer"
            >
              {authMode === 'login' ? '没有账号？去注册' : '已有账号？去登录'}
            </button>
            {authErr && <span className="text-[11px] text-rose-400">{authErr}</span>}
          </form>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {tab === 'browse' ? (
            <div className="space-y-4">
              {/* Filter Bar */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-3)]" />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="搜索宠物名、简介、标签或作者..."
                    className="pl-8 text-xs"
                  />
                </div>

                <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-2)] p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setSort('newest')}
                    className={cn(
                      'rounded-md px-2.5 py-1 transition-colors cursor-pointer',
                      sort === 'newest'
                        ? 'bg-[var(--surface-1)] font-medium text-[var(--text-1)]'
                        : 'text-[var(--text-3)]'
                    )}
                  >
                    最新发布
                  </button>
                  <button
                    type="button"
                    onClick={() => setSort('popular')}
                    className={cn(
                      'rounded-md px-2.5 py-1 transition-colors cursor-pointer',
                      sort === 'popular'
                        ? 'bg-[var(--surface-1)] font-medium text-[var(--text-1)]'
                        : 'text-[var(--text-3)]'
                    )}
                  >
                    下载最多
                  </button>
                </div>

                {auth?.loggedIn && (
                  <button
                    type="button"
                    onClick={() => setOnlyMine((v) => !v)}
                    className={cn(
                      'rounded-lg border px-2.5 py-1.5 text-[11px] transition-colors cursor-pointer',
                      onlyMine
                        ? 'border-amber-500/50 bg-amber-500/15 text-amber-400'
                        : 'border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-2)]'
                    )}
                  >
                    只看我发布的
                  </button>
                )}

                <Button size="xs" variant="ghost" disabled={loading} onClick={() => void refreshPets()}>
                  <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
                  刷新
                </Button>
              </div>

              {/* Tag Filter Pills */}
              {allTags.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSelectedTag('all')}
                    className={cn(
                      'rounded-full border px-2.5 py-0.5 text-[11px] transition-colors cursor-pointer',
                      selectedTag === 'all'
                        ? 'border-amber-500/50 bg-amber-500/15 text-amber-400'
                        : 'border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-3)] hover:text-[var(--text-1)]'
                    )}
                  >
                    全部
                  </button>
                  {allTags.map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setSelectedTag(t === selectedTag ? 'all' : t)}
                      className={cn(
                        'rounded-full border px-2.5 py-0.5 text-[11px] transition-colors cursor-pointer',
                        selectedTag === t
                          ? 'border-amber-500/50 bg-amber-500/15 text-amber-400'
                          : 'border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-3)] hover:text-[var(--text-1)]'
                      )}
                    >
                      #{t}
                    </button>
                  ))}
                </div>
              )}

              {errorMsg && (
                <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-400">
                  {errorMsg}
                </div>
              )}

              {/* Grid */}
              {loading && pets.length === 0 ? (
                <div className="py-16 text-center text-xs text-[var(--text-3)]">
                  正在加载 3D 宠物市场...
                </div>
              ) : filteredPets.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--code-bg)] py-14 text-center">
                  <Sparkles className="h-8 w-8 text-amber-500/60" />
                  <div className="mt-2.5 text-sm font-medium text-[var(--text-1)]">
                    {pets.length === 0 ? '宠物市场还是空的，快来发布第一只 3D 宠物吧！' : '没有匹配的宠物'}
                  </div>
                  <p className="mt-1 text-xs text-[var(--text-3)]">
                    支持任何 `.glb` 3D 模型，发布时自动生成 3D 封面预览图，全团队可一键下载使用
                  </p>
                  <Button
                    size="xs"
                    variant="primary"
                    className="mt-4"
                    onClick={() => setTab('publish')}
                  >
                    <Upload className="h-3 w-3" />
                    发布我的宠物
                  </Button>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
                  {filteredPets.map((pet) => {
                    const localMatch = localBySha.get(pet.sha256.toLowerCase())
                    const isActive = Boolean(localMatch && config.activeModelId === localMatch.id)
                    const isMine = Boolean(auth?.user && auth.user.id === pet.authorId)
                    const isBusy = busyPetId === pet.id

                    return (
                      <div
                        key={pet.id}
                        className={cn(
                          'flex flex-col overflow-hidden rounded-xl border bg-[var(--code-bg)] transition-all',
                          isActive
                            ? 'border-amber-500/55 ring-1 ring-amber-500/20'
                            : 'border-[var(--border-hairline)] hover:border-[var(--border-strong)]'
                        )}
                      >
                        {/* 3D Cover Thumbnail Stage */}
                        <div className="relative flex h-44 items-center justify-center overflow-hidden bg-[radial-gradient(circle_at_50%_40%,rgba(245,158,11,0.14),transparent_72%),var(--surface-2)]">
                          {pet.thumbnailUrl ? (
                            <img
                              src={pet.thumbnailUrl}
                              alt={pet.name}
                              className="h-full w-full object-contain p-2 transition-transform duration-300 hover:scale-105"
                            />
                          ) : (
                            <div className="flex flex-col items-center gap-1.5 text-[var(--text-3)]">
                              <Box className="h-10 w-10 opacity-45" />
                              <span className="font-mono text-[10px]">GLB 3D PET</span>
                            </div>
                          )}

                          <div className="absolute left-2.5 top-2.5 flex items-center gap-1">
                            <span className="rounded-md bg-black/55 px-1.5 py-0.5 font-mono text-[10px] text-zinc-200 backdrop-blur-xs">
                              {formatFileSize(pet.sizeBytes)}
                            </span>
                            {isActive && (
                              <span className="inline-flex items-center gap-0.5 rounded-md bg-amber-500/90 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-950">
                                <Check className="h-2.5 w-2.5" />
                                使用中
                              </span>
                            )}
                          </div>

                          <span className="absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded-md bg-black/55 px-1.5 py-0.5 font-mono text-[10px] text-zinc-200 backdrop-blur-xs">
                            <Download className="h-2.5 w-2.5" />
                            {pet.downloads}
                          </span>
                        </div>

                        {/* Info */}
                        <div className="flex flex-1 flex-col p-3.5">
                          <div className="flex items-start justify-between gap-2">
                            <h3 className="truncate text-[13px] font-semibold text-[var(--text-1)]" title={pet.name}>
                              {pet.name}
                            </h3>
                            <span className="shrink-0 font-mono text-[10px] text-[var(--text-3)]">
                              {formatDate(pet.updatedAt)}
                            </span>
                          </div>

                          <div className="mt-0.5 text-[11px] text-[var(--text-3)]">
                            by <span className="text-[var(--text-2)]">{pet.authorName}</span>{' '}
                            <span className="font-mono text-[10px]">@{pet.authorUsername}</span>
                          </div>

                          <p className="mt-2 line-clamp-2 min-h-[32px] text-[11.5px] leading-relaxed text-[var(--text-2)]">
                            {pet.description || '分享的 3D 桌面宠物模型'}
                          </p>

                          {pet.tags.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-1">
                              {pet.tags.slice(0, 4).map((t) => (
                                <span
                                  key={t}
                                  className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 text-[10px] text-[var(--text-3)]"
                                >
                                  #{t}
                                </span>
                              ))}
                            </div>
                          )}

                          {/* Action Footer */}
                          <div className="mt-3.5 flex items-center gap-1.5 border-t border-[var(--border-hairline)] pt-3">
                            <Button
                              size="xs"
                              variant={isActive ? 'secondary' : localMatch ? 'secondary' : 'primary'}
                              disabled={isBusy || isActive}
                              className="flex-1 justify-center"
                              onClick={() => void handleInstallPet(pet)}
                            >
                              {isBusy ? (
                                '处理中…'
                              ) : isActive ? (
                                <>
                                  <Check className="h-3 w-3" />
                                  当前使用中
                                </>
                              ) : localMatch ? (
                                '已下载 · 立即切换'
                              ) : (
                                <>
                                  <Download className="h-3 w-3" />
                                  下载并使用
                                </>
                              )}
                            </Button>

                            {isMine &&
                              (confirmDeleteId === pet.id ? (
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  disabled={isBusy}
                                  className="text-rose-400 hover:bg-rose-500/15"
                                  onClick={() => void handleDeletePet(pet)}
                                >
                                  确认下架
                                </Button>
                              ) : (
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  disabled={isBusy}
                                  title="从宠物市场下架"
                                  onClick={() => setConfirmDeleteId(pet.id)}
                                  className="text-[var(--text-3)] hover:text-rose-400"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              ))}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          ) : (
            /* Publish View */
            <form onSubmit={handlePublishSubmit} className="grid grid-cols-1 gap-5 md:grid-cols-12">
              {/* Left: 3D Cover Preview & Orientation */}
              <div className="space-y-3 md:col-span-5">
                <div className="relative flex aspect-square w-full items-center justify-center overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[radial-gradient(circle_at_50%_42%,rgba(245,158,11,0.16),transparent_70%),var(--code-bg)]">
                  {pubThumbDataUrl ? (
                    <img
                      src={pubThumbDataUrl}
                      alt="3D 封面预览"
                      className="h-full w-full object-contain p-3"
                    />
                  ) : (
                    <div className="flex flex-col items-center gap-2 text-center text-[var(--text-3)] px-6">
                      <Box className="h-10 w-10 opacity-45" />
                      <span className="text-xs">
                        {renderingThumb
                          ? '正在渲染 3D 预览封面…'
                          : activePubFilePath
                            ? '暂未生成封面（可直接发布或上传封面图）'
                            : '请先在右侧选择一个 .glb 宠物模型'}
                      </span>
                    </div>
                  )}
                  {renderingThumb && (
                    <span className="absolute bottom-2.5 right-2.5 rounded-full bg-black/65 px-2.5 py-0.5 font-mono text-[10px] text-amber-300">
                      3D 渲染中…
                    </span>
                  )}
                </div>

                {/* Orientation presets */}
                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--code-bg)] p-3 space-y-2">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="inline-flex items-center gap-1 font-medium text-[var(--text-2)]">
                      <Compass className="h-3.5 w-3.5 text-sky-400" />
                      默认正面朝向（{pubYawDeg}°）
                    </span>
                    <div className="flex items-center gap-1">
                      {YAW_PRESETS.map((deg) => (
                        <button
                          key={deg}
                          type="button"
                          onClick={() => {
                            setPubThumbManual(false)
                            setPubYawDeg(deg)
                          }}
                          className={cn(
                            'rounded px-1.5 py-0.5 font-mono text-[10px] cursor-pointer',
                            pubYawDeg === deg
                              ? 'bg-amber-500/20 text-amber-400'
                              : 'bg-[var(--surface-2)] text-[var(--text-3)] hover:text-[var(--text-1)]'
                          )}
                        >
                          {deg}°
                        </button>
                      ))}
                    </div>
                  </div>
                  <p className="text-[10.5px] text-[var(--text-3)]">
                    其他同事下载这只宠物时会自动应用这里调好的正面角度
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    ref={coverInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      handlePickCustomCover(e.target.files?.[0] ?? null)
                      e.target.value = ''
                    }}
                  />
                  <Button
                    size="xs"
                    variant="secondary"
                    type="button"
                    className="flex-1 justify-center"
                    onClick={() => coverInputRef.current?.click()}
                  >
                    <ImagePlus className="h-3.5 w-3.5" />
                    上传自定义封面
                  </Button>
                  {pubThumbManual && activePubFilePath && (
                    <Button
                      size="xs"
                      variant="ghost"
                      type="button"
                      onClick={() => setPubThumbManual(false)}
                    >
                      恢复 3D 截图
                    </Button>
                  )}
                </div>
              </div>

              {/* Right: Model Picker & Metadata Form */}
              <div className="space-y-4 md:col-span-7">
                {!auth?.loggedIn && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-400">
                    <span>发布宠物到团队市场需要先登录 Hub 账号</span>
                    <Button
                      size="xs"
                      variant="primary"
                      type="button"
                      onClick={() => setShowAuthBox(true)}
                    >
                      立即登录
                    </Button>
                  </div>
                )}

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-medium text-[var(--text-1)]">
                      1. 选择要发布的 `.glb` 宠物模型
                    </label>
                    <Button size="xs" variant="secondary" type="button" onClick={() => void handlePickGlbFile()}>
                      <Upload className="h-3 w-3" />
                      从电脑选择 .glb 文件
                    </Button>
                  </div>

                  {customModels.length > 0 && (
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 max-h-36 overflow-y-auto pr-1">
                      {customModels.map((m) => {
                        const selected = pubSourceType === 'cached' && pubModelId === m.id
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => {
                              setPubSourceType('cached')
                              setPubModelId(m.id)
                              setPubFilePath(m.filePath)
                              setPubName(m.name)
                              setPubThumbManual(false)
                            }}
                            className={cn(
                              'flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors cursor-pointer',
                              selected
                                ? 'border-amber-500/60 bg-amber-500/12 text-[var(--text-1)]'
                                : 'border-[var(--border-hairline)] bg-[var(--code-bg)] text-[var(--text-2)] hover:border-[var(--border-strong)]'
                            )}
                          >
                            <span className="truncate font-medium">{m.name}</span>
                            <span className="shrink-0 font-mono text-[10px] text-[var(--text-3)]">
                              {formatFileSize(m.sizeBytes)}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  )}

                  {pubSourceType === 'file' && pubFilePath && (
                    <div className="rounded-lg border border-sky-500/35 bg-sky-500/10 px-3 py-1.5 font-mono text-[11px] text-sky-400 break-all">
                      已选本地文件：{pubFilePath}
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--text-1)]">
                    2. 宠物名称 *
                  </label>
                  <Input
                    value={pubName}
                    onChange={(e) => setPubName(e.target.value)}
                    placeholder="如：赛马娘·东海帝王 / 赛博橘猫"
                    maxLength={48}
                    required
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--text-1)]">
                    3. 简介说明
                  </label>
                  <textarea
                    rows={3}
                    value={pubDesc}
                    onChange={(e) => setPubDesc(e.target.value)}
                    maxLength={300}
                    placeholder="介绍一下这只宠物的风格、来源或自带动作（可选）"
                    className="w-full resize-none rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] px-3 py-2 text-xs text-[var(--text-1)] outline-none transition-colors focus:border-[var(--border-strong)]"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--text-1)]">
                    4. 标签（逗号分隔，最多 6 个）
                  </label>
                  <Input
                    value={pubTagsInput}
                    onChange={(e) => setPubTagsInput(e.target.value)}
                    placeholder="如：二次元, 萌宠, 自带动画"
                  />
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {PRESET_TAGS.map((t) => {
                      const active = pubTagsInput
                        .split(/[,，、;；]/)
                        .map((s) => s.trim())
                        .includes(t)
                      return (
                        <button
                          key={t}
                          type="button"
                          onClick={() => togglePresetTag(t)}
                          className={cn(
                            'rounded-full border px-2 py-0.5 text-[10.5px] transition-colors cursor-pointer',
                            active
                              ? 'border-amber-500/50 bg-amber-500/15 text-amber-400'
                              : 'border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-3)] hover:text-[var(--text-1)]'
                          )}
                        >
                          + {t}
                        </button>
                      )
                    })}
                  </div>
                </div>

                {pubErr && (
                  <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">
                    {pubErr}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-2">
                  <Button size="xs" variant="ghost" type="button" onClick={() => setTab('browse')}>
                    返回市场列表
                  </Button>
                  <Button size="xs" variant="primary" type="submit" disabled={publishing || !activePubFilePath}>
                    <Upload className="h-3.5 w-3.5" />
                    {publishing ? '正在上传发布…' : '立即发布到宠物市场'}
                  </Button>
                </div>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  )
}
