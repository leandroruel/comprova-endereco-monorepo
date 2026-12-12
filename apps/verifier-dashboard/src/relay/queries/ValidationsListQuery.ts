import { graphql } from 'react-relay'

/**
 * Listagem paginada de validações da organização (Relay Connection).
 *
 * O `tenantId` é passado como contexto de consulta. A autorização é feita
 * pela sessão validada no backend (membership), nunca pelo browser.
 *
 * A paginação usa cursores opacos (`first`/`after`). O componente controla
 * a navegação convertendo `offset` do estado do pai em cursor.
 */
export const ValidationsListQuery = graphql`
  query ValidationsListQuery($tenantId: ID!, $first: Int!, $after: String) {
    validations(tenantId: $tenantId, first: $first, after: $after) {
      totalCount
      pageInfo {
        hasNextPage
        hasPreviousPage
        startCursor
        endCursor
      }
      edges {
        cursor
        node {
          id
          status
          verdict
          score
          confidence
          hasCustomerDocument
          documentProcessing
          holderExternalReference
          consentGranted
          holderRequestId
          holderRequestState
          holderRequestCreatedAt
          holderRequestExpiresAt
          holderConsentAcceptedAt
          holderDocumentsReceived
          holderDocumentProcessingState
          holderDocumentIssuedAt
          holderDocumentReceivedAt
          holderDocumentVerifiedAt
          holderDocumentExpiresAt
          createdAt
          expiresAt
        }
      }
    }
  }
`
