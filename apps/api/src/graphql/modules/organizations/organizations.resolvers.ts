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

export const organizationResolvers = {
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
