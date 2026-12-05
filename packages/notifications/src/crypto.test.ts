import { describe, expect, it } from 'vitest'
import { decryptJson, encryptJson } from './crypto'

describe('email payload crypto', () => {
  it('cifra e recupera JSON com AES-256-GCM', () => {
    const secret = 'chave-de-teste-com-entropia-suficiente'
    const value = { actionUrl: 'https://app.example.com/?token=segredo', expiresAt: '2026-12-12' }
    const sealed = encryptJson(secret, value)

    expect(sealed.length).toBeGreaterThan(29)
    expect(sealed.toString('utf8')).not.toContain('segredo')
    expect(decryptJson(secret, sealed)).toEqual(value)
  })

  it('produz envelopes diferentes para o mesmo payload', () => {
    const secret = 'chave-de-teste-com-entropia-suficiente'
    expect(encryptJson(secret, { token: 'a' }).equals(encryptJson(secret, { token: 'a' }))).toBe(false)
  })

  it('falha com outra chave ou payload adulterado', () => {
    const secret = 'chave-de-teste-com-entropia-suficiente'
    const sealed = encryptJson(secret, { token: 'segredo' })
    expect(() => decryptJson('outra-chave-de-teste', sealed)).toThrow()

    const tampered = Buffer.from(sealed)
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 1
    expect(() => decryptJson(secret, tampered)).toThrow()
  })
})
