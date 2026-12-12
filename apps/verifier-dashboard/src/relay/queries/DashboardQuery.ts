import { graphql } from 'react-relay'

/**
 * Visão geral da organização ativa: dados cadastrais, membros e credenciais.
 *
 * Substitui as chamadas REST `GET /organizations/:tenantId`,
 * `GET /organizations/:tenantId/members` e `GET /m2m/api-keys`.
 */
export const DashboardQuery = graphql`
  query DashboardQuery($tenantId: ID!) {
    organization(tenantId: $tenantId) {
      id
      name
      onboardingStatus
      termsVersion
      termsAcceptedAt
    }
    organizationMembers(tenantId: $tenantId) {
      id
      organizationMemberId
      userId
      userName
      userEmail
      role
      joinedAt
    }
    apiKeys(tenantId: $tenantId) {
      id
      apiKeyId
      keyPrefix
      keyType
      scopes
      lastUsedAt
      createdAt
    }
  }
`
