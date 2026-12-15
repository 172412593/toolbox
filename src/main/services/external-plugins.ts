import { app } from 'electron'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { compareSemver } from '@shared/semver'
import type {
  ExternalPluginLoadError,
  ExternalPluginRunRequest,
  ExternalPluginRunResult,
  ExternalPluginsSnapshot,
  PluginActionManifest,
  PluginInstallResult,
  PluginManifest,
  PluginMcpToolManifest,
  PluginPackagePreview,
  PluginUiSchema,
  PythonStreamEvent
} from '@shared/types'
import { buildPluginAiEnv } from './ai-service'
import { getBundledBinDir } from './bin-resolver'
import {
  cleanupPluginNodeDepsCache,
  ensureNodePluginDependencies,
  normalizeNodeDependencies
} from './node-deps-service'
import { notifyPetFromPlugin, reactPetFromPlugin } from './pet-service'
import {
  extractPetNotifyFromScriptResult,
  parseOneShotPetEventLine,
  splitNdjsonBuffer
} from './plugin-background-core'
import {
  appendCappedOutput,
  cancelRun,
  extractStructuredResult,
  registerExternalChild,
  runPython,
  unregisterExternalChild
} from './python-runner'

let cachedPlugins: PluginManifest[] = []
let seededDefaultPlugins = false

function readManifestBrief(folderPath: string): { id: string; version: string } | null {
  const manifestPath = path.join(folderPath, 'manifest.json')
  if (!existsSync(manifestPath)) return null
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf-8')) as Partial<PluginManifest>
    const id = typeof parsed.id === 'string' ? parsed.id.trim() : ''
    if (!id) return null
    const version = typeof parsed.version === 'string' && parsed.version.trim() ? parsed.version.trim() : '1.0.0'
    return { id, version }
  } catch {
    return null
  }
}

function loadSeededState(statePath: string): Record<string, string> {
  if (!existsSync(statePath)) return {}
  try {
    const raw = JSON.parse(readFileSync(statePath, 'utf-8')) as unknown
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return raw as Record<string, string>
    }
  } catch {
    // Ignore corrupt state file
  }
  return {}
}

function copyPluginDirClean(srcDir: string, dstDir: string): void {
  const ignored = new Set(['__pycache__', '.venv', 'node_modules', '.DS_Store'])
  cpSync(srcDir, dstDir, {
    recursive: true,
    filter: (src) => {
      const base = path.basename(src)
      return !ignored.has(base) && !base.endsWith('.pyc')
    }
  })
}

export function syncBundledPluginsToDir(
  defaultDir: string,
  targetDir: string,
  stateFilePath: string
): { installed: string[]; upgraded: string[] } {
  const result = { installed: [] as string[], upgraded: [] as string[] }
  if (!existsSync(defaultDir)) return result
  mkdirSync(targetDir, { recursive: true })

  // Index currently installed user plugins by manifest.id and clean up any stale duplicate folders
  // (e.g. legacy short folder `python-text-stats` coexisting with marketplace folder `ext-python-text-stats`)
  const installedById = new Map<string, { folderPath: string; version: string }>()
  for (const entry of readdirSync(targetDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const folderPath = path.join(targetDir, entry.name)
    const brief = readManifestBrief(folderPath)
    if (!brief) continue
    const prev = installedById.get(brief.id)
    if (!prev) {
      installedById.set(brief.id, { folderPath, version: brief.version })
      continue
    }
    const cmp = compareSemver(brief.version, prev.version)
    const preferCurrent =
      cmp > 0 || (cmp === 0 && path.basename(folderPath) === brief.id && path.basename(prev.folderPath) !== brief.id)
    if (preferCurrent) {
      try {
        rmSync(prev.folderPath, { recursive: true, force: true })
      } catch {
        // Ignore cleanup failure
      }
      installedById.set(brief.id, { folderPath, version: brief.version })
    } else {
      try {
        rmSync(folderPath, { recursive: true, force: true })
      } catch {
        // Ignore cleanup failure
      }
    }
  }

  const seededState = loadSeededState(stateFilePath)
  let stateChanged = false

  for (const entry of readdirSync(defaultDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const srcFolder = path.join(defaultDir, entry.name)
    const bundled = readManifestBrief(srcFolder)
    if (!bundled) continue

    const existing = installedById.get(bundled.id)
    if (existing) {
      // Upgrade in-place only when bundled version is strictly newer than user's installed version
      if (compareSemver(bundled.version, existing.version) > 0) {
        rmSync(existing.folderPath, { recursive: true, force: true })
        copyPluginDirClean(srcFolder, existing.folderPath)
        result.upgraded.push(`${bundled.id}@${bundled.version}`)
      }
      if (seededState[bundled.id] !== bundled.version) {
        seededState[bundled.id] = bundled.version
        stateChanged = true
      }
    } else {
      // Do not resurrect a plugin version the user explicitly uninstalled after it was previously seeded
      const prevSeededVer = seededState[bundled.id]
      if (prevSeededVer && compareSemver(bundled.version, prevSeededVer) <= 0) {
        continue
      }
      const safeFolderName = bundled.id.replace(/[^a-zA-Z0-9._-]/g, '_')
      const dstFolder = path.join(targetDir, safeFolderName)
      if (existsSync(dstFolder)) {
        rmSync(dstFolder, { recursive: true, force: true })
      }
      copyPluginDirClean(srcFolder, dstFolder)
      seededState[bundled.id] = bundled.version
      stateChanged = true
      result.installed.push(`${bundled.id}@${bundled.version}`)
    }
  }

  if (stateChanged) {
    try {
      mkdirSync(path.dirname(stateFilePath), { recursive: true })
      writeFileSync(stateFilePath, JSON.stringify(seededState, null, 2), 'utf-8')
    } catch {
      // Ignore state persistence failure
    }
  }

  return result
}

function seedDefaultPluginsIfNeeded(targetDir: string): void {
  if (seededDefaultPlugins || !app.isPackaged) return
  seededDefaultPlugins = true

  const defaultDir = path.join(process.resourcesPath, 'default-plugins')
  const statePath = path.join(app.getPath('userData'), 'seeded-plugins.json')
  try {
    syncBundledPluginsToDir(defaultDir, targetDir, statePath)
  } catch {
    // Ignore seed/upgrade failures gracefully
  }
}

export function getExternalPluginsDir(): string {
  const dir = app.isPackaged
    ? path.join(app.getPath('userData'), 'plugins')
    : path.join(process.cwd(), 'plugins')

  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  seedDefaultPluginsIfNeeded(dir)
  return dir
}

function isValidCategory(value: unknown): value is PluginManifest['category'] {
  return (
    value === 'developer' ||
    value === 'media' ||
    value === 'text' ||
    value === 'system' ||
    value === 'python' ||
    value === 'utility'
  )
}

function isValidRuntime(value: unknown): value is PluginManifest['runtime'] {
  return value === 'web' || value === 'node' || value === 'python'
}

function sanitizePluginId(id: string): string | null {
  const trimmed = id.trim()
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(trimmed)) {
    return null
  }
  return trimmed
}

function normalizeActions(rawActions: unknown): PluginActionManifest[] | undefined {
  if (!Array.isArray(rawActions) || rawActions.length === 0) return undefined
  const seen = new Set<string>()
  const out: PluginActionManifest[] = []
  for (const item of rawActions) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const id = String(rec.id || '').trim()
    const name = String(rec.name || '').trim()
    if (!id || !name || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id) || seen.has(id)) {
      continue
    }
    seen.add(id)
    const mode = rec.mode === 'background' ? 'background' : 'ui'
    const defaultInput =
      rec.defaultInput && typeof rec.defaultInput === 'object' && !Array.isArray(rec.defaultInput)
        ? (rec.defaultInput as Record<string, unknown>)
        : undefined
    const copyResultField =
      typeof rec.copyResultField === 'string' && rec.copyResultField.trim()
        ? rec.copyResultField.trim()
        : undefined
    const focusWindow = typeof rec.focusWindow === 'boolean' ? rec.focusWindow : undefined
    out.push({
      id,
      name,
      description: typeof rec.description === 'string' ? rec.description.trim() : undefined,
      mode,
      defaultInput,
      copyResultField,
      focusWindow
    })
  }
  return out.length > 0 ? out : undefined
}

