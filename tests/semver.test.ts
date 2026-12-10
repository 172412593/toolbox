import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { compareSemver } from '../src/shared/semver.ts'

describe('compareSemver', () => {
  it('compares core numeric versions including v prefix and multi-digit segments', () => {
    assert.ok(compareSemver('0.1.23', '0.1.9') > 0)
    assert.ok(compareSemver('v1.2.0', '1.2.0') === 0)
    assert.ok(compareSemver('1.0.0', '2.0.0') < 0)
    assert.ok(compareSemver('1.2', '1.2.0') === 0)
  })

  it('orders prereleases below stable releases and compares prerelease identifiers', () => {
    assert.ok(compareSemver('0.1.18-beta.1', '0.1.18') < 0)
    assert.ok(compareSemver('0.1.18', '0.1.18-rc.1') > 0)
    assert.ok(compareSemver('1.0.0-alpha.2', '1.0.0-alpha.10') < 0)
    assert.ok(compareSemver('1.0.0-alpha.9', '1.0.0-beta.1') < 0)
    assert.ok(compareSemver('1.0.0+20261210', '1.0.0+other') === 0)
  })
})
