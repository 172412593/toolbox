import { app } from 'electron'
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import {
  accessSync,
  constants as fsConstants,
  createReadStream,
  createWriteStream,
  existsSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { mkdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { compareSemver } from '@shared/semver'
import type { UpdateStatusSnapshot } from '@shared/types'

export const DEFAULT_UPDATE_SERVER_URL = 'http://43.136.137.164:17890'
const LEGACY_DEFAULT_SERVER_URLS = new Set(['http://172.168.1.52:17890'])
const UPDATER_CONFIG_VERSION = 2
const CHECK_INTERVAL_MS = 60_000

interface RemoteArtifact {
  fileName: string
  url: string
  sizeBytes: number
  sha256?: string
  electronMajor?: number
  electronVersion?: string
  minFullVersion?: string
  requiredBins?: string[]
}

interface RemoteReleaseManifest {
  version: string
  publishedAt?: string
  notes?: string
  updateMode?: 'full' | 'patch'
  forceFull?: boolean
  minFullVersion?: string
  requiredBins?: string[]
  artifacts?: {
    setup?: RemoteArtifact
    portable?: RemoteArtifact
    patch?: RemoteArtifact
    dmg?: RemoteArtifact
    zip?: RemoteArtifact
  }
  latestFull?: {
    version: string
    publishedAt?: string
    artifacts?: {
      setup?: RemoteArtifact
      portable?: RemoteArtifact
      dmg?: RemoteArtifact
      zip?: RemoteArtifact
    }
  } | null
}

interface PersistedUpdaterConfig {
  serverUrl: string
  autoDownload: boolean
  configVersion?: number
}

let statusListener: ((snapshot: UpdateStatusSnapshot) => void) | null = null
let intervalHandle: NodeJS.Timeout | null = null
let startupHandle: NodeJS.Timeout | null = null
let checkInFlight = false
let downloadInFlight = false
let lastRemoteManifest: RemoteReleaseManifest | null = null

let config: PersistedUpdaterConfig = {
  serverUrl: DEFAULT_UPDATE_SERVER_URL,
  autoDownload: true,
  configVersion: UPDATER_CONFIG_VERSION
}

let snapshot: UpdateStatusSnapshot = {
  currentVersion: '0.1.0',
  serverUrl: DEFAULT_UPDATE_SERVER_URL,
  defaultServerUrl: DEFAULT_UPDATE_SERVER_URL,
  autoDownload: true,
  checkIntervalSeconds: CHECK_INTERVAL_MS / 1000,
  state: 'idle'
}

function getConfigPath(): string {
  return path.join(app.getPath('userData'), 'updater-config.json')
}

function loadConfig(): void {
  let migrated = false
  try {
    const p = getConfigPath()
    if (existsSync(p)) {
      const parsed = JSON.parse(readFileSync(p, 'utf-8')) as Partial<PersistedUpdaterConfig>
      const parsedVersion = typeof parsed.configVersion === 'number' ? parsed.configVersion : 1
      if (parsed.serverUrl && typeof parsed.serverUrl === 'string') {
        const cleaned = parsed.serverUrl.trim().replace(/\/+$/, '')
        if (parsedVersion < UPDATER_CONFIG_VERSION && LEGACY_DEFAULT_SERVER_URLS.has(cleaned)) {
          config.serverUrl = DEFAULT_UPDATE_SERVER_URL
          migrated = true
        } else if (cleaned) {
          config.serverUrl = cleaned
        }
      }
      if (typeof parsed.autoDownload === 'boolean') {
        config.autoDownload = parsed.autoDownload
      }
      if (parsedVersion < UPDATER_CONFIG_VERSION) {
        config.configVersion = UPDATER_CONFIG_VERSION
        migrated = true
      }
    }
  } catch {
    // Keep defaults
  }
  if (migrated) {
    saveConfig()
  }
  snapshot = {
    ...snapshot,
    currentVersion: app.getVersion(),
    serverUrl: config.serverUrl,
    autoDownload: config.autoDownload
  }
}

function saveConfig(): void {
  try {
    writeFileSync(getConfigPath(), JSON.stringify(config, null, 2), 'utf-8')
  } catch {
    // Ignore disk write failure
  }
}

function emitStatus(patch: Partial<UpdateStatusSnapshot>): UpdateStatusSnapshot {
  snapshot = {
    ...snapshot,
    ...patch,
    currentVersion: app.getVersion(),
    serverUrl: config.serverUrl,
    defaultServerUrl: DEFAULT_UPDATE_SERVER_URL,
    autoDownload: config.autoDownload,
    checkIntervalSeconds: CHECK_INTERVAL_MS / 1000
  }
  statusListener?.(snapshot)
  return snapshot
}

function fileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (c) => hash.update(c))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

function fetchJson<T>(urlStr: string, timeoutMs = 8000): Promise<T> {
  return new Promise((resolve, reject) => {
    const target = new URL(urlStr)
    const client = target.protocol === 'https:' ? https : http

    const req = client.get(target, { timeout: timeoutMs }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume()
        fetchJson<T>(new URL(res.headers.location, target).toString(), timeoutMs)
          .then(resolve)
          .catch(reject)
        return
      }

      if (res.statusCode !== 200) {
        res.resume()
        reject(new Error(`更新服务器响应 HTTP ${res.statusCode}`))
        return
      }

      let raw = ''
      res.setEncoding('utf-8')
      res.on('data', (chunk) => {
        raw += chunk
      })
      res.on('end', () => {
        try {
          resolve(JSON.parse(raw) as T)
        } catch (err) {
          reject(new Error(`更新清单解析失败: ${err instanceof Error ? err.message : String(err)}`))
        }
      })
    })

    req.on('timeout', () => {
      req.destroy(new Error('连接更新服务器超时'))
    })
    req.on('error', (err) => reject(err))
  })
}