function deriveSchemaFromUiSchema(uiSchema?: PluginUiSchema): Record<string, unknown> {
  const properties: Record<string, Record<string, unknown>> = {}
  const required: string[] = []
  for (const field of uiSchema?.fields ?? []) {
    const descParts = [field.label, field.description, field.placeholder].filter(Boolean)
    const prop: Record<string, unknown> = {
      description: descParts.join(' — ')
    }
    if (field.type === 'number') {
      prop.type = 'number'
    } else if (field.type === 'boolean') {
      prop.type = 'boolean'
    } else {
      prop.type = 'string'
      if (field.type === 'select' && Array.isArray(field.options) && field.options.length > 0) {
        prop.enum = field.options.map((o) => o.value)
      }
    }
    if (field.defaultValue !== undefined) {
      prop.default = field.defaultValue
    }
    properties[field.key] = prop
    if (field.required) {
      required.push(field.key)
    }
  }
  const schema: Record<string, unknown> = {
    type: 'object',
    properties
  }
  if (required.length > 0) {
    schema.required = required
  }
  return schema
}

function normalizeMcpTools(
  rawTools: unknown,
  uiSchema?: PluginUiSchema
): PluginMcpToolManifest[] | undefined {
  if (!Array.isArray(rawTools) || rawTools.length === 0) return undefined
  const seen = new Set<string>()
  const out: PluginMcpToolManifest[] = []
  for (const item of rawTools) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const name = String(rec.name || '').trim()
    const description = String(rec.description || '').trim()
    if (!name || !description || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/.test(name) || seen.has(name)) {
      continue
    }
    seen.add(name)
    const fromUiSchema = Boolean(rec.fromUiSchema)
    let inputSchema: Record<string, unknown>
    if (rec.inputSchema && typeof rec.inputSchema === 'object' && !Array.isArray(rec.inputSchema)) {
      inputSchema = {
        type: 'object',
        ...(rec.inputSchema as Record<string, unknown>)
      }
    } else if (fromUiSchema || uiSchema?.fields?.length) {
      inputSchema = deriveSchemaFromUiSchema(uiSchema)
    } else {
      inputSchema = { type: 'object', properties: {} }
    }

    const fixedInput =
      rec.fixedInput && typeof rec.fixedInput === 'object' && !Array.isArray(rec.fixedInput)
        ? (rec.fixedInput as Record<string, unknown>)
        : undefined
    const script =
      typeof rec.script === 'string' && rec.script.trim() ? rec.script.trim() : undefined
    const rawTimeout = typeof rec.timeoutMs === 'number' ? rec.timeoutMs : undefined
    const timeoutMs =
      rawTimeout && Number.isFinite(rawTimeout)
        ? Math.min(Math.max(Math.round(rawTimeout), 3000), 600_000)
        : undefined

    out.push({
      name,
      title: typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : undefined,
      description,
      inputSchema,
      fromUiSchema: fromUiSchema || undefined,
      fixedInput,
      script,
      readOnly: typeof rec.readOnly === 'boolean' ? rec.readOnly : false,
      destructive: typeof rec.destructive === 'boolean' ? rec.destructive : false,
      requireConfirmation: typeof rec.requireConfirmation === 'boolean' ? rec.requireConfirmation : false,
      timeoutMs
    })
  }
  return out.length > 0 ? out : undefined
}

