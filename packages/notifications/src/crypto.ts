import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

const VERSION = 1
const IV_BYTES = 12
const TAG_BYTES = 16

const deriveKey = (secret: string): Buffer =>
  createHash('sha256').update(`comprova-email-payload:${secret}`).digest()

/**
 * Cifra um objeto JSON com AES-256-GCM. O envelope é
 * `version(1) || iv(12) || tag(16) || ciphertext`.
 */
export const encryptJson = (secret: string, value: unknown): Buffer => {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', deriveKey(secret), iv)
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), ciphertext])
}

export const decryptJson = <T>(secret: string, sealed: Buffer): T => {
  const version = sealed[0]
  if (version !== VERSION) {
    throw new Error(`unsupported email payload envelope version: ${String(version)}`)
  }
  const iv = sealed.subarray(1, 1 + IV_BYTES)
  const tag = sealed.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES)
  const ciphertext = sealed.subarray(1 + IV_BYTES + TAG_BYTES)
  const decipher = createDecipheriv('aes-256-gcm', deriveKey(secret), iv)
  decipher.setAuthTag(tag)
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  return JSON.parse(plaintext) as T
}
