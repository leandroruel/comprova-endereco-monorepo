import { PROBLEM_CONTENT_TYPE, problem } from '@comprova/contracts'
import type { FastifyReply } from 'fastify'
import type { AdminOrganizationsDeps } from './admin-organizations.service.js'
import { makeAdminOrganizationsService } from './admin-organizations.service.js'
import type { AdminOrganizationsQuery, AdminUsagePeriodQuery } from './admin-organizations.schema.js'

const internalError = (reply: FastifyReply) =>
  reply
    .code(500)
    .type(PROBLEM_CONTENT_TYPE)
    .send(problem(500, 'ADMIN_ORGANIZATIONS_QUERY_FAILED', 'Falha ao consultar organizações'))

const notFound = (reply: FastifyReply) =>
  reply
    .code(404)
    .type(PROBLEM_CONTENT_TYPE)
    .send(problem(404, 'ORGANIZATION_NOT_FOUND', 'Organização não encontrada'))

export const makeAdminOrganizationsController = (deps: AdminOrganizationsDeps) => {
  const service = makeAdminOrganizationsService(deps)

  return {
    list: async (query: AdminOrganizationsQuery, reply: FastifyReply) => {
      try {
        return reply.send(await service.list(query))
      } catch (error) {
        reply.log.error({ err: error }, 'Admin organizations list failed')
        return internalError(reply)
      }
    },

    detail: async (tenantId: string, reply: FastifyReply) => {
      try {
        const detail = await service.detail(tenantId)
        return detail === null ? notFound(reply) : reply.send(detail)
      } catch (error) {
        reply.log.error({ err: error }, 'Admin organization detail failed')
        return internalError(reply)
      }
    },

    usage: async (tenantId: string, query: AdminUsagePeriodQuery, reply: FastifyReply) => {
      try {
        const usage = await service.usage(tenantId, query)
        return usage === null ? notFound(reply) : reply.send({ usage })
      } catch (error) {
        reply.log.error({ err: error }, 'Admin organization usage failed')
        return internalError(reply)
      }
    },
  }
}
