import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  PET_NOTIFY_MAX_QUEUE,
  PET_NOTIFY_RATE_LIMIT_MS,
  PetNotificationQueue,
  applyPrivacyMask,
  resolveToneReaction,
  sanitizeBubbleActions
} from '../src/main/services/pet-notify-core.ts'
import {
  BACKGROUND_MAX_CRASHES_PER_WINDOW,
  computeRestartBackoffMs,
  extractPetNotifyFromScriptResult,
  parseBackgroundChildMessage,
  parseOneShotPetEventLine,
  splitNdjsonBuffer
} from '../src/main/services/plugin-background-core.ts'

const baseCtx = (now = 10_000) => ({
  now,
  petWindowReady: true,
  chatOpen: false,
  pluginNotificationsEnabled: true,
  privacyMode: false,
  mutedPlugins: [] as string[]
})

describe('Interactive Pet Notification System (Phase 1)', () => {
  it('maps semantic tones to expressions/animations and sanitizes bubble actions safely', () => {
    const okReaction = resolveToneReaction('success')
    assert.equal(okReaction.expression, 'happy')
    assert.equal(okReaction.anim, 'victory')

    const msgReaction = resolveToneReaction('message')
    assert.equal(msgReaction.expression, 'smile')
    assert.equal(msgReaction.anim, 'wave')

    const errReaction = resolveToneReaction('error')
    assert.equal(errReaction.expression, 'sad')
    assert.equal(errReaction.anim, 'hurt')

    // Rejects javascript: URLs, caps at 2 buttons, keeps payload and focusWindow:false
    const sanitized = sanitizeBubbleActions(
      [
        { id: 'bad', label: 'XSS', kind: 'open-url', url: 'javascript:alert(1)' },
        {
          id: 'reply',
          label: '去回复',
          kind: 'plugin-action',
          payload: { roomId: 'r1' },
          primary: true
        },
        {
          id: 'read',
          label: '标为已读',
          kind: 'plugin-action',
          focusWindow: false
        },
        { id: 'extra', label: '多余按钮', kind: 'dismiss' }
      ],
      'ext-lan-chat'
    )
    assert.ok(sanitized)
    assert.equal(sanitized.length, 2)
    assert.equal(sanitized[0].id, 'reply')
    assert.equal(sanitized[0].pluginId, 'ext-lan-chat')
    assert.deepEqual(sanitized[0].payload, { roomId: 'r1' })
    assert.equal(sanitized[1].id, 'read')
    assert.equal(sanitized[1].focusWindow, false)
  })

  it('queues notifications, merges same collapseKey (active & queued), enforces rate limit and max queue depth', () => {
    const q = new PetNotificationQueue()

    // 1. First message displays immediately
    const r1 = q.enqueue(
      {
        pluginId: 'ext-chat',
        pluginName: '内网聊天',
        title: '张三',
        text: '在吗？',
        tone: 'message',
        collapseKey: 'dm:zhangsan',
        actions: [{ id: 'reply', label: '回复', kind: 'plugin-action', payload: { uid: 'zs' } }]
      },
      baseCtx(10_000)
    )
    assert.equal(r1.result.delivery, 'pet-bubble')
    assert.equal(r1.display?.bubble.title, '张三')
    assert.equal(r1.display?.bubble.collapsedCount, undefined)
    assert.ok(q.findActiveAction(r1.display!.bubble.id, 'reply'))

    // 2. Same collapseKey merges into active bubble even within rate-limit window
    const r2 = q.enqueue(
      {
        pluginId: 'ext-chat',
        pluginName: '内网聊天',
        title: '张三',
        text: '下午三点开评审会',
        tone: 'message',
        collapseKey: 'dm:zhangsan'
      },
      baseCtx(10_500)
    )
    assert.equal(r2.result.delivery, 'merged')
    assert.equal(r2.display?.bubble.collapsedCount, 2)
    assert.equal(r2.display?.bubble.text, '下午三点开评审会')

    // 3. Different uncollapsed normal message from SAME plugin within 2500ms is rate-limited
    const rSpam = q.enqueue(
      {
        pluginId: 'ext-chat',
        pluginName: '内网聊天',
        text: '刷屏测试'
      },
      baseCtx(10_500 + PET_NOTIFY_RATE_LIMIT_MS - 100)
    )
    assert.equal(rSpam.result.delivery, 'suppressed')
    assert.equal(rSpam.result.reason, 'rate-limited')

    // 4. After rate-limit window, queues behind active bubble
    const r3 = q.enqueue(
      {
        pluginId: 'ext-chat',
        pluginName: '内网聊天',
        title: '李四',
        text: '代码合了吗？',
        tone: 'message',
        collapseKey: 'dm:lisi'
      },
      baseCtx(10_500 + PET_NOTIFY_RATE_LIMIT_MS + 10)
    )
    assert.equal(r3.result.delivery, 'queued')
    assert.equal(q.getPendingCount(), 1)
    assert.equal(r3.updatedActiveBubble?.queuePending, 1)

    // 5. Same collapseKey merges into the QUEUED entry (not adding a duplicate slot)
    const r4 = q.enqueue(
      {
        pluginId: 'ext-chat',
        pluginName: '内网聊天',
        title: '李四',
        text: '帮我 review 下 PR',
        tone: 'message',
        collapseKey: 'dm:lisi'
      },
      baseCtx(14_000)
    )
    assert.equal(r4.result.delivery, 'merged')
    assert.equal(q.getPendingCount(), 1)

    // 6. Flood with other plugins to verify max queue cap (PET_NOTIFY_MAX_QUEUE = 5)
    for (let i = 0; i < PET_NOTIFY_MAX_QUEUE + 3; i++) {
      q.enqueue(
        {
          pluginId: `ext-p-${i}`,
          text: `消息 ${i}`
        },
        baseCtx(15_000 + i * 100)
      )
    }
    assert.equal(q.getPendingCount(), PET_NOTIFY_MAX_QUEUE)

    // 7. Advance displays next queued item cleanly
    const next = q.advance(20_000, false)
    assert.ok(next)
    assert.equal(next.bubble.queuePending, PET_NOTIFY_MAX_QUEUE - 1)
  })

  it('respects privacy mode masking, mute controls, and OS fallback when pet is off or chat open', () => {
    const masked = applyPrivacyMask({
      title: '张三',
      text: '密码是 123456',
      sourcePluginName: '内网聊天',
      tone: 'message',
      sensitive: true,
      privacyMode: true,
      collapsedCount: 3
    })
    assert.equal(masked.title, '内网聊天 · 新消息')
    assert.ok(masked.text.includes('3 条新消息'))
    assert.ok(!masked.text.includes('123456'))

    const unmasked = applyPrivacyMask({
      title: 'OSS 上传完成',
      text: '已上传 2 个文件',
      sourcePluginName: 'OSS 上传',
      tone: 'success',
      sensitive: false,
      privacyMode: true,
      collapsedCount: 1
    })
    assert.equal(unmasked.text, '已上传 2 个文件')

    const q = new PetNotificationQueue()

    // Global disable
    const disabled = q.enqueue(
      { pluginId: 'ext-a', text: 'hi' },
      { ...baseCtx(1000), pluginNotificationsEnabled: false }
    )
    assert.equal(disabled.result.delivery, 'suppressed')
    assert.equal(disabled.result.reason, 'plugin-notifications-disabled')

    // Per-plugin mute
    const muted = q.enqueue(
      { pluginId: 'ext-muted', text: 'hi' },
      { ...baseCtx(1000), mutedPlugins: ['ext-muted'] }
    )
    assert.equal(muted.result.delivery, 'suppressed')
    assert.equal(muted.result.reason, 'plugin-muted')

    // Pet disabled -> OS fallback with privacy mask applied!
    const fallback = q.enqueue(
      {
        pluginId: 'ext-chat',
        pluginName: '内网聊天',
        title: '王五',
        text: '机密合同金额 500 万',
        tone: 'message'
      },
      { ...baseCtx(2000), petWindowReady: false, privacyMode: true }
    )
    assert.equal(fallback.result.delivery, 'fallback-notification')
    assert.ok(fallback.fallbackNotification)
    assert.ok(!fallback.fallbackNotification.body.includes('500 万'))

    // Opt-out of fallback when chat is open
    const noFallback = q.enqueue(
      { pluginId: 'ext-chat', text: 'hello', fallbackToSystemNotification: false },
      { ...baseCtx(3000), chatOpen: true }
    )
    assert.equal(noFallback.result.delivery, 'suppressed')
    assert.equal(noFallback.result.reason, 'chat-open')
  })
})

