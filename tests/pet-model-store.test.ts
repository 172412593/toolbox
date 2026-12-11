import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  MAX_PET_GLB_BYTES,
  PetModelRepository,
  validateGlbBuffer
} from '../src/main/services/pet-model-store.ts'

/** Build a valid minimal GLB v2 binary buffer with an embedded JSON chunk. */
function makeMinimalGlb(tag = 'default'): Buffer {
  const jsonText = JSON.stringify({
    asset: { version: '2.0', generator: `test-${tag}` }
  })
  const rawJson = Buffer.from(jsonText, 'utf-8')
  const padLen = (4 - (rawJson.length % 4)) % 4
  const jsonChunkData = Buffer.concat([rawJson, Buffer.alloc(padLen, 0x20)])

  const totalLength = 12 + 8 + jsonChunkData.length
  const header = Buffer.alloc(12)
  header.write('glTF', 0, 4, 'ascii')
  header.writeUInt32LE(2, 4) // glTF 2.0
  header.writeUInt32LE(totalLength, 8)

  const chunkHeader = Buffer.alloc(8)
  chunkHeader.writeUInt32LE(jsonChunkData.length, 0)
  chunkHeader.writeUInt32LE(0x4e4f534a, 4) // 'JSON'

  return Buffer.concat([header, chunkHeader, jsonChunkData])
}

describe('pet-model-store (Repository)', () => {
  it('validateGlbBuffer accepts valid GLB v2 and rejects malformed/oversized buffers', () => {
    const valid = makeMinimalGlb('valid')
    assert.deepEqual(validateGlbBuffer(valid), { ok: true })

    // Too small
    const tiny = validateGlbBuffer(Buffer.from('glTF'))
    assert.equal(tiny.ok, false)

    // Wrong magic (e.g. PNG or FBX)
    const wrongMagic = Buffer.alloc(32)
    wrongMagic.write('Kaydara FBX Binary', 0, 'ascii')
    const badMagic = validateGlbBuffer(wrongMagic)
    assert.equal(badMagic.ok, false)

    // Unsupported version (glTF v1)
    const wrongVer = makeMinimalGlb('v1')
    wrongVer.writeUInt32LE(1, 4)
    assert.equal(validateGlbBuffer(wrongVer).ok, false)

    // Truncated payload (declared total length > actual buffer length)
    const truncated = makeMinimalGlb('trunc')
    truncated.writeUInt32LE(truncated.length + 100, 8)
    assert.equal(validateGlbBuffer(truncated).ok, false)

    // Exceeds size limit (using custom maxBytes override)
    const tooLarge = validateGlbBuffer(valid, valid.length - 1)
    assert.equal(tooLarge.ok, false)
    assert.ok(MAX_PET_GLB_BYTES >= 50 * 1024 * 1024)
  })

  it('imports GLB from buffer and file path, persists index, and deduplicates identical SHA-256', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'toolbox-pet-models-'))
    const repoDir = path.join(tmpDir, 'pet-models')
    try {
      const repo = new PetModelRepository(repoDir)
      assert.deepEqual(repo.list(), [])

      const glbA = makeMinimalGlb('neko-v1')
      const res1 = repo.importFromBuffer(glbA, '../../My Cute Cat.glb')
      assert.equal(res1.ok, true)
      if (!res1.ok) return
      assert.equal(res1.deduplicated, false)
      assert.equal(res1.entry.name, 'My Cute Cat')
      assert.equal(res1.entry.sizeBytes, glbA.length)
      assert.ok(existsSync(res1.entry.filePath))
      assert.ok(res1.entry.filePath.startsWith(repoDir))

      // Re-importing identical bytes deduplicates instead of creating a second file
      const resDup = repo.importFromBuffer(glbA, 'Renamed Cat.glb')
      assert.equal(resDup.ok, true)
      if (!resDup.ok) return
      assert.equal(resDup.deduplicated, true)
      assert.equal(resDup.entry.id, res1.entry.id)
      assert.equal(repo.list().length, 1)

      // Import a second distinct model from disk path
      const srcPath = path.join(tmpDir, 'cyber_fox.glb')
      const glbB = makeMinimalGlb('cyber-fox')
      writeFileSync(srcPath, glbB)
      const res2 = repo.importFromPath(srcPath)
      assert.equal(res2.ok, true)
      if (!res2.ok) return
      assert.equal(res2.deduplicated, false)
      assert.equal(res2.entry.name, 'cyber_fox')

      // Fresh repository instance reads persisted index cleanly (newest first)
      const repoReloaded = new PetModelRepository(repoDir)
      const listed = repoReloaded.list()
      assert.equal(listed.length, 2)
      assert.equal(listed[0].id, res2.entry.id)
      assert.equal(listed[1].id, res1.entry.id)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('deletes cached GLB cleanly and self-heals missing files or corrupted metadata', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'toolbox-pet-models-'))
    const repoDir = path.join(tmpDir, 'pet-models')
    try {
      const repo = new PetModelRepository(repoDir)
      const a = repo.importFromBuffer(makeMinimalGlb('alpha'), 'alpha.glb')
      const b = repo.importFromBuffer(makeMinimalGlb('beta'), 'beta.glb')
      assert.equal(a.ok, true)
      assert.equal(b.ok, true)
      if (!a.ok || !b.ok) return

      // Deleting alpha removes both index entry and .glb file on disk
      assert.equal(repo.delete(a.entry.id), true)
      assert.equal(existsSync(a.entry.filePath), false)
      assert.equal(repo.resolveById(a.entry.id), null)
      assert.equal(repo.delete('non-existent-id'), false)
      assert.equal(repo.delete('../escape'), false)

      // Externally deleting beta's .glb file self-heals on next list/resolve
      unlinkSync(b.entry.filePath)
      assert.equal(repo.resolveById(b.entry.id), null)
      assert.deepEqual(repo.list(), [])

      // Corrupted models.json does not throw
      writeFileSync(path.join(repoDir, 'models.json'), '{bad json', 'utf-8')
      const repoCorrupt = new PetModelRepository(repoDir)
      assert.deepEqual(repoCorrupt.list(), [])
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
