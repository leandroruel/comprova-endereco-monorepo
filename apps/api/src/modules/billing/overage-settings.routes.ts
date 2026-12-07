import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { PROBLEM_CONTENT_TYPE, ProblemSchema, problem, problems } from '@comprova/contracts'
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import { eq, sql } from '@comprova/db'
import * as t from '@comprova/db'
import { makeOverageSettingsController } from './overage-settings.controller.js'
import type { BillingServiceDeps } from './billing.service.js'
import { requireOwner } from '../../plugins/organization.js'
import { OverageSettingsResponse, UpdateOverageSettingsBody } from './overage-settings.schema.js'

export type OverageSettingsRoutesDeps = BillingServiceDeps

/**
 * Middleware que resolve o tenant exclusivamente da sessão autenticada.
 *
 * O tenant NÃO vem de parâmetros de rota nem do payload. Consulta as
 * associações do usuário na sessão e define `request.organization`.
 *
 * Quando o usuário pertence a exatamente uma organização, usa essa.
 * Quando pertence a várias, retorna 400 (o cliente deve selecionar a
 * organização por outro fluxo; este endpoint não aceita tenant_id arbitrário).
 * Quando não pertence a nenhuma, retorna 403.
 */
const requireBillingSettingsAccess =
  (db: t.Db) =>
  async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | void> => {
    const sessionUser = request.sessionUser
    if (sessionUser === undefined) {
      return reply.code(401).type(PROBLEM_CONTENT_TYPE).send(problems.unauthorized())
    }

    // Define app.user_id para que a política RLS de organization_member libere
    // somente as associações próprias do usuário (multi-tenant, sem contexto
    // de tenant único).
    const memberships = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.user_id', ${sessionUser.id}, true)`)
      return tx
        .select({ tenantId: t.organizationMember.tenantId, role: t.organizationMember.role })
        .from(t.organizationMember)
        .where(eq(t.organizationMember.userId, sessionUser.id))
    })

    if (memberships.length === 0) {
      return reply.code(403).type(PROBLEM_CONTENT_TYPE).send(problems.forbidden())
    }

    if (memberships.length > 1) {
      return reply
        .code(400)
        .type(PROBLEM_CONTENT_TYPE)
        .send(
          problem(
            400,
            'MULTIPLE_ORGANIZATIONS',
            'O usuário pertence a múltiplas organizações',
            'Especifique a organização desejada',
          ),
        )
    }

    const membership = memberships[0]
    if (!membership) {
      return reply.code(403).type(PROBLEM_CONTENT_TYPE).send(problems.forbidden())
    }

    request.organization = {
      tenantId: membership.tenantId,
      userId: sessionUser.id,
      role: membership.role,
    }
  }

export const registerOverageSettingsRoutes = (
  instance: FastifyInstance,
  deps: OverageSettingsRoutesDeps,
): void => {
  const app = instance.withTypeProvider<ZodTypeProvider>()
  const controller = makeOverageSettingsController(deps)

  // ---------------------------------------------------------------------------
  // Configurações de uso excedente por organização
  // ---------------------------------------------------------------------------
  // O tenant é obtido exclusivamente da sessão autenticada (via membership do
  // usuário), nunca do payload nem de parâmetros de rota.

  app.get(
    '/billing/overage-settings',
    {
      preHandler: requireBillingSettingsAccess(deps.db),
      schema: {
        response: {
          200: OverageSettingsResponse,
          400: ProblemSchema,
          401: ProblemSchema,
          403: ProblemSchema,
          404: ProblemSchema,
          409: ProblemSchema,
          500: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const tenantId = request.organization!.tenantId
      return controller.getOverageSettings(tenantId, reply)
    },
  )

  app.patch(
    '/billing/overage-settings',
    {
      preHandler: [requireBillingSettingsAccess(deps.db), requireOwner],
      schema: {
        body: UpdateOverageSettingsBody,
        response: {
          200: OverageSettingsResponse,
          400: ProblemSchema,
          401: ProblemSchema,
          403: ProblemSchema,
          404: ProblemSchema,
          409: ProblemSchema,
          500: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const tenantId = request.organization!.tenantId
      const updatedBy = request.sessionUser!.id
      return controller.updateOverageSettings(tenantId, request.body, updatedBy, reply)
    },
  )
}
