import type { FastifyReply } from 'fastify'
import {
  BillingPlanService,
  CatalogService,
  type PlanFeatures,
  type PlanServiceAssociationInput,
  type UpdatePlanServiceInput,
} from '@comprova/billing-core'
import type { BillingServiceDeps } from './billing.service.js'
import { randomUUID } from 'node:crypto'
import type { CreatePlanBodyPayload, UpdatePlanBodyPayload } from './billing-plan.schema.js'
import type {
  AddPlanServiceBodyPayload,
  ReplacePlanServicesBodyPayload,
  UpdatePlanServiceBodyPayload,
} from './billing-plan.schema.js'
import { sendBillingError } from './billing-problem.js'

export interface BillingPlanController {
  readonly listPlans: (reply: FastifyReply) => Promise<FastifyReply>
  readonly getPlanDetail: (planId: string, reply: FastifyReply) => Promise<FastifyReply>
  readonly createPlan: (
    body: CreatePlanBodyPayload,
    createdByAdminId: string,
    reply: FastifyReply,
  ) => Promise<FastifyReply>
  readonly updatePlan: (
    planId: string,
    body: UpdatePlanBodyPayload,
    reply: FastifyReply,
  ) => Promise<FastifyReply>
  readonly archivePlan: (planId: string, reply: FastifyReply) => Promise<FastifyReply>
  readonly reactivatePlan: (planId: string, reply: FastifyReply) => Promise<FastifyReply>
  readonly listAvailableServices: (reply: FastifyReply) => Promise<FastifyReply>
  readonly listPlanServices: (planId: string, reply: FastifyReply) => Promise<FastifyReply>
  readonly replacePlanServices: (
    planId: string,
    body: ReplacePlanServicesBodyPayload,
    reply: FastifyReply,
  ) => Promise<FastifyReply>
  readonly addPlanService: (
    planId: string,
    body: AddPlanServiceBodyPayload,
    reply: FastifyReply,
  ) => Promise<FastifyReply>
  readonly updatePlanService: (
    planId: string,
    serviceId: string,
    body: UpdatePlanServiceBodyPayload,
    reply: FastifyReply,
  ) => Promise<FastifyReply>
  readonly removePlanService: (
    planId: string,
    serviceId: string,
    reply: FastifyReply,
  ) => Promise<FastifyReply>
}

