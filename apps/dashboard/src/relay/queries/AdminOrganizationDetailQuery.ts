import { graphql } from 'react-relay'

/**
 * Detalhe completo de uma organização (admin).
 *
 * Substitui `GET /admin/organizations/:tenantId`.
 */
export const AdminOrganizationDetailQuery = graphql`
  query AdminOrganizationDetailQuery($tenantId: ID!) {
    adminOrganization(tenantId: $tenantId) {
      tenantId
      name
      legalName
      document
      type
      status
      onboardingStatus
      websiteUrl
      onboardingStep
      onboardingUpdatedAt
      termsAcceptedAt
      termsAcceptedBy
      termsVersion
      termsDocumentHash
      dataRegion
      rateLimitRps
      burst
      monthlyQuota
      createdAt
      members {
        organizationMemberId
        userId
        userName
        userEmail
        role
        joinedAt
        invitedBy
      }
      invitations {
        organizationInvitationId
        email
        role
        expiresAt
        createdAt
      }
      planAssignment {
        assignmentId
        planId
        name
        slug
        description
        agreedPriceMicros
        currency
        interval
        intervalCount
        trialPeriodDays
        includedValidations
        includedCredentials
        services {
          serviceId
          name
          slug
          enabled
          includedQuantity
          maxUsage
        }
        startedAt
      }
      subscription {
        status
      }
      wallet {
        currency
        balanceMicros
        pendingMicros
        financialAmbiguous
      }
      usage {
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
  }
`