function normalizeManifest(raw: Partial<PluginManifest>, dirPath?: string): PluginManifest {
  if (!raw.id || !raw.name || !raw.description) {
    throw new Error('manifest.json 缺少必填字段 (id / name / description)')
  }
  const safeId = sanitizePluginId(raw.id)
  if (!safeId) {
    throw new Error('manifest.id 仅允许字母、数字、连字符(-)、下划线(_)和点(.)，且必须以字母或数字开头')
  }
  if (!isValidRuntime(raw.runtime)) {
    throw new Error(`不支持的 runtime: ${String(raw.runtime)}（应为 web / python / node）`)
  }
  if (raw.runtime === 'web' && !raw.entry) {
    throw new Error('Web 插件必须在 manifest 中指定 entry（如 "index.html"）')
  }
  if (raw.runtime === 'python' && !raw.pythonScript) {
    throw new Error('Python 插件必须在 manifest 中指定 pythonScript（如 "main.py"）')
  }
  if (raw.runtime === 'node' && !raw.nodeScript) {
    throw new Error('Node 插件必须在 manifest 中指定 nodeScript（如 "main.mjs"）')
  }

  return {
    id: safeId,
    name: String(raw.name).trim(),
    description: String(raw.description).trim(),
    version: raw.version ? String(raw.version).trim() : '1.0.0',
    category: isValidCategory(raw.category) ? raw.category : 'utility',
    runtime: raw.runtime,
    icon: raw.icon ? String(raw.icon).trim() : 'Puzzle',
    keywords: Array.isArray(raw.keywords) ? raw.keywords.map(String) : [],
    author: raw.author ? String(raw.author) : undefined,
    source: 'external',
    dirPath,
    entry: raw.entry ? String(raw.entry).trim() : undefined,
    pythonScript: raw.pythonScript,
    nodeScript: raw.nodeScript,
    backgroundScript:
      typeof raw.backgroundScript === 'string' && raw.backgroundScript.trim()
        ? raw.backgroundScript.trim()
        : undefined,
    backgroundAutoStart:
      typeof raw.backgroundAutoStart === 'boolean' ? raw.backgroundAutoStart : undefined,
    nodeDependencies: normalizeNodeDependencies(
      (raw as { nodeDependencies?: unknown }).nodeDependencies
    ),
    uiSchema: raw.uiSchema,
    actions: normalizeActions(raw.actions),
    mcpTools: normalizeMcpTools(raw.mcpTools, raw.uiSchema),
    usesAi: raw.usesAi === true ? true : undefined
  }
}

export async function scanExternalPlugins(): Promise<ExternalPluginsSnapshot> {
  const pluginsDir = getExternalPluginsDir()
  const byId = new Map<string, PluginManifest>()
  const staleDirsToRemove: string[] = []
  const errors: ExternalPluginLoadError[] = []

  const entries = await readdir(pluginsDir, { withFileTypes: true })

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const folderPath = path.join(pluginsDir, entry.name)
    const manifestPath = path.join(folderPath, 'manifest.json')
    if (!existsSync(manifestPath)) continue

    try {
      const raw = await readFile(manifestPath, 'utf-8')
      const parsed = JSON.parse(raw) as Partial<PluginManifest>
      const manifest = normalizeManifest(parsed, folderPath)

      const existing = byId.get(manifest.id)
      if (!existing) {
        byId.set(manifest.id, manifest)
      } else {
        // Deduplicate multiple folders declaring the same plugin ID: keep highest semver
        // (tie-break: prefer canonical folder named `<manifest.id>`)
        const cmp = compareSemver(manifest.version, existing.version)
        const preferNew =
          cmp > 0 ||
          (cmp === 0 &&
            path.basename(folderPath) === manifest.id &&
            path.basename(existing.dirPath || '') !== manifest.id)
        if (preferNew) {
          if (existing.dirPath) staleDirsToRemove.push(existing.dirPath)
          byId.set(manifest.id, manifest)
        } else {
          staleDirsToRemove.push(folderPath)
        }
      }
    } catch (err) {
      errors.push({
        folder: entry.name,
        message: err instanceof Error ? err.message : String(err)
      })
    }
  }

  // Self-heal stale duplicate plugin folders in userData/plugins (never delete workspace repo folders in dev)
  if (app.isPackaged && staleDirsToRemove.length > 0) {
    const normalizedBase = path.resolve(pluginsDir) + path.sep
    for (const staleDir of staleDirsToRemove) {
      const resolved = path.resolve(staleDir)
      if (resolved.startsWith(normalizedBase)) {
        try {
          await rm(resolved, { recursive: true, force: true })
        } catch {
          // Ignore cleanup errors (e.g. locked file)
        }
      }
    }
  }

  const plugins = Array.from(byId.values())
  cachedPlugins = plugins
  return { pluginsDir, plugins, errors }
}

