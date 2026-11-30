import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { ProblemSchema } from '@comprova/contracts'
import type { FastifyInstance } from 'fastify'
import { makeBillingPlanController } from './billing-plan.controller.js'
import type { BillingServiceDeps } from './billing.service.js'
import { requireAdmin } from './admin-guard.js'
import {
  AddPlanServiceBody,
  CreatePlanBody,
  OkResponse,
  PlanDetailResponse,
  PlanIdParams,
  PlanResponse,
  PlanServiceLinkResponse,
  PlanServiceParams,
  PlanServicesResponse,
  PlansResponse,
  ReplacePlanServicesBody,
  UpdatePlanBody,
  UpdatePlanServiceBody,
} from './billing-plan.schema.js'

export type BillingPlanRoutesDeps = BillingServiceDeps

export const registerBillingPlanRoutes = (instance: FastifyInstance, deps: BillingPlanRoutesDeps): void => {
  const app = instance.withTypeProvider<ZodTypeProvider>()
  const controller = makeBillingPlanController(deps)

  // ---------------------------------------------------------------------------
  // Planos
  // ---------------------------------------------------------------------------

  app.get(
    '/plans',
    {
      preHandler: requireAdmin,
      schema: { response: { 200: PlansResponse } },
    },
    async (_request, reply) => {
      return controller.listPlans(reply)
    },
  )

  app.post(
    '/plans',
    {
      preHandler: requireAdmin,
      schema: {
        body: CreatePlanBody,
        response: { 201: PlanResponse, 400: ProblemSchema, 409: ProblemSchema, 502: ProblemSchema },
      },
    },
    async (request, reply) => {
      return controller.createPlan(request.body, request.sessionUser!.id, reply)
    },
  )

  // Estática antes de /:planId — o Fastify já prioriza literals na radix tree,
  // mas a ordem explícita documenta a intenção.
  app.get(
    '/plans/available-services',
    {
      preHandler: requireAdmin,
      schema: { response: { 200: PlanServicesResponse } },
    },
    async (_request, reply) => {
      return controller.listAvailableServices(reply)
    },
  )

  app.get(
    '/plans/:planId',
    {
      preHandler: requireAdmin,
      schema: { params: PlanIdParams, response: { 200: PlanDetailResponse, 404: ProblemSchema } },
    },
    async (request, reply) => {
      return controller.getPlanDetail(request.params.planId, reply)
    },
  )

  app.patch(
    '/plans/:planId',
    {
      preHandler: requireAdmin,
      schema: {
        params: PlanIdParams,
        body: UpdatePlanBody,
        response: {
          200: PlanResponse,
          400: ProblemSchema,
          404: ProblemSchema,
          409: ProblemSchema,
          502: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      return controller.updatePlan(request.params.planId, request.body, reply)
    },
  )

  app.post(
    '/plans/:planId/archive',
    {
      preHandler: requireAdmin,
      schema: { params: PlanIdParams, response: { 200: OkResponse, 404: ProblemSchema, 502: ProblemSchema } },
    },
    async (request, reply) => {
      return controller.archivePlan(request.params.planId, reply)
    },
  )

  app.post(
    '/plans/:planId/reactivate',
    {
      preHandler: requireAdmin,
      schema: {
        params: PlanIdParams,
        response: { 200: PlanResponse, 404: ProblemSchema, 502: ProblemSchema },
      },
    },
    async (request, reply) => {
      return controller.reactivatePlan(request.params.planId, reply)
    },
  )

  // ---------------------------------------------------------------------------
  // Associação plano ↔ serviço
  // ---------------------------------------------------------------------------

  app.get(
    '/plans/:planId/services',
    {
      preHandler: requireAdmin,
      schema: { params: PlanIdParams, response: { 200: PlanServicesResponse, 404: ProblemSchema } },
    },
    async (request, reply) => {
      return controller.listPlanServices(request.params.planId, reply)
    },
  )

  app.put(
    '/plans/:planId/services',
    {
      preHandler: requireAdmin,
      schema: {
        params: PlanIdParams,
        body: ReplacePlanServicesBody,
        response: { 200: PlanServicesResponse, 400: ProblemSchema, 404: ProblemSchema, 409: ProblemSchema },
      },
    },
    async (request, reply) => {
      return controller.replacePlanServices(request.params.planId, request.body, reply)
    },
  )

  app.post(
    '/plans/:planId/services',
    {
      preHandler: requireAdmin,
      schema: {
        params: PlanIdParams,
        body: AddPlanServiceBody,
        response: {
          201: PlanServiceLinkResponse,
          400: ProblemSchema,
          404: ProblemSchema,
          409: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      return controller.addPlanService(request.params.planId, request.body, reply)
    },
  )

  app.patch(
    '/plans/:planId/services/:serviceId',
    {
      preHandler: requireAdmin,
      schema: {
        params: PlanServiceParams,
        body: UpdatePlanServiceBody,
        response: {
          200: PlanServiceLinkResponse,
          400: ProblemSchema,
          404: ProblemSchema,
          409: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      return controller.updatePlanService(
        request.params.planId,
        request.params.serviceId,
        request.body,
        reply,
      )
    },
  )

  app.delete(
    '/plans/:planId/services/:serviceId',
    {
      preHandler: requireAdmin,
      schema: {
        params: PlanServiceParams,
        response: { 200: OkResponse, 404: ProblemSchema },
      },
    },
    async (request, reply) => {
      return controller.removePlanService(request.params.planId, request.params.serviceId, reply)
    },
  )
}
