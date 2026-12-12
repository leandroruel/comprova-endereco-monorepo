/**
 * Módulo GraphQL: Plans e Services (catálogo comercial)
 *
 * Exponde as leituras e escritas administrativas de planos de billing e do
 * catálogo de serviços, espelhando os controllers REST
 * (`billing-plan.controller.ts` e `catalog.controller.ts`), mas usando os
 * domain services diretamente (`BillingPlanService` e `CatalogService`).
 *
 * Todos os campos exigem sessão administrativa (`role === 'admin'`).
 */
import { GraphQLError } from 'graphql'
import {
  BillingPlanService,
  CatalogService,
  isBillingError,
  type CreateCatalogServiceInput,
  type UpdateCatalogServiceInput,
  type PlanServiceAssociationInput,
  type UpdatePlanServiceInput,
  type PlanFeatures,
  type CreatePlanInput,
  type UpdatePlanInput,
  type ListCatalogServicesFilter,
} from '@comprova/billing-core'
import { requireAdminSession, type GraphQLContext } from '../../auth.js'

const mapError = (error: unknown): never => {
  if (isBillingError(error)) {
    const status =
      error.kind === 'not_found'
        ? 404
        : error.kind === 'conflict'
          ? 409
          : error.kind === 'provider'
            ? 502
            : 400
    throw new GraphQLError(error.message, {
      extensions: { code: error.kind.toUpperCase(), status },
    })
  }
  throw error instanceof Error ? error : new GraphQLError(String(error))
}

const json = (value: unknown): string | null =>
  value === null || value === undefined ? null : JSON.stringify(value)

const parseObject = (value: string | undefined | null): Readonly<Record<string, unknown>> | undefined => {
  if (value === undefined || value === null || value.trim() === '') return undefined
  try {
    const parsed: unknown = JSON.parse(value)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('not an object')
    }
    return parsed as Readonly<Record<string, unknown>>
  } catch {
    throw new GraphQLError('JSON inválido para config/metadata', {
      extensions: { code: 'BAD_USER_INPUT' },
    })
  }
}

const iso = (value: Date | string): string =>
  value instanceof Date ? value.toISOString() : new Date(value).toISOString()

const planView = (plan: {
  id: string
  name: string
  slug: string
  description: string | null
  billingModel: string
  currency: string
  monthlyPriceMicros: number
  includedValidations: number
  includedCredentials: number
  pricePerValidationMicros: number
  pricePerCredentialMicros: number
  maxValidationsPerMonth: number | null
  maxCredentialsPerMonth: number | null
  maxApiKeys: number | null
  maxWebhooks: number | null
  overageAllowed: boolean
  maxOverageUnits: number | null
  features: unknown
  status: string
  metadata: unknown
  providerName: string
  providerProductId: string | null
  providerPriceId: string | null
  interval: string
  intervalCount: number
  trialPeriodDays: number | null
  isActive: boolean
  createdByAdminId: string | null
  createdAt: Date
  updatedAt: Date
}) => ({
  ...plan,
  features: json(plan.features),
  metadata: json(plan.metadata),
  createdAt: iso(plan.createdAt),
  updatedAt: iso(plan.updatedAt),
})

const serviceView = (service: {
  id: string
  name: string
  slug: string
  description: string | null
  status: string
  metadata: Record<string, unknown>
  createdAt: Date
  updatedAt: Date
}) => ({
  ...service,
  metadata: json(service.metadata),
  createdAt: iso(service.createdAt),
  updatedAt: iso(service.updatedAt),
})

const linkView = (link: {
  service: Parameters<typeof serviceView>[0]
  enabled: boolean
  includedQuantity: number | null
  maxUsage: number | null
  config: Readonly<Record<string, unknown>>
  createdAt: Date
  updatedAt: Date
}) => ({
  ...link,
  service: serviceView(link.service),
  config: json(link.config),
  createdAt: iso(link.createdAt),
  updatedAt: iso(link.updatedAt),
})

