import { useCallback, useEffect, useState } from 'react'
import {
  Camera,
  CheckCircle2,
  Eye,
  FileText,
  FolderOpen,
  Globe,
  Monitor,
  Play,
  Plus,
  RefreshCw,
  Square,
  Terminal,
  Trash2
} from 'lucide-react'
import type { ManagedBrowserSnapshot, ManagedBrowserTab } from '@shared/types'
import { cn } from '../lib/cn'
import { Button, Card, Input } from './ui'

export function BrowserPoolPanel() {
  const [snapshot, setSnapshot] = useState<ManagedBrowserSnapshot | null>(null)
  const [customPathInput, setCustomPathInput] = useState('')
  const [savingPath, setSavingPath] = useState(false)

  // Create profile form
  const [newProfileName, setNewProfileName] = useState('')
  const [newProfileDesc, setNewProfileDesc] = useState('')
  const [creating, setCreating] = useState(false)

  // Running profile busy indicator
  const [busyProfileId, setBusyProfileId] = useState<string | null>(null)
  const [expandedProfileId, setExpandedProfileId] = useState<string | null>('default')
  const [tabsByProfile, setTabsByProfile] = useState<Record<string, ManagedBrowserTab[]>>({})

  // Quick sandbox tester
  const [testProfileId, setTestProfileId] = useState('default')
  const [testUrl, setTestUrl] = useState('https://example.com')
  const [testing, setTesting] = useState(false)
  const [testTextOutput, setTestTextOutput] = useState<{
    title: string
    url: string
    text: string
  } | null>(null)
  const [testScreenshotUrl, setTestScreenshotUrl] = useState<string | null>(null)

  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  const refreshTabs = useCallback(async (profileId: string) => {
    try {
      const res = await window.toolbox.browser.listTabs(profileId)
      if (res.ok) {
        setTabsByProfile((prev) => ({ ...prev, [profileId]: res.tabs }))
      }
    } catch {
      // ignore
    }
  }, [])

  const refreshAll = useCallback(async () => {
    try {
      const snap = await window.toolbox.browser.getSnapshot()
      setSnapshot(snap)
      setCustomPathInput(snap.customExecutablePath || '')
      for (const p of snap.profiles) {
        if (p.running) {
          void refreshTabs(p.id)
        }
      }
    } catch {
      // ignore
    }
  }, [refreshTabs])

  useEffect(() => {
    void refreshAll()
    const off = window.toolbox.browser.onChange((nextSnap) => {
      setSnapshot(nextSnap)
    })
    return off
  }, [refreshAll])

  const handlePickExecutable = async () => {
    const picked = await window.toolbox.app.pickPath({
      title: '选择 Chrome / Edge 浏览器可执行文件',
      mode: 'file',
      filters: [{ name: '可执行文件', extensions: ['exe', 'app', ''] }]
    })
    if (!picked) return
    setSavingPath(true)
    setNotice(null)
    try {
      const snap = await window.toolbox.browser.updateConfig({ customExecutablePath: picked })
      setSnapshot(snap)
      setCustomPathInput(snap.customExecutablePath)
      setNotice({ kind: 'ok', text: '已保存自定义浏览器可执行路径' })
    } finally {
      setSavingPath(false)
    }
  }

  const handleSaveCustomPath = async (overridePath?: string) => {
    const nextVal = overridePath !== undefined ? overridePath : customPathInput.trim()
    setSavingPath(true)
    setNotice(null)
    try {
      const snap = await window.toolbox.browser.updateConfig({ customExecutablePath: nextVal })
      setSnapshot(snap)
      setCustomPathInput(snap.customExecutablePath)
      setNotice({
        kind: 'ok',
        text: nextVal ? '已切换浏览器可执行路径' : '已恢复自动探测本机浏览器'
      })
    } finally {
      setSavingPath(false)
    }
  }

  const handleCreateProfile = async () => {
    if (!newProfileName.trim()) {
      setNotice({ kind: 'err', text: '请输入新配置名称（如：测试账号 / 运营后台）' })
      return
    }
    setCreating(true)
    setNotice(null)
    try {
      const res = await window.toolbox.browser.createProfile({
        name: newProfileName.trim(),
        description: newProfileDesc.trim() || undefined
      })
      if (!res.ok) {
        setNotice({ kind: 'err', text: res.error || '创建配置失败' })
      } else {
        if (res.snapshot) setSnapshot(res.snapshot)
        setNewProfileName('')
        setNewProfileDesc('')
        setNotice({ kind: 'ok', text: `已创建隔离会话配置「${res.profile?.name}」` })
      }
    } finally {
      setCreating(false)
    }
  }

  const handleLaunch = async (profileId: string, headless: boolean) => {
    setBusyProfileId(profileId)
    setNotice(null)
    try {
      const res = await window.toolbox.browser.launchProfile(profileId, { headless })
      if (!res.ok) {
        setNotice({ kind: 'err', text: res.error || '启动浏览器失败' })
      } else {
        if (res.snapshot) setSnapshot(res.snapshot)
        setExpandedProfileId(profileId)
        await refreshTabs(profileId)
        setNotice({
          kind: 'ok',
          text: headless
            ? `已无头启动会话（CDP 端口 ${res.port}）`
            : `已打开有头登录窗口（CDP 端口 ${res.port}），登录后 Cookie 将自动持久保存`
        })
      }
    } finally {
      setBusyProfileId(null)
    }
  }

  const handleStop = async (profileId: string) => {
    setBusyProfileId(profileId)
    setNotice(null)
    try {
      const snap = await window.toolbox.browser.stopProfile(profileId)
      setSnapshot(snap)
      setTabsByProfile((prev) => ({ ...prev, [profileId]: [] }))
      setNotice({ kind: 'ok', text: `已停止会话 ${profileId}` })
    } finally {
      setBusyProfileId(null)
    }
  }

  const handleDeleteProfile = async (profileId: string, name: string) => {
    setBusyProfileId(profileId)
    setNotice(null)
    try {
      const res = await window.toolbox.browser.deleteProfile(profileId)
      if (!res.ok) {
        setNotice({ kind: 'err', text: res.error || '删除失败' })
      } else {
        if (res.snapshot) setSnapshot(res.snapshot)
        setNotice({ kind: 'ok', text: `已删除会话配置「${name}」及其缓存目录` })
      }
    } finally {
      setBusyProfileId(null)
    }
  }

  const handleTestReadText = async (override?: { profileId?: string; tabId?: string; url?: string }) => {
    const pid = override?.profileId || testProfileId || 'default'
    setTesting(true)
    setNotice(null)
    setTestScreenshotUrl(null)
    try {
      const res = await window.toolbox.browser.readText(pid, {
        tabId: override?.tabId,
        url: override?.tabId ? undefined : override?.url ?? testUrl.trim(),
        maxLength: 4000
      })
      if (!res.ok) {
        setNotice({ kind: 'err', text: res.error || '读取网页失败' })
      } else {
        setTestTextOutput({
          title: res.title || '(无标题)',
          url: res.url || '',
          text: res.text || '(页面无可见文本)'
        })
        await refreshTabs(pid)
        setNotice({ kind: 'ok', text: `成功读取页面正文（${(res.text || '').length} 字）` })
      }
    } finally {
      setTesting(false)
    }
  }

  const handleTestScreenshot = async (override?: { profileId?: string; tabId?: string }) => {
    const pid = override?.profileId || testProfileId || 'default'
    setTesting(true)
    setNotice(null)
    setTestTextOutput(null)
    try {
      if (!override?.tabId && testUrl.trim()) {
        const opened = await window.toolbox.browser.openPage(pid, testUrl.trim(), {
          headless: true,
          waitMs: 1500
        })
        if (!opened.ok) {
          setNotice({ kind: 'err', text: opened.error || '打开网页失败' })
          return
        }
        const shot = await window.toolbox.browser.screenshot(pid, { tabId: opened.tab?.id })
        if (!shot.ok || !shot.dataUrl) {
          setNotice({ kind: 'err', text: shot.error || '截图失败' })
        } else {
          setTestScreenshotUrl(shot.dataUrl)
          await refreshTabs(pid)
          setNotice({ kind: 'ok', text: `已截取页面：${shot.title || shot.url}` })
        }
      } else {
        const shot = await window.toolbox.browser.screenshot(pid, { tabId: override?.tabId })
        if (!shot.ok || !shot.dataUrl) {
          setNotice({ kind: 'err', text: shot.error || '截图失败' })
        } else {
          setTestScreenshotUrl(shot.dataUrl)
          setNotice({ kind: 'ok', text: `已截取标签页：${shot.title || shot.url}` })
        }
      }
    } finally {
      setTesting(false)
    }
  }

  const profiles = snapshot?.profiles ?? []

  return (
    <div className="space-y-5">
      {notice && (
        <div
          className={cn(
            'flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs',
            notice.kind === 'ok'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-500'
              : 'border-red-500/30 bg-red-500/10 text-red-400'
          )}
        >
          <span className="truncate">{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="shrink-0 text-[11px] opacity-70 hover:opacity-100 cursor-pointer"
          >
            关闭
          </button>
        </div>
      )}

      {/* Card 1: System Chromium / Edge Engine */}
      <Card className="p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-sky-500/30 bg-sky-500/10 text-sky-400">
              <Globe className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-xs font-semibold text-[var(--text-1)]">
                托管浏览器引擎（零打包复用系统 Chrome / Edge · CDP 协议）
              </h2>
              <p className="text-[11px] text-[var(--text-3)]">
                一次登录，全站插件与曼波共享持久化 Cookie 与登录态，无需每个插件重复装 Playwright / Puppeteer
              </p>
            </div>
          </div>
          <Button size="xs" variant="ghost" onClick={() => void refreshAll()}>
            <RefreshCw className="h-3 w-3" />
            刷新状态
          </Button>
        </div>

        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-2)]/60 p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs">
              {snapshot?.executablePath ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                  <span className="font-medium text-[var(--text-1)]">当前生效引擎：</span>
                  <code className="rounded bg-[var(--code-bg)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-2)] break-all">
                    {snapshot.executablePath}
                  </code>
                </>
              ) : (
                <span className="text-amber-500">
                  未自动探测到系统 Edge / Chrome，请手动指定浏览器可执行文件路径
                </span>
              )}
            </div>
          </div>

          {snapshot && snapshot.detectedExecutables.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-[var(--text-3)]">已探测本机浏览器：</span>
              {snapshot.detectedExecutables.map((exe) => {
                const active = snapshot.executablePath === exe.path
                return (
                  <button
                    key={exe.path}
                    type="button"
                    disabled={savingPath}
                    onClick={() => void handleSaveCustomPath(exe.path)}
                    className={cn(
                      'rounded-md border px-2 py-0.5 text-[11px] transition-colors cursor-pointer',
                      active
                        ? 'border-sky-500/50 bg-sky-500/15 text-sky-400'
                        : 'border-[var(--border-hairline)] bg-[var(--surface-1)] text-[var(--text-2)] hover:border-[var(--border-strong)]'
                    )}
                  >
                    {exe.label}
                  </button>
                )
              })}
              {snapshot.customExecutablePath && (
                <button
                  type="button"
                  disabled={savingPath}
                  onClick={() => void handleSaveCustomPath('')}
                  className="rounded-md border border-[var(--border-hairline)] px-2 py-0.5 text-[11px] text-[var(--text-3)] hover:text-[var(--text-1)] cursor-pointer"
                >
                  恢复默认
                </button>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Input
              value={customPathInput}
              onChange={(e) => setCustomPathInput(e.target.value)}
              placeholder="可选：手动输入或选择 chrome.exe / msedge.exe 绝对路径"
              className="flex-1 min-w-[240px] font-mono text-[11px]"
            />
            <Button size="xs" variant="ghost" onClick={() => void handlePickExecutable()}>
              <FolderOpen className="h-3.5 w-3.5" />
              浏览选择
            </Button>
            <Button size="xs" disabled={savingPath} onClick={() => void handleSaveCustomPath()}>
              保存路径
            </Button>
          </div>
        </div>
      </Card>

      {/* Card 2: Multi-Profile Session Pool */}
      <Card className="p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold text-[var(--text-1)]">
              隔离会话配置池（Profiles · {profiles.length} 组）
            </h2>
            <p className="text-[11px] text-[var(--text-3)]">
              点击「有头打开登录」在真实浏览器窗口中登录 OA / 周报 / GitLab 等内网系统一次，后续即可关闭或无头复用登录态
            </p>
          </div>
        </div>

        <div className="space-y-2.5">
          {profiles.map((prof) => {
            const busy = busyProfileId === prof.id
            const expanded = expandedProfileId === prof.id
            const tabs = tabsByProfile[prof.id] ?? []
            return (
              <div
                key={prof.id}
                className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-1)] p-3 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-[var(--text-1)]">
                        {prof.name}
                      </span>
                      <code className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-3)]">
                        {prof.id}
                      </code>
                      <span
                        className={cn(
                          'inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px]',
                          prof.running
                            ? 'bg-emerald-500/15 text-emerald-500'
                            : 'bg-[var(--surface-2)] text-[var(--text-3)]'
                        )}
                      >
                        <span
                          className={cn(
                            'h-1.5 w-1.5 rounded-full',
                            prof.running ? 'bg-emerald-500' : 'bg-[var(--text-3)]'
                          )}
                        />
                        {prof.running
                          ? `${prof.headless ? '无头运行中' : '有头窗口中'} · :${prof.port} · ${prof.tabsCount ?? 0} 页`
                          : '未启动'}
                      </span>
                    </div>
                    {prof.description && (
                      <p className="text-[11px] text-[var(--text-3)]">{prof.description}</p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <Button
                      size="xs"
                      variant="primary"
                      disabled={busy || !snapshot?.executablePath}
                      onClick={() => void handleLaunch(prof.id, false)}
                    >
                      <Monitor className="h-3 w-3" />
                      有头打开登录
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy || !snapshot?.executablePath}
                      onClick={() => void handleLaunch(prof.id, true)}
                    >
                      <Play className="h-3 w-3" />
                      无头启动
                    </Button>
                    {prof.running && (
                      <>
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => {
                            const next = expanded ? null : prof.id
                            setExpandedProfileId(next)
                            if (next) void refreshTabs(prof.id)
                          }}
                        >
                          <Eye className="h-3 w-3" />
                          标签页 ({prof.tabsCount ?? tabs.length})
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => void handleStop(prof.id)}
                        >
                          <Square className="h-3 w-3" />
                          停止
                        </Button>
                      </>
                    )}
                    {prof.id !== 'default' && (
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => void handleDeleteProfile(prof.id, prof.name)}
                        className="text-red-400 hover:text-red-300"
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    )}
                  </div>
                </div>

                {expanded && prof.running && (
                  <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] p-2.5 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[10.5px] font-medium text-[var(--text-2)]">
                        当前活动页面（点击可直接用下方沙盒读取正文或截图）
                      </span>
                      <button
                        type="button"
                        onClick={() => void refreshTabs(prof.id)}
                        className="text-[10.5px] text-sky-400 hover:underline cursor-pointer"
                      >
                        刷新标签
                      </button>
                    </div>
                    {tabs.length === 0 ? (
                      <div className="text-[11px] text-[var(--text-3)]">暂无打开的普通标签页</div>
                    ) : (
                      <div className="space-y-1">
                        {tabs.map((tab) => (
                          <div
                            key={tab.id}
                            className="flex items-center justify-between gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-1)] px-2.5 py-1.5"
                          >
                            <div className="min-w-0">
                              <div className="truncate text-[11px] font-medium text-[var(--text-1)]">
                                {tab.title}
                              </div>
                              <div className="truncate font-mono text-[10px] text-[var(--text-3)]">
                                {tab.url}
                              </div>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              <Button
                                size="xs"
                                variant="ghost"
                                disabled={testing}
                                onClick={() =>
                                  void handleTestReadText({ profileId: prof.id, tabId: tab.id })
                                }
                              >
                                <FileText className="h-3 w-3" />
                                读文本
                              </Button>
                              <Button
                                size="xs"
                                variant="ghost"
                                disabled={testing}
                                onClick={() =>
                                  void handleTestScreenshot({ profileId: prof.id, tabId: tab.id })
                                }
                              >
                                <Camera className="h-3 w-3" />
                                截图
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>

        {/* Add Profile Form */}
        <div className="rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--surface-2)]/40 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={newProfileName}
              onChange={(e) => setNewProfileName(e.target.value)}
              placeholder="新建隔离配置名（如：测试环境账号）"
              className="w-52 text-xs"
            />
            <Input
              value={newProfileDesc}
              onChange={(e) => setNewProfileDesc(e.target.value)}
              placeholder="备注说明（可选）"
              className="flex-1 min-w-[200px] text-xs"
            />
            <Button size="xs" disabled={creating} onClick={() => void handleCreateProfile()}>
              <Plus className="h-3.5 w-3.5" />
              新建配置
            </Button>
          </div>
        </div>
      </Card>

      {/* Card 3: Quick CDP Sandbox Tester */}
      <Card className="p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Terminal className="h-3.5 w-3.5 text-amber-500" />
          <h2 className="text-xs font-semibold text-[var(--text-1)]">
            快速联调沙盒（验证插件 & 曼波调用托管会话效果）
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={testProfileId}
            onChange={(e) => setTestProfileId(e.target.value)}
            className="h-8 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-1)] px-2.5 text-xs text-[var(--text-1)] outline-none"
          >
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.id})
              </option>
            ))}
          </select>
          <Input
            value={testUrl}
            onChange={(e) => setTestUrl(e.target.value)}
            placeholder="输入 https:// 网址测试读取或截图..."
            className="flex-1 min-w-[240px] font-mono text-xs"
          />
          <Button
            size="xs"
            disabled={testing || !snapshot?.executablePath}
            onClick={() => void handleTestReadText()}
          >
            <FileText className="h-3 w-3" />
            {testing ? '执行中…' : '读取正文'}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={testing || !snapshot?.executablePath}
            onClick={() => void handleTestScreenshot()}
          >
            <Camera className="h-3 w-3" />
            网页截图
          </Button>
        </div>

        {testTextOutput && (
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] p-3 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="font-semibold text-[var(--text-1)] truncate">
                {testTextOutput.title}
              </span>
              <span className="font-mono text-[10px] text-[var(--text-3)] truncate">
                {testTextOutput.url}
              </span>
            </div>
            <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-[var(--text-2)]">
              {testTextOutput.text}
            </pre>
          </div>
        )}

        {testScreenshotUrl && (
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] p-2">
            <img
              src={testScreenshotUrl}
              alt="托管浏览器截图预览"
              className="max-h-72 w-auto rounded-md border border-[var(--border-hairline)] object-contain"
            />
          </div>
        )}
      </Card>
    </div>
  )
}
