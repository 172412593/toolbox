import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { TransferTargetDescriptor } from '../src/shared/types.ts'
import { JobManager } from '../src/main/services/job-store.ts'
import { matchTransferTargets, parseToolboxUri } from '../src/main/services/transfer-core.ts'

describe('Phase 2 background jobs center & Send To transfer bus', () => {
  it('JobManager tracks lifecycle, progress, cancellation, and persists finished history', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'toolbox-jobs-'))
    const historyPath = path.join(tmpDir, 'jobs.json')
    try {
      let finishedCount = 0
      const mgr = new JobManager({
        historyPath,
        onFinish: () => {
          finishedCount += 1
        }
      })

      const j1 = mgr.createJob({ title: '导出 GIF', pluginId: 'video-to-gif', kind: 'media' })
      assert.equal(mgr.getSnapshot().activeCount, 1)
      mgr.updateJob(j1.id, { progress: 48, stage: '编码第 2 趟' })
      assert.equal(mgr.getSnapshot().jobs[0].progress, 48)

      mgr.completeJob(j1.id, {
        summary: '成功 1.2 MB',
        artifacts: [{ kind: 'file', label: 'demo.gif', value: 'C:\\tmp\\demo.gif' }]
      })
      assert.equal(mgr.getSnapshot().activeCount, 0)
      assert.equal(mgr.getSnapshot().jobs[0].status, 'completed')
      assert.equal(finishedCount, 1)

      let cancelCalled = false
      const j2 = mgr.createJob({ title: '批量上传 OSS', kind: 'general', cancelable: true })
      mgr.registerCanceler(j2.id, () => {
        cancelCalled = true
      })
      const okCancel = await mgr.cancelJob(j2.id)
      assert.equal(okCancel, true)
      assert.equal(cancelCalled, true)
      assert.equal(mgr.getSnapshot().jobs.find((j) => j.id === j2.id)?.status, 'canceled')

      // Reload from disk preserves history
      const reloaded = new JobManager({ historyPath })
      assert.equal(reloaded.getSnapshot().totalCount, 2)
      reloaded.clearFinished()
      assert.equal(reloaded.getSnapshot().totalCount, 0)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('matchTransferTargets filters by data kind, extensions, and excludes source plugin', () => {
    const targets: TransferTargetDescriptor[] = [
      { id: 'pet:manbo', label: '曼波', kind: 'pet', kinds: ['image', 'video', 'text', 'file'], priority: 100 },
      { id: 'ext:ocr', pluginId: 'ext-image-ocr', label: 'OCR', kind: 'external-plugin', kinds: ['image', 'file'], extensions: ['.png', '.jpg'], priority: 90 },
      { id: 'builtin:gif', pluginId: 'video-to-gif', label: '视频转 GIF', kind: 'builtin-plugin', kinds: ['video', 'file'], extensions: ['.mp4', '.mov'], priority: 80 },
      { id: 'builtin:json', pluginId: 'json-studio', label: 'JSON', kind: 'builtin-plugin', kinds: ['json', 'text'], priority: 70 }
    ]

    const imgHits = matchTransferTargets(
      { kind: 'image', filePaths: ['C:\\shot.png'], sourcePluginId: 'ext-image-ocr' },
      targets
    )
    // Excludes sourcePluginId 'ext-image-ocr' and non-image targets
    assert.deepEqual(imgHits.map((t) => t.id), ['pet:manbo'])

    const vidHits = matchTransferTargets({ kind: 'video', filePaths: ['C:\\clip.mp4'] }, targets)
    assert.deepEqual(vidHits.map((t) => t.id), ['pet:manbo', 'builtin:gif'])

    const jsonHits = matchTransferTargets({ kind: 'json', text: '{"a":1}' }, targets)
    assert.deepEqual(jsonHits.map((t) => t.id), ['pet:manbo', 'builtin:json'])
  })

  it('parseToolboxUri parses open, settings, ask, send, launcher, and screenshot deep links', () => {
    assert.deepEqual(parseToolboxUri('toolbox://open/json-studio'), {
      kind: 'open',
      pluginId: 'json-studio'
    })
    assert.deepEqual(parseToolboxUri('toolbox://settings/storage'), {
      kind: 'settings',
      tab: 'storage'
    })
    assert.deepEqual(parseToolboxUri('toolbox://ask?q=%E6%95%B4%E7%90%86%E6%97%A5%E6%8A%A5'), {
      kind: 'ask',
      prompt: '整理日报'
    })
    assert.deepEqual(
      parseToolboxUri('toolbox://send?target=pet:manbo&kind=file&path=C%3A%5Cdemo.png'),
      {
        kind: 'send',
        targetId: 'pet:manbo',
        payload: { kind: 'file', text: undefined, filePaths: ['C:\\demo.png'] }
      }
    )
    assert.deepEqual(parseToolboxUri('toolbox://launcher?q=oss'), {
      kind: 'launcher',
      query: 'oss'
    })
    assert.deepEqual(parseToolboxUri('toolbox://screenshot'), { kind: 'screenshot' })
    assert.equal(parseToolboxUri('https://example.com').kind, 'unknown')
  })
})
