import { app, safeStorage } from 'electron'
import path from 'node:path'
import { SecretVaultStore, type SecretCipher } from './secret-store'

export { SecretVaultStore, sanitizeSecretKey, sanitizeSecretScope, type SecretCipher } from './secret-store'

function createElectronCipher(): SecretCipher {
  return {
    isAvailable: () => {
      try {
        return Boolean(safeStorage && safeStorage.isEncryptionAvailable())
      } catch {
        return false
      }
    },
    encrypt: (plain: string) => safeStorage.encryptString(plain),
    decrypt: (buf: Buffer) => safeStorage.decryptString(buf)
  }
}

let singleton: SecretVaultStore | null = null

export function getSecretVault(): SecretVaultStore {
  if (!singleton) {
    const vaultPath = path.join(app.getPath('userData'), 'secrets.vault.json')
    singleton = new SecretVaultStore(vaultPath, createElectronCipher())
  }
  return singleton
}