function hasAllRequiredBins(requiredBins?: string[]): boolean {
  if (!Array.isArray(requiredBins) || requiredBins.length === 0) return true
  const binDir = path.join(process.resourcesPath, 'bin')
  for (const name of requiredBins) {
    const clean = String(name || '').trim()
    if (!clean) continue
    const exeName = process.platform === 'win32' && !clean.endsWith('.exe') ? `${clean}.exe` : clean
    if (!existsSync(path.join(binDir, exeName))) {
      return false
    }
  }
  return true
}

function canApplyAsarPatch(patch: RemoteArtifact, manifest: RemoteReleaseManifest): boolean {
  if (!app.isPackaged) return false
  if (process.env.PORTABLE_EXECUTABLE_FILE) return false
  if (manifest.forceFull || manifest.updateMode === 'full') return false

  const minFullVersion = manifest.minFullVersion || patch.minFullVersion
  if (minFullVersion && compareSemver(app.getVersion(), minFullVersion) < 0) {
    return false
  }

  const requiredBins = manifest.requiredBins || patch.requiredBins
  if (!hasAllRequiredBins(requiredBins)) {
    return false
  }

  const asarPath = path.join(process.resourcesPath, 'app.asar')
  if (!existsSync(asarPath)) return false

  const localMajor =
    Number.parseInt(String(process.versions.electron || '0').split('.')[0], 10) || 0
  if (patch.electronMajor && localMajor && patch.electronMajor !== localMajor) {
    return false
  }

  try {
    accessSync(process.resourcesPath, fsConstants.W_OK)
    return true
  } catch {
    return false
  }
}

function pickPreferredArtifact(
  manifest: RemoteReleaseManifest
): {
  kind: 'setup' | 'portable' | 'patch' | 'dmg' | 'zip'
  artifact: RemoteArtifact
  targetVersion: string
} | null {
  const patch = manifest.artifacts?.patch
  if (patch && canApplyAsarPatch(patch, manifest)) {
    return { kind: 'patch', artifact: patch, targetVersion: manifest.version }
  }

  if (process.platform === 'darwin') {
    const macZip = manifest.artifacts?.zip
    const macDmg = manifest.artifacts?.dmg
    if (macZip) return { kind: 'zip', artifact: macZip, targetVersion: manifest.version }
    if (macDmg) return { kind: 'dmg', artifact: macDmg, targetVersion: manifest.version }

    const full = manifest.latestFull
    if (full?.artifacts && compareSemver(full.version, app.getVersion()) >= 0) {
      if (full.artifacts.zip) return { kind: 'zip', artifact: full.artifacts.zip, targetVersion: full.version }
      if (full.artifacts.dmg) return { kind: 'dmg', artifact: full.artifacts.dmg, targetVersion: full.version }
    }
    return null
  }

  const isPortable = Boolean(process.env.PORTABLE_EXECUTABLE_FILE)
  const setup = manifest.artifacts?.setup
  const portable = manifest.artifacts?.portable

  if (isPortable) {
    if (portable) return { kind: 'portable', artifact: portable, targetVersion: manifest.version }
    if (setup) return { kind: 'setup', artifact: setup, targetVersion: manifest.version }
  } else {
    if (setup) return { kind: 'setup', artifact: setup, targetVersion: manifest.version }
    if (portable) return { kind: 'portable', artifact: portable, targetVersion: manifest.version }
  }

  // Fallback to newest full installer when latest is patch-only but this install requires full upgrade
  // (e.g. missing newly bundled native binaries like pnpm.exe, or currentVersion < minFullVersion)
  const full = manifest.latestFull
  if (full?.artifacts && compareSemver(full.version, app.getVersion()) >= 0) {
    const fullSetup = full.artifacts.setup
    const fullPortable = full.artifacts.portable
    if (isPortable) {
      if (fullPortable) return { kind: 'portable', artifact: fullPortable, targetVersion: full.version }
      if (fullSetup) return { kind: 'setup', artifact: fullSetup, targetVersion: full.version }
    } else {
      if (fullSetup) return { kind: 'setup', artifact: fullSetup, targetVersion: full.version }
      if (fullPortable) return { kind: 'portable', artifact: fullPortable, targetVersion: full.version }
    }
  }

  return null
}

