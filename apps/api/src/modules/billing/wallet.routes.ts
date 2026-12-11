import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { PROBLEM_CONTENT_TYPE, ProblemSchema, problem } from '@comprova/contracts'
import type { FastifyInstance, FastifyReply } from 'fastify'
import type { Db } from '@comprova/db'
import type { Logger, Metrics } from '@comprova/observability'
import { requireOrganizationOrAdminAccess } from '../../plugins/wallet-access.js'
import { requireOrganizationAccess, requireOwner } from '../../plugins/organization.js'
import { requireAdmin } from './admin-guard.js'
import { makeWalletService, WalletServiceError } from './wallet.service.js'
import {
  AdminWalletAdjustmentBody,
  AdminWalletMutationBody,
  AdminWalletMutationResponse,
  WalletEntriesQuery,
  WalletEntriesResponse,
  WalletOperationsQuery,
  WalletOperationsResponse,
  WalletOverviewResponse,
  WalletReconciliationResponse,
  WalletTenantParams,
} from './wallet.schema.js'

const handleWalletError = (reply: FastifyReply, error: unknown): FastifyReply => {
  if (error instanceof WalletServiceError) {
    return reply
      .code(error.status)
      .type(PROBLEM_CONTENT_TYPE)
      .send(problem(error.status, error.code, error.message))
  }
  throw error
}

/** API financeira da wallet.
 *
 * Rotas de leitura (`GET`) aceitam tanto verifier (membership) quanto admin.
 * Rotas de escrita administrativa exigem role admin.
 * Reconciliação do owner exige role owner na organização.
 */
export const registerWalletRoutes = (
  instance: FastifyInstance,
  deps: {
    readonly db: Db
    readonly logger?: Logger
    readonly metrics?: Pick<Metrics, 'consumptionFinancialOperations'>
  },
): void => {
  const app = instance.withTypeProvider<ZodTypeProvider>()
  const service = makeWalletService(deps)

  // ---------------------------------------------------------------------------
  // Leitura: aceita verifier (membership) OU admin
  // ---------------------------------------------------------------------------
  app.get('/organizations/:tenantId/wallet', {
    preHandler: requireOrganizationOrAdminAccess(deps.db),
    schema: {
      params: WalletTenantParams,
      response: { 200: WalletOverviewResponse, 401: ProblemSchema, 403: ProblemSchema },
    },
    handler: async (request, reply) => reply.send(await service.getOverview(request.params.tenantId)),
  })

  app.get('/organizations/:tenantId/wallet/entries', {
    preHandler: requireOrganizationOrAdminAccess(deps.db),
    schema: {
      params: WalletTenantParams,
      querystring: WalletEntriesQuery,
      response: { 200: WalletEntriesResponse, 400: ProblemSchema, 401: ProblemSchema, 403: ProblemSchema },
    },
    handler: async (request, reply) =>
      reply.send(await service.listEntries(request.params.tenantId, request.query)),
  })

  app.get('/organizations/:tenantId/wallet/operations', {
    preHandler: requireOrganizationOrAdminAccess(deps.db),
    schema: {
      params: WalletTenantParams,
      querystring: WalletOperationsQuery,
      response: { 200: WalletOperationsResponse, 400: ProblemSchema, 401: ProblemSchema, 403: ProblemSchema },
    },
    handler: async (request, reply) =>
      reply.send(await service.listOperations(request.params.tenantId, request.query)),
  })

  // ---------------------------------------------------------------------------
  // Escrita administrativa: exige role admin global
  // ---------------------------------------------------------------------------
  app.post('/admin/organizations/:tenantId/wallet/credit', {
    preHandler: requireAdmin,
    schema: {
      params: WalletTenantParams,
      body: AdminWalletMutationBody,
      response: {
        200: AdminWalletMutationResponse,
        400: ProblemSchema,
        401: ProblemSchema,
        402: ProblemSchema,
        403: ProblemSchema,
        404: ProblemSchema,
        409: ProblemSchema,
      },
    },
    handler: async (request, reply) => {
      try {
        return reply.send(
          await service.mutateAdminWallet(
            request.params.tenantId,
            request.sessionUser!.id,
            request.body,
            'wallet.credit',
          ),
        )
      } catch (error) {
        return handleWalletError(reply, error)
      }
    },
  })

  app.post('/admin/organizations/:tenantId/wallet/adjust', {
    preHandler: requireAdmin,
    schema: {
      params: WalletTenantParams,
      body: AdminWalletAdjustmentBody,
      response: {
        200: AdminWalletMutationResponse,
        400: ProblemSchema,
        401: ProblemSchema,
        402: ProblemSchema,
        403: ProblemSchema,
        404: ProblemSchema,
        409: ProblemSchema,
      },
    },
    handler: async (request, reply) => {
      try {
        return reply.send(
          await service.mutateAdminWallet(
            request.params.tenantId,
            request.sessionUser!.id,
            request.body,
            'wallet.adjust',
          ),
        )
      } catch (error) {
        return handleWalletError(reply, error)
      }
    },
  })

  app.post('/admin/organizations/:tenantId/wallet/reconcile', {
    preHandler: requireAdmin,
    schema: {
      params: WalletTenantParams,
      response: { 200: WalletReconciliationResponse, 401: ProblemSchema, 403: ProblemSchema },
    },
    handler: async (request, reply) => reply.send(await service.reconcile(request.params.tenantId)),
  })

  // ---------------------------------------------------------------------------
  // Reconciliação do owner (verifier): exige role owner na organização
  // ---------------------------------------------------------------------------
  app.post('/organizations/:tenantId/wallet/reconcile', {
    preHandler: [requireOrganizationAccess(deps.db), requireOwner],
    schema: {
      params: WalletTenantParams,
      response: {
        200: WalletReconciliationResponse,
        401: ProblemSchema,
        403: ProblemSchema,
        409: ProblemSchema,
      },
    },
    handler: async (request, reply) => reply.send(await service.reconcile(request.params.tenantId)),
  })
}