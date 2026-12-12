import {
  EvidenceVerificationDtoSchema,
  FiscalReassessmentStateSchema,
  FiscalReferenceStatusSchema,
  FiscalVerificationDtoSchema,
  type HolderInformationRequestState,
  type HolderSubmissionProcessingState,
  type ValidationDto,
  type ValidationListItemDto,
} from '@comprova/contracts'
import type { ValidationDetailResult, ValidationListItem } from './validations.service.js'

/**
 * Construção dos DTOs públicos de leitura de validação.
 *
 * Centralizado aqui para que `GET /v1/validations*` e o módulo GraphQL
 * devolvam exatamente o mesmo estado persistido (mesma whitelist de campos e
 * mesmos parsers que removem detalhes internos de auditoria).
 */

const summaryOf = (explanation: { summary?: string } | null): string | null => {
  const summary = explanation?.summary
  return typeof summary === 'string' ? summary : null
}

const explanationDetailFromStored = (
  explanation: {
    summary?: string
    code?: string
    supporting_evidence?: string[]
    contradicting_evidence?: string[]
  } | null,
): ValidationDto['explanation_detail'] => {
  if (explanation === null || typeof explanation.code !== 'string') return null
  return {
    code: explanation.code,
    message: explanation.summary ?? '',
    supporting_evidence: explanation.supporting_evidence ?? [],
    contradicting_evidence: explanation.contradicting_evidence ?? [],
  }
}

/** Item deliberadamente enxuto da listagem (sem endereço, signals ou ids internos). */
export const validationListItemDtoFromItem = (item: ValidationListItem): ValidationListItemDto => ({
  validation_id: item.validationId,
  status: item.status,
  verdict: item.verdict,
  score: item.score,
  confidence: item.confidence,
  has_customer_document: item.hasCustomerDocument,
  document_processing: item.documentProcessing,
  holder_external_reference: item.holderExternalReference,
  consent_granted: item.consentGranted,
  holder_request_id: item.holderRequestId,
  holder_request_state: item.holderRequestState as HolderInformationRequestState | null,
  holder_request_created_at: item.holderRequestCreatedAt,
  holder_request_expires_at: item.holderRequestExpiresAt,
  holder_consent_accepted_at: item.holderConsentAcceptedAt,
  holder_documents_received: item.holderDocumentsReceived,
  holder_document_processing_state:
    item.holderDocumentProcessingState as HolderSubmissionProcessingState | null,
  holder_document_issued_at: item.holderDocumentIssuedAt,
  holder_document_received_at: item.holderDocumentReceivedAt,
  holder_document_verified_at: item.holderDocumentVerifiedAt,
  holder_document_expires_at: item.holderDocumentExpiresAt,
  created_at: item.createdAt.toISOString(),
  expires_at: item.expiresAt.toISOString(),
})

/**
 * Detalhe público da validação. Os `detail` fiscais persistem campos de
 * auditoria (hash da referência, IP resolvido, digest da resposta) que não
 * podem vazar para o cliente: o Zod strips unknown keys, expondo apenas o
 * subconjunto do contrato.
 */
export const validationDtoFromDetail = (result: ValidationDetailResult): ValidationDto => {
  const {
    validation,
    signals,
    claim,
    evidenceSummary,
    hasCustomerDocument,
    evidenceVerification,
    fiscalVerification,
    fiscalReferenceStatus,
    progress,
    address,
  } = result

  const parsedVerification =
    evidenceVerification === null ? null : EvidenceVerificationDtoSchema.safeParse(evidenceVerification)
  const parsedFiscal =
    fiscalVerification === null ? null : FiscalVerificationDtoSchema.safeParse(fiscalVerification)
  const parsedReference = FiscalReferenceStatusSchema.safeParse(fiscalReferenceStatus)
  const parsedReassessment = FiscalReassessmentStateSchema.safeParse(validation.fiscalReassessment)

  return {
    validation_id: validation.validationId,
    status: validation.status,
    verdict: validation.verdict,
    confidence: validation.confidence,
    score: validation.score,
    policy_version: validation.policyVersion,
    // BAIXO-7: GET devolve o MESMO endereço do POST (estado persistido).
    address:
      address === null
        ? null
        : {
            building_key: address.buildingKey,
            country: address.country,
            uf: address.uf,
            geo_precision: address.geoPrecision,
          },
    signals: signals.map((signal): ValidationDto['signals'][number] => ({
      checker: signal.checkerId,
      checker_version: signal.checkerVersion,
      stance: signal.stance,
      strength: signal.strength,
      confidence: signal.confidence,
      source: signal.source,
      observed_at: signal.observedAt.toISOString(),
      ttl_seconds: signal.ttlSeconds,
      detail: signal.detail,
      evidence_id: signal.evidenceId,
    })),
    claim:
      claim === null
        ? null
        : {
            id: claim.claimId,
            type: claim.type,
            subject: { type: claim.subjectType, id: claim.subjectId },
            target: { type: 'address', id: claim.addressId },
          },
    evidence_summary: evidenceSummary,
    has_customer_document: hasCustomerDocument,
    evidence_verification: parsedVerification?.success === true ? parsedVerification.data : null,
    fiscal_verification: parsedFiscal?.success === true ? parsedFiscal.data : null,
    fiscal_reference: parsedReference?.success === true ? parsedReference.data : null,
    fiscal_reassessment: parsedReassessment?.success === true ? parsedReassessment.data : null,
    progress,
    explanation: summaryOf(validation.explanation),
    explanation_detail: explanationDetailFromStored(validation.explanation),
    created_at: validation.createdAt.toISOString(),
    expires_at: validation.expiresAt.toISOString(),
  }
}
