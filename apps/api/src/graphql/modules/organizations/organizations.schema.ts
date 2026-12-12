export const organizationsTypeDefs = `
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
