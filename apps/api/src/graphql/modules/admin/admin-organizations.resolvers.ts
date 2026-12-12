/**
 * Módulo GraphQL: Admin Organizations
 *
 * Leitura e escrita administrativa de organizações (exclusivo de sessão admin).
 * Espelha `GET/POST /admin/organizations` e `GET /admin/organizations/:tenantId`.
 */
import { GraphQLError } from 'graphql'
import { requireAdminSession, type GraphQLContext } from '../../auth.js'
import { makeAdminOrganizationsService } from '../../../modules/admin-organizations/admin-organizations.service.js'

const mapServiceError = (error: unknown): never => {
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes('not found') || message.includes('não encontrado')) {
    throw new GraphQLError(message, { extensions: { code: 'NOT_FOUND' } })
  }
  if (message.includes('already exists') || message.includes('já existe')) {
    throw new GraphQLError(message, { extensions: { code: 'CONFLICT' } })
  }
  if (message.includes('Invalid') || message.includes('inválido')) {
    throw new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } })
  }
  throw error instanceof Error ? error : new GraphQLError(message)
}

export const adminOrgsResolvers = {
  Query: {
    adminOrganizations: async (
      _parent: unknown,
      args: {
        filter: {
          search?: string
          status?: string
          onboardingStatus?: string
          planId?: string
          subscriptionStatus?: string
          page?: number
          pageSize?: number
        }
      },
      context: GraphQLContext,
    ) => {
      requireAdminSession(context)
      const service = makeAdminOrganizationsService({
        adminDb: context.db,
        termsVersion: context.config.TERMS_VERSION ?? null,
        termsDocumentHash: context.config.TERMS_DOCUMENT_HASH ?? null,
      })
      const filter = args.filter ?? {}
      return service.list({
        search: filter.search,
        status: filter.status,
        onboardingStatus: filter.onboardingStatus,
        planId: filter.planId,
        subscriptionStatus: filter.subscriptionStatus as
          | 'incomplete'
          | 'trialing'
          | 'active'
          | 'past_due'
          | 'canceled'
          | 'unpaid'
          | 'paused'
          | 'incomplete_expired'
          | 'none'
          | undefined,
        page: filter.page ?? 1,
        pageSize: filter.pageSize ?? 20,
      })
    },

    adminOrganization: async (_parent: unknown, args: { tenantId: string }, context: GraphQLContext) => {
      requireAdminSession(context)
      const service = makeAdminOrganizationsService({
        adminDb: context.db,
        termsVersion: context.config.TERMS_VERSION ?? null,
        termsDocumentHash: context.config.TERMS_DOCUMENT_HASH ?? null,
      })
      return service.detail(args.tenantId)
    },
  },

  Mutation: {
    createAdminOrganization: async (
      _parent: unknown,
      args: {
        input: {
          name: string
          legalName?: string
          document?: string
          owner: { email: string; name: string }
          planId: string
          dataRegion?: string
        }
      },
      context: GraphQLContext,
    ) => {
      const user = requireAdminSession(context)
      const service = makeAdminOrganizationsService({
        adminDb: context.db,
        termsVersion: context.config.TERMS_VERSION ?? null,
        termsDocumentHash: context.config.TERMS_DOCUMENT_HASH ?? null,
        notifications: context.notifications,
      })
      try {
        return await service.create(
          {
            name: args.input.name,
            legalName: args.input.legalName,
            document: args.input.document,
            owner: args.input.owner,
            planId: args.input.planId,
            dataRegion: args.input.dataRegion ?? 'sa-east-1',
          },
          user.id,
        )
      } catch (error) {
        return mapServiceError(error)
      }
    },

    reissueAdminOwnerInvitation: async (
      _parent: unknown,
      args: { tenantId: string; email: string },
      context: GraphQLContext,
    ) => {
      requireAdminSession(context)
      const service = makeAdminOrganizationsService({
        adminDb: context.db,
        termsVersion: context.config.TERMS_VERSION ?? null,
        termsDocumentHash: context.config.TERMS_DOCUMENT_HASH ?? null,
        notifications: context.notifications,
      })
      try {
        return await service.reissueOwnerInvitation(args.tenantId, args.email, context.sessionUser!.id)
      } catch (error) {
        return mapServiceError(error)
      }
    },
  },

  AdminOrganizationListItem: {
    plan: (org: { plan: { id: string; name: string; slug: string } | null }) => org.plan,
    assignedPlan: (org: { assignedPlan: { id: string; name: string; slug: string } | null }) =>
      org.assignedPlan,
    usage: (org: { usage: { units: number; eventCount: number } }) => org.usage,
  },
}
