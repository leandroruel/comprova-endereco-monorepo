import { PROBLEM_CONTENT_TYPE, problem } from '@comprova/contracts'
import type { FastifyReply } from 'fastify'
import {
  processStripeWebhook,
  StripeWebhookSignatureError,
  type BillingServiceDeps,
} from './billing.service.js'

export interface BillingController {
  readonly handleStripeWebhook: (
    rawBody: string | Buffer | undefined,
    stripeSignature: string | undefined,
    reply: FastifyReply,
  ) => Promise<FastifyReply | { received: boolean }>
}

const badRequest = (reply: FastifyReply, code: string, title: string, detail?: string): FastifyReply =>
  reply
    .code(400)
    .type(PROBLEM_CONTENT_TYPE)
    .send(problem(400, code, title, detail))

export const makeBillingController = (deps: BillingServiceDeps): BillingController => ({
  handleStripeWebhook: async (rawBody, stripeSignature, reply) => {
    if (rawBody === undefined) {
      return badRequest(reply, 'BILLING_PAYLOAD_MISSING', 'Request body is required')
    }
    if (stripeSignature === undefined) {
      return badRequest(reply, 'STRIPE_SIGNATURE_MISSING', 'Missing stripe-signature header')
    }

    try {
      await processStripeWebhook(deps, rawBody, stripeSignature)
      return reply.send({ received: true })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      reply.log.warn({ err: message }, 'Stripe webhook processing failed')

      // Assinatura inválida → 400 (Stripe não deve repetir a entrega).
      if (error instanceof StripeWebhookSignatureError) {
        return badRequest(reply, 'STRIPE_SIGNATURE_INVALID', 'Stripe signature verification failed', message)
      }
      // Falha de processamento → 500 (Stripe repete; o claim idempotente
      // garante que a repetição não duplique efeitos).
      return reply
        .code(500)
        .type(PROBLEM_CONTENT_TYPE)
        .send(problem(500, 'BILLING_WEBHOOK_FAILED', 'Webhook processing failed'))
    }
  },
})
