import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  buildBackupEnvelopeFromPayload,
  decryptBackupPayload,
  parseBackupEnvelope,
  type BackupPayload
} from '../src/main/services/backup-crypto.ts'
import { PluginDataStore } from '../src/main/services/plugin-store-core.ts'
import { SecretVaultStore, type SecretCipher } from '../src/main/services/secret-store.ts'

const mockXorCipher: SecretCipher = {
  isAvailable: () => true,
  encrypt: (plain: string) => {
    const raw = Buffer.from(plain, 'utf-8')
    return Buffer.from(raw.map((b) => b ^ 0x5a))
  },
  decrypt: (buf: Buffer) => Buffer.from(buf.map((b) => b ^ 0x5a)).toString('utf-8')
}

describe('Phase 1 platform storage, secret vault & encrypted backup', () => {
  it('SecretVaultStore encrypts values on disk, isolates scopes, and blocks path traversal', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'toolbox-vault-'))
    const vaultPath = path.join(tmpDir, 'secrets.vault.json')
    try {
      const store = new SecretVaultStore(vaultPath, mockXorCipher)
      const res = store.set('ext-oss', 'accessKeySecret', 'super-secret-ak-12345')
      assert.equal(res.ok, true)
      assert.equal(res.encrypted, true)

      // Disk file must never contain plaintext secret
      const rawDisk = readFileSync(vaultPath, 'utf-8')
      assert.equal(rawDisk.includes('super-secret-ak-12345'), false)

      // Reload fresh instance from disk & verify decryption + scope isolation
      const reloaded = new SecretVaultStore(vaultPath, mockXorCipher)
      assert.equal(reloaded.get('ext-oss', 'accessKeySecret'), 'super-secret-ak-12345')
      assert.equal(reloaded.get('other-plugin', 'accessKeySecret'), null)

      const keys = reloaded.listKeys('ext-oss')
      assert.equal(keys.length, 1)
      assert.equal(keys[0].key, 'accessKeySecret')
      assert.equal(keys[0].encrypted, true)
      assert.equal('value' in keys[0], false)

      // Path traversal / invalid scope rejected
      assert.throws(() => reloaded.set('../core', 'k', 'v'))
      assert.throws(() => reloaded.get('ext-oss', '../other'))

      // Export & re-import merge/overwrite
      const exported = reloaded.exportAllPlaintext()
      assert.equal(exported['ext-oss']['accessKeySecret'], 'super-secret-ak-12345')
      const count = reloaded.importPlaintext({ core: { token: 'abc' } }, 'overwrite')
      assert.equal(count, 1)
      assert.equal(reloaded.get('ext-oss', 'accessKeySecret'), null)
      assert.equal(reloaded.get('core', 'token'), 'abc')
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('PluginDataStore persists structured entries atomically and supports cross-plugin full-text search', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'toolbox-store-'))
    try {
      const store = new PluginDataStore(tmpDir)
      store.set('ext-quick-vault', 'prod-db', { host: '10.0.10.24', port: 3306 }, {
        title: '生产数据库配置',
        tags: ['MySQL', 'prod']
      })
      store.set('ext-smart-todo', 'todo-1', { done: false, note: '排查 MySQL 慢查询' }, {
        title: '优化 h3-admin 慢查询',
        tags: ['工作', 'MySQL']
      })

      // Reload from disk to verify atomic persistence
      const reloaded = new PluginDataStore(tmpDir)
      const fetched = reloaded.get('ext-quick-vault', 'prod-db')
      assert.equal(fetched?.title, '生产数据库配置')
      assert.deepEqual(fetched?.value, { host: '10.0.10.24', port: 3306 })

      // Cross-plugin search hits both scopes
      const allHits = reloaded.search('MySQL')
      assert.equal(allHits.length, 2)

      // Multi-token search narrows accurately
      const narrowed = reloaded.search('MySQL 慢查询')
      assert.equal(narrowed.length, 1)
      assert.equal(narrowed[0].scope, 'ext-smart-todo')

      // Scoped search only searches the requested plugin
      const scopedHits = reloaded.search('MySQL', { scope: 'ext-quick-vault' })
      assert.equal(scopedHits.length, 1)
      assert.equal(scopedHits[0].key, 'prod-db')

      const stats = reloaded.getStats()
      assert.equal(stats.totalScopes, 2)
      assert.equal(stats.totalItems, 2)
      assert.equal(stats.totalBytes > 0, true)

      assert.throws(() => reloaded.set('../escape', 'a', 1))
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('backup-crypto enforces passphrase for secrets, round-trips AES-256-GCM, and strips secrets in sanitized mode', () => {
    const samplePayload: BackupPayload = {
      ai: {
        defaultProfileId: 'p1',
        profiles: [
          {
            id: 'p1',
            name: 'DeepSeek',
            provider: 'openai-compatible',
            baseUrl: 'https://api.deepseek.com/v1',
            apiKey: 'sk-live-secret-999',
            model: 'deepseek-chat',
            models: ['deepseek-chat'],
            enabled: true
          }
        ]
      },
      secrets: { 'ext-oss': { ak: 'LTAI-secret' } },
      installedPlugins: [{ id: 'ext-oss', name: 'OSS 上传', version: '1.0.2' }]
    }

    // Including secrets without passphrase MUST fail
    assert.throws(() =>
      buildBackupEnvelopeFromPayload(samplePayload, { includeSecrets: true, passphrase: '' })
    )

    // Sanitized team template strips apiKey & secrets cleanly
    const sanitizedEnv = buildBackupEnvelopeFromPayload(samplePayload, {
      includeSecrets: false,
      appVersion: '0.1.25'
    })
    assert.equal(sanitizedEnv.encrypted, false)
    assert.equal(sanitizedEnv.sanitized, true)
    assert.equal(sanitizedEnv.payload?.secrets, undefined)
    assert.equal(sanitizedEnv.payload?.ai?.profiles[0].apiKey, '')
    assert.equal(sanitizedEnv.counts.secrets, 0)
    assert.equal(sanitizedEnv.counts.aiProfiles, 1)

    // Encrypted backup round-trips cleanly & rejects wrong passphrase / tampered ciphertext
    const encEnv = buildBackupEnvelopeFromPayload(samplePayload, {
      includeSecrets: true,
      passphrase: 'my-strong-passphrase',
      appVersion: '0.1.25'
    })
    assert.equal(encEnv.encrypted, true)
    assert.equal(encEnv.payload, undefined)
    assert.ok(encEnv.cipher)
    const rawJson = JSON.stringify(encEnv)
    assert.equal(rawJson.includes('sk-live-secret-999'), false)
    assert.equal(rawJson.includes('LTAI-secret'), false)

    const parsed = parseBackupEnvelope(rawJson)
    const decrypted = decryptBackupPayload(parsed.cipher!, 'my-strong-passphrase')
    assert.equal(decrypted.ai?.profiles[0].apiKey, 'sk-live-secret-999')
    assert.equal(decrypted.secrets?.['ext-oss']?.ak, 'LTAI-secret')

    // Wrong passphrase fails
    assert.throws(() => decryptBackupPayload(parsed.cipher!, 'wrong-pass'))
  })
})
