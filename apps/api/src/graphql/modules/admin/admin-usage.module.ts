/**
 * Módulo GraphQL: Admin Usage
 *
 * Leitura administrativa de uso por organização (exclusivo de sessão admin).
 * Espelha `GET /admin/organizations/:tenantId/usage`.
 */
import { GraphQLError } from 'graphql'
import type { GraphQLModule } from '../index.js'
import { requireSessionUser, type GraphQLContext } from '../../auth.js'
import { makeAdminOrganizationsService } from '../../../modules/admin-organizations/admin-organizations.service.js'

const adminUsageTypeDefs = `
  input AdminUsagePeriodInput {
    periodStart: String
    periodEnd: String
  }

  type AdminUsageBySource {
    source: String
    units: Int!
    eventCount: Int!
  }

  type AdminUsageHistory {
    periodStart: String!
    units: Int!
    eventCount: Int!
  }

  type AdminUsageEvent {
    eventId: ID!
    occurredAt: String!
    eventType: String!
    kind: String!
    units: Int!
    billable: Boolean!
    source: String
  }

  type AdminUsage {
    periodStart: String!
    periodEnd: String!
    totalEvents: Int!
    billableUnits: Int!
    hasUsageData: Boolean!
    monthlyQuota: Int
    softThresholdPercent: Float!
    isSoftLimitReached: Boolean!
    isHardLimitReached: Boolean!
    remainingUnits: Int
    utilizationPercent: Float
    bySource: [AdminUsageBySource!]!
    history: [AdminUsageHistory!]!
    events: [AdminUsageEvent!]!
  }

  extend type Query {
    "Uso da organização no período (somente admin)."
    adminUsage(tenantId: ID!, period: AdminUsagePeriodInput): AdminUsage!
  }
`

const requireAdmin = (context: GraphQLContext) => {
  const user = requireSessionUser(context)
  if (user.role !== 'admin') {
    throw new GraphQLError('acesso restrito a administradores', {
      extensions: { code: 'FORBIDDEN' },
    })
  }
}

const adminUsageResolvers = {
  Query: {
    adminUsage: async (
      _parent: unknown,
      args: { tenantId: string; period: { periodStart?: string; periodEnd?: string } },
      context: GraphQLContext,
    ) => {
      requireAdmin(context)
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

export const adminUsageModule: GraphQLModule = {
  typeDefs: adminUsageTypeDefs,
  resolvers: adminUsageResolvers as unknown as GraphQLModule['resolvers'],
}
