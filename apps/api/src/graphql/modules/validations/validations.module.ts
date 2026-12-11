/**
 * Módulo GraphQL: Validations
 *
 * Expõe as leituras do dashboard de validações (listagem Relay + detalhe) com
 * os mesmos DTOs públicos do REST (`validations.dto.ts`). Escritas (criar,
 * contestar, emitir credencial, enviar evidência) permanecem no REST/M2M por
 * enquanto.
 */
import { GraphQLError } from 'graphql'
import type { GraphQLModule } from '../index.js'
import { assertOperationalAccess, resolveTenantId, type GraphQLContext } from '../../auth.js'
import { getValidationDetails, listValidations } from '../../../modules/validations/validations.service.js'
import {
  validationDtoFromDetail,
  validationListItemDtoFromItem,
} from '../../../modules/validations/validations.dto.js'

const DEFAULT_PAGE_SIZE = 20
const MAX_PAGE_SIZE = 100

const badInput = (message: string): GraphQLError =>
  new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } })

const encodeCursor = (offset: number): string => Buffer.from(`offset:${offset}`, 'utf8').toString('base64url')

const decodeCursor = (cursor: string): number => {
  let decoded: string
  try {
    decoded = Buffer.from(cursor, 'base64url').toString('utf8')
  } catch {
    throw badInput('cursor inválido')
  }
  const match = /^offset:(\d+)$/.exec(decoded)
  if (match === null) throw badInput('cursor inválido')
  return Number.parseInt(match[1] as string, 10)
}

const clampPageSize = (value: number | null | undefined): number => {
  if (value === null || value === undefined) return DEFAULT_PAGE_SIZE
  if (!Number.isInteger(value) || value < 0) throw badInput('first/last deve ser inteiro não negativo')
  return Math.min(value, MAX_PAGE_SIZE)
}

interface ConnectionArgs {
  readonly tenantId: string
  readonly first?: number | null
  readonly after?: string | null
  readonly last?: number | null
  readonly before?: string | null
}

const pageSizeOf = (args: ConnectionArgs): number => {
  if (args.first != null && args.last != null) {
    throw badInput('use first/after ou last/before, não ambos')
  }
  return clampPageSize(args.last != null ? args.last : args.first)
}

const offsetOf = (args: ConnectionArgs, limit: number): number => {
  if (args.before != null) {
    const beforeOffset = decodeCursor(args.before)
    return Math.max(0, beforeOffset - limit)
  }
  // O cursor aponta para a própria edge; `after` começa na posição seguinte.
  if (args.after != null) return decodeCursor(args.after) + 1
  return 0
}

const resolveConnection = async (context: GraphQLContext, args: ConnectionArgs) => {
  const tenantId = await resolveTenantId(context, args.tenantId)
  await assertOperationalAccess(context, tenantId)
  const limit = pageSizeOf(args)
  const offset = offsetOf(args, limit)

  const result = await listValidations(context.db, tenantId, { limit: limit + 1, offset })
  const hasExtra = result.items.length > limit
  const items = hasExtra ? result.items.slice(0, limit) : result.items

  const edges = items.map((item, index) => ({
    cursor: encodeCursor(offset + index),
    node: validationListItemDtoFromItem(item),
  }))

  return {
    edges,
    nodes: edges.map((edge) => edge.node),
    totalCount: result.total,
    pageInfo: {
      hasNextPage: hasExtra || offset + items.length < result.total,
      hasPreviousPage: offset > 0,
      startCursor: edges[0]?.cursor ?? null,
      endCursor: edges[edges.length - 1]?.cursor ?? null,
    },
  }
}

type ValidationNode = ReturnType<typeof validationListItemDtoFromItem> & {
  readonly policy_version?: string | null
  readonly address?: unknown
  readonly signals?: unknown
  readonly claim?: unknown
  readonly evidence_summary?: unknown
  readonly evidence_verification?: unknown
  readonly fiscal_verification?: unknown
  readonly fiscal_reference?: string | null
  readonly fiscal_reassessment?: string | null
  readonly progress?: unknown
  readonly explanation?: string | null
  readonly explanation_detail?: unknown
}

const verificationSource = (source: unknown) => {
  const value = source as Record<string, unknown> | null | undefined
  return value == null
    ? null
    : {
        kind: value.kind,
        id: value.id,
        authority: value.authority ?? null,
        environment: value.environment,
      }
}

const evidenceVerification = (value: unknown) => {
  if (value == null) return null
  const record = value as Record<string, unknown>
  return {
    status: record.status,
    method: record.method,
    source: verificationSource(record.source),
    document: record.document,
    address: record.address,
    holder: record.holder,
    analyzer: record.analyzer,
    observedAt: record.observed_at,
    limitations: record.limitations ?? [],
    errorCodes: record.error_codes ?? [],
  }
}

const fiscalVerification = (value: unknown) => {
  if (value == null) return null
  const record = value as Record<string, unknown>
  return {
    status: record.status,
    method: record.method,
    source: verificationSource(record.source),
    document: record.document,
    address: record.address,
    holder: record.holder,
    observedAt: record.observed_at,
    limitations: record.limitations ?? [],
    errorCodes: record.error_codes ?? [],
  }
}

