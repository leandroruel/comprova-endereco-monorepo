import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import type { FastifyInstance } from 'fastify'
import { requireReadScope, requireWriteScope, requireSessionOrM2MVerify } from '../../plugins/scope.js'
import { requireOperationalAccess } from '../../plugins/organization.js'
import { verifierUserId } from '../../plugins/session.js'
import { makeBatchController, type BatchControllerDeps } from './batches.controller.js'
import {
  BatchDetailsResponse,
  BatchExportQuery,
  BatchIdParams,
  BatchListResponse,
  BatchProblemResponse,
  CreateBatchRequest,
  CreateBatchResponse,
} from './batches.schema.js'

export type BatchRoutesDeps = BatchControllerDeps

export const registerBatchRoutes = (instance: FastifyInstance, deps: BatchRoutesDeps): void => {
  const app = instance.withTypeProvider<ZodTypeProvider>()
  const controller = makeBatchController(deps)

  app.post(
    '/batches',
    {
      preHandler: [requireSessionOrM2MVerify(deps.db), requireWriteScope, requireOperationalAccess(deps.db)],
      schema: {
        body: CreateBatchRequest,
        response: { 202: CreateBatchResponse, 422: BatchProblemResponse },
      },
    },
    async (request, reply) =>
      // `batch.user_id` tem FK para `verifier_user` (sessão admin não entra).
      controller.create(request.tenant?.tenantId, verifierUserId(request), request.body, reply),
  )

  app.get(
    '/batches',
    {
      preHandler: [requireSessionOrM2MVerify(deps.db), requireReadScope, requireOperationalAccess(deps.db)],
      schema: { response: { 200: BatchListResponse } },
    },
    async (request) => controller.list(request.tenant?.tenantId, verifierUserId(request) ?? undefined),
  )

  app.get(
    '/batches/:id',
    {
      preHandler: [requireSessionOrM2MVerify(deps.db), requireReadScope, requireOperationalAccess(deps.db)],
      schema: {
        params: BatchIdParams,
        response: { 200: BatchDetailsResponse, 404: BatchProblemResponse },
      },
    },
    async (request, reply) => controller.get(request.tenant?.tenantId, request.params.id, reply),
  )

  app.get(
    '/batches/:id/export',
    {
      preHandler: [requireSessionOrM2MVerify(deps.db), requireReadScope, requireOperationalAccess(deps.db)],
      schema: { params: BatchIdParams, querystring: BatchExportQuery },
    },
    async (request, reply) =>
      controller.export(request.tenant?.tenantId, request.params.id, request.query.format, reply),
  )
}
