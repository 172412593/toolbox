import assert from 'node:assert/strict'
import test from 'node:test'
import {
  expandKnownFolderPath,
  formatWechatBubbleText,
  isWechatNotificationHandler,
  parseNotifyIconWechatMapping,
  parseTrayPopupTexts,
  parseWechatSessionLabel,
  parseWindowsToastPayload,
  WechatNotificationDeduper,
  WechatUnreadTracker
} from '../src/main/services/wechat-notify-core.ts'
import { createDarwinWechatNotifyAdapter } from '../src/main/services/wechat-notify-darwin.ts'
import { buildWechatUiaPowerShellScript } from '../src/main/services/wechat-uia-script.ts'

test('parseWindowsToastPayload extracts sender, body, and XML entities cleanly', () => {
  const xml = Buffer.from(
    `<toast><visual><binding template="ToastGeneric"><text>张三</text><text>接口 &amp; 文档已更新 &#x1F389;</text></binding></visual></toast>`,
    'utf-8'
  )
  const parsed = parseWindowsToastPayload(xml)
  assert.equal(parsed.sender, '张三')
  assert.equal(parsed.body, '接口 & 文档已更新 🎉')

  const threeLine = `<toast><visual><binding><text>微信</text><text>产品群</text><text>李四: 明天评审</text></binding></visual></toast>`
  const parsed3 = parseWindowsToastPayload(threeLine)
  assert.equal(parsed3.sender, '产品群')
  assert.equal(parsed3.body, '李四: 明天评审')

  const singleColon = `<toast><visual><binding><text>王五：在吗？</text></binding></visual></toast>`
  const parsed1 = parseWindowsToastPayload(singleColon)
  assert.equal(parsed1.sender, '王五')
  assert.equal(parsed1.body, '在吗？')
})

test('parseNotifyIconWechatMapping maps Weixin.exe and WeChat.exe registry keys and expands KnownFolders', () => {
  const sampleReg = `
HKEY_CURRENT_USER\\Control Panel\\NotifyIconSettings\\11823808254142184851
    ExecutablePath    REG_SZ    {6D809377-6AF0-444B-8957-A3773F02200E}\\Tencent\\Weixin\\Weixin.exe

HKEY_CURRENT_USER\\Control Panel\\NotifyIconSettings\\7166258773387009208
    ExecutablePath    REG_SZ    {7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E}\\Tencent\\WeChat\\WeChat.exe

HKEY_CURRENT_USER\\Control Panel\\NotifyIconSettings\\11071767291724069385
    ExecutablePath    REG_SZ    C:\\Users\\dev\\Documents\\xwechat_files\\v2rayN.exe
`
  const mapped = parseNotifyIconWechatMapping(sampleReg, {
    ProgramFiles: 'C:\\Program Files',
    'ProgramFiles(x86)': 'C:\\Program Files (x86)'
  })
  assert.deepEqual(mapped.aumids, [
    'NotifyIconGeneratedAumid_11823808254142184851',
    'NotifyIconGeneratedAumid_7166258773387009208'
  ])
  assert.deepEqual(mapped.exePaths, [
    'C:\\Program Files\\Tencent\\Weixin\\Weixin.exe',
    'C:\\Program Files (x86)\\Tencent\\WeChat\\WeChat.exe'
  ])
  assert.equal(
    expandKnownFolderPath('{6D809377-6AF0-444B-8957-A3773F02200E}\\Tencent\\Weixin\\Weixin.exe', {
      ProgramFiles: 'C:\\Program Files'
    }),
    'C:\\Program Files\\Tencent\\Weixin\\Weixin.exe'
  )
})

test('isWechatNotificationHandler matches WeChat/Weixin AUMIDs and excludes unrelated apps', () => {
  const known = new Set(['notifyicongeneratedaumid_11823808254142184851'])
  assert.equal(isWechatNotificationHandler('NotifyIconGeneratedAumid_11823808254142184851', known), true)
  assert.equal(isWechatNotificationHandler('{6D809377-6AF0-444B-8957-A3773F02200E}\\Tencent\\Weixin\\Weixin.exe', known), true)
  assert.equal(isWechatNotificationHandler('Tencent.WeChat', known), true)
  assert.equal(isWechatNotificationHandler('{CUSTOM-GUID}', known, ['{CUSTOM-GUID}']), true)

  assert.equal(isWechatNotificationHandler('WeixinShare_fv0hcek9q9tbw!WeixinShare', known), false)
  assert.equal(isWechatNotificationHandler('QQ', known), false)
  assert.equal(isWechatNotificationHandler('electron.app.Antigravity', known), false)
})

test('formatWechatBubbleText respects all three privacy modes cleanly', () => {
  const msg = { sender: '老板', body: '下午两点开需求评审会，记得带一下上线清单' }
  assert.equal(
    formatWechatBubbleText(msg, 'full').text,
    '老板：下午两点开需求评审会，记得带一下上线清单'
  )
  assert.equal(formatWechatBubbleText(msg, 'sender-only').text, '收到来自「老板」的新消息')
  assert.equal(formatWechatBubbleText(msg, 'minimal').text, '收到一条新的微信消息')
})

test('WechatNotificationDeduper deduplicates by order/id and content within cooldown window', () => {
  const deduper = new WechatNotificationDeduper(3000)
  assert.equal(deduper.shouldEmit({ order: 10, id: 1, sender: '张三', body: '在吗' }, 1000), true)
  assert.equal(deduper.shouldEmit({ order: 10, id: 1, sender: '张三', body: '在吗' }, 1500), false)
  assert.equal(deduper.shouldEmit({ order: 11, id: 2, sender: '张三', body: '在吗' }, 2500), false)
  assert.equal(deduper.shouldEmit({ order: 12, id: 3, sender: '张三', body: '在吗' }, 5000), true)
})