function streamDownloadWithSha(
  urlStr: string,
  destPartPath: string,
  expectedBytes: number,
  onProgress: (downloaded: number, total: number) => void
): Promise<{ sha256: string; sizeBytes: number }> {
  return new Promise((resolve, reject) => {
    const target = new URL(urlStr)
    const client = target.protocol === 'https:' ? https : http

    const req = client.get(target, { timeout: 30_000 }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume()
        streamDownloadWithSha(
          new URL(res.headers.location, target).toString(),
          destPartPath,
          expectedBytes,
          onProgress
        )
          .then(resolve)
          .catch(reject)
        return
      }

      if (res.statusCode !== 200) {
        res.resume()
        reject(new Error(`下载失败: HTTP ${res.statusCode}`))
        return
      }

      const headerLen = Number(res.headers['content-length'] || 0)
      const total = headerLen > 0 ? headerLen : expectedBytes
      let downloaded = 0
      let lastEmit = 0
      const hash = crypto.createHash('sha256')
      const out = createWriteStream(destPartPath)

      res.on('data', (chunk: Buffer) => {
        downloaded += chunk.length
        hash.update(chunk)
        const now = Date.now()
        if (now - lastEmit >= 150) {
          lastEmit = now
          onProgress(downloaded, total)
        }
      })

      res.pipe(out)

      out.on('finish', () => {
        onProgress(downloaded, total)
        resolve({ sha256: hash.digest('hex'), sizeBytes: downloaded })
      })

      out.on('error', (err) => {
        res.destroy()
        reject(err)
      })
      res.on('error', (err) => {
        out.destroy()
        reject(err)
      })
    })

    req.on('timeout', () => req.destroy(new Error('下载更新包超时')))
    req.on('error', reject)
  })
}

export function getUpdateStatus(): UpdateStatusSnapshot {
  return {
    ...snapshot,
    currentVersion: app.getVersion(),
    serverUrl: config.serverUrl,
    autoDownload: config.autoDownload
  }
}

export async function downloadAvailableUpdate(): Promise<UpdateStatusSnapshot> {
  if (downloadInFlight) return snapshot
  if (!lastRemoteManifest) {
    return await checkForUpdates({ manual: true })
  }

  const picked = pickPreferredArtifact(lastRemoteManifest)
  if (!picked) {
    return emitStatus({
      state: 'error',
      error: '服务端未提供适用于 Windows 的安装包'
    })
  }

  downloadInFlight = true
  const updatesDir = path.join(app.getPath('userData'), 'pending-updates')
  await mkdir(updatesDir, { recursive: true })
  const finalPath = path.join(updatesDir, picked.artifact.fileName)
  const partPath = `${finalPath}.part`

  try {
    // Reuse already-downloaded file if SHA-256 matches
    if (existsSync(finalPath)) {
      const st = await stat(finalPath)
      const sizeOk = !picked.artifact.sizeBytes || st.size === picked.artifact.sizeBytes
      const shaOk =
        !picked.artifact.sha256 || (await fileSha256(finalPath)) === picked.artifact.sha256
      if (sizeOk && shaOk) {
        return emitStatus({
          state: 'ready',
          latestVersion: picked.targetVersion,
          releaseNotes: lastRemoteManifest.notes,
          publishedAt: lastRemoteManifest.publishedAt,
          artifactKind: picked.kind,
          artifactName: picked.artifact.fileName,
          totalBytes: st.size,
          downloadedBytes: st.size,
          downloadPercent: 100,
          downloadedPath: finalPath,
          requiresRestart: true,
          error: undefined
        })
      }
    }

    emitStatus({
      state: 'downloading',
      latestVersion: picked.targetVersion,
      releaseNotes: lastRemoteManifest.notes,
      publishedAt: lastRemoteManifest.publishedAt,
      artifactKind: picked.kind,
      artifactName: picked.artifact.fileName,
      totalBytes: picked.artifact.sizeBytes,
      downloadedBytes: 0,
      downloadPercent: 0,
      requiresRestart: false,
      error: undefined
    })

    const downloadUrl = new URL(picked.artifact.url, `${config.serverUrl}/`).toString()
    const { sha256, sizeBytes } = await streamDownloadWithSha(
      downloadUrl,
      partPath,
      picked.artifact.sizeBytes,
      (downloaded, total) => {
        const pct = total > 0 ? Math.min(99, Math.round((downloaded / total) * 100)) : 0
        emitStatus({
          state: 'downloading',
          totalBytes: total,
          downloadedBytes: downloaded,
          downloadPercent: pct
        })
      }
    )

    if (picked.artifact.sha256 && sha256.toLowerCase() !== picked.artifact.sha256.toLowerCase()) {
      await unlink(partPath).catch(() => undefined)
      throw new Error('下载的更新包 SHA-256 校验不匹配，已自动丢弃')
    }

    await unlink(finalPath).catch(() => undefined)
    await rename(partPath, finalPath)

    return emitStatus({
      state: 'ready',
      latestVersion: picked.targetVersion,
      releaseNotes: lastRemoteManifest.notes,
      publishedAt: lastRemoteManifest.publishedAt,
      artifactKind: picked.kind,
      artifactName: picked.artifact.fileName,
      totalBytes: sizeBytes,
      downloadedBytes: sizeBytes,
      downloadPercent: 100,
      downloadedPath: finalPath,
      requiresRestart: true,
      error: undefined
    })
  } catch (err) {
    await unlink(partPath).catch(() => undefined)
    return emitStatus({
      state: 'error',
      error: err instanceof Error ? err.message : String(err)
    })
  } finally {
    downloadInFlight = false
  }
}

