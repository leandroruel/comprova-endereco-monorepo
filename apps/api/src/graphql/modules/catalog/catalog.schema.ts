export const catalogTypeDefs = `
  type CatalogService {
    id: ID!
    name: String!
    slug: String!
    description: String
    status: String!
    metadata: String
    createdAt: String!
    updatedAt: String!
  }

  type PlanServiceLink {
    service: CatalogService!
    enabled: Boolean!
    includedQuantity: Int
    maxUsage: Int
    config: String
    createdAt: String!
    updatedAt: String!
  }

  type BillingPlan {
    id: ID!
    name: String!
    slug: String!
    description: String
    billingModel: String!
    currency: String!
    monthlyPriceMicros: Int!
    includedValidations: Int!
    includedCredentials: Int!
    pricePerValidationMicros: Int!
    pricePerCredentialMicros: Int!
    maxValidationsPerMonth: Int
    maxCredentialsPerMonth: Int
    maxApiKeys: Int
    maxWebhooks: Int
    overageAllowed: Boolean!
    maxOverageUnits: Int
    features: String
    status: String!
    metadata: String
    providerName: String!
    providerProductId: String
    providerPriceId: String
    interval: String!
    intervalCount: Int!
    trialPeriodDays: Int
    isActive: Boolean!
    createdByAdminId: String
    createdAt: String!
    updatedAt: String!
  }

  type PlanDetail {
    plan: BillingPlan!
    services: [PlanServiceLink!]!
    servicesVersion: String!
  }

  input CatalogServicesFilter {
    status: String
    search: String
  }

  input PlanServiceAssociationInput {
    serviceId: ID!
    enabled: Boolean
    includedQuantity: Int
    maxUsage: Int
    config: String
  }

  input PlanFeaturesInput {
    validationsIncluded: Int!
    overagePriceMicros: Int!
    debitMode: String!
    currency: String!
    trialDays: Int
    features: [String!]!
    overageAllowed: Boolean!
    maxOverageUnits: Int
  }

  input CreatePlanInput {
    name: String!
    description: String
    providerName: String
    monthlyPriceMicros: Int!
    interval: String
    intervalCount: Int
    features: PlanFeaturesInput!
    services: [PlanServiceAssociationInput!]
    idempotencyKey: String
  }

  input UpdatePlanInput {
    name: String
    description: String
    monthlyPriceMicros: Int
    interval: String
    intervalCount: Int
    features: PlanFeaturesInput
    isActive: Boolean
    services: [PlanServiceAssociationInput!]
    expectedServicesVersion: String
    idempotencyKey: String
  }

  input CreateCatalogServiceInput {
    name: String!
    slug: String
    description: String
    metadata: String
  }

  input UpdateCatalogServiceInput {
    name: String
    slug: String
    description: String
    metadata: String
  }

  input UpdatePlanServiceInput {
    enabled: Boolean
    includedQuantity: Int
    maxUsage: Int
    config: String
  }

  extend type Query {
    "Lista serviços do catálogo (somente admin)."
    catalogServices(filter: CatalogServicesFilter): [CatalogService!]!

    "Detalhe de um serviço do catálogo (somente admin)."
    catalogService(serviceId: ID!): CatalogService

    "Serviços ativos disponíveis para associação a planos (somente admin)."
    availablePlanServices: [CatalogService!]!

    "Lista todos os planos de billing (somente admin)."
    plans: [BillingPlan!]!

    "Detalhe de um plano com serviços associados (somente admin)."
    plan(planId: ID!): PlanDetail

    "Serviços associados a um plano (somente admin)."
    planServices(planId: ID!): [PlanServiceLink!]!
  }

  extend type Mutation {
    "Cria plano de billing (somente admin)."
    createPlan(input: CreatePlanInput!): BillingPlan!

    "Atualiza plano de billing (somente admin)."
    updatePlan(planId: ID!, input: UpdatePlanInput!): BillingPlan!

    "Arquiva plano de billing (somente admin)."
    archivePlan(planId: ID!): Boolean!

    "Reativa plano arquivado (somente admin)."
    reactivatePlan(planId: ID!): BillingPlan!

    "Cria serviço no catálogo (somente admin)."
    createCatalogService(input: CreateCatalogServiceInput!): CatalogService!

    "Atualiza serviço do catálogo (somente admin)."
    updateCatalogService(serviceId: ID!, input: UpdateCatalogServiceInput!): CatalogService!

    "Arquiva serviço do catálogo (somente admin)."
    archiveCatalogService(serviceId: ID!): CatalogService!

    "Reativa serviço do catálogo arquivado (somente admin)."
    reactivateCatalogService(serviceId: ID!): CatalogService!

    "Substitui o conjunto de serviços do plano (somente admin)."
    replacePlanServices(planId: ID!, services: [PlanServiceAssociationInput!]!, expectedServicesVersion: String): [PlanServiceLink!]!

    "Associa um serviço ao plano (somente admin)."
    addPlanService(planId: ID!, service: PlanServiceAssociationInput!): PlanServiceLink!

    "Atualiza a associação plano ↔ serviço (somente admin)."
    updatePlanService(planId: ID!, serviceId: ID!, input: UpdatePlanServiceInput!): PlanServiceLink!

    "Remove a associação plano ↔ serviço (somente admin)."
    removePlanService(planId: ID!, serviceId: ID!): Boolean!
  }
`
