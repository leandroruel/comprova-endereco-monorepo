import { PROBLEM_CONTENT_TYPE, problems } from '@comprova/contracts'
import { and, eq, withTenant } from '@comprova/db'
import * as t from '@comprova/db'
import type { FastifyReply, FastifyRequest } from 'fastify'

export interface OrganizationContext {
  readonly tenantId: string
  readonly userId: string
  readonly role: string
  readonly source: 'verifier' | 'admin'
}

declare module 'fastify' {
  interface FastifyRequest {
    organization?: OrganizationContext
  }
}

const unauthorized = (reply: FastifyReply): FastifyReply =>
  reply.code(401).type(PROBLEM_CONTENT_TYPE).send(problems.unauthorized())

const forbidden = (reply: FastifyReply): FastifyReply =>
  reply.code(403).type(PROBLEM_CONTENT_TYPE).send(problems.forbidden())

/**
 * Garante que o usuário autenticado por sessão pertença à organização
 * informada no parâmetro `tenantId` (verifier membership) OU seja admin.
 * Preenche `request.organization` com `source` indicando a origem.
 *
 * Deve rodar como `preHandler` de rotas montadas DEPOIS do
 * `makeSessionMiddleware` (que preenche `request.sessionUser`).
 */
export const requireOrganizationOrAdminAccess =
  (db: t.Db) =>
  async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | void> => {
    const sessionUser = request.sessionUser
    if (sessionUser === undefined) {
      return unauthorized(reply)
    }

    const { tenantId } = request.params as { readonly tenantId: string }
    if (!tenantId) {
      return forbidden(reply)
    }

    // Tenta primeiro como admin (role global 'admin')
    if (sessionUser.role === 'admin') {
      request.organization = {
        tenantId,
        userId: sessionUser.id,
        role: 'admin',
        source: 'admin',
      }
      return
    }

    // Senão, valida membership do verifier na organização
    const membership = await withTenant(db, tenantId, async (tx) => {
      return tx
        .select({ role: t.organizationMember.role })
        .from(t.organizationMember)
        .where(
          and(eq(t.organizationMember.tenantId, tenantId), eq(t.organizationMember.userId, sessionUser.id)),
        )
        .limit(1)
    })

    if (membership.length === 0) {
      return forbidden(reply)
    }

    const role = membership[0]?.role
    if (!role) {
      return forbidden(reply)
    }

    request.organization = {
      tenantId,
      userId: sessionUser.id,
      role,
      source: 'verifier',
    }
  }