export async function checkForUpdates(opts?: {
  manual?: boolean
}): Promise<UpdateStatusSnapshot> {
  if (checkInFlight || downloadInFlight) return snapshot

  const baseUrl = config.serverUrl.trim().replace(/\/+$/, '')
  if (!baseUrl) {
    return emitStatus({ state: 'error', error: '未配置更新服务器地址' })
  }

  checkInFlight = true
  const prevReadyVersion = snapshot.state === 'ready' ? snapshot.latestVersion : null

  if (opts?.manual || snapshot.state !== 'ready') {
    emitStatus({ state: 'checking', error: undefined })
  }

  try {
    const currentVersion = app.getVersion()
    const remote = await fetchJson<RemoteReleaseManifest>(
      `${baseUrl}/api/latest.json?platform=${encodeURIComponent(process.platform)}&arch=${encodeURIComponent(process.arch)}&currentVersion=${encodeURIComponent(currentVersion)}`
    )
    if (!remote?.version) {
      throw new Error('更新清单缺少 version 字段')
    }

    lastRemoteManifest = remote
    const now = Date.now()
    const missingBins =
      app.isPackaged &&
      !process.env.PORTABLE_EXECUTABLE_FILE &&
      !hasAllRequiredBins(remote.requiredBins)

    if (compareSemver(remote.version, currentVersion) <= 0 && !missingBins) {
      return emitStatus({
        state: 'up-to-date',
        latestVersion: remote.version,
        releaseNotes: remote.notes,
        publishedAt: remote.publishedAt,
        lastCheckedAt: now,
        requiresRestart: false,
        error: undefined
      })
    }

    const picked = pickPreferredArtifact(remote)
    if (!picked) {
      // Patch-only release when current runtime requires a full installer (e.g. Portable or Electron major upgrade)
      return emitStatus({
        state: 'up-to-date',
        latestVersion: currentVersion,
        lastCheckedAt: now,
        requiresRestart: false,
        error: undefined
      })
    }

    // Already downloaded and waiting for restart for this exact version & artifact
    if (
      prevReadyVersion === picked.targetVersion &&
      snapshot.artifactKind === picked.kind &&
      snapshot.downloadedPath &&
      path.basename(snapshot.downloadedPath) === picked.artifact.fileName &&
      existsSync(snapshot.downloadedPath)
    ) {
      return emitStatus({
        state: 'ready',
        latestVersion: picked.targetVersion,
        releaseNotes: remote.notes,
        publishedAt: remote.publishedAt,
        lastCheckedAt: now,
        requiresRestart: true,
        error: undefined
      })
    }

    emitStatus({
      state: 'available',
      latestVersion: picked.targetVersion,
      releaseNotes: remote.notes,
      publishedAt: remote.publishedAt,
      artifactKind: picked.kind,
      artifactName: picked.artifact.fileName,
      totalBytes: picked.artifact.sizeBytes,
      lastCheckedAt: now,
      requiresRestart: false,
      error: undefined
    })

    checkInFlight = false
    if (config.autoDownload) {
      return await downloadAvailableUpdate()
    }
    return snapshot
  } catch (err) {
    // Keep ready state intact if a background poll fails after update is already downloaded
    if (prevReadyVersion && snapshot.downloadedPath && existsSync(snapshot.downloadedPath)) {
      return emitStatus({ state: 'ready', lastCheckedAt: Date.now() })
    }
    return emitStatus({
      state: 'error',
      lastCheckedAt: Date.now(),
      error: err instanceof Error ? err.message : String(err)
    })
  } finally {
    checkInFlight = false
  }
}

export async function updateConfig(patch: {
  serverUrl?: string
  autoDownload?: boolean
}): Promise<UpdateStatusSnapshot> {
  if (typeof patch.serverUrl === 'string') {
    const cleaned = patch.serverUrl.trim().replace(/\/+$/, '')
    config.serverUrl = cleaned || DEFAULT_UPDATE_SERVER_URL
  }
  if (typeof patch.autoDownload === 'boolean') {
    config.autoDownload = patch.autoDownload
  }
  saveConfig()
  return emitStatus({
    serverUrl: config.serverUrl,
    autoDownload: config.autoDownload
  })
}