test('createDarwinWechatNotifyAdapter exposes clean macOS placeholder contract without throwing', async () => {
  const darwin = createDarwinWechatNotifyAdapter()
  assert.equal(darwin.platform, 'darwin')
  const st = darwin.getStatus()
  assert.equal(st.platform, 'darwin')
  assert.equal(st.supported, false)
  assert.equal(st.running, false)
  await darwin.discoverSources()
  darwin.start({
    getExtraAppIds: () => [],
    onWechatMessage: () => {},
    onObservedApp: () => {},
    onStateChanged: () => {}
  })
  const act = await darwin.activateWechat()
  assert.equal(act.ok, false)
  assert.match(act.error || '', /macOS|darwin/)
  darwin.stop()
  darwin.dispose()
})

test('parseTrayPopupTexts parses WeChat 4.x tray popup ("1", "雷永麟", "暂不处理") accurately', () => {
  const single = parseTrayPopupTexts(['1', '雷永麟', '暂不处理'])
  assert.deepEqual(single, [
    { sender: '雷永麟', unreadCount: 1, preview: '', source: 'tray-popup' }
  ])

  const multi = parseTrayPopupTexts(['微信', '2', '雷永麟', '5', '产品讨论群', '暂不处理', '忽略全部'])
  assert.equal(multi.length, 2)
  assert.deepEqual(multi[0], {
    sender: '雷永麟',
    unreadCount: 2,
    preview: '',
    source: 'tray-popup'
  })
  assert.deepEqual(multi[1], {
    sender: '产品讨论群',
    unreadCount: 5,
    preview: '',
    source: 'tray-popup'
  })

  const suffixStyle = parseTrayPopupTexts(['雷永麟', '3', '产品讨论群', '5', '暂不处理'])
  assert.deepEqual(suffixStyle, [
    { sender: '雷永麟', unreadCount: 3, preview: '', source: 'tray-popup' },
    { sender: '产品讨论群', unreadCount: 5, preview: '', source: 'tray-popup' }
  ])
})

test('parseWechatSessionLabel parses WeChat 3.x/4.x unread session rows and strips timestamps', () => {
  const a = parseWechatSessionLabel('雷永麟 1条未读 刚才发的包测一下 14:43')
  assert.deepEqual(a, {
    sender: '雷永麟',
    unreadCount: 1,
    preview: '刚才发的包测一下',
    source: 'main-window'
  })

  const b = parseWechatSessionLabel('研发群 [3条] 张三: 已合并 昨天')
  assert.deepEqual(b, {
    sender: '研发群',
    unreadCount: 3,
    preview: '张三: 已合并',
    source: 'main-window'
  })

  const c = parseWechatSessionLabel('雷永麟\n2条新消息\n[图片]\n14:45')
  assert.deepEqual(c, {
    sender: '雷永麟',
    unreadCount: 2,
    preview: '[图片]',
    source: 'main-window'
  })

  assert.equal(parseWechatSessionLabel('雷永麟 已经读过的消息 14:10'), null)
})

test('WechatUnreadTracker establishes baseline silently and emits only new/increased messages', () => {
  const tracker = new WechatUnreadTracker()

  // Initial baseline should not spam existing unread chats
  const initAlerts = tracker.ingest(
    [{ sender: '旧未读群', unreadCount: 5, preview: '早安', source: 'main-window' }],
    { authoritativeSnapshot: true, now: 1000 }
  )
  assert.equal(initAlerts.length, 0)

  // New unread sender arrives -> alert!
  const alert1 = tracker.ingest(
    [
      { sender: '旧未读群', unreadCount: 5, preview: '早安', source: 'main-window' },
      { sender: '雷永麟', unreadCount: 1, preview: '', source: 'tray-popup' }
    ],
    { now: 2000 }
  )
  assert.equal(alert1.length, 1)
  assert.equal(alert1[0].sender, '雷永麟')

  // Same snapshot again -> no duplicate alert
  const dup = tracker.ingest(
    [{ sender: '雷永麟', unreadCount: 1, preview: '', source: 'tray-popup' }],
    { now: 3000 }
  )
  assert.equal(dup.length, 0)

  // Unread count increases from 1 -> 2 -> alert again!
  const alert2 = tracker.ingest(
    [{ sender: '雷永麟', unreadCount: 2, preview: '在吗', source: 'main-window' }],
    { authoritativeSnapshot: true, now: 4000 }
  )
  assert.equal(alert2.length, 1)
  assert.equal(alert2[0].unreadCount, 2)

  // User reads all messages (authoritative empty snapshot), then new message arrives -> alerts again!
  assert.equal(tracker.ingest([], { authoritativeSnapshot: true, now: 5000 }).length, 0)
  const alert3 = tracker.ingest(
    [{ sender: '雷永麟', unreadCount: 1, preview: '收到', source: 'main-window' }],
    { authoritativeSnapshot: true, now: 6000 }
  )
  assert.equal(alert3.length, 1)
  assert.equal(alert3[0].preview, '收到')
})

test('buildWechatUiaPowerShellScript emits pure 7-bit ASCII so GBK PowerShell stdin never corrupts C# literals', () => {
  const script = buildWechatUiaPowerShellScript(4242)
  assert.ok(script.includes('$parentPid = 4242'))
  assert.ok(script.includes('ToolBoxWechatUiaProbe'))
  assert.ok(script.includes('\\u6682\\u4e0d\\u5904\\u7406')) // 暂不处理
  for (let i = 0; i < script.length; i++) {
    assert.ok(
      script.charCodeAt(i) <= 127,
      `Found non-ASCII character at index ${i}: ${JSON.stringify(script[i])}`
    )
  }
})
