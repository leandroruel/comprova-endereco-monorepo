import { createHash } from 'node:crypto'
import {
  PROBLEM_CONTENT_TYPE,
  problem,
  problems,
  type CreateValidationRequest,
  type ValidationsListDto,
  type ValidationDto,
} from '@comprova/contracts'
import { isValidDocument, type AddressComponents } from '@comprova/core'
import type { Db } from '@comprova/db'
import type { FastifyReply } from 'fastify'
import {
  runFastPath,
  type FastPathDeps,
  type FastPathRequest,
  type FastPathResult,
} from '../../services/fastpath.js'
import {
  CredentialIssuanceError,
  issueCredential,
  type CredentialIssuerDeps,
} from '../../services/credential-issuer.js'
import { validationDtoFromDetail, validationListItemDtoFromItem } from './validations.dto.js'
import {
  contestValidation,
  getValidationDetails,
  listValidations,
  type ListValidationsQuery,
} from './validations.service.js'

export interface ValidationControllerDeps {
  readonly db: Db
  readonly fastPath: FastPathDeps
  /** Assinatura/identidade do issuer resolvidas no boot (`app.ts`). */
  readonly credentialIssuer: CredentialIssuerDeps
}

const dtoFromResult = (result: FastPathResult): ValidationDto => ({
  validation_id: result.validationId,
  status: result.status,
  verdict: result.verdict,
  confidence: result.confidence,
  score: result.score,
  policy_version: result.policyVersion,
  address:
    result.address === null
      ? null
      : {
          building_key: result.address.buildingKey,
          country: result.address.country,
          uf: result.address.uf,
          geo_precision: 'NONE',
        },
  signals: result.signals.map((signal) => ({
    checker: signal.checkerId,
    checker_version: signal.checkerVersion,
    stance: signal.stance,
    strength: signal.strength,
    confidence: signal.confidence,
    source: signal.source,
    observed_at: signal.observedAt,
    ttl_seconds: signal.ttlSeconds,
    detail: signal.detail,
    evidence_id: signal.evidenceId ?? null,
  })),
  claim: result.claim
    ? {
        id: result.claim.id,
        type: result.claim.type as 'business_registered_address' | 'address_exists',
        subject: {
          type: result.claim.subject.type as 'organization' | 'person',
          id: result.claim.subject.refId,
        },
        target: {
          type: 'address' as const,
          id: result.claim.target.refId,
        },
      }
    : null,
  evidence_summary: result.evidenceSummary ?? null,
  explanation: result.explanation,
  explanation_detail: result.explanationDetail
    ? {
        code: result.explanationDetail.code,
        message: result.explanationDetail.message,
        supporting_evidence: [...result.explanationDetail.supportingEvidenceIds],
        contradicting_evidence: [...result.explanationDetail.contradictingEvidenceIds],
      }
    : null,
  created_at: result.createdAt.toISOString(),
  expires_at: result.expiresAt.toISOString(),
})

const addressComponentsFromDto = (dto: {
  readonly tipo_logradouro?: string
  readonly logradouro: string
  readonly numero?: string
  readonly complemento?: string
  readonly bairro?: string
  readonly cep?: string
  readonly uf?: string
  readonly municipio?: string
  readonly municipio_ibge?: number
  readonly country_code: string
}): AddressComponents => ({
  tipoLogradouro: dto.tipo_logradouro,
  logradouro: dto.logradouro,
  numero: dto.numero,
  complemento: dto.complemento,
  bairro: dto.bairro,
  cep: dto.cep,
  uf: dto.uf,
  municipio: dto.municipio,
  municipioIbge: dto.municipio_ibge,
  countryCode: dto.country_code,
})

