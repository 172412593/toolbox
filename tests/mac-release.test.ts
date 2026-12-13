import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { test } from 'node:test'

test('macOS full builds record required binaries only after packaging succeeds', { skip: process.platform === 'win32' }, () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'toolbox-mac-release-'))
  try {
    mkdirSync(path.join(tmp, 'scripts'), { recursive: true })
    mkdirSync(path.join(tmp, 'node_modules', '.bin'), { recursive: true })
    copyFileSync(path.resolve('scripts/build-release.mjs'), path.join(tmp, 'scripts', 'build-release.mjs'))
    writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ version: '1.2.3' }))
    const bin = path.join(tmp, 'node_modules', '.bin')
    writeFileSync(path.join(bin, 'electron-vite'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    writeFileSync(path.join(bin, 'electron-builder'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })

    const run = (mode: string) => spawnSync(process.execPath, ['scripts/build-release.mjs', mode], { cwd: tmp, encoding: 'utf-8' })
    assert.equal(run('mac-dir').status, 0)
    const meta = path.join(tmp, 'dist', 'full-release-meta-mac.json')
    assert.throws(() => readFileSync(meta))
    assert.equal(run('mac-dmg').status, 0)
    assert.deepEqual(JSON.parse(readFileSync(meta, 'utf-8')).requiredBins, ['ffmpeg', 'ffprobe', 'uv'])
    assert.equal(JSON.parse(readFileSync(meta, 'utf-8')).minFullVersion, '1.2.3')

    rmSync(meta)
    writeFileSync(path.join(bin, 'electron-builder'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    assert.equal(run('mac-dmg').status, 1)
    assert.throws(() => readFileSync(meta))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('macOS publisher includes the full-release baseline', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'toolbox-mac-publish-'))
  const received: string[] = []
  const server = createServer((req, res) => {
    const name = new URL(req.url || '/', 'http://localhost').searchParams.get('fileName') || ''
    received.push(name)
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, fileName: name, sizeBytes: 1, sha256: '0'.repeat(64) }))
    })
  })
  try {
    writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ version: '1.2.3' }))
    for (const name of ['ToolBox-1.2.3-mac-arm64.dmg', 'full-release-meta-mac.json', 'full-release-meta.json', 'ToolBox-1.2.3-Setup.exe']) {
      writeFileSync(path.join(tmp, name), 'x')
    }
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const child = spawn(process.execPath, [path.resolve('scripts/publish-release.mjs'), '--platform', 'darwin', '--token', 'test', '--server', `http://127.0.0.1:${address.port}`, '--dir', tmp], { cwd: tmp, stdio: 'pipe' })
    let stderr = ''
    child.stdout.resume()
    child.stderr.on('data', (chunk) => { stderr += chunk })
    const [code] = await once(child, 'close')
    assert.equal(code, 0, stderr)
    assert.deepEqual(received.sort(), ['ToolBox-1.2.3-mac-arm64.dmg', 'full-release-meta-mac.json'].sort())
  } finally {
    server.close()
    rmSync(tmp, { recursive: true, force: true })
  }
})
