import { graphql } from 'react-relay'

/**
 * Bootstrap da sessão admin: usuário, termos e lista de organizações.
 *
 * Substitui as chamadas REST iniciais do dashboard admin.
 */
export const AdminBootstrapQuery = graphql`
  query AdminBootstrapQuery {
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
