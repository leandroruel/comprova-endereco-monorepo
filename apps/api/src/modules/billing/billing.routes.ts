import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { ProblemSchema } from '@comprova/contracts'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { makeBillingController } from './billing.controller.js'
import type { BillingServiceDeps } from './billing.service.js'

export type BillingRoutesDeps = BillingServiceDeps

export const registerBillingRoutes = (instance: FastifyInstance, deps: BillingRoutesDeps): void => {
  const app = instance.withTypeProvider<ZodTypeProvider>()
  const controller = makeBillingController(deps)

  // Webhook do Stripe: o corpo precisa dos bytes raw para verificação de
  // assinatura (fastify-raw-body, global: false + rawBody: true nesta rota).
  // Sem schema de body: o Stripe envia JSON, mas validamos a assinatura sobre
  // o raw e ignoramos o objeto parsed.
  app.post(
    '/billing/webhooks',
    {
      config: { rawBody: true },
      schema: {
        response: {
          200: z.object({ received: z.boolean() }),
          400: ProblemSchema,
          500: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const signatureHeader = request.headers['stripe-signature']
      const signature = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader

      return controller.handleStripeWebhook(request.rawBody, signature, reply)
    },
  )
}
