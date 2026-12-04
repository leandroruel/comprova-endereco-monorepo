import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { ProblemSchema } from '@comprova/contracts'
import type { FastifyInstance } from 'fastify'
import { requireAdmin } from '../billing/admin-guard.js'
import type { AdminOrganizationsDeps } from './admin-organizations.service.js'
import { makeAdminOrganizationsController } from './admin-organizations.controller.js'
import {
  AdminOrganizationDetailResponse,
  AdminOrganizationsQuery,
  AdminOrganizationsResponse,
  AdminTenantParams,
  AdminUsagePeriodQuery,
  AdminUsageResponse,
  CreateAdminOrganizationBody,
  CreateAdminOrganizationResponse,
  ReissueOwnerInvitationBody,
  ReissueOwnerInvitationResponse,
} from './admin-organizations.schema.js'

export const registerAdminOrganizationsRoutes = (
  instance: FastifyInstance,
  deps: Partial<AdminOrganizationsDeps>,
): void => {
  const app = instance.withTypeProvider<ZodTypeProvider>()
  const controller = makeAdminOrganizationsController(deps)

  app.get(
    '/admin/organizations',
    {
      preHandler: requireAdmin,
      schema: {
        querystring: AdminOrganizationsQuery,
        response: { 200: AdminOrganizationsResponse, 500: ProblemSchema, 503: ProblemSchema },
      },
    },
    async (request, reply) => controller.list(request.query, reply),
  )

  app.post(
    '/admin/organizations',
    {
      preHandler: requireAdmin,
      schema: {
        body: CreateAdminOrganizationBody,
        response: {
          201: CreateAdminOrganizationResponse,
          400: ProblemSchema,
          404: ProblemSchema,
          409: ProblemSchema,
          500: ProblemSchema,
          503: ProblemSchema,
        },
      },
    },
    async (request, reply) => controller.create(request.body, request.sessionUser!.id, reply),
  )

  app.get(
    '/admin/organizations/:tenantId',
    {
      preHandler: requireAdmin,
      schema: {
        params: AdminTenantParams,
        response: {
          200: AdminOrganizationDetailResponse,
          404: ProblemSchema,
          500: ProblemSchema,
          503: ProblemSchema,
        },
      },
    },
    async (request, reply) => controller.detail(request.params.tenantId, reply),
  )

  app.post(
    '/admin/organizations/:tenantId/owner-invitation',
    {
      preHandler: requireAdmin,
      schema: {
        params: AdminTenantParams,
        body: ReissueOwnerInvitationBody,
        response: {
          200: ReissueOwnerInvitationResponse,
          400: ProblemSchema,
          404: ProblemSchema,
          409: ProblemSchema,
          500: ProblemSchema,
          503: ProblemSchema,
        },
      },
    },
    async (request, reply) =>
      controller.reissueOwnerInvitation(
        request.params.tenantId,
        request.body,
        request.sessionUser!.id,
        reply,
      ),
  )

  app.get(
    '/admin/organizations/:tenantId/usage',
    {
      preHandler: requireAdmin,
      schema: {
        params: AdminTenantParams,
        querystring: AdminUsagePeriodQuery,
        response: { 200: AdminUsageResponse, 404: ProblemSchema, 500: ProblemSchema, 503: ProblemSchema },
      },
    },
    async (request, reply) => controller.usage(request.params.tenantId, request.query, reply),
  )
}