function resolveSafeScript(baseDir: string, relativePath: string): string {
  const resolved = path.resolve(baseDir, relativePath)
  const normalizedBase = path.resolve(baseDir) + path.sep
  if (!resolved.startsWith(normalizedBase)) {
    throw new Error('插件脚本路径越界，已阻止执行')
  }
  if (!existsSync(resolved)) {
    throw new Error(`找不到插件脚本文件: ${relativePath}`)
  }
  return resolved
}

function assertSafeRelativeFile(relPath: string): string {
  const clean = relPath.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!clean || clean.startsWith('/') || /^[a-zA-Z]:/.test(clean)) {
    throw new Error(`非法文件路径: ${relPath}`)
  }
  const segments = clean.split('/')
  if (segments.some((seg) => seg === '..' || seg === '')) {
    throw new Error(`路径包含非法穿越片段: ${relPath}`)
  }
  return clean
}

interface ParsedPackagePayload {
  sourceKind: 'zip' | 'json' | 'directory'
  manifest: PluginManifest
  files: Map<string, Uint8Array>
}

function extractJsonObjectText(rawText: string): string {
  const trimmed = rawText.trim()
  // Match fenced json or generic code block first
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenceMatch?.[1]) {
    return fenceMatch[1].trim()
  }
  const firstBrace = trimmed.indexOf('{')
  const lastBrace = trimmed.lastIndexOf('}')
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1)
  }
  return trimmed
}

function validateRequiredFiles(manifest: PluginManifest, files: Map<string, Uint8Array>): void {
  if (manifest.entry) {
    const cleanEntry = assertSafeRelativeFile(manifest.entry)
    if (!files.has(cleanEntry)) {
      throw new Error(`插件包缺少自定义界面入口文件: ${cleanEntry}`)
    }
  }
  if (manifest.runtime === 'python' && manifest.pythonScript) {
    const cleanScript = assertSafeRelativeFile(manifest.pythonScript)
    if (!files.has(cleanScript)) {
      throw new Error(`插件包缺少 Python 入口脚本: ${cleanScript}`)
    }
  }
  if (manifest.runtime === 'node' && manifest.nodeScript) {
    const cleanScript = assertSafeRelativeFile(manifest.nodeScript)
    if (!files.has(cleanScript)) {
      throw new Error(`插件包缺少 Node 入口脚本: ${cleanScript}`)
    }
  }
  if (manifest.backgroundScript) {
    const cleanBg = assertSafeRelativeFile(manifest.backgroundScript)
    if (!files.has(cleanBg)) {
      throw new Error(`插件包缺少后台常驻脚本: ${cleanBg}`)
    }
  }
  for (const tool of manifest.mcpTools ?? []) {
    if (tool.script) {
      const cleanScript = assertSafeRelativeFile(tool.script)
      if (!files.has(cleanScript)) {
        throw new Error(`插件包缺少 MCP 工具脚本: ${cleanScript}`)
      }
    }
  }
}

