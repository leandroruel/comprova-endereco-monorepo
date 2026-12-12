import { graphql } from 'react-relay'

/**
 * Listagem administrativa de todas as organizações com paginação.
 *
 * Substitui `GET /admin/organizations`.
 */
export const AdminOrganizationsQuery = graphql`
  query AdminOrganizationsQuery($filter: AdminOrganizationsFilter) {
    adminOrganizations(filter: $filter) {
      organizations {
        tenantId
        name
        legalName
        document
        type
        status
        onboardingStatus
        createdAt
        plan {
          id
          name
          slug
        }
        assignedPlan {
          id
          name
          slug
        }
        subscriptionStatus
        currentPeriodEnd
        usage {
          units
          eventCount
        }
      }
      total
      page
      pageSize
    }
  }
`
