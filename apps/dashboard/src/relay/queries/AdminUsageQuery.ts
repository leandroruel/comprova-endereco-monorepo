import { graphql } from 'react-relay'

/**
 * Uso administrativo por organização.
 *
 * Substitui `GET /admin/organizations/:tenantId/usage`.
 */
export const AdminUsageQuery = graphql`
  query AdminUsageQuery($tenantId: ID!, $period: AdminUsagePeriodInput) {
    adminUsage(tenantId: $tenantId, period: $period) {
      periodStart
      periodEnd
      totalEvents
      billableUnits
      hasUsageData
      monthlyQuota
      softThresholdPercent
      isSoftLimitReached
      isHardLimitReached
      remainingUnits
      utilizationPercent
      bySource {
        source
        units
        eventCount
      }
      history {
        periodStart
        units
        eventCount
      }
      events {
        eventId
        occurredAt
        eventType
        kind
        units
        billable
        source
      }
    }
  }
`
