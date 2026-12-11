/**
 * Módulo GraphQL: Organizations (dashboard Verifier)
 *
 * Expõe as leituras de sessão usadas pelo dashboard: usuário atual, termos,
 * organizações do usuário, membros, convites, plano atribuído e estado do
 * onboarding. Escritas (criar/editar org, convidar, avançar onboarding)
 * permanecem no REST.
 *
 * Módulo exclusivo de sessão: credenciais Bearer/M2M continuam consumindo o
 * REST (`/v1/*`). A autorização reutiliza os mesmos serviços do REST, que
 * validam membership e papéis.
 */
import { GraphQLError } from 'graphql'
import type { GraphQLModule } from '../index.js'
import { requireSessionUser, resolveSessionTenant, type GraphQLContext } from '../../auth.js'
import { makeOrganizationsService } from '../../../modules/organizations/organizations.service.js'

const serviceOf = (context: GraphQLContext) =>
  makeOrganizationsService({
    db: context.db,
    termsVersion: context.config.TERMS_VERSION ?? null,
    termsApproved: context.config.TERMS_APPROVED === 'true',
    termsDocumentHash: context.config.TERMS_DOCUMENT_HASH ?? null,
  })

const mapServiceError = (error: unknown): never => {
  const message = error instanceof Error ? error.message : String(error)
  if (message === 'organization not found') {
    throw new GraphQLError('Organização não encontrada', {
      extensions: { code: 'ORGANIZATION_NOT_FOUND' },
    })
  }
  if (message.startsWith('only ')) {
    throw new GraphQLError(message, { extensions: { code: 'FORBIDDEN' } })
  }
  throw error instanceof Error ? error : new GraphQLError(message)
}

const organizationResolvers = {
  Query: {
    me: (_parent: unknown, _args: unknown, context: GraphQLContext) => {
      const user = requireSessionUser(context)
      return { id: user.id, email: user.email, name: user.name, role: user.role }
    },

    termsVersion: (_parent: unknown, _args: unknown, context: GraphQLContext) => ({
      version: context.config.TERMS_VERSION ?? null,
      approved: context.config.TERMS_APPROVED === 'true',
      documentHash: context.config.TERMS_DOCUMENT_HASH ?? null,
    }),

    organizations: async (_parent: unknown, _args: unknown, context: GraphQLContext) => {
      const user = requireSessionUser(context)
      return serviceOf(context).listOrganizationsByUser(user.id)
    },

    organization: async (_parent: unknown, args: { readonly tenantId: string }, context: GraphQLContext) => {
      const { userId, role } = await resolveSessionTenant(context, args.tenantId)
      const organization = await serviceOf(context).getOrganization(args.tenantId, userId)
      // O DTO do REST não carrega o papel do solicitante no detalhe; o GraphQL
      // o inclui para o dashboard não precisar de uma segunda consulta.
      return organization === null ? null : { ...organization, role }
    },

    organizationMembers: async (
      _parent: unknown,
      args: { readonly tenantId: string },
      context: GraphQLContext,
    ) => {
      const { userId } = await resolveSessionTenant(context, args.tenantId)
      return serviceOf(context).listMembers(args.tenantId, userId)
    },

    organizationInvitations: async (
      _parent: unknown,
      args: { readonly tenantId: string },
      context: GraphQLContext,
    ) => {
      const { userId } = await resolveSessionTenant(context, args.tenantId)
      try {
        return await serviceOf(context).listPendingInvitations(args.tenantId, userId)
      } catch (error) {
        return mapServiceError(error)
      }
    },

    organizationPlanAssignment: async (
      _parent: unknown,
      args: { readonly tenantId: string },
      context: GraphQLContext,
    ) => {
      const { userId } = await resolveSessionTenant(context, args.tenantId)
      try {
        return await serviceOf(context).getAssignedPlan(args.tenantId, userId)
      } catch (error) {
        return mapServiceError(error)
      }
    },

    organizationOnboarding: async (
      _parent: unknown,
      args: { readonly tenantId: string },
      context: GraphQLContext,
    ) => {
      const { userId } = await resolveSessionTenant(context, args.tenantId)
      try {
        return await serviceOf(context).getOnboardingState(args.tenantId, userId)
      } catch (error) {
        return mapServiceError(error)
      }
    },
  },

  Organization: {
    id: (organization: { readonly tenantId: string }) => organization.tenantId,
  },

  OrganizationMember: {
    id: (member: { readonly organizationMemberId: string }) => member.organizationMemberId,
  },

  OrganizationInvitation: {
    id: (invitation: { readonly organizationInvitationId: string }) => invitation.organizationInvitationId,
  },

  PlanAssignment: {
    id: (assignment: { readonly assignmentId: string }) => assignment.assignmentId,
  },
}

