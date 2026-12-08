import { useEffect, useState } from 'react'
import { Check, LogOut, Store, User, X } from 'lucide-react'
import type { HubAuthState } from '@shared/types'
import { Button, Input, SegmentedControl, Textarea } from './ui'

interface AuthModalProps {
  open: boolean
  auth: HubAuthState
  onClose: () => void
  onAuthChanged: () => Promise<void>
  onOpenMyPlugins: () => void
}

export function AuthModal({
  open,
  auth,
  onClose,
  onAuthChanged,
  onOpenMyPlugins
}: AuthModalProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [displayName, setDisplayName] = useState('')

  // Profile edit state
  const [editName, setEditName] = useState('')
  const [editBio, setEditBio] = useState('')

  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [savedOk, setSavedOk] = useState(false)

  useEffect(() => {
    if (!open) return
    setError(null)
    setSavedOk(false)
    if (auth.user) {
      setEditName(auth.user.displayName)
      setEditBio(auth.user.bio || '')
    } else {
      setPassword('')
    }
  }, [open, auth.user])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  const handleSubmitAuth = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setSubmitting(true)
    try {
      const res =
        mode === 'register'
          ? await window.toolbox.hub.register({
              username,
              password,
              displayName: displayName || undefined
            })
          : await window.toolbox.hub.login({ username, password })

      if (res.ok) {
        await onAuthChanged()
        setUsername('')
        setPassword('')
        setDisplayName('')
        onClose()
      } else {
        setError(res.error || '操作失败')
      }
    } finally {
      setSubmitting(false)
    }
  }

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setSavedOk(false)
    setSubmitting(true)
    try {
      const res = await window.toolbox.hub.updateProfile({
        displayName: editName,
        bio: editBio
      })
      if (res.ok) {
        await onAuthChanged()
        setSavedOk(true)
      } else {
        setError(res.error || '保存资料失败')
      }
    } finally {
      setSubmitting(false)
    }
  }

  const handleLogout = async () => {
    await window.toolbox.hub.logout()
    await onAuthChanged()
    onClose()
  }

  const initials = (auth.user?.displayName || auth.user?.username || 'U')
    .slice(0, 2)
    .toUpperCase()

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[3px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="w-full max-w-[420px] overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-1)] shadow-[0_24px_64px_-12px_rgba(0,0,0,0.7),var(--specular-top)]">
        {/* Header */}
        <div className="flex h-12 items-center justify-between border-b border-[var(--border-hairline)] px-5">
          <div className="flex items-center gap-2">
            <User className="h-4 w-4 text-[var(--text-2)]" />
            <span className="text-[13.5px] font-semibold">
              {auth.loggedIn ? '账户中心' : '登录 / 注册 ToolBox 账号'}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-3)] hover:bg-[var(--surface-2)] hover:text-[var(--text-1)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5">
          {auth.loggedIn && auth.user ? (
            <form onSubmit={handleSaveProfile} className="space-y-4">
              <div className="flex items-center gap-3.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--code-bg)] p-3.5">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] font-mono text-sm font-bold text-[var(--text-1)]">
                  {initials}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold text-[var(--text-1)]">
                    {auth.user.displayName}
                  </div>
                  <div className="font-mono text-xs text-[var(--text-3)]">
                    @{auth.user.username}
                  </div>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  onClick={() => {
                    onClose()
                    onOpenMyPlugins()
                  }}
                >
                  <Store className="h-3 w-3" />
                  我的插件
                </Button>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[var(--text-2)]">显示昵称</label>
                <Input
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  placeholder="显示在插件广场的作者名称"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[var(--text-2)]">个人简介</label>
                <Textarea
                  rows={3}
                  value={editBio}
                  onChange={(e) => setEditBio(e.target.value)}
                  placeholder="介绍一下自己或你常开发的工具方向..."
                />
              </div>

              {error && (
                <div className="rounded-lg border border-red-500/25 bg-red-500/[0.06] px-3 py-2 text-xs text-red-500 dark:text-red-400">
                  {error}
                </div>
              )}

              {savedOk && (
                <div className="flex items-center gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] px-3 py-2 text-xs text-emerald-600 dark:text-emerald-400">
                  <Check className="h-3.5 w-3.5" />
                  资料已更新
                </div>
              )}

              <div className="flex items-center justify-between border-t border-[var(--border-hairline)] pt-3.5">
                <Button type="button" size="sm" variant="danger" onClick={handleLogout}>
                  <LogOut className="h-3.5 w-3.5" />
                  退出登录
                </Button>
                <Button type="submit" size="sm" variant="primary" disabled={submitting}>
                  {submitting ? '保存中...' : '保存资料'}
                </Button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleSubmitAuth} className="space-y-4">
              <SegmentedControl<'login' | 'register'>
                className="w-full justify-between"
                value={mode}
                onChange={(next) => {
                  setMode(next)
                  setError(null)
                }}
                options={[
                  { value: 'login', label: '账号登录' },
                  { value: 'register', label: '注册新账号' }
                ]}
              />

              <div className="space-y-3">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--text-2)]">用户名</label>
                  <Input
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="3~24 位字母、数字或下划线"
                    autoFocus
                    required
                  />
                </div>

                {mode === 'register' && (
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-[var(--text-2)]">
                      显示昵称（可选）
                    </label>
                    <Input
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="用于插件广场展示的作者名"
                    />
                  </div>
                )}

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--text-2)]">密码</label>
                  <Input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="至少 6 位密码"
                    required
                  />
                </div>
              </div>

              {error && (
                <div className="rounded-lg border border-red-500/25 bg-red-500/[0.06] px-3 py-2 text-xs text-red-500 dark:text-red-400">
                  {error}
                </div>
              )}

              <Button type="submit" variant="primary" className="w-full" disabled={submitting}>
                {submitting
                  ? mode === 'login'
                    ? '登录中...'
                    : '注册中...'
                  : mode === 'login'
                    ? '立即登录'
                    : '注册并登录'}
              </Button>
            </form>
          )}
        </div>

        {/* Footer Server Indicator */}
        <div className="border-t border-[var(--border-hairline)] bg-[var(--code-bg)] px-5 py-2.5 font-mono text-[10.5px] text-[var(--text-3)]">
          中心服务：{auth.serverUrl}
        </div>
      </div>
    </div>
  )
}