export const makeBillingPlanController = (deps: BillingServiceDeps): BillingPlanController => {
  const planService = () => new BillingPlanService(deps.db, deps.providerRegistry)

  /** Campos obrigatórios do PlanFeatures que o formulário pode não enviar. */
  const withFeatureDefaults = (features?: Partial<PlanFeatures>): PlanFeatures => ({
    currency: 'BRL',
    validationsIncluded: 0,
    overagePriceMicros: 0,
    debitMode: 'grace',
    features: [],
    overageAllowed: false,
    maxOverageUnits: 0,
    ...features,
  })

  return {
    listPlans: async (reply) => {
      try {
        const plans = await planService().listAllPlans()
        return reply.send({ plans })
      } catch (error) {
        return sendBillingError(reply, error, reply.log, 'Failed to list billing plans')
      }
    },

    getPlanDetail: async (planId, reply) => {
      try {
        const detail = await planService().getPlanDetail(planId)
        return reply.send({
          plan: detail.plan,
          services: detail.services,
          servicesVersion: detail.servicesVersion,
        })
      } catch (error) {
        return sendBillingError(reply, error, reply.log, 'Failed to get billing plan')
      }
    },

    createPlan: async (body, createdByAdminId, reply) => {
      try {
        // trialDays faz parte das features do domínio; o formulário pode enviá-lo
        // no topo (trialPeriodDays) ou já dentro de features. O valor explícito
        // em features vence o default 0 do schema.
        const trialDays =
          body.features?.trialDays ?? (body.trialPeriodDays > 0 ? body.trialPeriodDays : undefined)
        const plan = await planService().createPlan({
          name: body.name,
          ...(body.description !== undefined ? { description: body.description } : {}),
          providerName: body.providerName,
          monthlyPriceMicros: body.monthlyPriceMicros,
          interval: body.interval,
          intervalCount: body.intervalCount,
          // O schema Zod já valida a estrutura; o controller preenche os campos
          // obrigatórios do PlanFeatures que o formulário não envia, de modo que
          // o provider nunca receba undefined (ex.: currency.toLowerCase()).
          features: withFeatureDefaults({
            ...body.features,
            ...(trialDays !== undefined ? { trialDays } : {}),
          }),
          createdByAdminId,
          idempotencyKey: body.idempotencyKey ?? `plan-${randomUUID()}`,
          ...(body.services !== undefined ? { services: body.services } : {}),
        })

        return reply.code(201).send({ plan })
      } catch (error) {
        return sendBillingError(reply, error, reply.log, 'Failed to create billing plan')
      }
    },

    updatePlan: async (planId, body, reply) => {
      try {
        // trialPeriodDays é tratado como feature (trialDays) no domínio; o
        // schema da API o expõe no topo por compatibilidade com o formulário.
        const features =
          body.features !== undefined || body.trialPeriodDays !== undefined
            ? {
                ...body.features,
                ...(body.trialPeriodDays !== undefined ? { trialDays: body.trialPeriodDays } : {}),
              }
            : undefined

        const plan = await planService().updatePlan(planId, {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.monthlyPriceMicros !== undefined ? { monthlyPriceMicros: body.monthlyPriceMicros } : {}),
          ...(body.interval !== undefined ? { interval: body.interval } : {}),
          ...(body.intervalCount !== undefined ? { intervalCount: body.intervalCount } : {}),
          ...(features !== undefined ? { features } : {}),
          ...(body.idempotencyKey !== undefined ? { idempotencyKey: body.idempotencyKey } : {}),
          ...(body.services !== undefined ? { services: body.services } : {}),
          ...(body.expectedServicesVersion !== undefined
            ? { expectedServicesVersion: body.expectedServicesVersion }
            : {}),
        })

        return reply.send({ plan })
      } catch (error) {
        return sendBillingError(reply, error, reply.log, 'Failed to update billing plan')
      }
    },

    archivePlan: async (planId, reply) => {
      try {
        await planService().archivePlan(planId)
        return reply.send({ ok: true })
      } catch (error) {
        return sendBillingError(reply, error, reply.log, 'Failed to archive billing plan')
      }
    },

    reactivatePlan: async (planId, reply) => {
      try {
        const plan = await planService().reactivatePlan(planId)
        return reply.send({ plan })
      } catch (error) {
        return sendBillingError(reply, error, reply.log, 'Failed to reactivate billing plan')
      }
    },

    listAvailableServices: async (reply) => {
      try {
        // Apenas serviços ativos podem entrar em novas contratações/planos.
        const services = await new CatalogService(deps.db).listServices({ status: 'active' })
        return reply.send({ services })
      } catch (error) {
        return sendBillingError(reply, error, reply.log, 'Failed to list available catalog services')
      }
    },

    listPlanServices: async (planId, reply) => {
      try {
        const services = await new CatalogService(deps.db).listPlanServices(planId)
        return reply.send({ services })
      } catch (error) {
        return sendBillingError(reply, error, reply.log, 'Failed to list plan services')
      }
    },

    replacePlanServices: async (planId, body, reply) => {
      try {
        const services = await new CatalogService(deps.db).replacePlanServices(
          planId,
          body.services as ReadonlyArray<PlanServiceAssociationInput>,
        )
        return reply.send({ services })
      } catch (error) {
        return sendBillingError(reply, error, reply.log, 'Failed to replace plan services')
      }
    },

    addPlanService: async (planId, body, reply) => {
      try {
        const link = await new CatalogService(deps.db).addPlanService(
          planId,
          body as PlanServiceAssociationInput,
        )
        return reply.code(201).send({ link })
      } catch (error) {
        return sendBillingError(reply, error, reply.log, 'Failed to add plan service')
      }
    },

    updatePlanService: async (planId, serviceId, body, reply) => {
      try {
        const link = await new CatalogService(deps.db).updatePlanService(
          planId,
          serviceId,
          body as UpdatePlanServiceInput,
        )
        return reply.send({ link })
      } catch (error) {
        return sendBillingError(reply, error, reply.log, 'Failed to update plan service')
      }
    },

    removePlanService: async (planId, serviceId, reply) => {
      try {
        await new CatalogService(deps.db).removePlanService(planId, serviceId)
        return reply.code(200).send({ ok: true })
      } catch (error) {
        return sendBillingError(reply, error, reply.log, 'Failed to remove plan service')
      }
    },
  }
}
