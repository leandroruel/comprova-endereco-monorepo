export const validationsTypeDefs = `
  """
  Item de validação. Os campos de detalhe (policyVersion, signals, evidence*,
  fiscal*, progress...) são nulos na listagem e preenchidos em \`validation\`.
  """
  type Validation {
    id: ID!
    status: String!
    verdict: String
    score: Float
    confidence: Float
    policyVersion: String
    hasCustomerDocument: Boolean!
    documentProcessing: Boolean!
    holderExternalReference: String
    consentGranted: Boolean!
    holderRequestId: ID
    holderRequestState: String
    holderRequestCreatedAt: String
    holderRequestExpiresAt: String
    holderConsentAcceptedAt: String
    holderDocumentsReceived: Boolean!
    holderDocumentProcessingState: String
    holderDocumentIssuedAt: String
    holderDocumentReceivedAt: String
    holderDocumentVerifiedAt: String
    holderDocumentExpiresAt: String
    createdAt: String!
    expiresAt: String!
    address: ValidationAddress
    signals: [ValidationSignal!]!
    claim: ValidationClaim
    evidenceSummary: EvidenceSummary
    evidenceVerification: EvidenceVerification
    fiscalVerification: FiscalVerification
    fiscalReference: String
    fiscalReassessment: String
    progress: ValidationProgress
    explanation: String
    explanationDetail: ExplanationDetail
  }

  type ValidationAddress {
    buildingKey: String!
    country: String!
    uf: String
    geoPrecision: String!
  }

  type ValidationSignal {
    checker: String!
    checkerVersion: String!
    stance: String!
    strength: Float!
    confidence: Float!
    source: String!
    observedAt: String!
    ttlSeconds: Int!
  }

  type ClaimSubject {
    type: String!
    id: String!
  }

  type ClaimTarget {
    type: String!
    id: String
  }

  type ValidationClaim {
    id: ID!
    type: String!
    subject: ClaimSubject!
    target: ClaimTarget!
  }

  type EvidenceSummary {
    supporting: Int!
    contradicting: Int!
    unknown: Int!
  }

  type ExplanationDetail {
    code: String!
    message: String!
    supportingEvidence: [ID!]!
    contradictingEvidence: [ID!]!
  }

  type ValidationProgressStep {
    stage: String!
    status: String!
  }

  type ValidationProgress {
    status: String!
    steps: [ValidationProgressStep!]!
  }

  type VerificationSource {
    kind: String!
    id: String!
    authority: String
    environment: String!
  }

  type VerificationAnalyzer {
    id: String!
    version: String!
  }

  type EvidenceVerification {
    status: String!
    method: String!
    source: VerificationSource!
    document: String!
    address: String!
    holder: String!
    analyzer: VerificationAnalyzer!
    observedAt: String!
    limitations: [String!]!
    errorCodes: [String!]!
  }

  type FiscalVerification {
    status: String!
    method: String!
    source: VerificationSource!
    document: String!
    address: String!
    holder: String!
    observedAt: String!
    limitations: [String!]!
    errorCodes: [String!]!
  }

  type ValidationEdge {
    cursor: String!
    node: Validation!
  }

  type ValidationConnection {
    edges: [ValidationEdge!]!
    nodes: [Validation!]!
    pageInfo: PageInfo!
    totalCount: Int!
  }

  extend type Query {
    """
    Lista paginada de validações da organização (Relay connection).
    """
    validations(
      tenantId: ID!
      first: Int
      after: String
      last: Int
      before: String
    ): ValidationConnection!

    """
    Detalhe público de uma validação da organização.
    """
    validation(tenantId: ID!, validationId: ID!): Validation
  }
`
