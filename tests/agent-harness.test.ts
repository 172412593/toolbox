import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildHeldFilesContextBlock,
  extractDeliveredArtifacts,
  looksLikeExplicitFileAction,
  looksLikeFabricatedExecution,
  looksLikeFirstTurnHesitation,
  looksLikeFollowUpParamReply,
  looksLikePendingAsyncResult,
  looksLikePromiseToCheckLater,
  runManboAgentHarness,
  sanitizeAgentReply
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

  it('sanitizeAgentReply strips echoed internal memory blocks and partial stream prefixes', () => {
    const polluted =
      '上传成功啦！\nhttps://cdn.metaso.cn/a.png\n\n[本轮执行记录] oss_zip_uploader__upload_zip()=>{"ok":true}'
    assert.equal(sanitizeAgentReply(polluted), '上传成功啦！\nhttps://cdn.metaso.cn/a.png')
    assert.equal(sanitizeAgentReply('上传成功！\n[本轮执'), '上传成功！')
  })

  it('extractDeliveredArtifacts deduplicates JSON-escaped URLs, skips bare domains & excluded input paths, and preserves UUID filenames', () => {
    const items = extractDeliveredArtifacts(
      [
        '上传成功：\nhttps://cdn.metaso.cn/8a422e78-c750-471c-acb4-cc2a0e2db888.png\nhttps://cdn.metaso.cn/minimax-h3-1796961987166931.mp4',
        '{"domain":"https://cdn.metaso.cn","url":"https://cdn.metaso.cn/8a422e78-c750-471c-acb4-cc2a0e2db888.png\\"","zipPath":"C:\\\\tmp\\\\48.zip"}'
      ],
      { excludePaths: ['C:\\tmp\\48.zip'], allowBareDomain: false }
    )
    assert.equal(items.length, 2)
    assert.equal(items[0].value, 'https://cdn.metaso.cn/8a422e78-c750-471c-acb4-cc2a0e2db888.png')
    assert.ok(items[0].label.endsWith('.png') && !items[0].label.includes('cdn.metaso.cn'))
    assert.equal(items[1].value, 'https://cdn.metaso.cn/minimax-h3-1796961987166931.mp4')
    assert.equal(items[1].label, 'minimax-h3-1796961987166931.mp4')
  })

  it('runManboAgentHarness keeps assistant history clean and strips leaked memory blocks from model output', async () => {
    const capturedMessages: Array<Array<{ role: string; content: unknown }>> = []
    const prevWindow = (globalThis as unknown as { window?: unknown }).window
    ;(globalThis as unknown as { window: unknown }).window = {
      toolbox: {
        ai: {
          async chat(req: { messages: Array<{ role: string; content: unknown }> }) {
            capturedMessages.push(req.messages)
            return {
              ok: true,
              content:
                '已完成上传：\nhttps://cdn.metaso.cn/demo.png\n\n[本轮执行记录] oss_zip_uploader__upload()=>{"giant":"json"}',
              durationMs: 12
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
          userInput: '再传一个',
          heldFiles: [],
          history: [
            { role: 'user', content: '上传 47.zip' },
            {
              role: 'assistant',
              content: '上传好了！\n\n[本轮执行记录] old_leak=>{"x":1}',
              memorySummary: '[本轮执行记录] oss_zip_uploader__upload(zip=47.zip)=>ok'
            }
          ],
          baseSystemPrompt: '你是曼波',
          temperature: 0.7,
          maxHistory: 10,
          mcpEnabled: false,
          petReactionTool: {
            name: 'perform_pet_reaction',
            description: 'react',
            parameters: { type: 'object', properties: {} }
          },
          signal: new AbortController().signal
        },
        {
          onStepsChange: () => undefined,
          onStatusChange: () => undefined,
          onPetReaction: async () => ({ appliedAnim: false }),
          onRefreshMcpTools: async () => []
        }
      )

      assert.equal(res.reply, '已完成上传：\nhttps://cdn.metaso.cn/demo.png')
      assert.equal(res.artifacts.length, 1)
      assert.equal(res.artifacts[0].label, 'demo.png')
      const assistantHist = capturedMessages[0].find((m) => m.role === 'assistant')
      assert.equal(assistantHist?.content, '上传好了！')
      const sysMsg = String(capturedMessages[0][0].content)
      assert.match(sysMsg, /oss_zip_uploader__upload\(zip=47\.zip\)=>ok/)
    } finally {
      ;(globalThis as unknown as { window?: unknown }).window = prevWindow
    }
  })

  it('detects zero-tool fabricated execution hallucinations and explicit file actions accurately', () => {
    assert.equal(looksLikeExplicitFileAction('上传 OSS'), true)
    assert.equal(looksLikeExplicitFileAction('如何处理它'), false)

    const known = new Set(['https://cdn.metaso.cn/old.mp4'])
    assert.equal(
      looksLikeFabricatedExecution(
        '上传成功啦！49.zip 已传到 OSS：https://cdn.metaso.cn/minimax-h3-999.mp4 耗时约 4 秒',
        '上传 OSS',
        known,
        true
      ),
      true
    )
    assert.equal(
      looksLikeFabricatedExecution(
        '主人，目前还没有开启 OSS 插件工具，请先去设置开启。',
        '上传 OSS',
        known,
        true
      ),
      false
    )
    assert.equal(looksLikeFabricatedExecution('哈哈，今天天气真好呀！', '聊聊天', known, false), false)
  })

  it('forces required tool call on explicit held-file action and intercepts zero-tool hallucinations', async () => {
    const toolChoicesSeen: Array<unknown> = []
    let callNum = 0
    const prevWindow = (globalThis as unknown as { window?: unknown }).window
    ;(globalThis as unknown as { window: unknown }).window = {
      toolbox: {
        ai: {
          async chat(req: { toolChoice?: unknown }) {
            callNum++
            toolChoicesSeen.push(req.toolChoice)
            if (callNum === 1) {
              // Simulate a hallucinating model ignoring tools on turn 1
              return {
                ok: true,
                content:
                  '上传成功啦！49.zip 已上传：https://cdn.metaso.cn/fabricated-video.mp4 耗时约 4 秒',
                durationMs: 15
              }
            }
            if (callNum === 2) {
              return {
                ok: true,
                content: '',
                toolCalls: [
                  {
                    id: 'tc_oss_1',
                    name: 'oss_zip_uploader__upload_zip',
                    arguments: { zipPath: 'C:\\tmp\\49.zip' }
                  }
                ],
                durationMs: 20
              }
            }
            return {
              ok: true,
              content:
                '已真实上传至默认目录：https://cdn.metaso.cn/minimax-h3-example-video/real.mp4',
              durationMs: 15
            }
          }
        },
        pet: {
          async preflightMcpTool() {
            return {
              ok: true,
              needsConfirmation: true,
              summary: {
                title: '确认上传 OSS',
                message: '请确认目录',
                detail: '目标目录：minimax-h3-example-video/',
                confirmLabel: '确认上传',
                cancelLabel: '取消'
              }
            }
          },
          async callMcpTool() {
            return {
              ok: true,
              pluginName: '阿里云 OSS 批量上传',
              toolTitle: '批量上传本地 ZIP 到阿里云 OSS',
              durationMs: 80,
              text: '{"ok":true,"urls":["https://cdn.metaso.cn/minimax-h3-example-video/real.mp4"]}'
            }
          }
        },
        app: {
          copyText: async () => undefined,
          openPath: async () => ''
        }
      }
    }

    let confirmCount = 0
    try {
      const res = await runManboAgentHarness(
        {
          userInput: '上传 OSS',
          heldFiles: [
            {
              path: 'C:\\tmp\\49.zip',
              name: '49.zip',
              ext: '.zip',
              sizeBytes: 1024,
              isDirectory: false
            }
          ],
          history: [],
          baseSystemPrompt: '你是曼波',
          temperature: 0.7,
          maxHistory: 10,
          mcpEnabled: true,
          petReactionTool: {
            name: 'perform_pet_reaction',
            description: 'react',
            parameters: { type: 'object', properties: {} }
          },
          signal: new AbortController().signal
        },
        {
          onStepsChange: () => undefined,
          onStatusChange: () => undefined,
          onPetReaction: async () => ({ appliedAnim: false }),
          onRefreshMcpTools: async () => [
            {
              exposedName: 'oss_zip_uploader__upload_zip',
              pluginId: 'ext-oss-zip-uploader',
              pluginName: '阿里云 OSS 批量上传',
              toolName: 'upload_zip',
              title: '批量上传本地 ZIP 到阿里云 OSS',
              description: '上传 ZIP 到 OSS',
              inputSchema: { type: 'object', properties: {} },
              readOnly: false,
              destructive: false,
              requireConfirmation: true,
              enabled: true
            }
          ],
          onRequestConfirmation: async () => {
            confirmCount++
            return true
          }
        }
      )

      assert.equal(toolChoicesSeen[0], 'required')
      assert.equal(toolChoicesSeen[1], 'required')
      assert.equal(confirmCount, 1)
      assert.equal(res.ok, true)
      assert.match(res.reply, /minimax-h3-example-video\/real\.mp4/)
      assert.ok(res.steps.some((s) => s.toolName === 'harness_block_hallucination'))
    } finally {
      ;(globalThis as unknown as { window?: unknown }).window = prevWindow
    }
  })

  it('catches fake confirmation-bubble hallucinations and forces tool execution on follow-up param replies', () => {
    const fakeConfirmReply =
      '主人～上传参数我已经帮你填好了哦！\n\n请在下方的确认气泡中点击 「确认上传」，我就会立即为你批量上传到阿里云 OSS 并返回所有文件的访问链接！🚀'
    assert.equal(
      looksLikeFabricatedExecution(fakeConfirmReply, 'minimax-h3-example-video', new Set(), true),
      true
    )

    const retryHistory = [
      {
        role: 'assistant' as const,
        content:
          '主人～刚才 OSS 上传的确认气泡好像被取消啦，没能真正上传成功哦！请问需要我怎么调整参数再试一次？比如目标目录前缀是否改成其他文件夹？告诉我你的想法，我马上重新发起！'
      }
    ]
    assert.equal(looksLikeFollowUpParamReply('minimax-h3-example-video', retryHistory), true)
    assert.equal(looksLikeFollowUpParamReply('算了', retryHistory), false)
    assert.equal(looksLikeFollowUpParamReply('不用了', retryHistory), false)
    assert.equal(looksLikeFollowUpParamReply('今天天气怎么样', []), false)
  })
})