const WINDOWS_UPDATER_VBS = [
  'Set sh = CreateObject("WScript.Shell")',
  'ps = sh.ExpandEnvironmentStrings("%TOOLBOX_UPDATE_PS%")',
  'sh.Run "powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File """ & ps & """", 0, False'
].join('\r\n')

const WINDOWS_UPDATER_PS1 = [
  '$ErrorActionPreference = "SilentlyContinue"',
  '$logPath = Join-Path $env:TEMP "toolbox-last-update.log"',
  'function Write-Log([string]$msg) {',
  '  $ts = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")',
  '  Add-Content -LiteralPath $logPath -Value "[$ts] $msg" -Encoding UTF8 -ErrorAction SilentlyContinue',
  '}',
  'try {',
  '  $cfgPath = $env:TOOLBOX_UPDATE_CFG',
  '  $vbsPath = $env:TOOLBOX_UPDATE_VBS',
  '  if (-not $cfgPath -or -not (Test-Path -LiteralPath $cfgPath)) {',
  '    Write-Log "Missing config file: $cfgPath"',
  '    exit 1',
  '  }',
  '  $raw = [System.IO.File]::ReadAllText($cfgPath, [System.Text.Encoding]::UTF8)',
  '  $cfg = ConvertFrom-Json -InputObject $raw',
  '  Write-Log ("Start update mode=" + $cfg.mode + " oldPid=" + $cfg.oldPid)',
  '  $oldPid = [int]$cfg.oldPid',
  '  if ($oldPid -gt 0) {',
  '    $deadline = (Get-Date).AddSeconds(15)',
  '    while ((Get-Date) -lt $deadline) {',
  '      if (-not (Get-Process -Id $oldPid -ErrorAction SilentlyContinue)) { break }',
  '      Start-Sleep -Milliseconds 300',
  '    }',
  '    if (Get-Process -Id $oldPid -ErrorAction SilentlyContinue) {',
  '      Write-Log "Force stopping lingering pid $oldPid"',
  '      Stop-Process -Id $oldPid -Force -ErrorAction SilentlyContinue',
  '      Start-Sleep -Milliseconds 600',
  '    }',
  '  }',
  '  if ($cfg.mode -eq "patch" -and $cfg.resourcesDir -and $cfg.appExe) {',
  '    $extractDir = Join-Path $env:TEMP ("toolbox_patch_ext_" + [guid]::NewGuid().ToString("N"))',
  '    $asarTarget = Join-Path $cfg.resourcesDir "app.asar"',
  '    $asarBak = Join-Path $cfg.resourcesDir "app.asar.bak"',
  '    try {',
  '      Add-Type -AssemblyName System.IO.Compression.FileSystem',
  '      [System.IO.Compression.ZipFile]::ExtractToDirectory($cfg.pkgPath, $extractDir)',
  '      $newAsar = Join-Path $extractDir "app.asar"',
  '      if (-not (Test-Path -LiteralPath $newAsar)) { throw "Patch zip missing app.asar" }',
  '      if (Test-Path -LiteralPath $asarTarget) {',
  '        Copy-Item -LiteralPath $asarTarget -Destination $asarBak -Force -ErrorAction SilentlyContinue',
  '      }',
  '      $swapped = $false',
  '      for ($i = 0; $i -lt 30; $i++) {',
  '        try {',
  '          Copy-Item -LiteralPath $newAsar -Destination $asarTarget -Force -ErrorAction Stop',
  '          $swapped = $true',
  '          break',
  '        } catch {',
  '          Start-Sleep -Milliseconds 300',
  '        }',
  '      }',
  '      if (-not $swapped) { throw "Failed to replace resources/app.asar" }',
  '      $newPlugins = Join-Path $extractDir "default-plugins"',
  '      $dstPlugins = Join-Path $cfg.resourcesDir "default-plugins"',
  '      if (Test-Path -LiteralPath $newPlugins) {',
  '        if (-not (Test-Path -LiteralPath $dstPlugins)) {',
  '          New-Item -ItemType Directory -Path $dstPlugins -Force | Out-Null',
  '        }',
  '        Get-ChildItem -LiteralPath $newPlugins -Directory | ForEach-Object {',
  '          $dstSub = Join-Path $dstPlugins $_.Name',
  '          if (Test-Path -LiteralPath $dstSub) {',
  '            Remove-Item -LiteralPath $dstSub -Recurse -Force -ErrorAction SilentlyContinue',
  '          }',
  '          Copy-Item -LiteralPath $_.FullName -Destination $dstSub -Recurse -Force -ErrorAction SilentlyContinue',
  '        }',
  '      }',
  '      Remove-Item -LiteralPath $asarBak -Force -ErrorAction SilentlyContinue',
  '      Remove-Item -LiteralPath $cfg.pkgPath -Force -ErrorAction SilentlyContinue',
  '      Write-Log "Patch applied successfully"',
  '    } catch {',
  '      Write-Log ("Patch failed, rolling back: " + $_.Exception.Message)',
  '      if (Test-Path -LiteralPath $asarBak) {',
  '        Copy-Item -LiteralPath $asarBak -Destination $asarTarget -Force -ErrorAction SilentlyContinue',
  '      }',
  '    } finally {',
  '      if (Test-Path -LiteralPath $extractDir) {',
  '        Remove-Item -LiteralPath $extractDir -Recurse -Force -ErrorAction SilentlyContinue',
  '      }',
  '    }',
  '    Start-Sleep -Milliseconds 300',
  '    if (Test-Path -LiteralPath $cfg.appExe) {',
  '      Start-Process -FilePath $cfg.appExe',
  '    }',
  '  } elseif ($cfg.mode -eq "portable" -and $cfg.portableTarget) {',
  '    $copied = $false',
  '    for ($i = 0; $i -lt 25; $i++) {',
  '      try {',
  '        Copy-Item -LiteralPath $cfg.pkgPath -Destination $cfg.portableTarget -Force -ErrorAction Stop',
  '        $copied = $true',
  '        break',
  '      } catch {',
  '        Start-Sleep -Milliseconds 400',
  '      }',
  '    }',
  '    Write-Log ("Portable copy ok=" + $copied)',
  '    if ($copied) {',
  '      Start-Process -FilePath $cfg.portableTarget',
  '      Remove-Item -LiteralPath $cfg.pkgPath -Force -ErrorAction SilentlyContinue',
  '    } else {',
  '      Start-Process -FilePath $cfg.pkgPath',
  '    }',
  '  } elseif ($cfg.mode -eq "setup" -and $cfg.installDir -and $cfg.appExe) {',
  '    # NSIS requires /D=path to be the final unquoted token',
  '    $argStr = "/S /D=" + $cfg.installDir',
  '    Write-Log ("Running NSIS setup: " + $cfg.pkgPath + " " + $argStr)',
  '    $p = Start-Process -FilePath $cfg.pkgPath -ArgumentList $argStr -PassThru -Wait',
  '    Write-Log ("NSIS exit code=" + $p.ExitCode)',
  '    Start-Sleep -Milliseconds 600',
  '    if (Test-Path -LiteralPath $cfg.appExe) {',
  '      Start-Process -FilePath $cfg.appExe',
  '    }',
  '    Remove-Item -LiteralPath $cfg.pkgPath -Force -ErrorAction SilentlyContinue',
  '  } else {',
  '    Write-Log ("Launching installer directly: " + $cfg.pkgPath)',
  '    Start-Process -FilePath $cfg.pkgPath',
  '  }',
  '} catch {',
  '  Write-Log ("Updater exception: " + $_.Exception.Message)',
  '} finally {',
  '  if ($env:TOOLBOX_UPDATE_CFG) { Remove-Item -LiteralPath $env:TOOLBOX_UPDATE_CFG -Force -ErrorAction SilentlyContinue }',
  '  if ($env:TOOLBOX_UPDATE_VBS) { Remove-Item -LiteralPath $env:TOOLBOX_UPDATE_VBS -Force -ErrorAction SilentlyContinue }',
  '  Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue',
  '}'
].join('\r\n')

