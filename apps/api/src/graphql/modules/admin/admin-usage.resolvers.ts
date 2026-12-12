/**
 * Módulo GraphQL: Admin Usage
 *
 * Leitura administrativa de uso por organização (exclusivo de sessão admin).
 * Espelha `GET /admin/organizations/:tenantId/usage`.
 */
import { GraphQLError } from 'graphql'
import { requireAdminSession, type GraphQLContext } from '../../auth.js'
import { makeAdminOrganizationsService } from '../../../modules/admin-organizations/admin-organizations.service.js'

export const adminUsageResolvers = {
  Query: {
    adminUsage: async (
      _parent: unknown,
      args: { tenantId: string; period: { periodStart?: string; periodEnd?: string } },
      context: GraphQLContext,
    ) => {
      requireAdminSession(context)
      const service = makeAdminOrganizationsService({
        adminDb: context.db,
        termsVersion: context.config.TERMS_VERSION ?? null,
        termsDocumentHash: context.config.TERMS_DOCUMENT_HASH ?? null,
        notifications: context.notifications,
      })
      const usage = await service.usage(args.tenantId, args.period)
      if (!usage) {
        throw new GraphQLError('Organização não encontrada', { extensions: { code: 'NOT_FOUND' } })
      }
      return usage
    },
  },
}
