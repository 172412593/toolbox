import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildBrowserLaunchArgs,
  buildClickExpression,
  buildFillExpression,
  buildReadTextExpression,
  CdpSessionClient,
  detectSystemChromiumExecutables,
  getDefaultBrowserCandidates,
  sanitizeBrowserProfileId,
  validateNavigationUrl,
  type CdpSocketLike
} from '../src/main/services/cdp-core.ts'

class MockCdpSocket implements CdpSocketLike {
  readyState = 0
  sent: Array<{ id: number; method: string; params: Record<string, unknown> }> = []
  closed = false
  private listeners = new Map<string, Set<(ev: unknown) => void>>()
  private handler: (
    msg: { id: number; method: string; params: Record<string, unknown> },
    emit: (payload: unknown) => void
  ) => void

  constructor(
    handler: (
      msg: { id: number; method: string; params: Record<string, unknown> },
      emit: (payload: unknown) => void
    ) => void
  ) {
    this.handler = handler
    queueMicrotask(() => {
      if (this.closed) return
      this.readyState = 1
      this.emit('open', {})
    })
  }

  addEventListener(type: string, listener: (ev: unknown) => void): void {
    const set = this.listeners.get(type) ?? new Set()
    set.add(listener)
    this.listeners.set(type, set)
  }

  removeEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(listener)
  }

  private emit(type: string, ev: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn(ev)
    }
  }

  send(data: string): void {
    const parsed = JSON.parse(data) as {
      id: number
      method: string
      params: Record<string, unknown>
    }
    this.sent.push(parsed)
    this.handler(parsed, (payload) => {
      queueMicrotask(() => {
        if (!this.closed) {
          this.emit('message', { data: JSON.stringify(payload) })
        }
      })
    })
  }

  close(): void {
    this.closed = true
    this.readyState = 3
    this.emit('close', {})
  }
}

test('sanitizeBrowserProfileId normalizes valid IDs and blocks path traversal / reserved names', () => {
  assert.equal(sanitizeBrowserProfileId('Default'), 'default')
  assert.equal(sanitizeBrowserProfileId('  work_account 01  '), 'work_account-01')
  assert.equal(sanitizeBrowserProfileId('oa..prod'), 'oa-prod')
  assert.throws(() => sanitizeBrowserProfileId('...'))
  assert.throws(() => sanitizeBrowserProfileId('   '))
  assert.throws(() => sanitizeBrowserProfileId('CON'))
})

test('validateNavigationUrl permits http/https/about:blank and rejects dangerous schemes', () => {
  assert.equal(validateNavigationUrl('about:blank'), 'about:blank')
  assert.equal(validateNavigationUrl('https://example.com/path?a=1'), 'https://example.com/path?a=1')
  assert.equal(validateNavigationUrl('example.com/docs'), 'https://example.com/docs')
  assert.throws(() => validateNavigationUrl('file:///C:/Windows/win.ini'))
  assert.throws(() => validateNavigationUrl('javascript:alert(1)'))
  assert.throws(() => validateNavigationUrl('chrome://settings'))
})

test('detectSystemChromiumExecutables probes platform paths and deduplicates hits', () => {
  const winCandidates = getDefaultBrowserCandidates('win32', {
    ProgramFiles: 'C:\\Program Files',
    'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local'
  })
  assert.ok(winCandidates.some((c) => c.path.endsWith('msedge.exe')))
  assert.ok(winCandidates.some((c) => c.path.endsWith('chrome.exe')))

  const existing = new Set([
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
  ])
  const found = detectSystemChromiumExecutables(winCandidates, (p) => existing.has(p))
  assert.equal(found.length, 2)
  assert.equal(found[0].label, 'Microsoft Edge')
  assert.equal(found[1].label, 'Google Chrome')
})

test('buildBrowserLaunchArgs generates headless and headed CDP args cleanly', () => {
  const headlessArgs = buildBrowserLaunchArgs({
    port: 19333,
    userDataDir: 'C:\\Data\\profiles\\default',
    headless: true,
    startUrl: 'https://example.com',
    platform: 'win32'
  })
  assert.ok(headlessArgs.includes('--remote-debugging-port=19333'))
  assert.ok(headlessArgs.includes('--user-data-dir=C:\\Data\\profiles\\default'))
  assert.ok(headlessArgs.includes('--headless=new'))
  assert.equal(headlessArgs[headlessArgs.length - 1], 'https://example.com/')

  const headedArgs = buildBrowserLaunchArgs({
    port: 19444,
    userDataDir: '/tmp/prof',
    headless: false,
    platform: 'linux'
  })
  assert.ok(!headedArgs.includes('--headless=new'))
  assert.ok(headedArgs.includes('--password-store=basic'))
  assert.equal(headedArgs[headedArgs.length - 1], 'about:blank')
})

test('CdpSessionClient handles evaluate, screenshot, errors, and timeouts over transport', async () => {
  const client = new CdpSessionClient(
    () =>
      new MockCdpSocket((msg, emit) => {
        if (msg.method === 'Runtime.evaluate') {
          const expr = String(msg.params.expression || '')
          if (expr.includes('THROW_ME')) {
            emit({
              id: msg.id,
              result: {
                exceptionDetails: {
                  text: 'Uncaught ReferenceError',
                  exception: { description: 'ReferenceError: boom is not defined' }
                }
              }
            })
            return
          }
          emit({
            id: msg.id,
            result: { result: { type: 'object', value: { title: 'Demo Page', count: 42 } } }
          })
          return
        }
        if (msg.method === 'Page.enable') {
          emit({ id: msg.id, result: {} })
          return
        }
        if (msg.method === 'Page.captureScreenshot') {
          emit({ id: msg.id, result: { data: 'iVBORw0KGgo=' } })
          return
        }
        if (msg.method === 'Slow.command') {
          // intentionally never reply to verify timeout handling
          return
        }
        emit({ id: msg.id, error: { code: -32601, message: 'Method not found' } })
      })
  )

  await client.connect('ws://127.0.0.1:19222/devtools/page/1', 2000)

  const evalVal = await client.evaluate('({ title: document.title })')
  assert.deepEqual(evalVal, { title: 'Demo Page', count: 42 })

  await assert.rejects(() => client.evaluate('THROW_ME()'), /boom is not defined/)

  const dataUrl = await client.captureScreenshot(false)
  assert.equal(dataUrl, 'data:image/png;base64,iVBORw0KGgo=')

  await assert.rejects(() => client.send('Slow.command', {}, 40), /超时/)

  client.close()
})

test('DOM helper expressions escape selectors and values safely', () => {
  const readExpr = buildReadTextExpression('div[data-id="main"]', 2000)
  assert.ok(readExpr.includes('div[data-id=\\"main\\"]'))
  assert.ok(readExpr.includes('2000'))

  const clickExpr = buildClickExpression('#submit-btn')
  assert.ok(clickExpr.includes('#submit-btn'))
  assert.ok(clickExpr.includes('.click()'))

  const fillExpr = buildFillExpression('input[name="q"]', 'hello "world"')
  assert.ok(fillExpr.includes('hello \\"world\\"'))
  assert.ok(fillExpr.includes("new Event('input'"))
})
