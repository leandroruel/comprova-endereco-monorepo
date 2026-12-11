/**
 * Módulo GraphQL: Admin Organizations
 *
 * Leitura e escrita administrativa de organizações (exclusivo de sessão admin).
 * Espelha `GET/POST /admin/organizations` e `GET /admin/organizations/:tenantId`.
 */
import { GraphQLError } from 'graphql'
import type { GraphQLModule } from '../index.js'
import { requireSessionUser, type GraphQLContext } from '../../auth.js'
import { makeAdminOrganizationsService } from '../../../modules/admin-organizations/admin-organizations.service.js'

const adminOrgsTypeDefs = `
  "Filtros para listagem administrativa de organizações."
  input AdminOrganizationsFilter {
    search: String
    status: String
    onboardingStatus: String
    planId: ID
    subscriptionStatus: String
    page: Int
    pageSize: Int
  }

  "Plano básico (referência do catálogo)."
  type AdminPlanRef {
    id: ID!
    name: String!
    slug: String!
  }

  "Item da listagem administrativa."
  type AdminOrganizationListItem {
    tenantId: ID!
    name: String!
    legalName: String
    document: String
    type: String!
    status: String!
    onboardingStatus: String!
    createdAt: String!
    plan: AdminPlanRef
    assignedPlan: AdminPlanRef
    subscriptionStatus: String
    currentPeriodEnd: String
    usage: AdminUsageSummary!
  }

  type AdminUsageSummary {
    units: Int!
    eventCount: Int!
  }

  "Resposta paginada da listagem administrativa."
  type AdminOrganizationsConnection {
    organizations: [AdminOrganizationListItem!]!
    total: Int!
    page: Int!
    pageSize: Int!
  }

  "Detalhe completo da organização (admin)."
  type AdminOrganizationDetail {
    tenantId: ID!
    name: String!
    legalName: String
    document: String
    type: String!
    status: String!
    onboardingStatus: String!
    websiteUrl: String
    onboardingStep: String!
    onboardingUpdatedAt: String
    termsAcceptedAt: String
    termsAcceptedBy: String
    termsVersion: String
    termsDocumentHash: String
    dataRegion: String!
    rateLimitRps: Int!
    burst: Int!
    monthlyQuota: Int
    createdAt: String!
    members: [AdminOrganizationMember!]!
    invitations: [AdminOrganizationInvitation!]!
    planAssignment: PlanAssignment
    subscription: OrganizationSubscription
    wallet: AdminWalletOverview
    usage: AdminUsage!
  }

  type AdminOrganizationMember {
    organizationMemberId: ID!
    userId: String!
    userName: String!
    userEmail: String!
    role: String!
    joinedAt: String!
    invitedBy: String
  }

  type AdminOrganizationInvitation {
    organizationInvitationId: ID!
    email: String!
    role: String!
    expiresAt: String!
    createdAt: String!
  }

  type AdminWalletOverview {
    currency: String!
    balanceMicros: Int!
    pendingMicros: Int!
    financialAmbiguous: Int
  }

  "Input para criação administrativa de organização."
  input CreateAdminOrganizationInput {
    name: String!
    legalName: String
    document: String
    owner: CreateAdminOrganizationOwnerInput!
    planId: ID!
    dataRegion: String
  }

  input CreateAdminOrganizationOwnerInput {
    email: String!
    name: String!
  }

  type CreateAdminOrganizationResponse {
    tenantId: ID!
    ownerId: String!
    assignmentId: ID!
    secret: String
  }

  type ReissueOwnerInvitationResponse {
    invitationId: ID!
    token: String!
    expiresAt: String!
  }

  extend type Query {
    "Lista paginada de todas as organizações (somente admin)."
    adminOrganizations(filter: AdminOrganizationsFilter): AdminOrganizationsConnection!

    "Detalhe completo de uma organização (somente admin)."
    adminOrganization(tenantId: ID!): AdminOrganizationDetail
  }

  extend type Mutation {
    "Cria organização + owner + atribuição de plano (somente admin)."
    createAdminOrganization(input: CreateAdminOrganizationInput!): CreateAdminOrganizationResponse!

    "Reemite convite do owner de uma organização (somente admin)."
    reissueAdminOwnerInvitation(tenantId: ID!, email: String): ReissueOwnerInvitationResponse!
  }
`

const requireAdmin = (context: GraphQLContext) => {
  const user = requireSessionUser(context)
  if (user.role !== 'admin') {
    throw new GraphQLError('acesso restrito a administradores', {
      extensions: { code: 'FORBIDDEN' },
    })
  }
  return user
}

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

const adminOrgsResolvers = {
  Query: {
    adminOrganizations: async (
      _parent: unknown,
      args: { filter: { search?: string; status?: string; onboardingStatus?: string; planId?: string; subscriptionStatus?: string; page?: number; pageSize?: number } },
      context: GraphQLContext,
    ) => {
      requireAdmin(context)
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

    adminOrganization: async (
      _parent: unknown,
      args: { tenantId: string },
      context: GraphQLContext,
    ) => {
      requireAdmin(context)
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
      args: { input: { name: string; legalName?: string; document?: string; owner: { email: string; name: string }; planId: string; dataRegion?: string } },
      context: GraphQLContext,
    ) => {
      const user = requireAdmin(context)
      const service = makeAdminOrganizationsService({
        adminDb: context.db,
        termsVersion: context.config.TERMS_VERSION ?? null,
        termsDocumentHash: context.config.TERMS_DOCUMENT_HASH ?? null,
        notifications: context.notifications,
      })
      try {
        return await service.create({
          name: args.input.name,
          legalName: args.input.legalName,
          document: args.input.document,
          owner: args.input.owner,
          planId: args.input.planId,
          dataRegion: args.input.dataRegion ?? 'sa-east-1',
        }, user.id)
      } catch (error) {
        return mapServiceError(error)
      }
    },

    reissueAdminOwnerInvitation: async (
      _parent: unknown,
      args: { tenantId: string; email: string },
      context: GraphQLContext,
    ) => {
      requireAdmin(context)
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
    assignedPlan: (org: { assignedPlan: { id: string; name: string; slug: string } | null }) => org.assignedPlan,
    usage: (org: { usage: { units: number; eventCount: number } }) => org.usage,
  },
}

export const adminOrganizationsModule: GraphQLModule = {
  typeDefs: adminOrgsTypeDefs,
  resolvers: adminOrgsResolvers as unknown as GraphQLModule['resolvers'],
}
