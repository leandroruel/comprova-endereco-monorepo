import { createHmac, randomBytes } from 'node:crypto'
import Fastify from 'fastify'
import fastifyRawBody from 'fastify-raw-body'
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from '@fastify/type-provider-zod'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createLogger } from '@comprova/observability'
import type { EmailService } from '@comprova/notifications'
import { registerResendWebhookRoutes } from '../src/modules/notifications/resend-webhook.routes.js'

const secretBytes = randomBytes(32)
const secret = `whsec_${secretBytes.toString('base64')}`
const recordProviderEvent = vi.fn(async () => ({ duplicate: false, deliveryUpdated: true }))
const emailService = { recordProviderEvent } as unknown as EmailService

const app = Fastify().withTypeProvider<ZodTypeProvider>()
app.setValidatorCompiler(validatorCompiler)
app.setSerializerCompiler(serializerCompiler)
await app.register(fastifyRawBody, { global: false })
registerResendWebhookRoutes(app, {
  emailService,
  secret,
  logger: createLogger({ level: 'silent' }),
})
await app.ready()

afterAll(async () => {
  await app.close()
})

const signedRequest = (payload: string, eventId = 'evt-route-1') => {
  const timestamp = String(Math.floor(Date.now() / 1000))
  const signature = createHmac('sha256', secretBytes)
    .update(`${eventId}.${timestamp}.${payload}`)
    .digest('base64')
  return {
    method: 'POST' as const,
    url: '/notifications/webhooks/resend',
    payload,
    headers: {
      'content-type': 'application/json',
      'svix-id': eventId,
      'svix-timestamp': timestamp,
      'svix-signature': `v1,${signature}`,
    },
  }
}

beforeAll(() => {
  recordProviderEvent.mockClear()
})

describe('resend webhook route', () => {
  it('rejeita assinatura inválida sem registrar o evento', async () => {
    const request = signedRequest('{"type":"email.delivered","data":{"email_id":"email_1"}}')
    const response = await app.inject({
      ...request,
      headers: { ...request.headers, 'svix-signature': 'v1,invalida' },
    })
    expect(response.statusCode).toBe(400)
    expect(response.json().code).toBe('RESEND_SIGNATURE_INVALID')
    expect(recordProviderEvent).not.toHaveBeenCalled()
  })

  it('valida o raw body e encaminha o evento para o histórico', async () => {
    const payload = JSON.stringify({ type: 'email.delivered', data: { email_id: 'email_123' } })
    const response = await app.inject(signedRequest(payload))
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ received: true })
    expect(recordProviderEvent).toHaveBeenCalledWith({
      providerName: 'resend',
      providerEventId: 'evt-route-1',
      eventType: 'email.delivered',
      emailMessageId: 'email_123',
      payload: { type: 'email.delivered', data: { email_id: 'email_123' } },
    })
  })
})
