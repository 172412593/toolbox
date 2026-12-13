import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const { checkMacBinary } = require('../scripts/mac-binary-check.cjs')

test('macOS packaging rejects wrong architectures and non-system libraries', { skip: process.platform === 'win32' }, () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'toolbox-mac-check-'))
  const oldPath = process.env.PATH
  const oldArchs = process.env.TOOLBOX_TEST_ARCHS
  const oldDep = process.env.TOOLBOX_TEST_DEP
  try {
    const bin = path.join(tmp, 'binary')
    writeFileSync(bin, 'fixture', { mode: 0o755 })
    writeFileSync(path.join(tmp, 'lipo'), '#!/bin/sh\nprintf "%s\\n" "$TOOLBOX_TEST_ARCHS"\n', { mode: 0o755 })
    writeFileSync(path.join(tmp, 'otool'), '#!/bin/sh\nprintf "binary:\\n\\t%s (compatibility version 1.0.0, current version 1.0.0)\\n" "$TOOLBOX_TEST_DEP"\n', { mode: 0o755 })
    process.env.PATH = `${tmp}${path.delimiter}${oldPath || ''}`
    process.env.TOOLBOX_TEST_DEP = '/usr/lib/libSystem.B.dylib'
    process.env.TOOLBOX_TEST_ARCHS = 'arm64'
    assert.doesNotThrow(() => checkMacBinary(bin, 'arm64'))
    assert.throws(() => checkMacBinary(bin, 'x64'), /架构/)
    assert.throws(() => checkMacBinary(bin, 'universal'), /架构/)

    process.env.TOOLBOX_TEST_ARCHS = 'x86_64 arm64'
    assert.doesNotThrow(() => checkMacBinary(bin, 'universal'))
    process.env.TOOLBOX_TEST_DEP = '/opt/homebrew/opt/ffmpeg/lib/libavcodec.dylib'
    assert.throws(() => checkMacBinary(bin, 'arm64'), /外部动态库/)
    process.env.TOOLBOX_TEST_DEP = '@rpath/libavcodec.dylib'
    assert.throws(() => checkMacBinary(bin, 'arm64'), /外部动态库/)

    chmodSync(bin, 0o644)
    assert.throws(() => checkMacBinary(bin, 'arm64'))
  } finally {
    for (const [key, value] of Object.entries({ PATH: oldPath, TOOLBOX_TEST_ARCHS: oldArchs, TOOLBOX_TEST_DEP: oldDep })) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('local macOS signing only falls back to ad-hoc when unconfigured', () => {
  const { localIdentity } = require('../scripts/mac-sign.cjs')
  const dir = mkdtempSync(path.join(os.tmpdir(), 'toolbox-sign-'))
  try {
    const file = path.join(dir, 'mac-signing-sha1')
    assert.equal(localIdentity(file), '-')
    for (const invalid of ['', '-', 'a'.repeat(39), 'g'.repeat(40)]) {
      writeFileSync(file, invalid)
      assert.throws(() => localIdentity(file), /无效的本地签名证书指纹/)
    }
    writeFileSync(file, 'ab'.repeat(20) + '\n')
    assert.equal(localIdentity(file), 'AB'.repeat(20))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
