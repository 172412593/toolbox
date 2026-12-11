import { useCallback, useEffect, useState } from 'react'
import {
  CheckCircle2,
  Database,
  Download,
  KeyRound,
  Lock,
  PackagePlus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload
} from 'lucide-react'
import type {
  BackupInspectResult,
  PluginStorageSearchHit,
  PluginStorageStats,
  SecretKeyMeta,
  SecretVaultSnapshot
} from '@shared/types'
import { cn } from '../lib/cn'
import { Button, Card, Input, SegmentedControl, ToggleSwitch } from './ui'

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function StorageBackupPanel() {
  const [vaultSnap, setVaultSnap] = useState<SecretVaultSnapshot | null>(null)
  const [storageStats, setStorageStats] = useState<PluginStorageStats | null>(null)
  const [expandedScope, setExpandedScope] = useState<string | null>(null)
  const [scopeKeys, setScopeKeys] = useState<SecretKeyMeta[]>([])

  // Quick add secret form (core namespace)
  const [newSecretScope, setNewSecretScope] = useState('core')
  const [newSecretKey, setNewSecretKey] = useState('')
  const [newSecretVal, setNewSecretVal] = useState('')

  // Unified storage search
  const [searchQuery, setSearchQuery] = useState('')
  const [searchHits, setSearchHits] = useState<PluginStorageSearchHit[]>([])
  const [searching, setSearching] = useState(false)

  // Backup export state
  const [includeSecrets, setIncludeSecrets] = useState(true)
  const [exportPassphrase, setExportPassphrase] = useState('')
  const [exporting, setExporting] = useState(false)

  // Backup import state
  const [importPath, setImportPath] = useState<string | null>(null)
  const [importPassphrase, setImportPassphrase] = useState('')
  const [importMergeMode, setImportMergeMode] = useState<'merge' | 'overwrite'>('merge')
  const [inspectRes, setInspectRes] = useState<BackupInspectResult | null>(null)
  const [importing, setImporting] = useState(false)
  const [installingMissing, setInstallingMissing] = useState(false)

  // Status banner
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  const refreshAll = useCallback(async () => {
    try {
      const [v, s] = await Promise.all([
        window.toolbox.secrets.getSnapshot(),
        window.toolbox.storage.getStats()
      ])
      setVaultSnap(v)
      setStorageStats(s)
      if (expandedScope) {
        const keys = await window.toolbox.secrets.listKeys(expandedScope)
        setScopeKeys(keys)
      }
    } catch {
      // Ignore refresh errors
    }
  }, [expandedScope])

  useEffect(() => {
    void refreshAll()
  }, [refreshAll])

  const handleToggleScope = async (scope: string) => {
    if (expandedScope === scope) {
      setExpandedScope(null)
      setScopeKeys([])
      return
    }
    setExpandedScope(scope)
    const keys = await window.toolbox.secrets.listKeys(scope)
    setScopeKeys(keys)
  }

  const handleAddSecret = async () => {
    const scope = newSecretScope.trim() || 'core'
    const key = newSecretKey.trim()
    const val = newSecretVal
    if (!key || !val) return
    try {
      const res = await window.toolbox.secrets.set(scope, key, val)
      setNewSecretKey('')
      setNewSecretVal('')
      setNotice({
        kind: 'ok',
        text: `已保存凭据 ${scope}/${key}（${res.encrypted ? 'OS 硬件级加密' : '本地存储'}）`
      })
      await refreshAll()
    } catch (err) {
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : String(err) })
    }
  }

  const handleSearchStorage = async (q: string) => {
    setSearchQuery(q)
    if (!q.trim()) {
      setSearchHits([])
      return
    }
    setSearching(true)
    try {
      const hits = await window.toolbox.storage.search(q, { limit: 20 })
      setSearchHits(hits)
    } finally {
      setSearching(false)
    }
  }

  const handleExport = async () => {
    if (includeSecrets && exportPassphrase.trim().length < 4) {
      setNotice({
        kind: 'err',
        text: '包含敏感密钥（API Key / 凭据库）时，请设置至少 4 位的加密口令'
      })
      return
    }
    setExporting(true)
    setNotice(null)
    try {
      const res = await window.toolbox.backup.export({
        includeSecrets,
        passphrase: exportPassphrase.trim() || undefined
      })
      if (res.canceled) return
      if (!res.ok) {
        setNotice({ kind: 'err', text: res.error || '导出失败' })
        return
      }
      setNotice({
        kind: 'ok',
        text: `已导出${res.encrypted ? ' AES-256-GCM 加密备份' : '脱敏配置模板'}至 ${res.filePath}（${formatBytes(res.sizeBytes || 0)}）`
      })
    } finally {
      setExporting(false)
    }
  }

  const handlePickImportFile = async () => {
    setNotice(null)
    const picked = await window.toolbox.backup.pickFile()
    if (!picked) return
    setImportPath(picked)
    setImportPassphrase('')
    const preview = await window.toolbox.backup.inspect(picked)
    setInspectRes(preview)
    if (!preview.ok) {
      setNotice({ kind: 'err', text: preview.error || '无法读取备份文件' })
    }
  }

  const handleUnlockImportPreview = async () => {
    if (!importPath) return
    setNotice(null)
    const preview = await window.toolbox.backup.inspect(importPath, importPassphrase.trim())
    setInspectRes(preview)
    if (!preview.ok) {
      setNotice({ kind: 'err', text: preview.error || '解密失败' })
    }
  }

  const handleRunImport = async () => {
    if (!importPath) return
    setImporting(true)
    setNotice(null)
    try {
      const res = await window.toolbox.backup.import({
        filePath: importPath,
        passphrase: importPassphrase.trim() || undefined,
        mergeMode: importMergeMode
      })
      if (!res.ok) {
        setNotice({ kind: 'err', text: res.error || '导入失败' })
        return
      }
      const r = res.restored
      setNotice({
        kind: 'ok',
        text: `环境还原完成：AI 配置 ${r?.aiProfiles ?? 0} 条 · 凭据 ${r?.secrets ?? 0} 条 · 插件数据 ${r?.storageItems ?? 0} 条 · 快捷键 ${r?.hotkeys ?? 0} 条`
      })
      if (inspectRes) {
        setInspectRes({ ...inspectRes, missingPlugins: res.missingPlugins || [] })
      }
      await refreshAll()
    } finally {
      setImporting(false)
    }
  }

  const handleInstallMissingPlugins = async () => {
    const missing = inspectRes?.missingPlugins || []
    if (missing.length === 0) return
    setInstallingMissing(true)
    let okCount = 0
    const failed: string[] = []
    try {
      for (const p of missing) {
        const res = await window.toolbox.hub.installMarketPlugin(p.id)
        if (res.ok) okCount += 1
        else failed.push(`${p.name}: ${res.error || '安装失败'}`)
      }
      setNotice({
        kind: failed.length === 0 ? 'ok' : 'err',
        text:
          failed.length === 0
            ? `已从插件广场自动补装全部 ${okCount} 个缺失插件！`
            : `已补装 ${okCount} 个，${failed.length} 个未成功（${failed.slice(0, 2).join('；')}）`
      })
      if (importPath) {
        const refreshed = await window.toolbox.backup.inspect(importPath, importPassphrase.trim())
        if (refreshed.ok) setInspectRes(refreshed)
      }
    } finally {
      setInstallingMissing(false)
    }
  }

  return (
    <div className="space-y-4">
      {notice && (
        <div
          className={cn(
            'flex items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 text-xs',
            notice.kind === 'ok'
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-400'
              : 'border-rose-500/35 bg-rose-500/10 text-rose-400'
          )}
        >
          <span className="break-all">{notice.text}</span>
          <button
            type="button"
            className="shrink-0 opacity-70 hover:opacity-100"
            onClick={() => setNotice(null)}
          >
            ✕
          </button>
        </div>
      )}

      {/* One-Click Encrypted Environment Backup & Team Template Migration */}
      <Card className="space-y-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-amber-500/35 bg-amber-500/12 text-amber-500">
              <ShieldCheck className="h-4.5 w-4.5" />
            </div>
            <div>
              <h3 className="text-[13px] font-semibold text-[var(--text-1)]">
                一键环境加密备份与团队配置迁移
              </h3>
              <p className="mt-0.5 text-xs text-[var(--text-3)]">
                打包 AI 配置、加密凭据、统一插件数据、快捷键、桌宠与 MCP 权限，换机 10 秒恢复或脱敏分享团队模板
              </p>
            </div>
          </div>
          <Button size="xs" variant="ghost" onClick={() => void refreshAll()}>
            <RefreshCw className="h-3.5 w-3.5" />
            刷新统计
          </Button>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Export Column */}
          <div className="space-y-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--code-bg)] p-3.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--text-1)]">导出环境快照</span>
              <span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-3)]">
                .tbbackup
              </span>
            </div>

            <ToggleSwitch
              label="包含敏感密钥（AI API Key 与加密凭据库）"
              checked={includeSecrets}
              onChange={setIncludeSecrets}
            />

            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-2)]">
                {includeSecrets
                  ? 'AES-256-GCM 加密口令（必填，至少 4 位）'
                  : '加密口令（可选，留空则导出明文脱敏模板供团队共享）'}
              </label>
              <Input
                type="password"
                value={exportPassphrase}
                onChange={(e) => setExportPassphrase(e.target.value)}
                placeholder={includeSecrets ? '设置解密口令以保护敏感密钥...' : '留空即导出脱敏共享模板'}
                className="text-xs"
              />
            </div>

            <Button
              size="sm"
              variant="primary"
              className="w-full"
              disabled={exporting || (includeSecrets && exportPassphrase.trim().length < 4)}
              onClick={() => void handleExport()}
            >
              <Download className="h-3.5 w-3.5" />
              {exporting
                ? '正在打包导出...'
                : includeSecrets
                  ? '导出加密完整备份'
                  : '导出团队脱敏模板'}
            </Button>
          </div>

          {/* Import Column */}
          <div className="space-y-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--code-bg)] p-3.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--text-1)]">导入 / 恢复环境</span>
              <Button size="xs" variant="secondary" onClick={() => void handlePickImportFile()}>
                <Upload className="h-3 w-3" />
                选择备份文件
              </Button>
            </div>

            {!importPath ? (
              <p className="py-5 text-center text-xs text-[var(--text-3)]">
                选择 `.tbbackup` 文件即可预览内容、按需合并或覆盖还原，并检测可一键补装的广场插件
              </p>
            ) : (
              <div className="space-y-2.5">
                <div className="truncate rounded-md border border-[var(--border-hairline)] bg-[var(--surface-1)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-2)]">
                  {importPath}
                </div>

                {inspectRes?.ok && (
                  <>
                    <div className="flex flex-wrap gap-1.5 text-[10.5px]">
                      <span className="rounded bg-[var(--surface-2)] px-2 py-0.5 text-[var(--text-2)]">
                        v{inspectRes.appVersion}
                      </span>
                      <span className="rounded bg-[var(--surface-2)] px-2 py-0.5 text-[var(--text-2)]">
                        AI {inspectRes.counts?.aiProfiles ?? 0}
                      </span>
                      <span className="rounded bg-[var(--surface-2)] px-2 py-0.5 text-[var(--text-2)]">
                        凭据 {inspectRes.counts?.secrets ?? 0}
                      </span>
                      <span className="rounded bg-[var(--surface-2)] px-2 py-0.5 text-[var(--text-2)]">
                        插件数据 {inspectRes.counts?.storageItems ?? 0}
                      </span>
                      <span className="rounded bg-[var(--surface-2)] px-2 py-0.5 text-[var(--text-2)]">
                        热键 {inspectRes.counts?.hotkeys ?? 0}
                      </span>
                      <span
                        className={cn(
                          'rounded px-2 py-0.5',
                          inspectRes.encrypted
                            ? 'bg-amber-500/15 text-amber-400'
                            : 'bg-sky-500/15 text-sky-400'
                        )}
                      >
                        {inspectRes.encrypted ? 'AES-256 加密' : '脱敏模板'}
                      </span>
                    </div>

                    {inspectRes.encrypted && (
                      <div className="flex gap-2">
                        <Input
                          type="password"
                          value={importPassphrase}
                          onChange={(e) => setImportPassphrase(e.target.value)}
                          placeholder="输入备份解密口令..."
                          className="text-xs"
                        />
                        {inspectRes.needsPassphrase && (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => void handleUnlockImportPreview()}
                          >
                            解锁预览
                          </Button>
                        )}
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2">
                      <SegmentedControl<'merge' | 'overwrite'>
                        value={importMergeMode}
                        onChange={setImportMergeMode}
                        options={[
                          { value: 'merge', label: '智能合并' },
                          { value: 'overwrite', label: '覆盖还原' }
                        ]}
                      />
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={importing || (inspectRes.encrypted && !importPassphrase.trim())}
                        onClick={() => void handleRunImport()}
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {importing ? '还原中...' : '立即还原'}
                      </Button>
                    </div>

                    {inspectRes.missingPlugins && inspectRes.missingPlugins.length > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-[11px] text-sky-300">
                        <span>
                          检测到 {inspectRes.missingPlugins.length} 个未安装的外部插件（
                          {inspectRes.missingPlugins.map((p) => p.name).join('、')}）
                        </span>
                        <Button
                          size="xs"
                          variant="secondary"
                          disabled={installingMissing}
                          onClick={() => void handleInstallMissingPlugins()}
                        >
                          <PackagePlus className="h-3 w-3" />
                          {installingMissing ? '补装中...' : '一键从广场补装'}
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </Card>

      {/* OS Hardware-Backed Secret Vault */}
      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <div className="flex h-8.5 w-8.5 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-2)]">
              <Lock className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-[13px] font-semibold text-[var(--text-1)]">
                  OS 安全凭据库（safeStorage）
                </h3>
                <span
                  className={cn(
                    'rounded-full px-2 py-0.5 font-mono text-[10px]',
                    vaultSnap?.encryptionAvailable
                      ? 'bg-emerald-500/15 text-emerald-400'
                      : 'bg-amber-500/15 text-amber-400'
                  )}
                >
                  {vaultSnap?.encryptionAvailable
                    ? vaultSnap.platform === 'win32'
                      ? 'Windows DPAPI 已启用'
                      : 'Keychain 已启用'
                    : '基础本地存储'}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-[var(--text-3)]">
                为各插件按命名空间物理隔离加密保存 Token / AK / SK，外部插件无法跨插件读取密钥（共{' '}
                {vaultSnap?.totalKeys ?? 0} 条）
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
          <Input
            value={newSecretScope}
            onChange={(e) => setNewSecretScope(e.target.value)}
            placeholder="命名空间（如 core）"
            className="font-mono text-xs sm:col-span-3"
          />
          <Input
            value={newSecretKey}
            onChange={(e) => setNewSecretKey(e.target.value)}
            placeholder="键名（如 github.token）"
            className="font-mono text-xs sm:col-span-4"
          />
          <Input
            type="password"
            value={newSecretVal}
            onChange={(e) => setNewSecretVal(e.target.value)}
            placeholder="敏感值（加密保存）"
            className="text-xs sm:col-span-3"
          />
          <Button
            size="sm"
            variant="secondary"
            className="sm:col-span-2"
            disabled={!newSecretKey.trim() || !newSecretVal}
            onClick={() => void handleAddSecret()}
          >
            <KeyRound className="h-3.5 w-3.5" />
            加密写入
          </Button>
        </div>

        {vaultSnap && vaultSnap.scopes.length > 0 && (
          <div className="space-y-1.5 pt-1">
            {vaultSnap.scopes.map((sc) => (
              <div
                key={sc.scope}
                className="rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] px-3 py-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    className="flex items-center gap-2 text-left text-xs font-medium text-[var(--text-1)] hover:underline"
                    onClick={() => void handleToggleScope(sc.scope)}
                  >
                    <span className="font-mono">{sc.scope}</span>
                    <span className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-3)]">
                      {sc.count} 项（{sc.encryptedCount} 已加密）
                    </span>
                  </button>
                  <Button
                    size="xs"
                    variant="ghost"
                    title="清空此命名空间全部凭据"
                    onClick={async () => {
                      await window.toolbox.secrets.clearScope(sc.scope)
                      if (expandedScope === sc.scope) setExpandedScope(null)
                      await refreshAll()
                    }}
                  >
                    <Trash2 className="h-3 w-3 text-rose-400" />
                  </Button>
                </div>

                {expandedScope === sc.scope && scopeKeys.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5 border-t border-[var(--border-hairline)] pt-2">
                    {scopeKeys.map((k) => (
                      <span
                        key={k.key}
                        className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-1)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--text-2)]"
                      >
                        {k.encrypted ? '🔒' : '📄'} {k.key}
                        <button
                          type="button"
                          className="text-[var(--text-3)] hover:text-rose-400"
                          onClick={async () => {
                            await window.toolbox.secrets.delete(sc.scope, k.key)
                            await refreshAll()
                          }}
                        >
                          ✕
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Unified Plugin Data Store + Global Full-Text Search */}
      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <div className="flex h-8.5 w-8.5 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-2)]">
              <Database className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-[13px] font-semibold text-[var(--text-1)]">
                统一插件数据存储与全文索引
              </h3>
              <p className="mt-0.5 text-xs text-[var(--text-3)]">
                当前 {storageStats?.totalScopes ?? 0} 个命名空间 · {storageStats?.totalItems ?? 0} 条结构化记录 ·{' '}
                {formatBytes(storageStats?.totalBytes ?? 0)}（支持跨插件全文检索与全局启动器秒搜）
              </p>
            </div>
          </div>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-[var(--text-3)]" />
          <Input
            value={searchQuery}
            onChange={(e) => void handleSearchStorage(e.target.value)}
            placeholder="输入关键词即时检索所有插件存入的统一数据条目..."
            className="pl-8 text-xs"
          />
        </div>

        {searchQuery.trim() && (
          <div className="space-y-1.5">
            {searching ? (
              <p className="text-xs text-[var(--text-3)]">检索中...</p>
            ) : searchHits.length === 0 ? (
              <p className="text-xs text-[var(--text-3)]">未命中任何统一存储条目</p>
            ) : (
              searchHits.map((hit) => (
                <div
                  key={`${hit.scope}:${hit.key}`}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] px-3 py-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-[var(--text-1)]">{hit.title}</span>
                    <span className="font-mono text-[10px] text-[var(--text-3)]">
                      {hit.scope} / {hit.key}
                    </span>
                  </div>
                  {hit.snippet && (
                    <p className="mt-0.5 line-clamp-1 text-[11px] text-[var(--text-3)]">
                      {hit.snippet}
                    </p>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {storageStats && storageStats.scopes.length > 0 && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {storageStats.scopes.map((sc) => (
              <div
                key={sc.scope}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--code-bg)] px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="truncate font-mono font-medium text-[var(--text-1)]">{sc.scope}</div>
                  <div className="text-[10.5px] text-[var(--text-3)]">
                    {sc.itemCount} 条 · {formatBytes(sc.totalBytes)}
                  </div>
                </div>
                <Button
                  size="xs"
                  variant="ghost"
                  title="清空该插件统一存储"
                  onClick={async () => {
                    await window.toolbox.storage.clearScope(sc.scope)
                    await refreshAll()
                  }}
                >
                  <Trash2 className="h-3 w-3 text-rose-400" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  )
}
