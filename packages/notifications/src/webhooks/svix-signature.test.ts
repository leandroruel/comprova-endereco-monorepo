import { createHmac, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { verifySvixSignature } from './svix-signature'

const secretBytes = randomBytes(32)
const secret = `whsec_${secretBytes.toString('base64')}`
const nowSeconds = 1_800_000_000

const sign = (id: string, timestamp: string, payload: string): string => {
  const signature = createHmac('sha256', secretBytes).update(`${id}.${timestamp}.${payload}`).digest('base64')
  return `v1,${signature}`
}

const headersFor = (payload: string, timestamp = String(nowSeconds)) => ({
  id: 'msg_123',
  timestamp,
  signature: sign('msg_123', timestamp, payload),
})

describe('svix signature verification', () => {
  it('aceita assinatura válida sobre o payload raw', () => {
    const payload = JSON.stringify({ type: 'email.delivered', data: { email_id: 'email_1' } })
    expect(
      verifySvixSignature({
        secret,
        headers: headersFor(payload),
        payload,
        now: () => nowSeconds * 1000,
      }),
    ).toBe(true)
  })

  it('rejeita payload alterado, assinatura inválida e timestamp fora da janela', () => {
    const payload = '{"type":"email.delivered"}'
    expect(
      verifySvixSignature({
        secret,
        headers: headersFor(payload),
        payload: '{"type":"email.bounced"}',
        now: () => nowSeconds * 1000,
      }),
    ).toBe(false)
    expect(
      verifySvixSignature({
        secret,
        headers: { ...headersFor(payload), signature: 'v1,invalida' },
        payload,
        now: () => nowSeconds * 1000,
      }),
    ).toBe(false)
    expect(
      verifySvixSignature({
        secret,
        headers: headersFor(payload, String(nowSeconds - 3600)),
        payload,
        now: () => nowSeconds * 1000,
      }),
    ).toBe(false)
  })

  it('aceita múltiplas assinaturas na rotação de segredo e exige cabeçalhos', () => {
    const payload = '{}'
    const valid = headersFor(payload)
    expect(
      verifySvixSignature({
        secret,
        headers: { ...valid, signature: `v1,invalida ${valid.signature}` },
        payload,
        now: () => nowSeconds * 1000,
      }),
    ).toBe(true)
    expect(
      verifySvixSignature({
        secret,
        headers: { id: undefined, timestamp: valid.timestamp, signature: valid.signature },
        payload,
        now: () => nowSeconds * 1000,
      }),
    ).toBe(false)
  })
})