export const catalogResolvers = {
  Query: {
    catalogServices: async (
      _parent: unknown,
      args: { filter?: { status?: string; search?: string } },
      context: GraphQLContext,
    ) => {
      requireAdminSession(context)
      const service = new CatalogService(context.db)
      const services = await service.listServices((args.filter ?? {}) as ListCatalogServicesFilter)
      return services.map(serviceView)
    },

    catalogService: async (_parent: unknown, args: { serviceId: string }, context: GraphQLContext) => {
      requireAdminSession(context)
      const service = new CatalogService(context.db)
      try {
        return serviceView(await service.getService(args.serviceId))
      } catch (error) {
        return mapError(error)
      }
    },

    availablePlanServices: async (_parent: unknown, _args: unknown, context: GraphQLContext) => {
      requireAdminSession(context)
      const service = new CatalogService(context.db)
      const services = await service.listServices({ status: 'active' })
      return services.map(serviceView)
    },

    plans: async (_parent: unknown, _args: unknown, context: GraphQLContext) => {
      requireAdminSession(context)
      const service = new BillingPlanService(context.db, context.providerRegistry!)
      const plans = await service.listAllPlans()
      return plans.map(planView)
    },

    plan: async (_parent: unknown, args: { planId: string }, context: GraphQLContext) => {
      requireAdminSession(context)
      const service = new BillingPlanService(context.db, context.providerRegistry!)
      try {
        const detail = await service.getPlanDetail(args.planId)
        return {
          plan: planView(detail.plan),
          services: detail.services.map(linkView),
          servicesVersion: detail.servicesVersion,
        }
      } catch (error) {
        return mapError(error)
      }
    },

    planServices: async (_parent: unknown, args: { planId: string }, context: GraphQLContext) => {
      requireAdminSession(context)
      const service = new CatalogService(context.db)
      try {
        const links = await service.listPlanServices(args.planId)
        return links.map(linkView)
      } catch (error) {
        return mapError(error)
      }
    },
  },

  Mutation: {
    createPlan: async (
      _parent: unknown,
      args: {
        input: {
          name: string
          description?: string
          providerName?: string
          monthlyPriceMicros: number
          interval?: 'month' | 'year'
          intervalCount?: number
          features: PlanFeatures
          services?: PlanServiceAssociationInput[]
          idempotencyKey?: string
        }
      },
      context: GraphQLContext,
    ) => {
      const user = requireAdminSession(context)
      const service = new BillingPlanService(context.db, context.providerRegistry!)
      const input: CreatePlanInput = {
        name: args.input.name,
        ...(args.input.description !== undefined ? { description: args.input.description } : {}),
        providerName: args.input.providerName ?? 'stripe',
        monthlyPriceMicros: args.input.monthlyPriceMicros,
        ...(args.input.interval !== undefined ? { interval: args.input.interval } : {}),
        ...(args.input.intervalCount !== undefined ? { intervalCount: args.input.intervalCount } : {}),
        features: args.input.features,
        createdByAdminId: user.id,
        ...(args.input.idempotencyKey !== undefined ? { idempotencyKey: args.input.idempotencyKey } : {}),
        ...(args.input.services !== undefined ? { services: args.input.services } : {}),
      }
      try {
        return planView(await service.createPlan(input))
      } catch (error) {
        return mapError(error)
      }
    },

    updatePlan: async (
      _parent: unknown,
      args: {
        planId: string
        input: {
          name?: string
          description?: string | null
          monthlyPriceMicros?: number
          interval?: 'month' | 'year'
          intervalCount?: number
          features?: Partial<PlanFeatures>
          isActive?: boolean
          services?: PlanServiceAssociationInput[]
          expectedServicesVersion?: string
          idempotencyKey?: string
        }
      },
      context: GraphQLContext,
    ) => {
      requireAdminSession(context)
      const service = new BillingPlanService(context.db, context.providerRegistry!)
      const input: UpdatePlanInput = {
        ...(args.input.name !== undefined ? { name: args.input.name } : {}),
        ...(args.input.description !== undefined ? { description: args.input.description } : {}),
        ...(args.input.monthlyPriceMicros !== undefined
          ? { monthlyPriceMicros: args.input.monthlyPriceMicros }
          : {}),
        ...(args.input.interval !== undefined ? { interval: args.input.interval } : {}),
        ...(args.input.intervalCount !== undefined ? { intervalCount: args.input.intervalCount } : {}),
        ...(args.input.features !== undefined ? { features: args.input.features } : {}),
        ...(args.input.isActive !== undefined ? { isActive: args.input.isActive } : {}),
        ...(args.input.services !== undefined ? { services: args.input.services } : {}),
        ...(args.input.expectedServicesVersion !== undefined
          ? { expectedServicesVersion: args.input.expectedServicesVersion }
          : {}),
        ...(args.input.idempotencyKey !== undefined ? { idempotencyKey: args.input.idempotencyKey } : {}),
      }
      try {
        return planView(await service.updatePlan(args.planId, input))
      } catch (error) {
        return mapError(error)
      }
    },

    archivePlan: async (_parent: unknown, args: { planId: string }, context: GraphQLContext) => {
      requireAdminSession(context)
      const service = new BillingPlanService(context.db, context.providerRegistry!)
      try {
        await service.archivePlan(args.planId)
        return true
      } catch (error) {
        return mapError(error)
      }
    },

    reactivatePlan: async (_parent: unknown, args: { planId: string }, context: GraphQLContext) => {
      requireAdminSession(context)
      const service = new BillingPlanService(context.db, context.providerRegistry!)
      try {
        return planView(await service.reactivatePlan(args.planId))
      } catch (error) {
        return mapError(error)
      }
    },

    createCatalogService: async (
      _parent: unknown,
      args: { input: { name: string; slug?: string; description?: string; metadata?: string } },
      context: GraphQLContext,
    ) => {
      requireAdminSession(context)
      const service = new CatalogService(context.db)
      const input: CreateCatalogServiceInput = {
        name: args.input.name,
        ...(args.input.slug !== undefined ? { slug: args.input.slug } : {}),
        ...(args.input.description !== undefined ? { description: args.input.description } : {}),
        ...(args.input.metadata !== undefined ? { metadata: parseObject(args.input.metadata) } : {}),
      }
      try {
        return serviceView(await service.createService(input))
      } catch (error) {
        return mapError(error)
      }
    },

    updateCatalogService: async (
      _parent: unknown,
      args: {
        serviceId: string
        input: { name?: string; slug?: string; description?: string; metadata?: string }
      },
      context: GraphQLContext,
    ) => {
      requireAdminSession(context)
      const service = new CatalogService(context.db)
      const input: UpdateCatalogServiceInput = {
        ...(args.input.name !== undefined ? { name: args.input.name } : {}),
        ...(args.input.slug !== undefined ? { slug: args.input.slug } : {}),
        ...(args.input.description !== undefined ? { description: args.input.description } : {}),
        ...(args.input.metadata !== undefined ? { metadata: parseObject(args.input.metadata) } : {}),
      }
      try {
        return serviceView(await service.updateService(args.serviceId, input))
      } catch (error) {
        return mapError(error)
      }
    },

    archiveCatalogService: async (_parent: unknown, args: { serviceId: string }, context: GraphQLContext) => {
      requireAdminSession(context)
      const service = new CatalogService(context.db)
      try {
        return serviceView(await service.archiveService(args.serviceId))
      } catch (error) {
        return mapError(error)
      }
    },

    reactivateCatalogService: async (
      _parent: unknown,
      args: { serviceId: string },
      context: GraphQLContext,
    ) => {
      requireAdminSession(context)
      const service = new CatalogService(context.db)
      try {
        return serviceView(await service.reactivateService(args.serviceId))
      } catch (error) {
        return mapError(error)
      }
    },

    replacePlanServices: async (
      _parent: unknown,
      args: { planId: string; services: PlanServiceAssociationInput[]; expectedServicesVersion?: string },
      context: GraphQLContext,
    ) => {
      requireAdminSession(context)
      const service = new CatalogService(context.db)
      try {
        const links = await service.replacePlanServices(
          args.planId,
          args.services,
          undefined,
          args.expectedServicesVersion,
        )
        return links.map(linkView)
      } catch (error) {
        return mapError(error)
      }
    },

    addPlanService: async (
      _parent: unknown,
      args: { planId: string; service: PlanServiceAssociationInput },
      context: GraphQLContext,
    ) => {
      requireAdminSession(context)
      const service = new CatalogService(context.db)
      try {
        return linkView(await service.addPlanService(args.planId, args.service))
      } catch (error) {
        return mapError(error)
      }
    },

    updatePlanService: async (
      _parent: unknown,
      args: {
        planId: string
        serviceId: string
        input: UpdatePlanServiceInput
        expectedServicesVersion?: string
      },
      context: GraphQLContext,
    ) => {
      requireAdminSession(context)
      const service = new CatalogService(context.db)
      try {
        return linkView(await service.updatePlanService(args.planId, args.serviceId, args.input))
      } catch (error) {
        return mapError(error)
      }
    },

    removePlanService: async (
      _parent: unknown,
      args: { planId: string; serviceId: string },
      context: GraphQLContext,
    ) => {
      requireAdminSession(context)
      const service = new CatalogService(context.db)
      try {
        await service.removePlanService(args.planId, args.serviceId)
        return true
      } catch (error) {
        return mapError(error)
      }
    },
  },
}
