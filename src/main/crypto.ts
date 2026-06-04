import { safeStorage } from 'electron'

// Encrypt/decrypt API keys at rest.
// Falls back to plaintext storage on platforms where safeStorage is unavailable.
// In that case we log a warning ONCE per process to avoid log spam.

let warned = false
function warnOnce(): void {
  if (warned) return
  warned = true
  console.warn('[crypto] safeStorage unavailable on this platform; API keys will be stored unencrypted')
}

export function encryptString(plain: string): Buffer | null {
  if (!plain) return null
  if (!safeStorage.isEncryptionAvailable()) {
    warnOnce()
    return Buffer.from(plain, 'utf-8')
  }
  return safeStorage.encryptString(plain)
}

export function decryptString(buf: Buffer | null): string | null {
  if (!buf || buf.length === 0) return null
  if (!safeStorage.isEncryptionAvailable()) {
    warnOnce()
    return buf.toString('utf-8')
  }
  try {
    return safeStorage.decryptString(buf)
  } catch (err) {
    console.error('[crypto] decrypt failed:', (err as Error).message)
    return null
  }
}
