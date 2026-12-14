import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Globe,
  Keyboard,
  Layers,
  Moon,
  Play,
  Plus,
  RefreshCw,
  Settings,
  Sliders,
  Sparkles,
  Sun,
  Trash2,
  Zap
} from 'lucide-react'
import type {
  AiConfigSnapshot,
  HotkeyBinding,
  HotkeyScope,
  HotkeysSnapshot,
  HotkeyTargetKind,
  McpServerSnapshot,
  PetSnapshot,
  PluginActionManifest,
  SystemHotkeyActionId,
  UpdateStatusSnapshot
} from '@shared/types'
import { cn } from '../lib/cn'
import {
  formatAcceleratorParts,
  keyboardEventToAccelerator,
  SYSTEM_ACTION_META
} from '../lib/hotkeys'
import { getPluginIcon } from '../lib/icons'
import type { RegisteredPlugin } from '../lib/plugin-registry'
import { AiSettingsPanel } from './AiSettingsPanel'
import { AutomationPanel } from './AutomationPanel'
import { BrowserPoolPanel } from './BrowserPoolPanel'
import { McpSettingsPanel } from './McpSettingsPanel'
import { PetSettingsPanel } from './PetSettingsPanel'
import { StorageBackupPanel } from './StorageBackupPanel'
import {
  Button,
  Card,
  DropdownSelect,
  Input,
  Kbd,
  SegmentedControl,
  ToggleSwitch
} from './ui'

export type SettingsTab =
  | 'pet'
  | 'hotkeys'
  | 'ai'
  | 'mcp'
  | 'automation'
  | 'browser'
  | 'storage'
  | 'general'

interface SettingsViewProps {
  plugins: RegisteredPlugin[]
  hotkeysSnapshot: HotkeysSnapshot
  aiConfig: AiConfigSnapshot | null
  mcpSnapshot: McpServerSnapshot | null
  petSnapshot: PetSnapshot | null
  initialTab?: SettingsTab
  theme: 'dark' | 'light'
  updateStatus: UpdateStatusSnapshot | null
  onSaveHotkeys: (bindings: HotkeyBinding[]) => Promise<void>
  onTriggerHotkeyBinding: (bindingId: string) => Promise<void>
  onRunPluginAction: (pluginId: string, action: PluginActionManifest) => Promise<void>
  onChangeTheme: (next: 'dark' | 'light') => void
  onUpdateServerConfig: (patch: { serverUrl?: string; autoDownload?: boolean }) => Promise<void>
  onCheckUpdate: () => void
  onOpenPlugin: (pluginId: string) => void
  onOpenStudio: () => void
}

function HotkeyRecorderInput({
  value,
  placeholder = '点击后按下组合键...',
  onChange,
  compact = false
}: {
  value: string
  placeholder?: string
  onChange: (nextAccel: string) => void
  compact?: boolean
}) {
  const [recording, setRecording] = useState(false)
  const [hint, setHint] = useState<string | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)

  const stopRecording = useCallback(() => {
    setRecording(false)
    setHint(null)
    void window.toolbox.hotkeys.setSuspended(false)
  }, [])

  useEffect(() => {
    if (!recording) return

    void window.toolbox.hotkeys.setSuspended(true)

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()

      if (e.code === 'Escape') {
        stopRecording()
        return
      }
      if (e.code === 'Backspace' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
        onChange('')
        stopRecording()
        return
      }

      const accel = keyboardEventToAccelerator(e)
      if (!accel) {
        setHint('请按 修饰键 + 按键（如 Alt+Shift+O）或 F1~F12')
        return
      }
      onChange(accel)
      stopRecording()
    }

    const onMouseDown = (e: MouseEvent) => {
      if (btnRef.current && !btnRef.current.contains(e.target as Node)) {
        stopRecording()
      }
    }

    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('mousedown', onMouseDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('mousedown', onMouseDown, true)
      void window.toolbox.hotkeys.setSuspended(false)
    }
  }, [recording, onChange, stopRecording])

  const parts = formatAcceleratorParts(value)

  return (
    <div className="relative">
      <button
        ref={btnRef}
        type="button"
        onClick={() => setRecording((prev) => !prev)}
        title={recording ? '请按下快捷键，Esc 取消，Backspace 清空' : '点击重新录制快捷键'}
        className={cn(
          'flex items-center justify-center gap-1 rounded-lg border font-mono transition-all cursor-pointer select-none',
          compact ? 'h-7.5 min-w-[146px] px-2.5 text-[11px]' : 'h-8.5 min-w-[190px] px-3 text-xs',
          recording
            ? 'border-amber-500/80 bg-amber-500/10 text-amber-500 ring-2 ring-amber-500/20'
            : 'border-[var(--border-hairline)] bg-[var(--code-bg)] text-[var(--text-1)] hover:border-[var(--border-strong)]'
        )}
      >
        {recording ? (
          <span className="animate-pulse text-[11px]">请按下组合键… (Esc 取消)</span>
        ) : parts.length > 0 ? (
          <span className="flex items-center gap-1">
            {parts.map((p, idx) => (
              <span key={`${p}-${idx}`} className="flex items-center gap-1">
                <Kbd>{p}</Kbd>
                {idx < parts.length - 1 && (
                  <span className="text-[10px] text-[var(--text-3)]">+</span>
                )}
              </span>
            ))}
          </span>
        ) : (
          <span className="text-[var(--text-3)]">{placeholder}</span>
        )}
      </button>
      {recording && hint && (
        <div className="absolute left-0 top-full z-30 mt-1 whitespace-nowrap rounded-md border border-[var(--border-strong)] bg-[var(--surface-1)] px-2 py-1 text-[10.5px] text-amber-500 shadow-lg">
          {hint}
        </div>
      )}
    </div>
  )
}