function parseMultiFileMarkdownPayload(rawText: string): ParsedPackagePayload | null {
  // Matches:
  // <!-- FILE: manifest.json -->
  // ```json
  // ...
  // ```
  // Also accepts "=== FILE: manifest.json ===" and 3+ backtick fences
  const blockRe =
    /(?:<!--\s*FILE:\s*([^>]+?)\s*-->|===\s*FILE:\s*([^=\r\n]+?)\s*===)[ \t]*\r?\n\s*(`{3,})[^\r\n]*\r?\n([\s\S]*?)\r?\n[ \t]*\3(?=\s*(?:\r?\n|$))/gi

  const files = new Map<string, Uint8Array>()
  let match: RegExpExecArray | null
  while ((match = blockRe.exec(rawText)) !== null) {
    const rawName = (match[1] || match[2] || '').trim()
    const content = match[4] ?? ''
    if (!rawName) continue
    const safeRel = assertSafeRelativeFile(rawName)
    files.set(safeRel, strToU8(content))
  }

  if (files.size === 0) return null

  const manifestBytes = files.get('manifest.json')
  if (!manifestBytes) {
    throw new Error('多文件代码块中缺少 <!-- FILE: manifest.json -->')
  }

  let rawManifest: Partial<PluginManifest>
  try {
    rawManifest = JSON.parse(strFromU8(manifestBytes)) as Partial<PluginManifest>
  } catch (err) {
    throw new Error(
      `manifest.json 解析失败：${err instanceof Error ? err.message : String(err)}`
    )
  }

  const manifest = normalizeManifest(rawManifest)
  validateRequiredFiles(manifest, files)
  return { sourceKind: 'json', manifest, files }
}

function parseBundleJsonPayload(rawText: string): ParsedPackagePayload {
  // 1. Prefer unescaped multi-file Markdown blocks (<!-- FILE: xxx -->)
  const multiFile = parseMultiFileMarkdownPayload(rawText)
  if (multiFile) return multiFile

  // 2. Fallback to single JSON bundle ({ manifest, files })
  const jsonText = extractJsonObjectText(rawText)
  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText)
  } catch (err) {
    throw new Error(
      `无法解析插件内容：请粘贴带 <!-- FILE: manifest.json --> 标记的多文件代码块，或合法的插件 JSON（${err instanceof Error ? err.message : String(err)}）`
    )
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('插件包 JSON 必须是一个包含 manifest 和 files 的对象')
  }

  const obj = parsed as {
    manifest?: Partial<PluginManifest>
    files?: Record<string, string>
  }

  if (!obj.manifest || typeof obj.manifest !== 'object') {
    throw new Error('缺少 manifest 字段')
  }

  const manifest = normalizeManifest(obj.manifest)
  const files = new Map<string, Uint8Array>()

  const cleanManifestForDisk: Record<string, unknown> = { ...obj.manifest, id: manifest.id }
  delete cleanManifestForDisk.source
  delete cleanManifestForDisk.dirPath
  files.set('manifest.json', strToU8(JSON.stringify(cleanManifestForDisk, null, 2)))

  if (obj.files && typeof obj.files === 'object') {
    for (const [rel, content] of Object.entries(obj.files)) {
      const safeRel = assertSafeRelativeFile(rel)
      if (typeof content !== 'string') {
        throw new Error(`文件 ${safeRel} 内容必须是字符串`)
      }
      files.set(safeRel, strToU8(content))
    }
  }

  validateRequiredFiles(manifest, files)
  return { sourceKind: 'json', manifest, files }
}

const IGNORED_EXPORT_NAMES = new Set([
  '__pycache__',
  '.venv',
  'venv',
  'node_modules',
  '.git',
  '.DS_Store',
  'Thumbs.db'
])

async function collectDirectoryFiles(
  rootDir: string,
  relPrefix = '',
  out = new Map<string, Uint8Array>()
): Promise<Map<string, Uint8Array>> {
  const entries = await readdir(rootDir, { withFileTypes: true })
  for (const entry of entries) {
    if (IGNORED_EXPORT_NAMES.has(entry.name) || entry.name.endsWith('.pyc')) continue
    const full = path.join(rootDir, entry.name)
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      await collectDirectoryFiles(full, rel, out)
    } else if (entry.isFile()) {
      const buf = await readFile(full)
      out.set(rel, new Uint8Array(buf))
    }
  }
  return out
}

async function loadPackageFromPath(sourcePath: string): Promise<ParsedPackagePayload> {
  if (!existsSync(sourcePath)) {
    throw new Error('找不到指定的插件文件或目录')
  }

  const st = statSync(sourcePath)
  if (st.isDirectory()) {
    const files = await collectDirectoryFiles(sourcePath)
    const manifestBytes = files.get('manifest.json')
    if (!manifestBytes) {
      throw new Error('所选目录中未找到 manifest.json')
    }
    const rawManifest = JSON.parse(strFromU8(manifestBytes)) as Partial<PluginManifest>
    const manifest = normalizeManifest(rawManifest)
    return { sourceKind: 'directory', manifest, files }
  }

  const lower = sourcePath.toLowerCase()
  if (lower.endsWith('.json')) {
    const text = await readFile(sourcePath, 'utf-8')
    return parseBundleJsonPayload(text)
  }

  // Otherwise treat as ZIP archive (.tbplugin / .zip)
  const rawBuf = await readFile(sourcePath)
  let unzipped: Record<string, Uint8Array>
  try {
    unzipped = unzipSync(new Uint8Array(rawBuf))
  } catch {
    // Fallback: maybe user saved JSON bundle with .tbplugin extension
    const asText = rawBuf.toString('utf-8')
    if (asText.trim().startsWith('{')) {
      return parseBundleJsonPayload(asText)
    }
    throw new Error('无法解压该插件包，请确认是有效的 .tbplugin / .zip 或 .tbplugin.json 文件')
  }

  const rawEntries = Object.entries(unzipped).filter(([name]) => {
    const norm = name.replace(/\\/g, '/')
    if (norm.endsWith('/')) return false
    if (norm.startsWith('__MACOSX/') || norm.includes('/.DS_Store')) return false
    return true
  })

  if (rawEntries.length === 0) {
    throw new Error('插件压缩包为空')
  }

  // Locate manifest.json either at root or inside a single top-level directory
  let prefix = ''
  const hasRootManifest = rawEntries.some(([k]) => k.replace(/\\/g, '/') === 'manifest.json')
  if (!hasRootManifest) {
    const manifestEntry = rawEntries.find(([k]) => {
      const parts = k.replace(/\\/g, '/').split('/')
      return parts.length === 2 && parts[1] === 'manifest.json'
    })
    if (!manifestEntry) {
      throw new Error('插件包内未找到 manifest.json')
    }
    prefix = `${manifestEntry[0].replace(/\\/g, '/').split('/')[0]}/`
  }

  const files = new Map<string, Uint8Array>()
  for (const [rawName, data] of rawEntries) {
    const norm = rawName.replace(/\\/g, '/')
    if (prefix && !norm.startsWith(prefix)) continue
    const stripped = prefix ? norm.slice(prefix.length) : norm
    if (!stripped) continue
    const safeRel = assertSafeRelativeFile(stripped)
    files.set(safeRel, data)
  }

  const manifestBytes = files.get('manifest.json')
  if (!manifestBytes) {
    throw new Error('插件包缺少 manifest.json')
  }
  const rawManifest = JSON.parse(strFromU8(manifestBytes)) as Partial<PluginManifest>
  const manifest = normalizeManifest(rawManifest)
  validateRequiredFiles(manifest, files)

  return { sourceKind: 'zip', manifest, files }
}

async function installParsedPackage(payload: ParsedPackagePayload): Promise<PluginInstallResult> {
  const pluginsDir = getExternalPluginsDir()
  const targetDir = path.join(pluginsDir, payload.manifest.id)
  const normalizedBase = path.resolve(pluginsDir) + path.sep
  const normalizedTarget = path.resolve(targetDir)
  if (!normalizedTarget.startsWith(normalizedBase)) {
    throw new Error('插件安装目标路径非法')
  }

  // Remove any existing sibling folder(s) with the SAME manifest.id (e.g. legacy short folder
  // `node-file-hasher/` or `python-text-stats/` when updating to `ext-node-file-hasher/`)
  try {
    const existingEntries = await readdir(pluginsDir, { withFileTypes: true })
    for (const entry of existingEntries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const siblingDir = path.resolve(pluginsDir, entry.name)
      if (siblingDir === normalizedTarget || !siblingDir.startsWith(normalizedBase)) continue
      const brief = readManifestBrief(siblingDir)
      if (brief && brief.id.toLowerCase() === payload.manifest.id.toLowerCase()) {
        await rm(siblingDir, { recursive: true, force: true })
      }
    }
  } catch {
    // Proceed even if directory pre-scan fails
  }

  await rm(targetDir, { recursive: true, force: true })
  await mkdir(targetDir, { recursive: true })

  for (const [rel, data] of payload.files.entries()) {
    const safeRel = assertSafeRelativeFile(rel)
    const dest = path.resolve(targetDir, safeRel)
    if (!dest.startsWith(normalizedTarget + path.sep)) {
      throw new Error(`文件写入越界: ${safeRel}`)
    }
    await mkdir(path.dirname(dest), { recursive: true })
    await writeFile(dest, Buffer.from(data))
  }

  await scanExternalPlugins()
  return {
    ok: true,
    pluginId: payload.manifest.id,
    pluginName: payload.manifest.name,
    installedDir: targetDir
  }
}

export async function inspectPluginPackagePath(sourcePath: string): Promise<PluginPackagePreview> {
  try {
    const payload = await loadPackageFromPath(sourcePath)
    const snapshot = await scanExternalPlugins()
    const alreadyInstalled = snapshot.plugins.some((p) => p.id === payload.manifest.id)
    return {
      ok: true,
      sourceKind: payload.sourceKind,
      sourcePath,
      manifest: payload.manifest,
      files: Array.from(payload.files.keys()).sort(),
      alreadyInstalled
    }
  } catch (err) {
    return {
      ok: false,
      sourcePath,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export async function installPluginFromPath(sourcePath: string): Promise<PluginInstallResult> {
  try {
    const payload = await loadPackageFromPath(sourcePath)
    return await installParsedPackage(payload)
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export async function inspectPluginBundleText(rawText: string): Promise<PluginPackagePreview> {
  try {
    const payload = parseBundleJsonPayload(rawText)
    const snapshot = await scanExternalPlugins()
    const alreadyInstalled = snapshot.plugins.some((p) => p.id === payload.manifest.id)
    return {
      ok: true,
      sourceKind: 'json',
      manifest: payload.manifest,
      files: Array.from(payload.files.keys()).sort(),
      alreadyInstalled
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export async function installPluginFromBundleText(rawText: string): Promise<PluginInstallResult> {
  try {
    const payload = parseBundleJsonPayload(rawText)
    return await installParsedPackage(payload)
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export async function buildPluginZipBuffer(
  pluginId: string
): Promise<{ ok: boolean; buffer?: Buffer; defaultFileName?: string; error?: string }> {
  const snapshot = await scanExternalPlugins()
  const plugin = snapshot.plugins.find((p) => p.id === pluginId)
  if (!plugin || !plugin.dirPath) {
    return { ok: false, error: `未找到外部插件: ${pluginId}` }
  }

  const files = await collectDirectoryFiles(plugin.dirPath)
  const zipInput: Record<string, Uint8Array> = {}
  for (const [rel, data] of files.entries()) {
    zipInput[rel] = data
  }

  const zipped = zipSync(zipInput, { level: 6 })
  const safeVer = plugin.version.replace(/[^a-zA-Z0-9._-]/g, '') || '1.0.0'
  return {
    ok: true,
    buffer: Buffer.from(zipped),
    defaultFileName: `${plugin.id}-v${safeVer}.tbplugin`
  }
}

export function getExternalPluginDirById(pluginId: string): string | null {
  const safeId = sanitizePluginId(pluginId)
  if (!safeId) return null
  const lower = safeId.toLowerCase()
  const found = cachedPlugins.find(
    (p) => p.id === safeId || p.id.toLowerCase() === lower
  )
  if (found?.dirPath && existsSync(found.dirPath)) return found.dirPath
  const pluginsDir = getExternalPluginsDir()
  const direct = path.join(pluginsDir, safeId)
  if (existsSync(direct)) return direct
  try {
    for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      if (entry.name.toLowerCase() === lower) {
        return path.join(pluginsDir, entry.name)
      }
      const manifestPath = path.join(pluginsDir, entry.name, 'manifest.json')
      if (existsSync(manifestPath)) {
        try {
          const parsed = JSON.parse(readFileSync(manifestPath, 'utf-8')) as { id?: string }
          if (parsed.id && parsed.id.toLowerCase() === lower) {
            return path.join(pluginsDir, entry.name)
          }
        } catch {
          // ignore malformed manifest
        }
      }
    }
  } catch {
    // ignore fs read errors
  }
  return null
}

export async function uninstallExternalPlugin(
  pluginId: string
): Promise<{ ok: boolean; error?: string }> {
  const pluginsDir = getExternalPluginsDir()
  const normalizedBase = path.resolve(pluginsDir) + path.sep
  const matchingDirs: string[] = []

  try {
    const entries = await readdir(pluginsDir, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const folderPath = path.resolve(pluginsDir, entry.name)
      if (!folderPath.startsWith(normalizedBase)) continue
      const brief = readManifestBrief(folderPath)
      if (brief && brief.id.toLowerCase() === pluginId.toLowerCase()) {
        matchingDirs.push(folderPath)
      }
    }
  } catch {
    // Ignore scan failure
  }

  if (matchingDirs.length === 0) {
    const snapshot = await scanExternalPlugins()
    const plugin = snapshot.plugins.find((p) => p.id === pluginId)
    if (!plugin || !plugin.dirPath) {
      return { ok: false, error: `未找到外部插件: ${pluginId}` }
    }
    const resolved = path.resolve(plugin.dirPath)
    if (!resolved.startsWith(normalizedBase)) {
      return { ok: false, error: '非法插件目录，拒绝删除' }
    }
    matchingDirs.push(resolved)
  }

  for (const dir of matchingDirs) {
    await rm(dir, { recursive: true, force: true })
  }
  await cleanupPluginNodeDepsCache(pluginId)
  await scanExternalPlugins()
  return { ok: true }
}

async function runNodeScript(
  runId: string,
  scriptPath: string,
  cwd: string,
  input: Record<string, unknown>,
  onStream: (event: PythonStreamEvent) => void,
  extraEnv?: Record<string, string>,
  nodeModulesDir?: string
): Promise<ExternalPluginRunResult> {
  const startTime = Date.now()
  onStream({
    runId,
    stream: 'system',
    data: `▶ [node] ${path.basename(scriptPath)}\n`,
    timestamp: Date.now()
  })

  return await new Promise<ExternalPluginRunResult>((resolve) => {
    const nodeEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...(extraEnv ?? {}),
      ELECTRON_RUN_AS_NODE: '1'
    }
    if (nodeModulesDir) {
      nodeEnv.NODE_PATH = nodeEnv.NODE_PATH
        ? `${nodeModulesDir}${path.delimiter}${nodeEnv.NODE_PATH}`
        : nodeModulesDir
    }
    const bundledBinDir = getBundledBinDir()
    if (existsSync(bundledBinDir)) {
      const pathKey =
        Object.keys(nodeEnv).find((k) => k.toLowerCase() === 'path') ??
        (process.platform === 'win32' ? 'Path' : 'PATH')
      nodeEnv[pathKey] = nodeEnv[pathKey]
        ? `${bundledBinDir}${path.delimiter}${nodeEnv[pathKey]}`
        : bundledBinDir
    }

    const child = spawn(process.execPath, [scriptPath], {
      cwd,
      windowsHide: true,
      env: nodeEnv
    })

    const record = registerExternalChild(runId, child)
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const MAX_NODE_STDOUT_CHARS = 16 * 1024 * 1024
    const MAX_NODE_STDERR_CHARS = 2 * 1024 * 1024
    const timeoutMs = 600_000
    const timer = setTimeout(() => {
      timedOut = true
      cancelRun(runId)
    }, timeoutMs)

    child.stdout.setEncoding('utf-8')
    child.stdout.on('data', (chunk: string) => {
      stdout = appendCappedOutput(stdout, chunk, MAX_NODE_STDOUT_CHARS)
      onStream({ runId, stream: 'stdout', data: chunk, timestamp: Date.now() })
    })

    child.stderr.setEncoding('utf-8')
    child.stderr.on('data', (chunk: string) => {
      stderr = appendCappedOutput(stderr, chunk, MAX_NODE_STDERR_CHARS)
      onStream({ runId, stream: 'stderr', data: chunk, timestamp: Date.now() })
    })

    child.on('error', (err) => {
      clearTimeout(timer)
      unregisterExternalChild(runId)
      resolve({
        runId,
        ok: false,
        durationMs: Date.now() - startTime,
        stdout,
        stderr,
        engineUsed: 'node',
        error: err.message
      })
    })

    child.on('close', (code) => {
      clearTimeout(timer)
      unregisterExternalChild(runId)
      const ok = !record.cancelled && !timedOut && code === 0
      resolve({
        runId,
        ok,
        cancelled: record.cancelled && !timedOut,
        durationMs: Date.now() - startTime,
        stdout,
        stderr,
        engineUsed: 'node',
        result: ok ? extractStructuredResult(stdout) : undefined,
        error: timedOut
          ? `Node 插件执行超时（超过 ${Math.round(timeoutMs / 1000)}s）`
          : record.cancelled
            ? '任务已被手动中止'
            : code !== 0
              ? stderr.trim() || `Node 插件异常退出 (code: ${code})`
              : undefined
      })
    })

    child.stdin.write(JSON.stringify(input), 'utf-8')
    child.stdin.end()
  })
}

export function getCachedExternalPluginById(pluginId: string): PluginManifest | null {
  return cachedPlugins.find((item) => item.id === pluginId) ?? null
}

export function getCachedExternalPlugins(): PluginManifest[] {
  return cachedPlugins
}

export async function runExternalPlugin(
  request: ExternalPluginRunRequest,
  onStream: (event: PythonStreamEvent) => void
): Promise<ExternalPluginRunResult> {
  if (cachedPlugins.length === 0) {
    await scanExternalPlugins()
  }

  const plugin = cachedPlugins.find((item) => item.id === request.pluginId)
  if (!plugin || !plugin.dirPath) {
    return {
      runId: request.runId,
      ok: false,
      durationMs: 0,
      stdout: '',
      stderr: '',
      error: `未找到外部插件: ${request.pluginId}，请点击刷新插件后重试`
    }
  }

  const requestedAiProfileId =
    request.aiProfileId ||
    (typeof request.input?.__aiProfileId === 'string' && request.input.__aiProfileId.trim()
      ? request.input.__aiProfileId.trim()
      : typeof request.input?.aiProfileId === 'string' && request.input.aiProfileId.trim()
        ? request.input.aiProfileId.trim()
        : undefined)

  // Security boundary: ONLY inject TOOLBOX_AI_* env vars (including API Key) for plugins
  // that explicitly declare `usesAi: true` in manifest.json.
  const aiEnv = plugin.usesAi ? buildPluginAiEnv(requestedAiProfileId) : undefined

  // Intercept one-shot script stdout lines for live pet notifications/reactions:
  //   __TOOLBOX_EVENT__:{"type":"pet.notify",...}
  //   __TOOLBOX_PET_NOTIFY__:{...}
  let petStdoutBuf = ''
  const handleOneShotPetLine = (line: string): void => {
    const parsed = parseOneShotPetEventLine(line)
    if (!parsed) return
    if (parsed.kind === 'notify') {
      notifyPetFromPlugin({
        ...parsed.request,
        pluginId: plugin.id,
        pluginName:
          typeof parsed.request.pluginName === 'string' && parsed.request.pluginName.trim()
            ? parsed.request.pluginName.trim()
            : plugin.name
      })
    } else if (parsed.kind === 'react') {
      reactPetFromPlugin({
        ...parsed.request,
        pluginId: plugin.id
      })
    }
  }
  const wrappedOnStream = (event: PythonStreamEvent): void => {
    if (event.stream === 'stdout' && event.data) {
      const { lines, rest } = splitNdjsonBuffer(petStdoutBuf, event.data)
      petStdoutBuf = rest
      for (const line of lines) {
        handleOneShotPetLine(line)
      }
    }
    onStream(event)
  }
  const flushAndHandleResultPetNotify = (result: unknown): void => {
    if (petStdoutBuf.trim()) {
      handleOneShotPetLine(petStdoutBuf)
      petStdoutBuf = ''
    }
    const petReq = extractPetNotifyFromScriptResult(result)
    if (petReq) {
      notifyPetFromPlugin({
        ...petReq,
        pluginId: plugin.id,
        pluginName:
          typeof petReq.pluginName === 'string' && petReq.pluginName.trim()
            ? petReq.pluginName.trim()
            : plugin.name
      })
    }
  }

  try {
    if (plugin.runtime === 'python' && (request.scriptOverride || plugin.pythonScript)) {
      const scriptPath = resolveSafeScript(
        plugin.dirPath,
        request.scriptOverride || plugin.pythonScript!
      )
      const res = await runPython(
        {
          runId: request.runId,
          scriptPath,
          cwd: plugin.dirPath,
          input: request.input,
          engine: request.engine ?? 'auto',
          extraEnv: aiEnv
        },
        wrappedOnStream
      )
      if (res.ok) {
        flushAndHandleResultPetNotify(res.result)
      } else if (petStdoutBuf.trim()) {
        handleOneShotPetLine(petStdoutBuf)
        petStdoutBuf = ''
      }
      return {
        runId: res.runId,
        ok: res.ok,
        cancelled: res.cancelled,
        durationMs: res.durationMs,
        stdout: res.stdout,
        stderr: res.stderr,
        result: res.result,
        error: res.error,
        engineUsed: res.engineUsed
      }
    }

    if (plugin.runtime === 'node' && (request.scriptOverride || plugin.nodeScript)) {
      const scriptPath = resolveSafeScript(
        plugin.dirPath,
        request.scriptOverride || plugin.nodeScript!
      )
      const depsRes = await ensureNodePluginDependencies({
        pluginId: plugin.id,
        pluginDir: plugin.dirPath,
        manifestDeps: plugin.nodeDependencies,
        runId: request.runId,
        onStream
      })
      if (!depsRes.ok) {
        return {
          runId: request.runId,
          ok: false,
          cancelled: depsRes.cancelled,
          durationMs: 0,
          stdout: '',
          stderr: depsRes.error || '',
          engineUsed: 'node',
          error: depsRes.error || 'Node 插件依赖安装失败'
        }
      }
      const res = await runNodeScript(
        request.runId,
        scriptPath,
        plugin.dirPath,
        request.input,
        wrappedOnStream,
        aiEnv,
        depsRes.nodeModulesDir
      )
      if (res.ok) {
        flushAndHandleResultPetNotify(res.result)
      } else if (petStdoutBuf.trim()) {
        handleOneShotPetLine(petStdoutBuf)
        petStdoutBuf = ''
      }
      return res
    }

    return {
      runId: request.runId,
      ok: false,
      durationMs: 0,
      stdout: '',
      stderr: '',
      error: '该外部插件未配置可执行的 pythonScript 或 nodeScript'
    }
  } catch (err) {
    return {
      runId: request.runId,
      ok: false,
      durationMs: 0,
      stdout: '',
      stderr: '',
      error: err instanceof Error ? err.message : String(err)
    }
  }
}
