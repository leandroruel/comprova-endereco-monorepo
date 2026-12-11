import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { PROBLEM_CONTENT_TYPE, ProblemSchema, problem } from '@comprova/contracts'
import type { FastifyInstance, FastifyReply } from 'fastify'
import type { Db } from '@comprova/db'
import type { Logger, Metrics } from '@comprova/observability'
import { requireOrganizationAccess, requireOwner } from '../../plugins/organization.js'
import { requireAdmin } from './admin-guard.js'
import { makeWalletService, WalletServiceError } from './wallet.service.js'
import { makeRechargeService, RechargeError } from '@comprova/billing-core'
import type { ProviderRegistry } from '@comprova/billing-core'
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
  WalletRechargeCreateBody,
  WalletRechargeParams,
  WalletRechargeResponse,
  WalletRechargesQuery,
  WalletRechargesResponse,
} from './wallet.schema.js'

const handleWalletError = (reply: FastifyReply, error: unknown): FastifyReply => {
  if (error instanceof RechargeError) {
    return reply
      .code(error.status)
      .type(PROBLEM_CONTENT_TYPE)
      .send(problem(error.status, error.code, error.message))
  }
  if (error instanceof WalletServiceError) {
    return reply
      .code(error.status)
      .type(PROBLEM_CONTENT_TYPE)
      .send(problem(error.status, error.code, error.message))
  }
  throw error
}