describe('Plugin Background Service Protocol & One-Shot Script Hooks (Phase 2)', () => {
  it('computes exponential restart backoff and halts after crash window limit', () => {
    assert.equal(computeRestartBackoffMs(1), 2000)
    assert.equal(computeRestartBackoffMs(2), 5000)
    assert.equal(computeRestartBackoffMs(3), 10000)
    assert.equal(computeRestartBackoffMs(4), 20000)
    assert.equal(computeRestartBackoffMs(BACKGROUND_MAX_CRASHES_PER_WINDOW), 30000)
    assert.equal(computeRestartBackoffMs(BACKGROUND_MAX_CRASHES_PER_WINDOW + 1), null)
  })

  it('splits chunked NDJSON buffers and parses background child messages', () => {
    const s1 = splitNdjsonBuffer('', '{"type":"call","id":"1","method":"pet.')
    assert.deepEqual(s1.lines, [])
    const s2 = splitNdjsonBuffer(
      s1.rest,
      'notify","params":{"text":"hello"}}\r\nplain stdout log\n{"type":"rpc-response","id":"r9","ok":true,"result":{"n":42}}\n'
    )
    assert.equal(s2.lines.length, 3)
    assert.equal(s2.rest, '')

    const m0 = parseBackgroundChildMessage(s2.lines[0])
    assert.deepEqual(m0, {
      kind: 'call',
      id: '1',
      method: 'pet.notify',
      params: { text: 'hello' }
    })
    assert.equal(parseBackgroundChildMessage(s2.lines[1]), null)
    const m2 = parseBackgroundChildMessage(s2.lines[2])
    assert.deepEqual(m2, {
      kind: 'rpc-response',
      id: 'r9',
      ok: true,
      result: { n: 42 },
      error: undefined
    })
  })

  it('parses one-shot script stdout pet events and final result petNotify/petSpeak fields', () => {
    const ev1 = parseOneShotPetEventLine(
      '__TOOLBOX_EVENT__:{"type":"pet.notify","title":"同步完成","text":"已处理 10 项","tone":"success"}'
    )
    assert.equal(ev1?.kind, 'notify')
    assert.equal(ev1?.request.text, '已处理 10 项')

    const ev2 = parseOneShotPetEventLine(
      '__TOOLBOX_EVENT__:{"type":"pet.react","expression":"starry","anim":"jump"}'
    )
    assert.equal(ev2?.kind, 'react')
    assert.equal(ev2?.request.expression, 'starry')

    const ev3 = parseOneShotPetEventLine('__TOOLBOX_PET_NOTIFY__:视频转码已完成啦！')
    assert.equal(ev3?.kind, 'notify')
    assert.equal(ev3?.request.text, '视频转码已完成啦！')

    assert.equal(parseOneShotPetEventLine('普通日志输出'), null)

    const res1 = extractPetNotifyFromScriptResult({ ok: true, petSpeak: '周报填好啦~' })
    assert.deepEqual(res1, { text: '周报填好啦~' })

    const res2 = extractPetNotifyFromScriptResult({
      ok: true,
      petNotify: { title: 'OSS', text: '上传 3 个文件成功', tone: 'success' }
    })
    assert.equal(res2?.title, 'OSS')
    assert.equal(res2?.tone, 'success')
  })

  it('executes a full real Node child-process NDJSON roundtrip (init -> call -> rpc -> action -> shutdown)', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'toolbox-bg-test-'))
    const scriptPath = path.join(tmpDir, 'background.mjs')
    writeFileSync(
      scriptPath,
      `
import readline from 'node:readline'
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n')
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.type === 'init') {
    send({
      type: 'call',
      id: 'c1',
      method: 'pet.notify',
      params: { title: msg.pluginName, text: '张三给你发了一条消息：测试连通', tone: 'message' }
    })
  } else if (msg.type === 'rpc') {
    send({ type: 'rpc-response', id: msg.id, ok: true, result: { echo: msg.params.ping } })
  } else if (msg.type === 'action') {
    send({
      type: 'call',
      id: 'c2',
      method: 'ui.emit',
      params: { event: 'action-handled', data: { actionId: msg.actionId, roomId: msg.payload.roomId } }
    })
  } else if (msg.type === 'shutdown') {
    process.exit(0)
  }
})
`,
      'utf-8'
    )

    try {
      const child = spawn(process.execPath, [scriptPath], {
        cwd: tmpDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      })

      const received: ReturnType<typeof parseBackgroundChildMessage>[] = []
      let buf = ''

      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Background child roundtrip timed out')), 5000)

        child.stdout.setEncoding('utf-8')
        child.stdout.on('data', (chunk: string) => {
          const { lines, rest } = splitNdjsonBuffer(buf, chunk)
          buf = rest
          for (const line of lines) {
            const msg = parseBackgroundChildMessage(line)
            if (!msg) continue
            received.push(msg)
            if (msg.kind === 'call' && msg.id === 'c1') {
              child.stdin.write(JSON.stringify({ type: 'call-response', id: 'c1', ok: true, result: { delivery: 'pet-bubble' } }) + '\n')
              child.stdin.write(JSON.stringify({ type: 'rpc', id: 'r1', method: 'echo', params: { ping: 'manbo' } }) + '\n')
            } else if (msg.kind === 'rpc-response' && msg.id === 'r1') {
              child.stdin.write(JSON.stringify({ type: 'action', actionId: 'mark-read', payload: { roomId: 'room-42' } }) + '\n')
            } else if (msg.kind === 'call' && msg.id === 'c2') {
              child.stdin.write(JSON.stringify({ type: 'shutdown' }) + '\n')
            }
          }
        })

        child.on('error', (err) => {
          clearTimeout(timeout)
          reject(err)
        })
        child.on('close', (code) => {
          clearTimeout(timeout)
          if (code === 0) resolve()
          else reject(new Error(`Unexpected exit code ${code}`))
        })

        child.stdin.write(
          JSON.stringify({
            type: 'init',
            pluginId: 'ext-demo-chat',
            pluginName: '局域网聊天',
            pluginDir: tmpDir,
            dataDir: tmpDir
          }) + '\n'
        )
      })

      assert.equal(received.length, 3)
      assert.equal(received[0]?.kind, 'call')
      assert.equal(received[0]?.kind === 'call' ? received[0].method : '', 'pet.notify')
      assert.deepEqual(received[1], {
        kind: 'rpc-response',
        id: 'r1',
        ok: true,
        result: { echo: 'manbo' },
        error: undefined
      })
      assert.equal(received[2]?.kind, 'call')
      assert.deepEqual(received[2]?.kind === 'call' ? received[2].params : null, {
        event: 'action-handled',
        data: { actionId: 'mark-read', roomId: 'room-42' }
      })
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
