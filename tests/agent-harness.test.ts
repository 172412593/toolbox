import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildHeldFilesContextBlock,
  extractDeliveredArtifacts,
  looksLikeFirstTurnHesitation,
  looksLikePendingAsyncResult,
  looksLikePromiseToCheckLater,
  runManboAgentHarness
} from '../src/renderer/src/pet/agentHarness.ts'

describe('agentHarness helpers & loop', () => {
  it('extractDeliveredArtifacts extracts URLs and Windows paths with media types', () => {
    const items = extractDeliveredArtifacts([
      '视频已导出：C:\\Users\\demo\\output\\clip.mp4，封面链接 https://cdn.example.com/a/cover.png。'
    ])
    assert.equal(items.length, 2)
    assert.deepEqual(items[0], {
      kind: 'url',
      value: 'https://cdn.example.com/a/cover.png',
      label: 'cover.png',
      mediaKind: 'image'
    })
    assert.deepEqual(items[1], {
      kind: 'file',
      value: 'C:\\Users\\demo\\output\\clip.mp4',
      label: 'clip.mp4',
      mediaKind: 'video'
    })
  })

  it('detects pending vs terminal async results accurately', () => {
    assert.equal(looksLikePendingAsyncResult('{"status":"processing","eta":15}'), true)
    assert.equal(looksLikePendingAsyncResult('任务正在生成中，预计还需 12 秒'), true)
    assert.equal(looksLikePendingAsyncResult('{"status":"succeeded","url":"https://a.com/running.mp4"}'), false)
    assert.equal(looksLikePendingAsyncResult('任务已完成'), false)
  })

  it('detects premature stop promises and first-turn hesitation', () => {
    assert.equal(looksLikePromiseToCheckLater('视频还在生成中，我稍后再帮你查一次'), true)
    assert.equal(looksLikePromiseToCheckLater('已经全部完成了！'), false)
    assert.equal(looksLikeFirstTurnHesitation('我没看到工具通道，你再发一次开始吧'), true)
    assert.equal(looksLikeFirstTurnHesitation('好的，正在帮你处理。'), false)
  })

  it('buildHeldFilesContextBlock includes absolute paths and truncates long previews', () => {
    const block = buildHeldFilesContextBlock([
      {
        path: 'C:\\demo\\notes.txt',
        name: 'notes.txt',
        ext: '.txt',
        sizeBytes: 2048,
        isDirectory: false,
        previewText: 'A'.repeat(2000)
      }
    ])
    assert.match(block, /C:\\demo\\notes\.txt/)
    assert.ok(!block.includes('A'.repeat(1600)))
  })

  it('runManboAgentHarness streams deltas and forwards abort to ai.cancelChat', async () => {
    const streamListeners = new Set<(evt: Record<string, unknown>) => void>()
    const cancelledIds: string[] = []
    const receivedStreamSnapshots: string[] = []

    const prevWindow = (globalThis as unknown as { window?: unknown }).window
    ;(globalThis as unknown as { window: unknown }).window = {
      toolbox: {
        ai: {
          onStream(cb: (evt: Record<string, unknown>) => void) {
            streamListeners.add(cb)
            return () => streamListeners.delete(cb)
          },
          async cancelChat(streamId: string) {
            cancelledIds.push(streamId)
            return true
          },
          async chat(req: { streamId?: string; messages: unknown[] }) {
            for (const l of streamListeners) {
              l({ streamId: req.streamId, kind: 'delta', delta: '你好，' })
              l({ streamId: req.streamId, kind: 'delta', delta: '主人！' })
            }
            return { ok: true, content: '你好，主人！', durationMs: 25 }
          }
        },
        app: {
          copyText: async () => undefined,
          openPath: async () => ''
        }
      }
    }

    try {
      const controller = new AbortController()
      const res = await runManboAgentHarness(
        {
          userInput: '打个招呼',
          heldFiles: [],
          history: [],
          baseSystemPrompt: '你是曼波',
          temperature: 0.7,
          maxHistory: 10,
          mcpEnabled: false,
          petReactionTool: {
            name: 'perform_pet_reaction',
            description: 'react',
            parameters: { type: 'object', properties: {} }
          },
          signal: controller.signal
        },
        {
          onStepsChange: () => undefined,
          onStatusChange: () => undefined,
          onStreamText: (txt) => receivedStreamSnapshots.push(txt),
          onPetReaction: async () => ({ appliedAnim: false }),
          onRefreshMcpTools: async () => []
        }
      )

      assert.equal(res.ok, true)
      assert.equal(res.reply, '你好，主人！')
      assert.deepEqual(receivedStreamSnapshots, ['', '你好，', '你好，主人！'])
      assert.equal(cancelledIds.length, 0)
    } finally {
      ;(globalThis as unknown as { window?: unknown }).window = prevWindow
    }
  })

  it('runManboAgentHarness forwards mid-flight abort to ai.cancelChat and aborts cleanly', async () => {
    const cancelledIds: string[] = []
    const controller = new AbortController()

    const prevWindow = (globalThis as unknown as { window?: unknown }).window
    ;(globalThis as unknown as { window: unknown }).window = {
      toolbox: {
        ai: {
          onStream: () => () => undefined,
          async cancelChat(streamId: string) {
            cancelledIds.push(streamId)
            return true
          },
          async chat(req: { streamId?: string }) {
            controller.abort()
            return {
              ok: false,
              cancelled: true,
              durationMs: 5,
              error: `cancelled ${req.streamId}`
            }
          }
        },
        app: {
          copyText: async () => undefined,
          openPath: async () => ''
        }
      }
    }

    try {
      const res = await runManboAgentHarness(
        {
          userInput: '写一首长诗',
          heldFiles: [],
          history: [],
          baseSystemPrompt: '你是曼波',
          temperature: 0.7,
          maxHistory: 10,
          mcpEnabled: false,
          petReactionTool: {
            name: 'perform_pet_reaction',
            description: 'react',
            parameters: { type: 'object', properties: {} }
          },
          signal: controller.signal
        },
        {
          onStepsChange: () => undefined,
          onStatusChange: () => undefined,
          onPetReaction: async () => ({ appliedAnim: false }),
          onRefreshMcpTools: async () => []
        }
      )

      assert.equal(res.ok, true)
      assert.equal(res.aborted, true)
      assert.equal(cancelledIds.length, 1)
    } finally {
      ;(globalThis as unknown as { window?: unknown }).window = prevWindow
    }
  })
})