const MACOS_UPDATER_SH = [
  '#!/bin/sh',
  'LOG_PATH="/tmp/toolbox-last-update.log"',
  'log() { echo "[$(date "+%Y-%m-%d %H:%M:%S")] $1" >> "$LOG_PATH"; }',
  'OLD_PID="$TOOLBOX_OLD_PID"',
  'MODE="$TOOLBOX_UPDATE_MODE"',
  'PKG_PATH="$TOOLBOX_PKG_PATH"',
  'RES_DIR="$TOOLBOX_RESOURCES_DIR"',
  'APP_BUNDLE="$TOOLBOX_APP_BUNDLE"',
  'SELF_SH="$0"',
  'log "macOS update start mode=$MODE oldPid=$OLD_PID bundle=$APP_BUNDLE"',
  'i=0',
  'while [ "$i" -lt 50 ]; do',
  '  if [ -n "$OLD_PID" ] && ! kill -0 "$OLD_PID" 2>/dev/null; then break; fi',
  '  sleep 0.3',
  '  i=$((i + 1))',
  'done',
  'if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then',
  '  kill -9 "$OLD_PID" 2>/dev/null || true',
  '  sleep 0.5',
  'fi',
  'if [ "$MODE" = "patch" ] && [ -n "$RES_DIR" ] && [ -d "$APP_BUNDLE" ]; then',
  '  EXT_DIR="$(mktemp -d /tmp/toolbox_patch_XXXXXX)"',
  '  ASAR_DST="$RES_DIR/app.asar"',
  '  ASAR_BAK="$RES_DIR/app.asar.bak"',
  '  if unzip -oq "$PKG_PATH" -d "$EXT_DIR" && [ -f "$EXT_DIR/app.asar" ]; then',
  '    [ -f "$ASAR_DST" ] && cp -f "$ASAR_DST" "$ASAR_BAK" 2>/dev/null || true',
  '    if cp -f "$EXT_DIR/app.asar" "$ASAR_DST"; then',
  '      if [ -d "$EXT_DIR/default-plugins" ]; then',
  '        mkdir -p "$RES_DIR/default-plugins"',
  '        cp -Rf "$EXT_DIR/default-plugins/." "$RES_DIR/default-plugins/" 2>/dev/null || true',
  '      fi',
  '      rm -f "$ASAR_BAK" "$PKG_PATH" 2>/dev/null || true',
  '      xattr -cr "$APP_BUNDLE" 2>/dev/null || true',
  '      log "macOS patch applied successfully"',
  '    else',
  '      log "macOS patch swap failed, rolling back"',
  '      [ -f "$ASAR_BAK" ] && mv -f "$ASAR_BAK" "$ASAR_DST" 2>/dev/null || true',
  '    fi',
  '  else',
  '    log "macOS patch unzip failed"',
  '  fi',
  '  rm -rf "$EXT_DIR" 2>/dev/null || true',
  '  open -n "$APP_BUNDLE" 2>/dev/null || true',
  'elif [ "$MODE" = "zip" ] && [ -d "$APP_BUNDLE" ] && [ -w "$(dirname "$APP_BUNDLE")" ]; then',
  '  EXT_DIR="$(mktemp -d /tmp/toolbox_maczip_XXXXXX)"',
  '  if ditto -xk "$PKG_PATH" "$EXT_DIR"; then',
  '    NEW_APP="$(find "$EXT_DIR" -maxdepth 2 -name "*.app" -type d | head -n 1)"',
  '    if [ -n "$NEW_APP" ] && [ -d "$NEW_APP" ]; then',
  '      BAK_APP="${APP_BUNDLE}.bak.$$"',
  '      if mv "$APP_BUNDLE" "$BAK_APP" && ditto "$NEW_APP" "$APP_BUNDLE"; then',
  '        xattr -cr "$APP_BUNDLE" 2>/dev/null || true',
  '        rm -rf "$BAK_APP" "$PKG_PATH" 2>/dev/null || true',
  '        log "macOS zip full update succeeded"',
  '      else',
  '        log "macOS zip swap failed, rolling back"',
  '        rm -rf "$APP_BUNDLE" 2>/dev/null || true',
  '        [ -d "$BAK_APP" ] && mv "$BAK_APP" "$APP_BUNDLE" 2>/dev/null || true',
  '      fi',
  '    fi',
  '  fi',
  '  rm -rf "$EXT_DIR" 2>/dev/null || true',
  '  open -n "$APP_BUNDLE" 2>/dev/null || true',
  'elif [ "$MODE" = "dmg" ] && [ -d "$APP_BUNDLE" ] && [ -w "$(dirname "$APP_BUNDLE")" ]; then',
  '  MNT_DIR="$(mktemp -d /tmp/toolbox_dmg_XXXXXX)"',
  '  if hdiutil attach -nobrowse -readonly -quiet -mountpoint "$MNT_DIR" "$PKG_PATH"; then',
  '    NEW_APP="$(find "$MNT_DIR" -maxdepth 2 -name "*.app" -type d | head -n 1)"',
  '    if [ -n "$NEW_APP" ] && [ -d "$NEW_APP" ]; then',
  '      BAK_APP="${APP_BUNDLE}.bak.$$"',
  '      if mv "$APP_BUNDLE" "$BAK_APP" && ditto "$NEW_APP" "$APP_BUNDLE"; then',
  '        xattr -cr "$APP_BUNDLE" 2>/dev/null || true',
  '        rm -rf "$BAK_APP" 2>/dev/null || true',
  '        log "macOS dmg silent install succeeded"',
  '      else',
  '        log "macOS dmg copy failed, rolling back"',
  '        rm -rf "$APP_BUNDLE" 2>/dev/null || true',
  '        [ -d "$BAK_APP" ] && mv "$BAK_APP" "$APP_BUNDLE" 2>/dev/null || true',
  '      fi',
  '    fi',
  '    hdiutil detach "$MNT_DIR" -force -quiet 2>/dev/null || true',
  '    rmdir "$MNT_DIR" 2>/dev/null || true',
  '    rm -f "$PKG_PATH" 2>/dev/null || true',
  '    open -n "$APP_BUNDLE" 2>/dev/null || true',
  '  else',
  '    rmdir "$MNT_DIR" 2>/dev/null || true',
  '    open "$PKG_PATH" 2>/dev/null || true',
  '  fi',
  'else',
  '  open "$PKG_PATH" 2>/dev/null || true',
  'fi',
  'rm -f "$SELF_SH" 2>/dev/null || true'
].join('\n')