const organizationsTypeDefs = `
  type Me {
    id: ID!
    email: String!
    name: String!
    role: String!
  }

  type TermsInfo {
    version: String
    approved: Boolean!
    documentHash: String
  }

  """
  Organização (tenant) e o papel do usuário autenticado nela.
  """
  type Organization {
    id: ID!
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
    role: String
    termsAcceptedAt: String
    termsAcceptedBy: String
    termsVersion: String
    termsDocumentHash: String
    dataRegion: String!
    rateLimitRps: Int!
    burst: Int!
    monthlyQuota: Int
    createdAt: String!
  }

  type OrganizationMember {
    id: ID!
    organizationMemberId: ID!
    tenantId: ID!
    userId: String!
    userEmail: String!
    userName: String!
    role: String!
    joinedAt: String!
    invitedBy: String
  }

  type OrganizationInvitation {
    id: ID!
    organizationInvitationId: ID!
    tenantId: ID!
    email: String!
    role: String!
    expiresAt: String!
    acceptedAt: String
    createdAt: String!
  }

  type PlanService {
    serviceId: ID!
    name: String!
    slug: String!
    enabled: Boolean!
    includedQuantity: Int
    maxUsage: Int
  }

  """
  Atribuição comercial vigente projetada do snapshot (somente leitura).
  """
  type PlanAssignment {
    id: ID!
    assignmentId: ID!
    planId: ID!
    name: String!
    slug: String!
    description: String
    agreedPriceMicros: Int!
    currency: String!
    interval: String!
    intervalCount: Int!
    trialPeriodDays: Int
    includedValidations: Int!
    includedCredentials: Int!
    services: [PlanService!]!
    startedAt: String!
  }

  type OrganizationSubscription {
    status: String!
  }

  type OrganizationOnboarding {
    organization: Organization!
    assignment: PlanAssignment
    members: [OrganizationMember!]!
    invitations: [OrganizationInvitation!]!
    subscription: OrganizationSubscription
  }

  extend type Query {
    "Usuário do dashboard autenticado na request."
    me: Me!

    "Versão vigente dos termos e estado de aprovação do conteúdo jurídico."
    termsVersion: TermsInfo!

    "Organizações às quais o usuário autenticado pertence."
    organizations: [Organization!]!

    "Organização por tenant, restrita aos membros."
    organization(tenantId: ID!): Organization

    "Membros da organização (mínimo: membro)."
    organizationMembers(tenantId: ID!): [OrganizationMember!]!

    "Convites pendentes (somente owner/admin)."
    organizationInvitations(tenantId: ID!): [OrganizationInvitation!]!

    "Plano comercial atribuído à organização (somente leitura)."
    organizationPlanAssignment(tenantId: ID!): PlanAssignment

    "Estado agregado do onboarding: organização, plano, membros, convites e assinatura."
    organizationOnboarding(tenantId: ID!): OrganizationOnboarding!
  }
`

export const organizationsModule: GraphQLModule = {
  typeDefs: organizationsTypeDefs,
  // Mercurius' IResolvers é um mapa genérico; as resolvers usam tipos locais.
  resolvers: organizationResolvers as unknown as GraphQLModule['resolvers'],
}