export const makeValidationController = (deps: ValidationControllerDeps) => ({
  list: async (
    tenantId: string | undefined,
    query: ListValidationsQuery,
    reply: FastifyReply,
  ): Promise<ValidationsListDto | FastifyReply> => {
    if (tenantId === undefined) throw new Error('tenant context missing')
    const result = await listValidations(deps.db, tenantId, query)
    // Item deliberadamente enxuto (ValidationListItemDtoSchema): sem endereço,
    // signals, detail de evidências, hashes ou ids internos.
    const body: ValidationsListDto = {
      validations: result.items.map(validationListItemDtoFromItem),
      total: result.total,
      limit: query.limit,
      offset: query.offset,
    }
    return reply.send(body)
  },

  get: async (
    tenantId: string | undefined,
    validationId: string,
    ifNoneMatch: string | undefined,
    reply: FastifyReply,
  ) => {
    if (tenantId === undefined) throw new Error('tenant context missing')
    const result = await getValidationDetails(deps.db, tenantId, validationId)
    if (result === null) {
      return reply.code(404).type(PROBLEM_CONTENT_TYPE).send(problems.notFound('validation'))
    }
    const body = validationDtoFromDetail(result)

    const etag = `W/"${createHash('sha256').update(JSON.stringify(body)).digest('base64url').slice(0, 27)}"`
    reply.header('etag', etag)
    if (ifNoneMatch === etag) {
      reply.code(304)
      return reply.send(null)
    }
    return reply.send(body)
  },

  create: async (
    tenant:
      | {
          readonly tenantId: string
          readonly apiKeyId: string | null
          readonly scopes: readonly string[]
          readonly userId?: string | null
        }
      | undefined,
    userId: string | null | undefined,
    idempotencyKey: string | undefined,
    body: CreateValidationRequest,
    reply: FastifyReply,
  ) => {
    if (tenant === undefined) throw new Error('tenant context missing')
    if (!isValidDocument(body.document.type, body.document.value)) {
      return reply.code(422).type(PROBLEM_CONTENT_TYPE).send(problems.invalidDocument())
    }
    if (body.document.type === 'CPF' && body.address === null && body.consent_ref === null) {
      return reply.code(422).type(PROBLEM_CONTENT_TYPE).send(problems.addressRequiredForCpf())
    }

    const fastRequest: FastPathRequest = {
      documentType: body.document.type,
      documentValue: body.document.value,
      addressInput:
        body.document.type === 'CPF' && body.address !== null ? addressComponentsFromDto(body.address) : null,
      legalBasis: body.legal_basis,
      idempotencyKey: idempotencyKey ?? null,
      consentRef: body.consent_ref,
      userId: userId ?? null,
    }
    const result = await runFastPath(
      deps.fastPath,
      { tenantId: tenant.tenantId, apiKeyId: tenant.apiKeyId, issuerScopes: tenant.scopes, userId },
      fastRequest,
    )
    if (result.requestMismatch === true) {
      return reply
        .code(422)
        .type(PROBLEM_CONTENT_TYPE)
        .send(problem(422, 'IDEMPOTENCY_MISMATCH', 'Idempotency key used with different request body'))
    }

    reply.header('Location', `/v1/validations/${result.validationId}`)
    return reply.send(dtoFromResult(result))
  },

  contest: async (
    tenant: { readonly tenantId: string; readonly apiKeyId: string | null } | undefined,
    userId: string | null | undefined,
    validationId: string,
    reason: string,
    encryptionKey: string,
    reply: FastifyReply,
  ) => {
    if (tenant === undefined) throw new Error('tenant context missing')
    const contested = await contestValidation(
      deps.db,
      tenant.tenantId,
      tenant.apiKeyId,
      userId,
      validationId,
      reason,
      encryptionKey,
    )
    if (!contested) {
      return reply.code(404).type(PROBLEM_CONTENT_TYPE).send(problems.notFound('validation'))
    }
    return reply.send({ contested: true, validation_id: validationId })
  },

  /**
   * Emite a credencial verificável da validation. Toda a regra de negócio
   * (elegibilidade, bindings, subject, evidence set, assinatura) continua em
   * `issueCredential`/`@comprova/credential`: aqui só se escopa pelo tenant e se
   * traduz a falha de emissão no `problem+json` estável da API.
   */
  credential: async (
    tenant: { readonly tenantId: string } | undefined,
    validationId: string,
    reply: FastifyReply,
  ) => {
    if (tenant === undefined) throw new Error('tenant context missing')
    try {
      const credential = await issueCredential(deps.db, tenant.tenantId, validationId, deps.credentialIssuer)
      return reply.send(credential)
    } catch (error) {
      if (!(error instanceof CredentialIssuanceError)) throw error
      const problem =
        error.failure === 'VALIDATION_NOT_FOUND'
          ? problems.notFound('validation')
          : problems.credentialNotIssuable(error.failure)
      return reply.code(problem.status).type(PROBLEM_CONTENT_TYPE).send(problem)
    }
  },
})
