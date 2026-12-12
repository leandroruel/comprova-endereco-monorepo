export const adminOrgsTypeDefs = `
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
