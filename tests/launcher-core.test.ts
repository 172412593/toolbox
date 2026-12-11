import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  computeLauncherBounds,
  evaluateInstantQuery,
  evaluateMathExpression,
  parseLauncherQuery
} from '../src/main/services/launcher-core.ts'

describe('Phase 3 global launcher core', () => {
  it('evaluateMathExpression safely evaluates arithmetic with precedence, parens, powers, and hex', () => {
    assert.equal(evaluateMathExpression('2 + 3 * 4'), 14)
    assert.equal(evaluateMathExpression('(2 + 3) * 4'), 20)
    assert.equal(evaluateMathExpression('2 ^ 10'), 1024)
    assert.equal(evaluateMathExpression('0xff + 1'), 256)
    assert.equal(evaluateMathExpression('-5 + 12 / 3'), -1)
    assert.equal(evaluateMathExpression('10 / 0'), null)
    assert.equal(evaluateMathExpression('process.exit(1)'), null)
    assert.equal(evaluateMathExpression('1733890000'), null) // plain timestamp is not math
  })

  it('evaluateInstantQuery handles uuid, timestamps, base64, url codec, and math', () => {
    const fixedNow = 1765420800000
    const uuidHits = evaluateInstantQuery('uuid', fixedNow)
    assert.equal(uuidHits.length, 1)
    assert.match(uuidHits[0].copyText!, /^[0-9a-f-]{36}$/i)

    const tsHits = evaluateInstantQuery('ts', fixedNow)
    assert.equal(tsHits.length, 2)
    assert.equal(tsHits[0].copyText, '1765420800')
    assert.equal(tsHits[1].copyText, '1765420800000')

    const decodedTs = evaluateInstantQuery('1765420800', fixedNow)
    assert.equal(decodedTs.length, 1)
    assert.equal(decodedTs[0].badge, '秒级时间')

    const b64 = evaluateInstantQuery('b64 hello')
    assert.equal(b64[0].copyText, 'aGVsbG8=')
    const b64d = evaluateInstantQuery('b64d aGVsbG8=')
    assert.equal(b64d[0].copyText, 'hello')

    const url = evaluateInstantQuery('url a b')
    assert.equal(url[0].copyText, 'a%20b')
    const urld = evaluateInstantQuery('urld a%20b')
    assert.equal(urld[0].copyText, 'a b')
  })

  it('parseLauncherQuery routes @曼波, cb, kv, and default queries cleanly', () => {
    assert.deepEqual(parseLauncherQuery('@曼波 整理今天日报'), {
      mode: 'manbo',
      term: '整理今天日报',
      raw: '@曼波 整理今天日报'
    })
    assert.deepEqual(parseLauncherQuery('cb mysql'), {
      mode: 'clipboard',
      term: 'mysql',
      raw: 'cb mysql'
    })
    assert.deepEqual(parseLauncherQuery('kv oss'), {
      mode: 'storage',
      term: 'oss',
      raw: 'kv oss'
    })
    assert.deepEqual(parseLauncherQuery('json'), {
      mode: 'all',
      term: 'json',
      raw: 'json'
    })
  })

  it('computeLauncherBounds centers strictly inside the cursor monitor on dual-monitor setups', () => {
    const displays = [
      { x: 0, y: 0, width: 1920, height: 1040 },
      { x: 1920, y: 0, width: 1920, height: 1040 }
    ]
    const b1 = computeLauncherBounds({ x: 400, y: 500 }, displays, { width: 660, height: 470 })
    assert.equal(b1.x, 630)
    assert.equal(b1.x >= 12 && b1.x + b1.width <= 1908, true)

    const b2 = computeLauncherBounds({ x: 2500, y: 500 }, displays, { width: 660, height: 470 })
    assert.equal(b2.x, 1920 + 630)
    assert.equal(b2.x >= 1932 && b2.x + b2.width <= 3828, true)
  })
})