export function SettingsView({
  plugins,
  hotkeysSnapshot,
  aiConfig,
  mcpSnapshot,
  petSnapshot,
  initialTab,
  theme,
  updateStatus,
  onSaveHotkeys,
  onTriggerHotkeyBinding,
  onRunPluginAction,
  onChangeTheme,
  onUpdateServerConfig,
  onCheckUpdate,
  onOpenPlugin,
  onOpenStudio
}: SettingsViewProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab ?? 'hotkeys')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (initialTab) setActiveTab(initialTab)
  }, [initialTab])

  // Add Binding Builder State
  const [builderKind, setBuilderKind] = useState<HotkeyTargetKind>('plugin-action')
  const [builderSystemAction, setBuilderSystemAction] =
    useState<SystemHotkeyActionId>('toggle-window')
  const [builderPluginId, setBuilderPluginId] = useState<string>('')
  const [builderActionId, setBuilderActionId] = useState<string>('')
  const [builderScope, setBuilderScope] = useState<HotkeyScope>('global')
  const [builderAccel, setBuilderAccel] = useState<string>('')
  const [builderError, setBuilderError] = useState<string | null>(null)

  // General Update Config State
  const [serverUrlInput, setServerUrlInput] = useState(updateStatus?.serverUrl || '')
  const [savingUpdateCfg, setSavingUpdateCfg] = useState(false)

  useEffect(() => {
    if (updateStatus?.serverUrl) {
      setServerUrlInput(updateStatus.serverUrl)
    }
  }, [updateStatus?.serverUrl])

  const pluginById = useMemo(() => {
    const map = new Map<string, RegisteredPlugin>()
    for (const p of plugins) map.set(p.manifest.id, p)
    return map
  }, [plugins])

  const pluginsWithActions = useMemo(
    () => plugins.filter((p) => (p.manifest.actions?.length ?? 0) > 0),
    [plugins]
  )

  // Keep builder plugin & action selection synced with available plugins
  useEffect(() => {
    if (builderKind === 'plugin-action') {
      const targetList = pluginsWithActions
      if (targetList.length === 0) {
        setBuilderPluginId('')
        setBuilderActionId('')
        return
      }
      const chosenPlugin =
        targetList.find((p) => p.manifest.id === builderPluginId) ?? targetList[0]
      if (chosenPlugin.manifest.id !== builderPluginId) {
        setBuilderPluginId(chosenPlugin.manifest.id)
      }
      const acts = chosenPlugin.manifest.actions ?? []
      if (!acts.some((a) => a.id === builderActionId)) {
        setBuilderActionId(acts[0]?.id ?? '')
      }
    } else if (builderKind === 'open-plugin') {
      if (plugins.length > 0 && !pluginById.has(builderPluginId)) {
        setBuilderPluginId(plugins[0].manifest.id)
      }
    }
  }, [builderKind, builderPluginId, builderActionId, plugins, pluginsWithActions, pluginById])

  const selectedBuilderPlugin = pluginById.get(builderPluginId)
  const selectedBuilderAction = selectedBuilderPlugin?.manifest.actions?.find(
    (a) => a.id === builderActionId
  )

  const commitBindings = async (next: HotkeyBinding[]) => {
    setSaving(true)
    try {
      await onSaveHotkeys(next)
    } finally {
      setSaving(false)
    }
  }

  const handleAddBinding = async () => {
    setBuilderError(null)
    if (!builderAccel.trim()) {
      setBuilderError('请先点击热键框录制一个快捷键')
      return
    }

    const dup = hotkeysSnapshot.bindings.find(
      (b) =>
        b.enabled &&
        b.scope === builderScope &&
        b.accelerator.toLowerCase() === builderAccel.trim().toLowerCase()
    )
    if (dup) {
      setBuilderError(`快捷键 ${builderAccel} 已被「${resolveBindingTitle(dup)}」占用`)
      return
    }

    let nextItem: HotkeyBinding
    if (builderKind === 'system') {
      nextItem = {
        id: `hk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        accelerator: builderAccel.trim(),
        scope: builderScope,
        enabled: true,
        targetKind: 'system',
        systemAction: builderSystemAction,
        label: SYSTEM_ACTION_META[builderSystemAction].name
      }
    } else if (builderKind === 'open-plugin') {
      if (!selectedBuilderPlugin) {
        setBuilderError('请选择要绑定的插件')
        return
      }
      nextItem = {
        id: `hk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        accelerator: builderAccel.trim(),
        scope: builderScope,
        enabled: true,
        targetKind: 'open-plugin',
        pluginId: selectedBuilderPlugin.manifest.id,
        label: `打开 ${selectedBuilderPlugin.manifest.name}`
      }
    } else {
      if (!selectedBuilderPlugin || !selectedBuilderAction) {
        setBuilderError('请选择插件及其无参功能动作')
        return
      }
      nextItem = {
        id: `hk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        accelerator: builderAccel.trim(),
        scope: builderScope,
        enabled: true,
        targetKind: 'plugin-action',
        pluginId: selectedBuilderPlugin.manifest.id,
        actionId: selectedBuilderAction.id,
        actionMode: selectedBuilderAction.mode,
        actionDefaultInput: selectedBuilderAction.defaultInput,
        actionCopyResultField: selectedBuilderAction.copyResultField,
        actionFocusWindow: selectedBuilderAction.focusWindow,
        label: `${selectedBuilderPlugin.manifest.name} · ${selectedBuilderAction.name}`
      }
    }

    await commitBindings([...hotkeysSnapshot.bindings, nextItem])
    setBuilderAccel('')
  }

  const handleUpdateBinding = async (id: string, patch: Partial<HotkeyBinding>) => {
    const next = hotkeysSnapshot.bindings.map((b) => (b.id === id ? { ...b, ...patch } : b))
    await commitBindings(next)
  }

  const handleDeleteBinding = async (id: string) => {
    await commitBindings(hotkeysSnapshot.bindings.filter((b) => b.id !== id))
  }

  // Build smart quick presets based on actually installed plugins
  const quickPresets = useMemo(() => {
    const list: {
      key: string
      title: string
      desc: string
      defaultAccel: string
      binding: Omit<HotkeyBinding, 'id'>
    }[] = [
      {
        key: 'sys:toggle',
        title: '唤起 / 最小化 ToolBox',
        desc: '全局随时呼出工具箱',
        defaultAccel: 'Alt+Shift+Space',
        binding: {
          accelerator: 'Alt+Shift+Space',
          scope: 'global',
          enabled: true,
          targetKind: 'system',
          systemAction: 'toggle-window',
          label: SYSTEM_ACTION_META['toggle-window'].name
        }
      }
    ]

    const ocrPlugin = pluginById.get('ext-image-ocr')
    const ocrSilent = ocrPlugin?.manifest.actions?.find((a) => a.id === 'ocr-clipboard-silent')
    if (ocrPlugin && ocrSilent) {
      list.push({
        key: 'ocr:silent',
        title: '静默 OCR 剪贴板截图',
        desc: '后台识字并自动复制结果',
        defaultAccel: 'Alt+Shift+O',
        binding: {
          accelerator: 'Alt+Shift+O',
          scope: 'global',
          enabled: true,
          targetKind: 'plugin-action',
          pluginId: ocrPlugin.manifest.id,
          actionId: ocrSilent.id,
          actionMode: ocrSilent.mode,
          actionDefaultInput: ocrSilent.defaultInput,
          actionCopyResultField: ocrSilent.copyResultField,
          actionFocusWindow: ocrSilent.focusWindow,
          label: `${ocrPlugin.manifest.name} · ${ocrSilent.name}`
        }
      })
    }

    const screenPlugin = pluginById.get('screen-recorder')
    const screenToggle = screenPlugin?.manifest.actions?.find((a) => a.id === 'toggle-recording')
    if (screenPlugin && screenToggle) {
      list.push({
        key: 'screen:toggle',
        title: '开始 / 停止录屏',
        desc: '全局一键开关屏幕录制',
        defaultAccel: 'Alt+Shift+R',
        binding: {
          accelerator: 'Alt+Shift+R',
          scope: 'global',
          enabled: true,
          targetKind: 'plugin-action',
          pluginId: screenPlugin.manifest.id,
          actionId: screenToggle.id,
          actionMode: screenToggle.mode,
          actionFocusWindow: screenToggle.focusWindow,
          label: `${screenPlugin.manifest.name} · ${screenToggle.name}`
        }
      })
    }

    const weeklyPlugin = pluginById.get('ext-weekly-report-analyzer')
    const weeklyScan = weeklyPlugin?.manifest.actions?.find((a) => a.id === 'scan-this-week')
    if (weeklyPlugin && weeklyScan) {
      list.push({
        key: 'weekly:scan',
        title: '一键采集本周工作记录',
        desc: '打开周报分析并自动扫描本周对话',
        defaultAccel: 'Alt+Shift+W',
        binding: {
          accelerator: 'Alt+Shift+W',
          scope: 'global',
          enabled: true,
          targetKind: 'plugin-action',
          pluginId: weeklyPlugin.manifest.id,
          actionId: weeklyScan.id,
          actionMode: weeklyScan.mode,
          actionFocusWindow: weeklyScan.focusWindow,
          label: `${weeklyPlugin.manifest.name} · ${weeklyScan.name}`
        }
      })
    }

    return list
  }, [pluginById])

  const resolveBindingTitle = (b: HotkeyBinding): string => {
    if (b.targetKind === 'system' && b.systemAction) {
      return SYSTEM_ACTION_META[b.systemAction]?.name ?? b.systemAction
    }
    if (b.targetKind === 'open-plugin' && b.pluginId) {
      const p = pluginById.get(b.pluginId)
      return p ? `打开「${p.manifest.name}」` : b.label || `打开 ${b.pluginId}`
    }
    if (b.targetKind === 'plugin-action' && b.pluginId && b.actionId) {
      const p = pluginById.get(b.pluginId)
      const act = p?.manifest.actions?.find((a) => a.id === b.actionId)
      if (p && act) return `${p.manifest.name} · ${act.name}`
      return b.label || `${b.pluginId} · ${b.actionId}`
    }
    return b.label || '未命名绑定'
  }

  const resolveBindingSubtitle = (b: HotkeyBinding): string => {
    if (b.targetKind === 'system' && b.systemAction) {
      return SYSTEM_ACTION_META[b.systemAction]?.description ?? ''
    }
    if (b.targetKind === 'open-plugin' && b.pluginId) {
      const p = pluginById.get(b.pluginId)
      return p ? p.manifest.description : `插件 ID: ${b.pluginId}（可能已卸载）`
    }
    if (b.targetKind === 'plugin-action' && b.pluginId && b.actionId) {
      const p = pluginById.get(b.pluginId)
      const act = p?.manifest.actions?.find((a) => a.id === b.actionId)
      if (act?.description) return act.description
      return act?.mode === 'background' || b.actionMode === 'background'
        ? '后台静默调用（无需打开插件界面）'
        : '打开插件界面并自动触发该无参功能'
    }
    return ''
  }

  const totalDeclaredActions = useMemo(
    () => plugins.reduce((acc, p) => acc + (p.manifest.actions?.length ?? 0), 0),
    [plugins]
  )

  return (
    <div className="mx-auto max-w-[1040px] space-y-6 pb-8">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-1)] shadow-[var(--specular-top)]">
            <Settings className="h-4.5 w-4.5" strokeWidth={1.75} />
          </div>
          <div>
            <h1 className="text-[17px] font-semibold tracking-[-0.02em] text-[var(--text-1)]">
              应用设置、桌面宠物、AI 与 MCP
            </h1>
            <p className="mt-0.5 text-xs text-[var(--text-3)]">
              统一管理 3D 桌面宠物、多组 AI 模型 API、系统全局热键、插件 MCP 能力以及外观更新
            </p>
          </div>
        </div>

        <SegmentedControl<SettingsTab>
          value={activeTab}
          onChange={setActiveTab}
          options={[
            {
              value: 'pet',
              label: '桌面宠物',
              count: petSnapshot?.config.enabled ? 1 : 0
            },
            {
              value: 'hotkeys',
              label: '热键与动作',
              count: hotkeysSnapshot.bindings.length
            },
            {
              value: 'ai',
              label: 'AI 配置',
              count: aiConfig?.profiles.filter((p) => p.enabled).length ?? 0
            },
            {
              value: 'mcp',
              label: 'MCP 服务',
              count: mcpSnapshot?.enabledToolsCount ?? 0
            },
            {
              value: 'automation',
              label: '自动化'
            },
            {
              value: 'browser',
              label: '托管浏览器'
            },
            {
              value: 'storage',
              label: '存储与备份'
            },
            {
              value: 'general',
              label: '通用与外观'
            }
          ]}
        />
      </div>

      {/* Prominent Always-Visible Desktop Pet Quick Switch Strip (when browsing other settings tabs) */}
      {activeTab !== 'pet' && petSnapshot && (
        <Card className="flex flex-wrap items-center justify-between gap-3 border-amber-500/25 bg-[var(--surface-1)] px-4 py-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={cn(
                'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border',
                petSnapshot.config.enabled
                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-500'
                  : 'border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-3)]'
              )}
            >
              <Sparkles className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-[var(--text-1)]">
                  3D 桌面宠物 · 曼波 (Three.js)
                </span>
                <span
                  className={cn(
                    'rounded-full px-1.5 py-0.5 font-mono text-[9.5px]',
                    petSnapshot.config.enabled
                      ? 'bg-emerald-500/15 text-emerald-500'
                      : 'bg-[var(--surface-2)] text-[var(--text-3)]'
                  )}
                >
                  {petSnapshot.config.enabled ? '已开启' : '未开启'}
                </span>
              </div>
              <p className="truncate text-[11px] text-[var(--text-3)]">
                支持像素级透明穿透、原神卡通着色、4 套 MMD 舞蹈与全局 AI 聊天
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <Button size="xs" variant="ghost" onClick={() => setActiveTab('pet')}>
              详细配置
            </Button>
            <ToggleSwitch
              checked={petSnapshot.config.enabled}
              onChange={(checked) => {
                void window.toolbox.pet.updateConfig({ enabled: checked })
              }}
            />
          </div>
        </Card>
      )}

      {activeTab === 'pet' && (
        <PetSettingsPanel
          snapshot={petSnapshot}
          aiConfig={aiConfig}
          mcpSnapshot={mcpSnapshot}
          onOpenAiSettings={() => setActiveTab('ai')}
          onOpenMcpSettings={() => setActiveTab('mcp')}
        />
      )}

      {activeTab === 'ai' && (
        <AiSettingsPanel snapshot={aiConfig} onOpenStudio={onOpenStudio} />
      )}

      {activeTab === 'mcp' && (
        <McpSettingsPanel
          snapshot={mcpSnapshot}
          onOpenPlugin={onOpenPlugin}
          onOpenStudio={onOpenStudio}
        />
      )}

      {activeTab === 'automation' && <AutomationPanel />}

      {activeTab === 'browser' && <BrowserPoolPanel />}

      {activeTab === 'storage' && <StorageBackupPanel />}

      {activeTab === 'hotkeys' && (
        <div className="space-y-5">
          {/* Quick Presets Bar */}
          <Card className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Zap className="h-3.5 w-3.5 text-amber-500" />
                <span className="text-xs font-semibold text-[var(--text-1)]">
                  推荐热键预设（一键添加）
                </span>
              </div>
              <span className="font-mono text-[10.5px] text-[var(--text-3)]">
                已支持 {pluginsWithActions.length} 个插件共 {totalDeclaredActions} 项无参外部动作
              </span>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {quickPresets.map((preset) => {
                const alreadyAdded = hotkeysSnapshot.bindings.some(
                  (b) =>
                    b.targetKind === preset.binding.targetKind &&
                    b.systemAction === preset.binding.systemAction &&
                    b.pluginId === preset.binding.pluginId &&
                    b.actionId === preset.binding.actionId
                )
                return (
                  <button
                    key={preset.key}
                    type="button"
                    disabled={alreadyAdded || saving}
                    onClick={() => {
                      void commitBindings([
                        ...hotkeysSnapshot.bindings,
                        {
                          ...preset.binding,
                          id: `hk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
                        }
                      ])
                    }}
                    className={cn(
                      'flex flex-col items-start justify-between gap-2 rounded-lg border p-3 text-left transition-all',
                      alreadyAdded
                        ? 'border-[var(--border-hairline)] bg-[var(--code-bg)]/50 opacity-55 cursor-not-allowed'
                        : 'border-[var(--border-hairline)] bg-[var(--code-bg)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-2)] cursor-pointer'
                    )}
                  >
                    <div className="w-full">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="truncate text-xs font-medium text-[var(--text-1)]">
                          {preset.title}
                        </span>
                        <span className="shrink-0 font-mono text-[10px] text-[var(--text-3)]">
                          {alreadyAdded ? '已添加' : '+ 添加'}
                        </span>
                      </div>
                      <p className="mt-0.5 line-clamp-1 text-[11px] text-[var(--text-3)]">
                        {preset.desc}
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      {formatAcceleratorParts(preset.defaultAccel).map((part, i) => (
                        <Kbd key={`${preset.key}-${i}`}>{part}</Kbd>
                      ))}
                    </div>
                  </button>
                )
              })}
            </div>
          </Card>

          {/* Add New Binding Builder */}
          <Card className="p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Plus className="h-3.5 w-3.5 text-[var(--text-2)]" />
                <h2 className="text-[13px] font-semibold text-[var(--text-1)]">新建热键绑定</h2>
              </div>
              <SegmentedControl<HotkeyTargetKind>
                value={builderKind}
                onChange={(k) => {
                  setBuilderKind(k)
                  setBuilderError(null)
                }}
                options={[
                  { value: 'plugin-action', label: '插件无参功能', count: totalDeclaredActions },
                  { value: 'open-plugin', label: '打开任意插件', count: plugins.length },
                  { value: 'system', label: '系统动作' }
                ]}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
              {/* Target Selector */}
              {builderKind === 'system' && (
                <div className="space-y-1.5 md:col-span-5">
                  <label className="block text-[11px] font-medium text-[var(--text-2)]">
                    选择系统动作
                  </label>
                  <DropdownSelect<SystemHotkeyActionId>
                    className="w-full"
                    value={builderSystemAction}
                    onChange={setBuilderSystemAction}
                    options={(
                      Object.entries(SYSTEM_ACTION_META) as [
                        SystemHotkeyActionId,
                        { name: string; description: string }
                      ][]
                    ).map(([id, meta]) => ({
                      value: id,
                      label: meta.name
                    }))}
                  />
                </div>
              )}

              {builderKind === 'open-plugin' && (
                <div className="space-y-1.5 md:col-span-5">
                  <label className="block text-[11px] font-medium text-[var(--text-2)]">
                    选择要一键打开的插件
                  </label>
                  <DropdownSelect
                    className="w-full"
                    value={builderPluginId}
                    onChange={setBuilderPluginId}
                    options={plugins.map((p) => ({
                      value: p.manifest.id,
                      label: p.manifest.name,
                      hint: p.manifest.source === 'external' ? 'EXT' : '内置'
                    }))}
                  />
                </div>
              )}

              {builderKind === 'plugin-action' && (
                <>
                  <div className="space-y-1.5 md:col-span-3">
                    <label className="block text-[11px] font-medium text-[var(--text-2)]">
                      支持无参调用的插件
                    </label>
                    <DropdownSelect
                      className="w-full"
                      value={builderPluginId}
                      onChange={setBuilderPluginId}
                      placeholder="暂无声明动作的插件"
                      options={pluginsWithActions.map((p) => ({
                        value: p.manifest.id,
                        label: p.manifest.name,
                        hint: `${p.manifest.actions?.length ?? 0} 项`
                      }))}
                    />
                  </div>

                  <div className="space-y-1.5 md:col-span-3">
                    <label className="block text-[11px] font-medium text-[var(--text-2)]">
                      触发的无参功能
                    </label>
                    <DropdownSelect
                      className="w-full"
                      value={builderActionId}
                      onChange={setBuilderActionId}
                      placeholder="请选择功能动作"
                      options={(selectedBuilderPlugin?.manifest.actions ?? []).map((a) => ({
                        value: a.id,
                        label: a.name,
                        hint: a.mode === 'background' ? '后台静默' : '界面触发'
                      }))}
                    />
                  </div>
                </>
              )}

              {/* Scope */}
              <div
                className={cn(
                  'space-y-1.5',
                  builderKind === 'plugin-action' ? 'md:col-span-2' : 'md:col-span-2'
                )}
              >
                <label className="block text-[11px] font-medium text-[var(--text-2)]">
                  生效范围
                </label>
                <DropdownSelect<HotkeyScope>
                  className="w-full"
                  value={builderScope}
                  onChange={setBuilderScope}
                  options={[
                    { value: 'global', label: '系统全局', hint: '后台可用' },
                    { value: 'app', label: '仅软件内', hint: '聚焦时' }
                  ]}
                />
              </div>

              {/* Recorder */}
              <div
                className={cn(
                  'space-y-1.5',
                  builderKind === 'plugin-action' ? 'md:col-span-3' : 'md:col-span-3'
                )}
              >
                <label className="block text-[11px] font-medium text-[var(--text-2)]">
                  录制快捷键
                </label>
                <HotkeyRecorderInput value={builderAccel} onChange={setBuilderAccel} />
              </div>

              {/* Add Button */}
              <div
                className={cn(
                  'flex items-end',
                  builderKind === 'plugin-action' ? 'md:col-span-1' : 'md:col-span-2'
                )}
              >
                <Button
                  variant="primary"
                  size="sm"
                  className="h-8.5 w-full"
                  disabled={saving}
                  onClick={() => void handleAddBinding()}
                >
                  <Plus className="h-3.5 w-3.5" />
                  绑定
                </Button>
              </div>
            </div>

            {builderKind === 'plugin-action' && selectedBuilderAction && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] px-3 py-2 text-[11.5px] text-[var(--text-2)]">
                <div className="flex items-center gap-2">
                  <span
                    className={cn(
                      'rounded px-1.5 py-0.5 font-mono text-[10px] font-medium',
                      selectedBuilderAction.mode === 'background'
                        ? 'bg-emerald-500/15 text-emerald-500'
                        : 'bg-sky-500/15 text-sky-400'
                    )}
                  >
                    {selectedBuilderAction.mode === 'background' ? '后台静默执行' : '打开界面触发'}
                  </span>
                  <span>{selectedBuilderAction.description || '无参快速调用'}</span>
                </div>
                {selectedBuilderPlugin && (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() =>
                      void onRunPluginAction(selectedBuilderPlugin.manifest.id, selectedBuilderAction)
                    }
                  >
                    <Play className="h-3 w-3" />
                    试跑一次
                  </Button>
                )}
              </div>
            )}

            {builderError && (
              <div className="mt-2.5 flex items-center gap-1.5 text-xs text-red-400">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span>{builderError}</span>
              </div>
            )}
          </Card>

          {/* Active Bindings List */}
          <Card className="overflow-hidden">
            <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-3">
              <div className="flex items-center gap-2">
                <Keyboard className="h-3.5 w-3.5 text-[var(--text-2)]" />
                <h2 className="text-[13px] font-semibold text-[var(--text-1)]">
                  已配置的热键 ({hotkeysSnapshot.bindings.length})
                </h2>
              </div>
              <span className="text-[11px] text-[var(--text-3)]">
                点击任意热键框可直接改键 · 修改后实时生效
              </span>
            </div>

            {hotkeysSnapshot.bindings.length === 0 ? (
              <div className="px-6 py-10 text-center">
                <Keyboard className="mx-auto h-7 w-7 text-[var(--text-3)] opacity-60" />
                <p className="mt-2.5 text-xs font-medium text-[var(--text-2)]">
                  暂未绑定任何热键
                </p>
                <p className="mt-1 text-[11.5px] text-[var(--text-3)]">
                  可以点击上方「推荐热键预设」一键添加，或在「新建热键绑定」中自由组合快捷键与插件功能
                </p>
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)]">
                {hotkeysSnapshot.bindings.map((binding) => {
                  const status = hotkeysSnapshot.statuses[binding.id]
                  const plugin = binding.pluginId ? pluginById.get(binding.pluginId) : undefined
                  const Icon = plugin ? getPluginIcon(plugin.manifest.icon) : Zap
                  const isBackgroundAction =
                    binding.targetKind === 'plugin-action' &&
                    (plugin?.manifest.actions?.find((a) => a.id === binding.actionId)?.mode ??
                      binding.actionMode) === 'background'

                  return (
                    <div
                      key={binding.id}
                      className={cn(
                        'flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-[var(--surface-2)]/40',
                        !binding.enabled && 'opacity-60'
                      )}
                    >
                      {/* Left: Toggle + Target Info */}
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={binding.enabled}
                          title={binding.enabled ? '点击停用此热键' : '点击启用此热键'}
                          onClick={() =>
                            void handleUpdateBinding(binding.id, { enabled: !binding.enabled })
                          }
                          className={cn(
                            'relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full transition-colors cursor-pointer',
                            binding.enabled
                              ? 'bg-[var(--btn-primary-bg)]'
                              : 'border border-[var(--border-hairline)] bg-[var(--surface-3)]'
                          )}
                        >
                          <span
                            className={cn(
                              'inline-block h-3.5 w-3.5 rounded-full transition-transform',
                              binding.enabled
                                ? 'translate-x-4 bg-[var(--btn-primary-fg)]'
                                : 'translate-x-0.5 bg-[var(--text-2)]'
                            )}
                          />
                        </button>

                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-2)]">
                          <Icon className="h-3.5 w-3.5" />
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-[13px] font-medium text-[var(--text-1)]">
                              {resolveBindingTitle(binding)}
                            </span>
                            {binding.targetKind === 'plugin-action' && (
                              <span
                                className={cn(
                                  'rounded px-1.5 py-0.5 font-mono text-[9.5px]',
                                  isBackgroundAction
                                    ? 'bg-emerald-500/15 text-emerald-500'
                                    : 'bg-sky-500/15 text-sky-400'
                                )}
                              >
                                {isBackgroundAction ? '后台静默' : '无参动作'}
                              </span>
                            )}
                            {binding.targetKind === 'open-plugin' && (
                              <span className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--text-3)]">
                                打开插件
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-3)]">
                            <span className="truncate">{resolveBindingSubtitle(binding)}</span>
                            {binding.enabled && status?.error && (
                              <span className="inline-flex items-center gap-1 text-red-400">
                                <AlertCircle className="h-3 w-3 shrink-0" />
                                {status.error}
                              </span>
                            )}
                            {binding.enabled && status?.registered && !status.error && (
                              <span className="inline-flex items-center gap-1 text-emerald-500">
                                <CheckCircle2 className="h-3 w-3 shrink-0" />
                                {binding.scope === 'global' ? '全局已注册' : '应用内生效'}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Right: Scope + Recorder + Test + Delete */}
                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          title="切换生效范围：系统全局 / 仅软件内"
                          onClick={() =>
                            void handleUpdateBinding(binding.id, {
                              scope: binding.scope === 'global' ? 'app' : 'global'
                            })
                          }
                          className={cn(
                            'flex h-7.5 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors cursor-pointer',
                            binding.scope === 'global'
                              ? 'border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-1)] hover:border-[var(--border-strong)]'
                              : 'border-[var(--border-hairline)] bg-[var(--code-bg)] text-[var(--text-3)] hover:text-[var(--text-1)]'
                          )}
                        >
                          {binding.scope === 'global' ? (
                            <>
                              <Globe className="h-3 w-3 text-emerald-500" />
                              <span>全局</span>
                            </>
                          ) : (
                            <>
                              <Layers className="h-3 w-3" />
                              <span>应用内</span>
                            </>
                          )}
                        </button>

                        <HotkeyRecorderInput
                          compact
                          value={binding.accelerator}
                          onChange={(nextAccel) =>
                            void handleUpdateBinding(binding.id, { accelerator: nextAccel })
                          }
                        />

                        <Button
                          size="xs"
                          variant="ghost"
                          title="立即测试执行此绑定"
                          onClick={() => void onTriggerHotkeyBinding(binding.id)}
                        >
                          <Play className="h-3 w-3" />
                        </Button>

                        <Button
                          size="xs"
                          variant="ghost"
                          title="删除此热键"
                          className="hover:text-red-400"
                          onClick={() => void handleDeleteBinding(binding.id)}
                        >
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </Card>

          {/* Plugin Action Capability Matrix */}
          <Card className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[13px] font-semibold text-[var(--text-1)]">
                  支持无参外部调用的插件能力清单
                </h2>
                <p className="mt-0.5 text-[11.5px] text-[var(--text-3)]">
                  外部或内置插件只需在 <code className="font-mono">manifest</code> 中声明{' '}
                  <code className="font-mono">actions</code>，即可自动出现在此处供全局热键与{' '}
                  <Kbd>Ctrl</Kbd>+<Kbd>K</Kbd> 直接触发
                </p>
              </div>
              <Button size="xs" variant="secondary" onClick={onOpenStudio}>
                <Sparkles className="h-3 w-3" />
                用 AI 生成支持热键的新插件
              </Button>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {pluginsWithActions.map((plugin) => {
                const Icon = getPluginIcon(plugin.manifest.icon)
                return (
                  <div
                    key={plugin.manifest.id}
                    className="rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenPlugin(plugin.manifest.id)}
                        className="flex items-center gap-2 text-left transition-opacity hover:opacity-80 cursor-pointer"
                      >
                        <Icon className="h-3.5 w-3.5 text-[var(--text-2)]" />
                        <span className="text-xs font-semibold text-[var(--text-1)]">
                          {plugin.manifest.name}
                        </span>
                      </button>
                      <span className="font-mono text-[10px] text-[var(--text-3)]">
                        {plugin.manifest.id}
                      </span>
                    </div>

                    <div className="mt-2 space-y-1.5">
                      {(plugin.manifest.actions ?? []).map((act) => (
                        <div
                          key={act.id}
                          className="flex items-center justify-between gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-1)] px-2.5 py-1.5"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-[11.5px] font-medium text-[var(--text-1)]">
                                {act.name}
                              </span>
                              <span
                                className={cn(
                                  'shrink-0 rounded px-1 py-0.2 font-mono text-[9.5px]',
                                  act.mode === 'background'
                                    ? 'bg-emerald-500/15 text-emerald-500'
                                    : 'bg-sky-500/15 text-sky-400'
                                )}
                              >
                                {act.mode === 'background' ? '后台静默' : 'UI 动作'}
                              </span>
                            </div>
                            {act.description && (
                              <p className="truncate text-[10.5px] text-[var(--text-3)]">
                                {act.description}
                              </p>
                            )}
                          </div>
                          <Button
                            size="xs"
                            variant="ghost"
                            title="立即运行此无参动作"
                            onClick={() => void onRunPluginAction(plugin.manifest.id, act)}
                          >
                            <Play className="h-3 w-3" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>
          </Card>
        </div>
      )}

      {activeTab === 'general' && (
        <div className="space-y-4">
          {/* Appearance */}
          <Card className="p-4">
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="flex h-8.5 w-8.5 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-2)]">
                  {theme === 'dark' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
                </div>
                <div>
                  <h3 className="text-[13px] font-semibold text-[var(--text-1)]">界面外观主题</h3>
                  <p className="mt-0.5 text-xs text-[var(--text-3)]">
                    实时同步至主界面与所有自定义 UI 外部插件
                  </p>
                </div>
              </div>

              <SegmentedControl<'dark' | 'light'>
                value={theme}
                onChange={onChangeTheme}
                options={[
                  { value: 'dark', label: '黑曜石深色' },
                  { value: 'light', label: '暖白浅色' }
                ]}
              />
            </div>
          </Card>

          {/* Update Server Settings */}
          <Card className="space-y-3 p-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-8.5 w-8.5 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-2)]">
                  <Sliders className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="text-[13px] font-semibold text-[var(--text-1)]">
                    局域网中心与自动更新
                  </h3>
                  <p className="mt-0.5 text-xs text-[var(--text-3)]">
                    当前版本 v{updateStatus?.currentVersion || '0.1.6'} · 同时用于插件广场、账号登录与自动更新
                  </p>
                </div>
              </div>
              <Button size="sm" variant="secondary" onClick={onCheckUpdate}>
                <RefreshCw className="h-3.5 w-3.5" />
                检查更新
              </Button>
            </div>

            <div className="grid grid-cols-1 gap-3 pt-1 md:grid-cols-12">
              <div className="md:col-span-9">
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-2)]">
                  中心服务器地址
                </label>
                <Input
                  value={serverUrlInput}
                  onChange={(e) => setServerUrlInput(e.target.value)}
                  placeholder="http://43.136.137.164:17890"
                  className="font-mono text-xs"
                />
              </div>
              <div className="flex items-end md:col-span-3">
                <Button
                  size="sm"
                  variant="primary"
                  className="h-8.5 w-full"
                  disabled={savingUpdateCfg || !serverUrlInput.trim()}
                  onClick={async () => {
                    setSavingUpdateCfg(true)
                    try {
                      await onUpdateServerConfig({ serverUrl: serverUrlInput.trim() })
                    } finally {
                      setSavingUpdateCfg(false)
                    }
                  }}
                >
                  保存地址
                </Button>
              </div>
            </div>

            <ToggleSwitch
              label="发现新版本时自动在后台静默下载安装包"
              checked={updateStatus?.autoDownload ?? true}
              onChange={(checked) => void onUpdateServerConfig({ autoDownload: checked })}
            />
          </Card>

          {/* Built-in Shortcuts Reference */}
          <Card className="p-4">
            <h3 className="text-[13px] font-semibold text-[var(--text-1)]">内置固定快捷键参考</h3>
            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {[
                { label: '打开全局命令面板（搜索工具与动作）', keys: ['Ctrl', 'K'] },
                { label: '打开应用设置与热键管理', keys: ['Ctrl', ','] },
                { label: '关闭当前激活的插件标签页', keys: ['Ctrl', 'W'] },
                { label: '返回工作台首页', keys: ['Alt', '←'] }
              ].map((item) => (
                <div
                  key={item.label}
                  className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] px-3 py-2 text-xs text-[var(--text-2)]"
                >
                  <span>{item.label}</span>
                  <span className="flex items-center gap-1">
                    {item.keys.map((k) => (
                      <Kbd key={k}>{k}</Kbd>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}
    </div>
  )
}
