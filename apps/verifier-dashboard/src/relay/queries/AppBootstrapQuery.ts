import { graphql } from 'react-relay'

/**
 * Dados de bootstrap da sessão: usuário, versão dos termos e organizações.
 *
 * Substitui as chamadas REST `/api/me`, `/v1/organizations/terms-version` e
 * `/v1/organizations` no roteamento inicial do dashboard.
 */
export const AppBootstrapQuery = graphql`
  query AppBootstrapQuery {
    me {
      id
      email
      name
      role
    }
    termsVersion {
      version
      approved
      documentHash
    }
    organizations {
      id
      name
      type
      status
      onboardingStatus
      websiteUrl
      onboardingStep
      onboardingUpdatedAt
      termsAcceptedAt
      termsAcceptedBy
      termsVersion
      dataRegion
      rateLimitRps
      burst
      monthlyQuota
      createdAt
      role
    }
  }
`
