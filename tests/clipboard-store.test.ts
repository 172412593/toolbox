import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  classifyTextKind,
  ClipboardMemoryStore,
  DEFAULT_CLIPBOARD_CONFIG,
  parseWindowsDropFilesBuffer,
  parseWindowsFileNameWBuffer
} from '../src/main/services/clipboard-store.ts'

function buildWideDropFilesBuffer(paths: string[]): Buffer {
  const header = Buffer.alloc(20)
  header.writeUInt32LE(20, 0) // pFiles = 20
  header.writeUInt32LE(1, 16) // fWide = 1 (UTF-16LE)
  const body = Buffer.from(`${paths.join('\0')}\0\0`, 'utf16le')
  return Buffer.concat([header, body])
}

describe('clipboard-store', () => {
  it('defaults to 200MB memory cap and classifies text kinds accurately', () => {
    assert.equal(DEFAULT_CLIPBOARD_CONFIG.maxMemoryMB, 200)
    assert.equal(classifyTextKind('#f59e0b'), 'color')
    assert.equal(classifyTextKind('rgba(16, 185, 129, 0.5)'), 'color')
    assert.equal(classifyTextKind('https://example.com/docs?q=1'), 'url')
    assert.equal(classifyTextKind('{"hello":"world","count":2}'), 'code')
    assert.equal(classifyTextKind('const x = 1;\nexport function run() {\n  return x;\n}'), 'code')
    assert.equal(classifyTextKind('今天下午三点开产品评审会'), 'text')
  })

  it('parses Windows CF_HDROP multi-file UTF-16LE and FileNameW buffers', () => {
    const dropBuf = buildWideDropFilesBuffer([
      'C:\\Users\\demo\\报告.pdf',
      'D:\\Videos\\clip 01.mp4'
    ])
    assert.deepEqual(parseWindowsDropFilesBuffer(dropBuf), [
      'C:\\Users\\demo\\报告.pdf',
      'D:\\Videos\\clip 01.mp4'
    ])

    const singleBuf = Buffer.from('C:\\temp\\hello.txt\0', 'utf16le')
    assert.deepEqual(parseWindowsFileNameWBuffer(singleBuf), ['C:\\temp\\hello.txt'])
    assert.deepEqual(parseWindowsDropFilesBuffer(Buffer.alloc(10)), [])
  })

  it('deduplicates via LRU and enforces 20MB memory quota while protecting pinned items', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'toolbox-cb-'))
    try {
      const store = new ClipboardMemoryStore(tmpDir, { maxMemoryMB: 20, maxItems: 100 })

      const t1 = store.addText({ text: 'first snippet' })!
      const t2 = store.addText({ text: 'second snippet' })!
      const t1Again = store.addText({ text: 'first snippet' })!
      assert.equal(t1Again.id, t1.id)
      assert.equal(t1Again.copyCount, 2)
      assert.equal(store.getSnapshot().items[0].id, t1.id)
      assert.equal(store.getSnapshot().items[1].id, t2.id)

      // Pin t1 so it survives memory eviction
      store.togglePin(t1.id)

      // Add three 8MB unique PNG buffers into a 20MB cap -> oldest unpinned image evicted
      const mkBuf = (seed: number) => {
        const b = Buffer.alloc(8 * 1024 * 1024, seed)
        b[0] = seed
        return b
      }
      const img1 = store.addImage({
        pngBuffer: mkBuf(1),
        thumbnailDataUrl: 'data:image/png;base64,a',
        width: 1920,
        height: 1080
      })!
      const img2 = store.addImage({
        pngBuffer: mkBuf(2),
        thumbnailDataUrl: 'data:image/png;base64,b',
        width: 1920,
        height: 1080
      })!
      const img3 = store.addImage({
        pngBuffer: mkBuf(3),
        thumbnailDataUrl: 'data:image/png;base64,c',
        width: 1920,
        height: 1080
      })!

      const snap = store.getSnapshot()
      assert.ok(snap.totalMemoryBytes <= 20 * 1024 * 1024)
      assert.ok(snap.items.some((i) => i.id === t1.id), 'pinned text must survive')
      assert.ok(snap.items.some((i) => i.id === img3.id), 'newest image must survive')
      assert.ok(snap.items.some((i) => i.id === img2.id), 'second newest image fits in 20MB')
      assert.ok(!snap.items.some((i) => i.id === img1.id), 'oldest unpinned image should be evicted')
      assert.equal(existsSync(img1.imageFilePath!), false, 'evicted image disk file should be cleaned')
      assert.equal(existsSync(img3.imageFilePath!), true)

      // Flush and reload into a fresh store instance
      store.flushToDisk()
      const reloaded = new ClipboardMemoryStore(tmpDir)
      reloaded.loadFromDisk()
      const reloadedSnap = reloaded.getSnapshot()
      assert.equal(reloadedSnap.items.length, snap.items.length)
      assert.ok(reloaded.getImageBuffer(img3.id)!.byteLength === 8 * 1024 * 1024)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('stores file references with optional small-file RAM snapshots and supports search', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'toolbox-cb-files-'))
    try {
      const store = new ClipboardMemoryStore(tmpDir, {
        maxMemoryMB: 200,
        snapshotSmallFiles: true,
        maxSnapshotFileMB: 1
      })
      const smallBuf = Buffer.from('hello snapshot content', 'utf-8')
      const bigBuf = Buffer.alloc(2 * 1024 * 1024, 9) // > 1MB limit

      const entry = store.addFiles({
        files: [
          { path: 'C:\\docs\\readme.md', name: 'readme.md', sizeBytes: smallBuf.byteLength, isDirectory: false, exists: true },
          { path: 'D:\\iso\\big.bin', name: 'big.bin', sizeBytes: bigBuf.byteLength, isDirectory: false, exists: true }
        ],
        snapshots: new Map([
          ['C:\\docs\\readme.md', smallBuf],
          ['D:\\iso\\big.bin', bigBuf]
        ])
      })!

      assert.equal(entry.files?.[0].hasSnapshot, true)
      assert.equal(entry.files?.[1].hasSnapshot, false)
      assert.deepEqual(store.getFileSnapshot(entry.id, 'C:\\docs\\readme.md'), smallBuf)
      assert.equal(store.getFileSnapshot(entry.id, 'D:\\iso\\big.bin'), null)

      const found = store.search({ query: 'readme', kind: 'files' })
      assert.equal(found.length, 1)
      assert.equal(found[0].id, entry.id)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
