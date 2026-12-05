import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { PROBLEM_CONTENT_TYPE, problem, ProblemSchema } from '@comprova/contracts'
import type { Logger } from '@comprova/observability'
import { verifySvixSignature, type EmailService } from '@comprova/notifications'

export interface ResendWebhookDeps {
  readonly emailService: EmailService
  readonly secret: string
  readonly logger: Logger
}

const headerValue = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value

const badRequest = (reply: FastifyReply, code: string, title: string) =>
  reply
    .code(400)
    .type(PROBLEM_CONTENT_TYPE)
    .send(problem(400, code, title))

/**
 * Webhook de entrega do Resend. A assinatura é verificada sobre os bytes raw;
 * eventos repetidos são absorvidos pela unique de `email_provider_event`.
 */
export const registerResendWebhookRoutes = (instance: FastifyInstance, deps: ResendWebhookDeps): void => {
  const app = instance.withTypeProvider<ZodTypeProvider>()

  app.post(
    '/notifications/webhooks/resend',
    {
      config: { rawBody: true },
      schema: {
        response: {
          200: z.object({ received: z.boolean() }),
          400: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const rawBody = request.rawBody
      const payload = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody ?? '', 'utf8')
      const eventId = headerValue(request.headers['svix-id'])
      const timestamp = headerValue(request.headers['svix-timestamp'])
      const signature = headerValue(request.headers['svix-signature'])

      if (
        !verifySvixSignature({
          secret: deps.secret,
          headers: { id: eventId, timestamp, signature },
          payload,
        })
      ) {
        deps.logger.warn({ event: 'email.webhook_invalid_signature' }, 'resend webhook rejected')
        return badRequest(reply, 'RESEND_SIGNATURE_INVALID', 'Assinatura do webhook inválida')
      }

      let body: unknown
      try {
        body = JSON.parse(payload.toString('utf8'))
      } catch {
        return badRequest(reply, 'RESEND_PAYLOAD_INVALID', 'Payload do webhook não é JSON válido')
      }
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        return badRequest(reply, 'RESEND_PAYLOAD_INVALID', 'Payload do webhook inválido')
      }

      const event = body as Record<string, unknown>
      const eventType = event['type']
      if (typeof eventType !== 'string' || eventType.length === 0 || eventId === undefined) {
        return badRequest(reply, 'RESEND_PAYLOAD_INVALID', 'Evento do webhook sem tipo ou id')
      }
      const data =
        typeof event['data'] === 'object' && event['data'] !== null && !Array.isArray(event['data'])
          ? (event['data'] as Record<string, unknown>)
          : {}
      const emailMessageId = typeof data['email_id'] === 'string' ? data['email_id'] : undefined

      await deps.emailService.recordProviderEvent({
        providerName: 'resend',
        providerEventId: eventId,
        eventType,
        ...(emailMessageId !== undefined ? { emailMessageId } : {}),
        payload: event,
      })
      return reply.send({ received: true })
    },
  )
}
