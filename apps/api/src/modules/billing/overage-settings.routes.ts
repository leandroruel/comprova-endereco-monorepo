import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { PROBLEM_CONTENT_TYPE, ProblemSchema, problem, problems } from '@comprova/contracts'
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import { and, eq, sql, withTenant } from '@comprova/db'
import * as t from '@comprova/db'
import { makeOverageSettingsController } from './overage-settings.controller.js'
import type { BillingServiceDeps } from './billing.service.js'
import { requireOwner } from '../../plugins/organization.js'
import {
  OverageSettingsQuery,
  OverageSettingsResponse,
  UpdateOverageSettingsBody,
} from './overage-settings.schema.js'

export type OverageSettingsRoutesDeps = BillingServiceDeps

/**
 * Resolve a organização pela sessão e, opcionalmente, pelo query `tenantId`.
 *
 * O identificador enviado pelo cliente nunca é suficiente: a membership é
 * sempre validada no banco antes de definir `request.organization`. Sem query,
 * uma única organização é inferida; com múltiplas, a seleção é obrigatória.
 */
const requireBillingSettingsAccess =
  (db: t.Db) =>
  async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | void> => {
    const sessionUser = request.sessionUser
    if (sessionUser === undefined) {
      return reply.code(401).type(PROBLEM_CONTENT_TYPE).send(problems.unauthorized())
    }

    const requestedTenantId = (request.query as { readonly tenantId?: string }).tenantId
    if (requestedTenantId !== undefined) {
      const [membership] = await withTenant(db, requestedTenantId, async (tx) =>
        tx
          .select({ tenantId: t.organizationMember.tenantId, role: t.organizationMember.role })
          .from(t.organizationMember)
          .where(
            and(
              eq(t.organizationMember.tenantId, requestedTenantId),
              eq(t.organizationMember.userId, sessionUser.id),
            ),
          )
          .limit(1),
      )
      if (!membership) {
        return reply.code(403).type(PROBLEM_CONTENT_TYPE).send(problems.forbidden())
      }
      request.organization = { tenantId: membership.tenantId, userId: sessionUser.id, role: membership.role, source: 'verifier' }
      return
    }

    // Sem seleção explícita, define app.user_id para que a política RLS libere
    // somente as associações próprias do usuário (multi-tenant).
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
            'ORGANIZATION_SELECTION_REQUIRED',
            'O usuário pertence a múltiplas organizações',
            'Informe tenantId como query parameter para selecionar uma organização da qual é membro',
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
      source: 'verifier',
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
  // A organização sempre é validada pela membership da sessão. O query
  // tenantId apenas seleciona uma organização autorizada, nunca a concede.

  app.get(
    '/billing/overage-settings',
    {
      preHandler: requireBillingSettingsAccess(deps.db),
      schema: {
        querystring: OverageSettingsQuery,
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
        querystring: OverageSettingsQuery,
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
