export const adminUsageTypeDefs = `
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
