import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { ProblemSchema, problem } from '@comprova/contracts'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { makeBillingPlanController } from './billing-plan.controller.js'
import type { BillingServiceDeps } from './billing.service.js'
import { CreatePlanBody, PlanResponse, PlansResponse } from './billing-plan.schema.js'

export type BillingPlanRoutesDeps = BillingServiceDeps

const requireAdmin = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
  if (request.sessionUser?.role !== 'admin' && request.sessionUser?.role !== 'superadmin') {
    reply
      .code(403)
      .type('application/problem+json')
      .send(problem(403, 'FORBIDDEN', 'Admin access required'))
  }
}

export const registerBillingPlanRoutes = (instance: FastifyInstance, deps: BillingPlanRoutesDeps): void => {
  const app = instance.withTypeProvider<ZodTypeProvider>()
  const controller = makeBillingPlanController(deps)

  app.get(
    '/plans',
    {
      preHandler: requireAdmin,
      schema: { response: { 200: PlansResponse } },
    },
    async (_request, reply) => {
      await controller.listPlans(reply)
    },
  )

  app.post(
    '/plans',
    {
      preHandler: requireAdmin,
      schema: {
        body: CreatePlanBody,
        response: { 201: PlanResponse, 400: ProblemSchema },
      },
    },
    async (request, reply) => {
      await controller.createPlan(request.body, request.sessionUser!.id, reply)
    },
  )
}
