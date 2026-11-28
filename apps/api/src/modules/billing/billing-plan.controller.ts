import { PROBLEM_CONTENT_TYPE, problem } from '@comprova/contracts'
import type { FastifyReply } from 'fastify'
import { BillingPlanService, type PlanFeatures } from '@comprova/billing-core'
import type { BillingServiceDeps } from './billing.service.js'

const badRequest = (reply: FastifyReply, code: string, title: string, detail?: string): FastifyReply =>
  reply
    .code(400)
    .type(PROBLEM_CONTENT_TYPE)
    .send(problem(400, code, title, detail))

export interface BillingPlanController {
  readonly listPlans: (reply: FastifyReply) => Promise<FastifyReply | { plans: ReadonlyArray<unknown> }>
  readonly createPlan: (
    body: {
      readonly name: string
      readonly description?: string
      readonly providerName: string
      readonly monthlyPriceMicros: number
      readonly interval?: string
      readonly intervalCount?: number
      readonly trialPeriodDays?: number
      readonly features?: PlanFeatures
    },
    createdByAdminId: string,
    reply: FastifyReply,
  ) => Promise<FastifyReply | { plan: unknown }>
}

export const makeBillingPlanController = (deps: BillingServiceDeps): BillingPlanController => ({
  listPlans: async (reply) => {
    const planService = new BillingPlanService(deps.db, deps.providerRegistry)
    const plans = await planService.listAllPlans()
    return reply.send({ plans })
  },

  createPlan: async (body, createdByAdminId, reply) => {
    const planService = new BillingPlanService(deps.db, deps.providerRegistry)

    try {
      const plan = await planService.createPlan({
        name: body.name,
        description: body.description,
        providerName: body.providerName,
        monthlyPriceMicros: body.monthlyPriceMicros,
        interval: (body.interval ?? 'month') as 'month' | 'year',
        intervalCount: body.intervalCount,
        features: (body.features ?? {}) as PlanFeatures,
        createdByAdminId,
      })

      return reply.code(201).send({ plan })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      reply.log.warn({ err: message }, 'Failed to create billing plan')
      return badRequest(reply, 'BILLING_PLAN_CREATE_FAILED', 'Billing plan creation failed', message)
    }
  },
})
