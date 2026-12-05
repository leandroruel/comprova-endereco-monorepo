import { describe, expect, it } from 'vitest'
import { extractInvitationToken } from './invitation-url'

describe('extractInvitationToken', () => {
  it('lê o token do convite e preserva tokens com caracteres codificados', () => {
    expect(extractInvitationToken('?invitation=abc-123')).toBe('abc-123')
    expect(extractInvitationToken('?foo=1&invitation=a%2Bb%2Fc')).toBe('a+b/c')
  })

  it('ignora valores ausentes ou vazios', () => {
    expect(extractInvitationToken('')).toBeNull()
    expect(extractInvitationToken('?invitation=')).toBeNull()
    expect(extractInvitationToken('?invitation=%20')).toBeNull()
  })
})