/** API financeira da wallet. O tenant do caminho sempre exige membership/admin. */
export const registerWalletRoutes = (
  instance: FastifyInstance,
  deps: {
    readonly db: Db
    readonly logger?: Logger
    readonly metrics?: Pick<Metrics, 'consumptionFinancialOperations' | 'billingRecharges'>
    readonly providerRegistry?: ProviderRegistry
    readonly adminDb?: Db
  },
): void => {
  const app = instance.withTypeProvider<ZodTypeProvider>()
  const service = makeWalletService(deps)

  app.get('/organizations/:tenantId/wallet', {
    preHandler: [requireOrganizationAccess(deps.db), requireOwner],
    schema: {
      params: WalletTenantParams,
      response: { 200: WalletOverviewResponse, 401: ProblemSchema, 403: ProblemSchema },
    },
    handler: async (request, reply) => reply.send(await service.getOverview(request.params.tenantId)),
  })

  app.get('/organizations/:tenantId/wallet/entries', {
    preHandler: [requireOrganizationAccess(deps.db), requireOwner],
    schema: {
      params: WalletTenantParams,
      querystring: WalletEntriesQuery,
      response: { 200: WalletEntriesResponse, 400: ProblemSchema, 401: ProblemSchema, 403: ProblemSchema },
    },
    handler: async (request, reply) =>
      reply.send(await service.listEntries(request.params.tenantId, request.query)),
  })

  app.get('/organizations/:tenantId/wallet/operations', {
    preHandler: [requireOrganizationAccess(deps.db), requireOwner],
    schema: {
      params: WalletTenantParams,
      querystring: WalletOperationsQuery,
      response: { 200: WalletOperationsResponse, 400: ProblemSchema, 401: ProblemSchema, 403: ProblemSchema },
    },
    handler: async (request, reply) =>
      reply.send(await service.listOperations(request.params.tenantId, request.query)),
  })

  app.get('/admin/organizations/:tenantId/wallet', {
    preHandler: requireAdmin,
    schema: {
      params: WalletTenantParams,
      response: { 200: WalletOverviewResponse, 401: ProblemSchema, 403: ProblemSchema },
    },
    handler: async (request, reply) => reply.send(await service.getOverview(request.params.tenantId)),
  })

  app.get('/admin/organizations/:tenantId/wallet/entries', {
    preHandler: requireAdmin,
    schema: {
      params: WalletTenantParams,
      querystring: WalletEntriesQuery,
      response: { 200: WalletEntriesResponse, 400: ProblemSchema, 401: ProblemSchema, 403: ProblemSchema },
    },
    handler: async (request, reply) =>
      reply.send(await service.listEntries(request.params.tenantId, request.query)),
  })

  app.get('/admin/organizations/:tenantId/wallet/operations', {
    preHandler: requireAdmin,
    schema: {
      params: WalletTenantParams,
      querystring: WalletOperationsQuery,
      response: { 200: WalletOperationsResponse, 400: ProblemSchema, 401: ProblemSchema, 403: ProblemSchema },
    },
    handler: async (request, reply) =>
      reply.send(await service.listOperations(request.params.tenantId, request.query)),
  })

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

  // O owner pode reconciliar a própria organização sem informar valores ou
  // referências financeiras; todas as correções são calculadas pelo backend.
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

  // ---------------------------------------------------------------------------
  // Recarga pré-paga (Stripe Checkout). Somente o owner da organização inicia,
  // consulta e reconcilia recargas; o tenant vem sempre da membership validada.
  // ---------------------------------------------------------------------------
  const rechargeService = deps.providerRegistry
    ? makeRechargeService({
        db: deps.db,
        ...(deps.adminDb !== undefined ? { adminDb: deps.adminDb } : {}),
        providerRegistry: deps.providerRegistry,
        ...(deps.logger !== undefined ? { logger: deps.logger } : {}),
        ...(deps.metrics !== undefined ? { metrics: deps.metrics } : {}),
      })
    : null

  const requireRecharge = () => {
    if (!rechargeService) {
      throw new RechargeError(
        'PROVIDER_ERROR',
        'Recarga indisponível: provedor de pagamento não configurado',
        503,
      )
    }
    return rechargeService
  }

  app.post('/organizations/:tenantId/wallet/recharges', {
    preHandler: [requireOrganizationAccess(deps.db), requireOwner],
    schema: {
      params: WalletTenantParams,
      body: WalletRechargeCreateBody,
      response: {
        200: WalletRechargeResponse,
        400: ProblemSchema,
        401: ProblemSchema,
        403: ProblemSchema,
        409: ProblemSchema,
        500: ProblemSchema,
        503: ProblemSchema,
      },
    },
    handler: async (request, reply) => {
      try {
        const origin = request.headers.origin ?? 'http://localhost'
        return reply.send(
          await requireRecharge().createRecharge({
            tenantId: request.params.tenantId,
            amountMicros: BigInt(request.body.amountMicros),
            currency: request.body.currency ?? 'BRL',
            idempotencyKey: request.body.idempotencyKey,
            successUrl: request.body.successUrl ?? `${origin}/wallet?recarga=sucesso`,
            cancelUrl: request.body.cancelUrl ?? `${origin}/wallet?recarga=cancelada`,
            actor: `owner:${request.sessionUser!.id}`,
          }),
        )
      } catch (error) {
        return handleWalletError(reply, error)
      }
    },
  })

  app.get('/organizations/:tenantId/wallet/recharges', {
    preHandler: [requireOrganizationAccess(deps.db), requireOwner],
    schema: {
      params: WalletTenantParams,
      querystring: WalletRechargesQuery,
      response: { 200: WalletRechargesResponse, 401: ProblemSchema, 403: ProblemSchema, 503: ProblemSchema },
    },
    handler: async (request, reply) => {
      try {
        return reply.send(
          await requireRecharge().listRecharges(request.params.tenantId, {
            limit: request.query.limit,
            offset: request.query.offset,
          }),
        )
      } catch (error) {
        return handleWalletError(reply, error)
      }
    },
  })

  app.get('/organizations/:tenantId/wallet/recharges/:rechargeId', {
    preHandler: [requireOrganizationAccess(deps.db), requireOwner],
    schema: {
      params: WalletRechargeParams,
      response: { 200: WalletRechargeResponse, 401: ProblemSchema, 403: ProblemSchema, 404: ProblemSchema },
    },
    handler: async (request, reply) => {
      try {
        return reply.send(
          await requireRecharge().getRecharge(request.params.tenantId, request.params.rechargeId),
        )
      } catch (error) {
        return handleWalletError(reply, error)
      }
    },
  })

  // Reconciliação manual controlada (diagnóstico/recuperação): usa exatamente o
  // mesmo caminho idempotente da reconciliação agendada.
  app.post('/organizations/:tenantId/wallet/recharges/:rechargeId/sync', {
    preHandler: [requireOrganizationAccess(deps.db), requireOwner],
    schema: {
      params: WalletRechargeParams,
      response: { 200: WalletRechargeResponse, 401: ProblemSchema, 403: ProblemSchema, 404: ProblemSchema },
    },
    handler: async (request, reply) => {
      try {
        return reply.send(
          await requireRecharge().syncRecharge(request.params.tenantId, request.params.rechargeId),
        )
      } catch (error) {
        return handleWalletError(reply, error)
      }
    },
  })
}
