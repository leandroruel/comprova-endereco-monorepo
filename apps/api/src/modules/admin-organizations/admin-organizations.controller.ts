import { PROBLEM_CONTENT_TYPE, problem } from '@comprova/contracts'
import type { FastifyReply } from 'fastify'
import type { AdminOrganizationsDeps } from './admin-organizations.service.js'
import { makeAdminOrganizationsService } from './admin-organizations.service.js'
import type { AdminOrganizationsQuery, AdminUsagePeriodQuery } from './admin-organizations.schema.js'

const notFound = (reply: FastifyReply) =>
  reply
    .code(404)
    .type(PROBLEM_CONTENT_TYPE)
    .send(problem(404, 'ORGANIZATION_NOT_FOUND', 'Organização não encontrada'))

const unavailable = (reply: FastifyReply) =>
  reply
    .code(503)
    .type(PROBLEM_CONTENT_TYPE)
    .send(
      problem(
        503,
        'ADMIN_DATABASE_UNAVAILABLE',
        'Consulta administrativa indisponível: DATABASE_ADMIN_URL não configurada',
      ),
    )

export const makeAdminOrganizationsController = (deps: Partial<AdminOrganizationsDeps>) => {
  const service = deps.adminDb === undefined ? null : makeAdminOrganizationsService({ adminDb: deps.adminDb })

  return {
    // Erros de consulta sobem ao error handler central, que registra a causa
    // com o logger real e mantém a resposta Problem+JSON.
    list: async (query: AdminOrganizationsQuery, reply: FastifyReply) =>
      service === null ? unavailable(reply) : reply.send(await service.list(query)),

    detail: async (tenantId: string, reply: FastifyReply) => {
      if (service === null) return unavailable(reply)
      const detail = await service.detail(tenantId)
      return detail === null ? notFound(reply) : reply.send(detail)
    },

    usage: async (tenantId: string, query: AdminUsagePeriodQuery, reply: FastifyReply) => {
      if (service === null) return unavailable(reply)
      const usage = await service.usage(tenantId, query)
      return usage === null ? notFound(reply) : reply.send({ usage })
    },
  }
}