function resolveMacAppBundlePath(): string {
  if (process.platform !== 'darwin' || !app.isPackaged) return ''
  const candidate = path.resolve(process.execPath, '../../..')
  if (!candidate.endsWith('.app') || candidate.includes('/AppTranslocation/')) return ''
  return existsSync(candidate) ? candidate : ''
}

export async function restartAndInstallUpdate(): Promise<{ ok: boolean; error?: string }> {
  const pkgPath = snapshot.downloadedPath
  if (snapshot.state !== 'ready' || !pkgPath || !existsSync(pkgPath)) {
    return { ok: false, error: '当前没有已下载就绪的更新包' }
  }

  try {
    const pid = process.pid
    const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`

    if (process.platform === 'darwin') {
      const appBundle = resolveMacAppBundlePath()
      const tempSh = path.join(os.tmpdir(), `toolbox_upd_${stamp}.sh`)
      const mode: 'patch' | 'zip' | 'dmg' | 'launch' =
        app.isPackaged && snapshot.artifactKind === 'patch' && appBundle
          ? 'patch'
          : snapshot.artifactKind === 'zip' && appBundle
            ? 'zip'
            : snapshot.artifactKind === 'dmg' && appBundle
              ? 'dmg'
              : 'launch'

      await writeFile(tempSh, MACOS_UPDATER_SH, { encoding: 'utf-8', mode: 0o755 })
      const child = spawn('/bin/sh', [tempSh], {
        detached: true,
        stdio: 'ignore',
        env: {
          ...process.env,
          TOOLBOX_OLD_PID: String(pid),
          TOOLBOX_UPDATE_MODE: mode,
          TOOLBOX_PKG_PATH: pkgPath,
          TOOLBOX_RESOURCES_DIR: process.resourcesPath,
          TOOLBOX_APP_BUNDLE: appBundle
        }
      })
      child.unref()

      setTimeout(() => {
        app.quit()
        setTimeout(() => app.exit(0), 2000)
      }, 150)

      return { ok: true }
    }

    const portableTarget = process.env.PORTABLE_EXECUTABLE_FILE || ''
    const tempCfg = path.join(os.tmpdir(), `toolbox_upd_${stamp}.json`)
    const tempPs1 = path.join(os.tmpdir(), `toolbox_upd_${stamp}.ps1`)
    const tempVbs = path.join(os.tmpdir(), `toolbox_upd_${stamp}.vbs`)

    const mode: 'patch' | 'portable' | 'setup' | 'launch' =
      app.isPackaged && snapshot.artifactKind === 'patch'
        ? 'patch'
        : portableTarget && snapshot.artifactKind === 'portable'
          ? 'portable'
          : app.isPackaged && snapshot.artifactKind === 'setup'
            ? 'setup'
            : 'launch'

    const payload = {
      mode,
      oldPid: pid,
      pkgPath,
      portableTarget,
      resourcesDir: process.resourcesPath,
      installDir: path.dirname(process.execPath),
      appExe: process.execPath
    }

    await writeFile(tempCfg, JSON.stringify(payload, null, 2), 'utf-8')
    await writeFile(tempPs1, WINDOWS_UPDATER_PS1, 'ascii')
    await writeFile(tempVbs, WINDOWS_UPDATER_VBS, 'ascii')

    const child = spawn('wscript.exe', ['//B', '//Nologo', tempVbs], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: {
        ...process.env,
        TOOLBOX_UPDATE_CFG: tempCfg,
        TOOLBOX_UPDATE_PS: tempPs1,
        TOOLBOX_UPDATE_VBS: tempVbs
      }
    })
    child.unref()

    // Give IPC reply a tick to flush to renderer before quitting cleanly
    setTimeout(() => {
      app.quit()
      setTimeout(() => app.exit(0), 2000)
    }, 150)

    return { ok: true }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export function initAutoUpdater(listener: (next: UpdateStatusSnapshot) => void): void {
  statusListener = listener
  loadConfig()
  emitStatus({})

  if (startupHandle) clearTimeout(startupHandle)
  if (intervalHandle) clearInterval(intervalHandle)

  // Check immediately shortly after startup
  startupHandle = setTimeout(() => {
    checkForUpdates({ manual: false }).catch(() => undefined)
  }, 2500)

  // Then check every 1 minute
  intervalHandle = setInterval(() => {
    checkForUpdates({ manual: false }).catch(() => undefined)
  }, CHECK_INTERVAL_MS)
}

export function stopAutoUpdater(): void {
  if (startupHandle) {
    clearTimeout(startupHandle)
    startupHandle = null
  }
  if (intervalHandle) {
    clearInterval(intervalHandle)
    intervalHandle = null
  }
}