const validationResolvers = {
  Query: {
    validations: async (_parent: unknown, args: ConnectionArgs, context: GraphQLContext) =>
      resolveConnection(context, args),

    validation: async (
      _parent: unknown,
      args: { readonly tenantId: string; readonly validationId: string },
      context: GraphQLContext,
    ) => {
      const tenantId = await resolveTenantId(context, args.tenantId)
      await assertOperationalAccess(context, tenantId)
      const result = await getValidationDetails(context.db, tenantId, args.validationId)
      return result === null ? null : validationDtoFromDetail(result)
    },
  },

  Validation: {
    id: (node: ValidationNode) => node.validation_id,
    status: (node: ValidationNode) => node.status,
    verdict: (node: ValidationNode) => node.verdict ?? null,
    score: (node: ValidationNode) => node.score ?? null,
    confidence: (node: ValidationNode) => node.confidence ?? null,
    policyVersion: (node: ValidationNode) => node.policy_version ?? null,
    hasCustomerDocument: (node: ValidationNode) => node.has_customer_document ?? false,
    documentProcessing: (node: ValidationNode) => node.document_processing ?? false,
    holderExternalReference: (node: ValidationNode) => node.holder_external_reference,
    consentGranted: (node: ValidationNode) => node.consent_granted,
    holderRequestId: (node: ValidationNode) => node.holder_request_id,
    holderRequestState: (node: ValidationNode) => node.holder_request_state,
    holderRequestCreatedAt: (node: ValidationNode) => node.holder_request_created_at,
    holderRequestExpiresAt: (node: ValidationNode) => node.holder_request_expires_at,
    holderConsentAcceptedAt: (node: ValidationNode) => node.holder_consent_accepted_at,
    holderDocumentsReceived: (node: ValidationNode) => node.holder_documents_received,
    holderDocumentProcessingState: (node: ValidationNode) => node.holder_document_processing_state,
    holderDocumentIssuedAt: (node: ValidationNode) => node.holder_document_issued_at,
    holderDocumentReceivedAt: (node: ValidationNode) => node.holder_document_received_at,
    holderDocumentVerifiedAt: (node: ValidationNode) => node.holder_document_verified_at,
    holderDocumentExpiresAt: (node: ValidationNode) => node.holder_document_expires_at,
    createdAt: (node: ValidationNode) => node.created_at,
    expiresAt: (node: ValidationNode) => node.expires_at,
    address: (node: ValidationNode) => node.address ?? null,
    signals: (node: ValidationNode) =>
      ((node.signals as readonly Record<string, unknown>[] | undefined) ?? []).map((signal) => ({
        checker: signal.checker,
        checkerVersion: signal.checker_version,
        stance: signal.stance,
        strength: signal.strength,
        confidence: signal.confidence,
        source: signal.source,
        observedAt: signal.observed_at,
        ttlSeconds: signal.ttl_seconds,
      })),
    claim: (node: ValidationNode) => node.claim ?? null,
    evidenceSummary: (node: ValidationNode) => node.evidence_summary ?? null,
    evidenceVerification: (node: ValidationNode) => evidenceVerification(node.evidence_verification),
    fiscalVerification: (node: ValidationNode) => fiscalVerification(node.fiscal_verification),
    fiscalReference: (node: ValidationNode) => node.fiscal_reference ?? null,
    fiscalReassessment: (node: ValidationNode) => node.fiscal_reassessment ?? null,
    progress: (node: ValidationNode) => node.progress ?? null,
    explanation: (node: ValidationNode) => node.explanation ?? null,
    explanationDetail: (node: ValidationNode) =>
      node.explanation_detail == null
        ? null
        : {
            code: (node.explanation_detail as Record<string, unknown>).code,
            message: (node.explanation_detail as Record<string, unknown>).message,
            supportingEvidence: (node.explanation_detail as Record<string, unknown>).supporting_evidence,
            contradictingEvidence: (node.explanation_detail as Record<string, unknown>)
              .contradicting_evidence,
          },
  },

  ValidationAddress: {
    buildingKey: (address: Record<string, unknown>) => address.building_key,
    country: (address: Record<string, unknown>) => address.country,
    uf: (address: Record<string, unknown>) => address.uf,
    geoPrecision: (address: Record<string, unknown>) => address.geo_precision,
  },

  ValidationClaim: {
    id: (claim: Record<string, unknown>) => claim.id,
    type: (claim: Record<string, unknown>) => claim.type,
    subject: (claim: Record<string, unknown>) => claim.subject,
    target: (claim: Record<string, unknown>) => claim.target,
  },

  ValidationProgress: {
    status: (progress: Record<string, unknown>) => progress.status,
    steps: (progress: Record<string, unknown>) => progress.steps,
  },
}

const validationsTypeDefs = `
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

export const validationsModule: GraphQLModule = {
  typeDefs: validationsTypeDefs,
  // Mercurius' IResolvers é um mapa genérico; as resolvers usam tipos locais.
  resolvers: validationResolvers as unknown as GraphQLModule['resolvers'],
}
