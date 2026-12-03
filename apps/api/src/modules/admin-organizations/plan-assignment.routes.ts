import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { ProblemSchema } from '@comprova/contracts'
import type { FastifyInstance } from 'fastify'
import { requireAdmin } from '../billing/admin-guard.js'
import type { AdminOrganizationsDeps } from './admin-organizations.service.js'
import { AdminTenantParams } from './admin-organizations.schema.js'
import { makePlanAssignmentController } from './plan-assignment.controller.js'
import {
  CreatePlanAssignmentBody,
  PlanAssignmentHistoryResponse,
  PlanAssignmentMutationResponse,
  PlanAssignmentResponse,
  ReplacePlanAssignmentBody,
} from './plan-assignment.schema.js'

const domainProblems = {
  400: ProblemSchema,
  404: ProblemSchema,
  409: ProblemSchema,
  500: ProblemSchema,
  503: ProblemSchema,
}

export const registerPlanAssignmentRoutes = (
  instance: FastifyInstance,
  deps: Partial<AdminOrganizationsDeps>,
): void => {
  const app = instance.withTypeProvider<ZodTypeProvider>()
  const controller = makePlanAssignmentController(deps)

  app.get(
    '/admin/organizations/:tenantId/plan-assignment',
    {
      preHandler: requireAdmin,
      schema: {
        params: AdminTenantParams,
        response: { 200: PlanAssignmentResponse, ...domainProblems },
      },
    },
    async (request, reply) => controller.current(request.params.tenantId, reply),
  )

  app.get(
    '/admin/organizations/:tenantId/plan-assignment/history',
    {
      preHandler: requireAdmin,
      schema: {
        params: AdminTenantParams,
        response: { 200: PlanAssignmentHistoryResponse, ...domainProblems },
      },
    },
    async (request, reply) => controller.history(request.params.tenantId, reply),
  )

  app.post(
    '/admin/organizations/:tenantId/plan-assignment',
    {
      preHandler: requireAdmin,
      schema: {
        params: AdminTenantParams,
        body: CreatePlanAssignmentBody,
        response: { 201: PlanAssignmentMutationResponse, ...domainProblems },
      },
    },
    async (request, reply) =>
      controller.create(request.params.tenantId, request.body, request.sessionUser!.id, reply),
  )

  app.put(
    '/admin/organizations/:tenantId/plan-assignment',
    {
      preHandler: requireAdmin,
      schema: {
        params: AdminTenantParams,
        body: ReplacePlanAssignmentBody,
        response: { 200: PlanAssignmentMutationResponse, ...domainProblems },
      },
    },
    async (request, reply) =>
      controller.replace(request.params.tenantId, request.body, request.sessionUser!.id, reply),
  )
}
