import {
  and,
  eq,
  sql,
  auditLog,
  canonicalAddress,
  claim,
  claimEvidence,
  outbox,
  signal,
  subject,
  tenantConsumptionReservation,
  validation,
  validationBillingKey,
  validationIdempotency,
  withTenant,
  type Db,
} from '@comprova/db'
import { makeUsageService } from '../modules/usage/usage.service.js'
import { ConsumptionServiceError, makeConsumptionService } from '@comprova/billing-core'
import type { Logger, Metrics } from '@comprova/observability'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import {
  addressKeys,
  canonicalizeAddress,
  digitsOnly,
  isValidDocument,
  isValidClaimCombination,
  buildAssessmentExplanation,
  evaluateClaim,
  SCORER_VERSION,
  evidenceSetHashOfObservations,
  type AssessmentExplanation,
  type Claim,
  type ClaimType,
  type Evidence,
  type SubjectType,
  type AddressComponents,
  type CepReader,
  type CanonicalAddressRef,
  type CheckContext,
  type Checker,
  type Clock,
  type EstabelecimentoRecord,
  type Policy,
  type RegistryReader,
  type Signal,
  type Verdict,
  hasExternalUnavailability,
} from '@comprova/core'

export interface FastPathTenantContext {
  readonly tenantId: string
  readonly apiKeyId: string | null
  readonly issuerScopes?: readonly string[] | null
  readonly userId?: string | null
}

export interface FastPathRequest {
  readonly documentType: 'CPF' | 'CNPJ'
  readonly documentValue: string
  readonly addressInput: AddressComponents | null
  readonly legalBasis: string
  readonly idempotencyKey: string | null
  readonly consentRef?: string | null
  readonly userId?: string | null
}

export const requestHashOf = (req: FastPathRequest): string =>
  createHash('sha256')
    .update(
      JSON.stringify({
        t: req.documentType,
        d: req.documentValue,
        a: req.addressInput,
        l: req.legalBasis,
      }),
    )
    .digest('hex')

export interface FastPathDeps {
  readonly db: Db
  readonly registry: RegistryReader
  readonly checkers: readonly Checker[]
  readonly policy: Policy
  readonly policyHash: string
  readonly clock: Clock
  readonly docHmacKey: string
  readonly cep?: CepReader
  readonly logger?: Logger
  readonly metrics?: Pick<Metrics, 'consumptionFinancialOperations'>
}

export interface FastPathResult {
  readonly validationId: string
  readonly subjectId: string
  readonly addressId: string | null
  readonly status: 'completed' | 'partial' | 'queued'
  readonly verdict: Verdict
  readonly confidence: number
  readonly score: number
  readonly explanation: string
  readonly signals: readonly Signal[]
  readonly address: {
    readonly buildingKey: string
    readonly country: string
    readonly uf: string | null
    readonly municipioIbge: number | null
  } | null
  readonly policyVersion: string
  readonly createdAt: Date
  readonly expiresAt: Date
  readonly idempotentReplay: boolean
  readonly requestMismatch?: boolean
  readonly claim?: {
    readonly id: string
    readonly type: string
    readonly subject: { readonly type: string; readonly refId: string }
    readonly target: { readonly type: string; readonly refId: string | null }
  }
  readonly evidenceSummary?: {
    readonly supporting: number
    readonly contradicting: number
    readonly unknown: number
  }
  readonly explanationDetail?: AssessmentExplanation
}

const hmacDoc = (key: string, docType: string, digits: string): Buffer =>
  createHmac('sha256', key).update(`${docType}:${digits}`).digest()

export const docHmacKeyFromPepper = (pepper: string): string =>
  createHash('sha256').update(`doc-hmac:${pepper}`).digest('hex')

const splitCnpj = (
  digits: string,
): { readonly basico: string; readonly ordem: string; readonly dv: string } => ({
  basico: digits.slice(0, 8),
  ordem: digits.slice(8, 12),
  dv: digits.slice(12, 14),
})

export const deepContextOf = (
  registryRecord: EstabelecimentoRecord | undefined,
  docDigitsValid: boolean,
): Record<string, unknown> | null =>
  registryRecord === undefined
    ? null
    : {
        docDigitsValid,
        record: {
          ...registryRecord,
          buildingKey:
            registryRecord.buildingKey === null
              ? null
              : Buffer.from(registryRecord.buildingKey).toString('hex'),
          unitKey:
            registryRecord.unitKey === null ? null : Buffer.from(registryRecord.unitKey).toString('hex'),
        },
      }

const statusFor = (): 'completed' => {
  return 'completed'
}

const explanationDetailFromStored = (
  explanation: {
    summary?: string
    code?: string
    supporting_evidence?: string[]
    contradicting_evidence?: string[]
  } | null,
): AssessmentExplanation | undefined => {
  if (explanation === null || typeof explanation.code !== 'string') return undefined
  return {
    code: explanation.code,
    message: explanation.summary ?? '',
    supportingEvidenceIds: explanation.supporting_evidence ?? [],
    contradictingEvidenceIds: explanation.contradicting_evidence ?? [],
  }
}

const enrichWithCep = async (
  deps: FastPathDeps,
  input: AddressComponents | null,
): Promise<AddressComponents | null> => {
  if (input === null || deps.cep === undefined) return input
  if (input.municipioIbge !== undefined && input.municipioIbge !== null) return input
  const cep = (input.cep ?? '').replace(/\D+/g, '')
  if (cep.length !== 8) return input
  const cepRecord = await deps.cep.get(cep)
  if (cepRecord === null || cepRecord.municipioIbge === null) return input
  return { ...input, municipioIbge: cepRecord.municipioIbge }
}

const addressFromRegistry = (record: EstabelecimentoRecord): AddressComponents => ({
  tipoLogradouro: record.tipoLogradouro,
  logradouro: record.logradouro,
  numero: record.numero,
  complemento: record.complemento,
  bairro: record.bairro,
  cep: record.cep,
  uf: record.uf,
  countryCode: 'BR',
})

const runCheckers = async (
  deps: FastPathDeps,
  documentType: 'CPF' | 'CNPJ',
  docDigitsValid: boolean,
  registryRecord: EstabelecimentoRecord | undefined,
  address: CanonicalAddressRef | null,
): Promise<readonly Signal[]> => {
  return deps.checkers.reduce<Promise<readonly Signal[]>>(async (acc, checker) => {
    const priorSignals = await acc
    if (!checker.appliesTo.includes(documentType)) return priorSignals
    const ctx: CheckContext = {
      subject: { docType: documentType, docDigitsValid, pseudonymized: true },
      ...(registryRecord !== undefined ? { registryRecord } : {}),
      address,
      clock: deps.clock,
      metrics: {
        increment: () => undefined,
        observe: () => undefined,
      },
      priorSignals,
    }
    const produced = await Promise.race([
      checker.run(ctx),
      new Promise<readonly Signal[]>((_, reject) =>
        setTimeout(() => reject(new Error(`checker ${checker.id} timeout`)), checker.timeoutMs),
      ),
    ]).catch((err: unknown) => {
      if (err instanceof Error && err.message.includes('timeout')) {
        return [
          {
            checkerId: checker.id,
            checkerVersion: checker.version,
            stance: 'unknown' as const,
            strength: 0,
            confidence: 0,
            source: `${checker.id}:timeout`,
            observedAt: deps.clock.now().toISOString(),
            ttlSeconds: 300,
            detail: { reason: 'checker_timeout', timeout_ms: checker.timeoutMs },
          },
        ]
      }
      throw err
    })
    return [...priorSignals, ...produced]
  }, Promise.resolve([]))
}

const loadClaimSummary = async (
  db: Db,
  tenantId: string,
  validationId: string,
): Promise<{
  readonly claim: FastPathResult['claim']
  readonly evidenceSummary: FastPathResult['evidenceSummary']
}> =>
  withTenant(db, tenantId, async (tx) => {
    const claimRows = await tx
      .select({
        claimId: claim.claimId,
        type: claim.type,
        subjectType: claim.subjectType,
        subjectId: claim.subjectId,
        addressId: claim.addressId,
      })
      .from(claim)
      .where(eq(claim.validationId, validationId))
      .limit(1)
    const claimRow = claimRows[0]
    if (claimRow === undefined) return { claim: undefined, evidenceSummary: undefined }
    const countRows = await tx
      .select({ stance: claimEvidence.stance, count: sql<number>`count(*)::int` })
      .from(claimEvidence)
      .where(eq(claimEvidence.claimId, claimRow.claimId))
      .groupBy(claimEvidence.stance)
    const byStance = new Map(countRows.map((row) => [row.stance, row.count]))
    return {
      claim: {
        id: claimRow.claimId,
        type: claimRow.type,
        subject: { type: claimRow.subjectType, refId: claimRow.subjectId },
        target: { type: 'address', refId: claimRow.addressId },
      },
      evidenceSummary: {
        supporting: byStance.get('supports') ?? 0,
        contradicting: byStance.get('contradicts') ?? 0,
        unknown: byStance.get('unknown') ?? 0,
      },
    }
  })

/**
 * Carrega uma validation já persistida para replay de idempotência.
 *
 * Retorna o `FastPathResult` reconstruído a partir dos dados armazenados
 * (validation, sinais associados, endereço de resposta em cache pela chave de
 * idempotência e resumo do claim/evidências), com `idempotentReplay: true`.
 * Lança `Error` quando a validation apontada pela chave não existe.
 *
 * @param db instância do banco
 * @param tenantId tenant proprietário
 * @param validationId id da validation a reproduzir
 * @param policyVersion versão da policy a reportar no resultado
 * @param idempotencyKey chave usada para recuperar o endereço em cache
 * @returns resultado da validation previamente persistida
 */
const loadValidationForReplay = async (
  db: Db,
  tenantId: string,
  validationId: string,
  policyVersion: string,
  idempotencyKey?: string,
): Promise<FastPathResult> => {
  const rows = await withTenant(db, tenantId, (tx) =>
    tx.select().from(validation).where(eq(validation.validationId, validationId)).limit(1),
  )
  const row = rows[0]
  if (row === undefined) {
    throw new Error(`idempotency points to missing validation ${validationId}`)
  }
  const signalRows = await withTenant(db, tenantId, (tx) =>
    tx.select().from(signal).where(eq(signal.validationId, validationId)),
  )

  let cachedAddress: FastPathResult['address'] = null
  if (idempotencyKey !== undefined) {
    const idemRows = await withTenant(db, tenantId, (tx) =>
      tx
        .select({ responseAddress: validationIdempotency.responseAddress })
        .from(validationIdempotency)
        .where(
          and(
            eq(validationIdempotency.tenantId, tenantId),
            eq(validationIdempotency.idempotencyKey, idempotencyKey),
          ),
        )
        .limit(1),
    )
    const addr = idemRows[0]?.responseAddress as {
      building_key?: string
      country?: string
      uf?: string | null
      municipioIbge?: number | null
    } | null
    if (addr !== null && addr !== undefined && addr.building_key !== undefined) {
      cachedAddress = {
        buildingKey: addr.building_key,
        country: addr.country ?? 'BR',
        uf: addr.uf ?? null,
        municipioIbge: addr.municipioIbge ?? null,
      }
    }
  }

  return {
    validationId: row.validationId,
    subjectId: row.subjectId,
    addressId: row.addressId,
    status: row.status as FastPathResult['status'],
    verdict: row.verdict ?? 'INSUFFICIENT_EVIDENCE',
    confidence: row.confidence ?? 0,
    score: row.score ?? 0,
    explanation: row.explanation?.summary ?? '',
    signals: signalRows.map((s): Signal => ({
      checkerId: s.checkerId,
      checkerVersion: s.checkerVersion,
      stance: s.stance,
      strength: s.strength,
      confidence: s.confidence,
      source: s.source,
      observedAt: s.observedAt.toISOString(),
      ttlSeconds: s.ttlSeconds,
      detail: s.detail,
    })),
    address: cachedAddress,
    policyVersion,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    explanationDetail: explanationDetailFromStored(row.explanation),
    ...(await loadClaimSummary(db, tenantId, validationId)),
    idempotentReplay: true,
  }
}

const findExistingIdempotency = async (
  db: Db,
  tenantId: string,
  idempotencyKey: string,
): Promise<{ readonly validationId: string; readonly requestHash: string | null } | null> => {
  const rows = await withTenant(db, tenantId, (tx) =>
    tx
      .select({
        validationId: validationIdempotency.validationId,
        requestHash: validationIdempotency.requestHash,
      })
      .from(validationIdempotency)
      .where(
        and(
          eq(validationIdempotency.tenantId, tenantId),
          eq(validationIdempotency.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1),
  )
  const row = rows[0]
  return row === undefined ? null : { validationId: row.validationId, requestHash: row.requestHash }
}

const findConsumptionValidationId = async (
  db: FastPathDeps['db'],
  tenantId: string,
  idempotencyKey: string,
): Promise<string | null> => {
  const rows = await withTenant(db, tenantId, (tx) =>
    tx
      .select({ validationId: tenantConsumptionReservation.validationId })
      .from(tenantConsumptionReservation)
      .where(
        and(
          eq(tenantConsumptionReservation.tenantId, tenantId),
          eq(tenantConsumptionReservation.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1),
  )
  return rows[0]?.validationId ?? null
}

export const runFastPath = async (
  deps: FastPathDeps,
  tenant: FastPathTenantContext,
  req: FastPathRequest,
): Promise<FastPathResult> => {
  const now = deps.clock.now()
  const digits = digitsOnly(req.documentValue)
  const docHmac = hmacDoc(deps.docHmacKey, req.documentType, digits)
  const reqHash = requestHashOf(req)
  const policyVersion = deps.policy.version

  if (req.idempotencyKey !== null) {
    const existing = await findExistingIdempotency(deps.db, tenant.tenantId, req.idempotencyKey)
    if (existing !== null) {
      if (existing.requestHash !== null && existing.requestHash !== reqHash) {
        return {
          validationId: existing.validationId,
          subjectId: '',
          addressId: null,
          status: 'completed',
          verdict: 'INSUFFICIENT_EVIDENCE',
          confidence: 0,
          score: 0,
          explanation: 'Idempotency key used with different request body',
          signals: [],
          address: null,
          policyVersion,
          createdAt: now,
          expiresAt: now,
          idempotentReplay: true,
          requestMismatch: true,
        }
      }
      return loadValidationForReplay(
        deps.db,
        tenant.tenantId,
        existing.validationId,
        policyVersion,
        req.idempotencyKey ?? undefined,
      )
    }
  }

  // Reserva de consumo (PR 4): reserva antes da execução dos checkers.
  // A chave possui identidade estável mesmo quando a primeira tentativa falhou
  // antes de gravar validation_idempotency.
  const reservationValidationId = req.idempotencyKey
    ? await findConsumptionValidationId(deps.db, tenant.tenantId, req.idempotencyKey)
    : null
  const attemptId = randomUUID()
  const consumptionService = makeConsumptionService({
    db: deps.db,
    ...(deps.logger !== undefined ? { logger: deps.logger } : {}),
    ...(deps.metrics !== undefined ? { metrics: deps.metrics } : {}),
  })
  const reserveFastPath = async (validationId: string) =>
    withTenant(deps.db, tenant.tenantId, (tx) =>
      consumptionService.reserveConsumption(
        {
          tenantId: tenant.tenantId,
          validationId,
          idempotencyKey: req.idempotencyKey ?? `fast:${randomUUID()}`,
          units: 1,
          attemptId,
          updatedBy: tenant.userId ?? undefined,
        },
        tx,
      ),
    )
  let reservation: Awaited<ReturnType<typeof reserveFastPath>>
  try {
    reservation = await reserveFastPath(reservationValidationId ?? randomUUID())
  } catch (error) {
    // Corrida de duas requisições iniciais com a mesma chave: o vencedor já
    // criou a identidade canônica. Relê a chave e repete a reserva com o
    // validationId dele — nunca com um UUID paralelo.
    if (
      req.idempotencyKey === null ||
      !(error instanceof ConsumptionServiceError) ||
      error.code !== 'IDEMPOTENCY_MISMATCH'
    ) {
      throw error
    }
    const ownerValidationId = await findConsumptionValidationId(deps.db, tenant.tenantId, req.idempotencyKey)
    if (ownerValidationId === null) throw error
    reservation = await reserveFastPath(ownerValidationId)
  }

  const validationId = reservation.validationId

  // Somente a tentativa proprietária pode liberar a reserva. Um replay
  // concorrente recebe o token do dono ativo apenas para confirmar; se ele
  // liberasse em caso de falha, devolveria os fundos de uma execução ainda viva.
  const ownsAttempt = reservation.attemptId === attemptId

  // A partir da reserva, qualquer falha (inclusive em readers/checkers antes
  // da transação de persistência) precisa liberar consumo e saldo no catch.
  try {
    const resolved =
      req.documentType === 'CNPJ' ? await deps.registry.getEstabelecimento(splitCnpj(digits)) : null
    const registryRecord = resolved === null ? undefined : resolved

    const rawAddressInput =
      registryRecord !== undefined ? addressFromRegistry(registryRecord) : req.addressInput
    const addressInput = await enrichWithCep(deps, rawAddressInput)

    const canonical = canonicalizeAddress(addressInput ?? {})
    const keys = addressKeys(canonical)
    const addressRef: CanonicalAddressRef | null =
      addressInput === null
        ? null
        : {
            buildingKey: keys.buildingKey,
            unitKey: keys.unitKey,
            country: canonical.countryCode,
            uf: canonical.uf ?? undefined,
            cep: canonical.cep ?? undefined,
            municipioIbge: canonical.municipioIbge ?? undefined,
            logradouroNorm: canonical.logradouroNorm,
            numero: canonical.numeroNorm,
            bairroNorm: canonical.bairroNorm ?? undefined,
            exterior: canonical.isExterior,
          }

    const docDigitsValid = isValidDocument(req.documentType, req.documentValue)
    const signals = await runCheckers(deps, req.documentType, docDigitsValid, registryRecord, addressRef)

    const claimType: ClaimType =
      req.documentType === 'CNPJ' ? 'business_registered_address' : 'address_exists'
    const claimSubjectType: SubjectType = req.documentType === 'CNPJ' ? 'organization' : 'person'
    if (!isValidClaimCombination(claimType, claimSubjectType)) {
      throw new Error(`invalid claim combination: ${claimType} for ${claimSubjectType}`)
    }
    const claimId = randomUUID()
    const claimData: Claim = {
      id: claimId,
      type: claimType,
      subject: {
        type: claimSubjectType,
        refId: 'pending',
      },
      target: {
        type: 'address',
        refId: null,
      },
    }

    const signalIds = signals.map(() => randomUUID())
    const evidenceList: Evidence[] = signals.map((signal, index) => ({
      id: randomUUID(),
      claimId,
      checker: signal.checkerId,
      checkerVersion: signal.checkerVersion,
      stance: signal.stance,
      strength: signal.strength,
      confidence: signal.confidence,
      source: signal.source,
      observedAt: signal.observedAt,
      ttlSeconds: signal.ttlSeconds,
      detail: signal.detail,
      signalId: signalIds[index] ?? null,
    }))

    const evidenceStanceOf = (stance: Evidence['stance']): 'supports' | 'contradicts' | 'unknown' =>
      stance === 'neutral' ? 'unknown' : stance

    const evidenceSummary = {
      supporting: evidenceList.filter((e) => e.stance === 'supports').length,
      contradicting: evidenceList.filter((e) => e.stance === 'contradicts').length,
      unknown: evidenceList.filter((e) => e.stance === 'unknown' || e.stance === 'neutral').length,
    }

    const { score, decision } = evaluateClaim({
      claim: claimData,
      evidence: evidenceList,
      policy: deps.policy,
      now,
    })
    const explanationDetail = buildAssessmentExplanation(decision, evidenceList)
    const normalizedScore = Math.tanh(score)
    const status = statusFor()
    const expiresAt = new Date(now.getTime() + 30 * 86_400_000)
    const completedAt = status === 'completed' ? deps.clock.now() : null

    let persisted: { replay: string | null; subjectId: string; addressId: string | null }
    persisted = await withTenant(deps.db, tenant.tenantId, async (tx) => {
      const subjectRows = await tx
        .insert(subject)
        .values({
          subjectId: randomUUID(),
          tenantId: tenant.tenantId,
          docType: req.documentType,
          docHmac,
        })
        .onConflictDoNothing()
        .returning({ subjectId: subject.subjectId })
      const subjectId =
        subjectRows[0]?.subjectId ??
        (
          await tx
            .select({ subjectId: subject.subjectId })
            .from(subject)
            .where(
              and(
                eq(subject.tenantId, tenant.tenantId),
                eq(subject.docType, req.documentType),
                eq(subject.docHmac, docHmac),
              ),
            )
            .limit(1)
        )[0]?.subjectId
      if (subjectId === undefined) throw new Error('subject upsert failed')

      let addressId: string | null = null
      if (addressInput !== null) {
        await tx
          .insert(canonicalAddress)
          .values({
            addressId: randomUUID(),
            buildingKey: keys.buildingKey,
            countryCode: canonical.countryCode,
            uf: canonical.uf,
            municipioIbge: canonical.municipioIbge,
            cep: canonical.cep,
            logradouroNorm: canonical.logradouroNorm,
            numero: canonical.numeroNorm,
            bairroNorm: canonical.bairroNorm,
          })
          .onConflictDoNothing()
        const addressRows = await tx
          .select({ addressId: canonicalAddress.addressId })
          .from(canonicalAddress)
          .where(eq(canonicalAddress.buildingKey, keys.buildingKey))
          .limit(1)
        addressId = addressRows[0]?.addressId ?? null
      }

      if (req.idempotencyKey !== null) {
        const idemRows = await tx
          .insert(validationIdempotency)
          .values({
            tenantId: tenant.tenantId,
            idempotencyKey: req.idempotencyKey,
            validationId,
            requestHash: reqHash,
            responseAddress:
              addressInput === null
                ? null
                : {
                    building_key: `b64:${keys.buildingKey.toString('base64url')}`,
                    country: canonical.countryCode,
                    uf: canonical.uf,
                    municipioIbge: canonical.municipioIbge,
                  },
          })
          .onConflictDoNothing()
          .returning({ validationId: validationIdempotency.validationId })
        if (idemRows.length === 0) {
          const winner = await findExistingIdempotency(tx as never, tenant.tenantId, req.idempotencyKey)
          if (winner !== null) {
            return { replay: winner.validationId, subjectId, addressId }
          }
        }
      }

      await tx.insert(claim).values({
        claimId,
        tenantId: tenant.tenantId,
        validationId,
        subjectId,
        addressId,
        type: claimType,
        subjectType: claimSubjectType,
        targetType: 'address',
      })

      if (signals.length > 0) {
        await tx.insert(claimEvidence).values(
          evidenceList.map((e) => ({
            claimEvidenceId: e.id,
            tenantId: tenant.tenantId,
            claimId: e.claimId,
            signalId: e.signalId,
            evidenceId: null,
            evidenceSha256: null,
            checker: e.checker,
            checkerVersion: e.checkerVersion,
            stance: evidenceStanceOf(e.stance),
            strength: e.strength,
            confidence: e.confidence,
            source: e.source,
            observedAt: new Date(e.observedAt),
            ttlSeconds: e.ttlSeconds,
            expiresAt: new Date(Date.parse(e.observedAt) + e.ttlSeconds * 1000),
            detail: e.detail,
          })),
        )

        await tx.insert(signal).values(
          signals.map((s, index) => ({
            signalId: signalIds[index] ?? randomUUID(),
            validationId,
            checkerId: s.checkerId,
            checkerVersion: s.checkerVersion,
            stance: s.stance,
            strength: s.strength,
            confidence: s.confidence,
            source: s.source,
            observedAt: new Date(s.observedAt),
            ttlSeconds: s.ttlSeconds,
            detail: s.detail,
            evidenceId: null,
          })),
        )
      }

      const observationRows = await tx
        .select({
          id: claimEvidence.claimEvidenceId,
          checker: claimEvidence.checker,
          checkerVersion: claimEvidence.checkerVersion,
          stance: claimEvidence.stance,
          strength: claimEvidence.strength,
          confidence: claimEvidence.confidence,
          source: claimEvidence.source,
          observedAt: claimEvidence.observedAt,
          evidenceSha256: claimEvidence.evidenceSha256,
          detail: claimEvidence.detail,
        })
        .from(claimEvidence)
        .where(eq(claimEvidence.claimId, claimId))
      const evidenceSetHash = evidenceSetHashOfObservations(observationRows)

      await tx.insert(validation).values({
        validationId,
        tenantId: tenant.tenantId,
        subjectId,
        addressId,
        mode: 'fast',
        status,
        verdict: decision.verdict,
        score: normalizedScore,
        confidence: decision.confidence,
        policyVersion,
        policyHash: deps.policyHash,
        scorerVersion: SCORER_VERSION,
        legalBasis: req.legalBasis,
        idempotencyKey: req.idempotencyKey,
        consentRef: req.consentRef ?? null,
        userId: req.userId ?? null,
        apiKeyId: tenant.apiKeyId,
        issuerScopes: tenant.issuerScopes != null ? [...tenant.issuerScopes] : null,
        evidenceSetHash,
        explanation: {
          summary: decision.explanation,
          code: explanationDetail.code,
          supporting_evidence: [...explanationDetail.supportingEvidenceIds],
          contradicting_evidence: [...explanationDetail.contradictingEvidenceIds],
        },
        deepContext: deepContextOf(registryRecord, docDigitsValid),
        createdAt: now,
        completedAt: completedAt,
        expiresAt,
      })

      await tx.insert(outbox).values({
        aggregate: 'validation',
        aggregateId: validationId,
        eventType: status === 'completed' ? 'validation.completed' : 'validation.updated',
        payload: {
          validation_id: validationId,
          tenant_id: tenant.tenantId,
          claim_id: claimId,
          claim_type: claimType,
          status,
          verdict: decision.verdict,
        },
      })

      const externalUnavailability = hasExternalUnavailability(signals)
      const usage = makeUsageService({ db: deps.db })

      if (status === 'completed') {
        const billable = !externalUnavailability

        if (billable) {
          const usageEventRecorded = await usage.recordUsageEventInTx(tx, {
            tenantId: tenant.tenantId,
            eventType: 'usage_event',
            kind: 'validation',
            units: 1,
            validationId,
            idempotencyKey: validationBillingKey(validationId),
            billable,
            source: 'validation',
            // Preserva o período original da reserva: se a operação atravessa
            // ciclos (reserva em P1, confirmação em P2), o evento permanece
            // associado ao ciclo da reserva original (P1), não ao timestamp atual.
            billingPeriodId: reservation.billingPeriodId,
          })

          await consumptionService.confirmConsumption(
            {
              tenantId: tenant.tenantId,
              reservationId: reservation.reservationId,
              usageEventId: usageEventRecorded.eventId as string,
              attemptId: reservation.attemptId ?? undefined,
              updatedBy: tenant.userId ?? undefined,
            },
            tx,
          )

          // PR 5: a captura financeira do excedente ocorre dentro de
          // confirmConsumption, na mesma transação da confirmação do consumo.
        } else {
          if (ownsAttempt) {
            await consumptionService.releaseConsumption(
              {
                tenantId: tenant.tenantId,
                reservationId: reservation.reservationId,
                attemptId: reservation.attemptId ?? undefined,
                reason: 'conclusão não faturável (indisponibilidade de fonte externa)',
                updatedBy: tenant.userId ?? undefined,
              },
              tx,
            )
          }

          await usage.recordUsageEventInTx(tx, {
            tenantId: tenant.tenantId,
            eventType: 'processing_attempt',
            kind: 'validation',
            units: 1,
            validationId,
            billable: false,
            source: 'validation',
          })
        }
      } else {
        if (ownsAttempt) {
          await consumptionService.releaseConsumption(
            {
              tenantId: tenant.tenantId,
              reservationId: reservation.reservationId,
              attemptId: reservation.attemptId ?? undefined,
              reason: 'validação não concluída; consumo não faturável',
              updatedBy: tenant.userId ?? undefined,
            },
            tx,
          )
        }

        await usage.recordUsageEventInTx(tx, {
          tenantId: tenant.tenantId,
          eventType: 'processing_attempt',
          kind: 'validation',
          units: 1,
          validationId,
          billable: false,
          source: 'validation',
        })
      }

      await tx.insert(auditLog).values({
        tenantId: tenant.tenantId,
        actor:
          tenant.apiKeyId !== null
            ? `api-key:${tenant.apiKeyId}`
            : tenant.userId !== null && tenant.userId !== undefined
              ? `session:${tenant.userId}`
              : 'system:batch',
        action: 'validation.create',
        targetType: 'validation',
        targetId: validationId,
        details: { verdict: decision.verdict, status },
      })

      return { replay: null, subjectId, addressId }
    })

    if (persisted.replay !== null) {
      if (ownsAttempt) {
        // Outra requisição já concluiu esta operação lógica. A reserva aberta
        // (ou reaberta) por esta tentativa precisa ser devolvida, senão os
        // fundos ficam retidos até a reconciliação. Se o concorrente já
        // confirmou/capturou, a reserva está liquidada e o replay apenas
        // devolve o resultado persistido — nunca tentamos liberar.
        await withTenant(deps.db, tenant.tenantId, async (tx) => {
          // Ordem de locks do motor: advisory do tenant ANTES da linha da
          // reserva. Inverter aqui permitiria deadlock com outra chamada da
          // mesma chave que já detém o advisory lock.
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenant.tenantId.toLowerCase()}::text, 0))`,
          )
          const [current] = await tx
            .select({
              status: tenantConsumptionReservation.status,
              attemptId: tenantConsumptionReservation.attemptId,
            })
            .from(tenantConsumptionReservation)
            .where(eq(tenantConsumptionReservation.reservationId, reservation.reservationId))
            .limit(1)
            .for('update')
          if (current?.status !== 'reserved' || current.attemptId !== reservation.attemptId) return
          await consumptionService.releaseConsumption(
            {
              tenantId: tenant.tenantId,
              reservationId: reservation.reservationId,
              attemptId: reservation.attemptId ?? undefined,
              reason: 'replay idempotente; operação já concluída por outra requisição',
              updatedBy: tenant.userId ?? undefined,
            },
            tx,
          )
        })
      }
      if (req.idempotencyKey !== null) {
        // O perdedor de uma corrida também precisa validar o payload: a chave
        // pode ter sido usada com outro corpo, e o replay do vencedor não pode
        // ser devolvido como se fosse o resultado desta requisição.
        const winner = await findExistingIdempotency(deps.db, tenant.tenantId, req.idempotencyKey)
        if (winner !== null && winner.requestHash !== null && winner.requestHash !== reqHash) {
          return {
            validationId: persisted.replay,
            subjectId: '',
            addressId: null,
            status: 'completed',
            verdict: 'INSUFFICIENT_EVIDENCE',
            confidence: 0,
            score: 0,
            explanation: 'Idempotency key used with different request body',
            signals: [],
            address: null,
            policyVersion,
            createdAt: now,
            expiresAt: now,
            idempotentReplay: true,
            requestMismatch: true,
          }
        }
      }
      return loadValidationForReplay(
        deps.db,
        tenant.tenantId,
        persisted.replay,
        policyVersion,
        req.idempotencyKey ?? undefined,
      )
    }

    return {
      validationId,
      subjectId: persisted.subjectId,
      addressId: persisted.addressId,
      status,
      verdict: decision.verdict,
      confidence: decision.confidence,
      score: normalizedScore,
      explanation: decision.explanation,
      signals,
      claim: {
        id: claimId,
        type: claimType,
        subject: {
          type: claimSubjectType,
          refId: persisted.subjectId,
        },
        target: {
          type: 'address',
          refId: persisted.addressId,
        },
      },
      evidenceSummary,
      explanationDetail,
      address:
        addressInput === null
          ? null
          : {
              buildingKey: `b64:${keys.buildingKey.toString('base64url')}`,
              country: canonical.countryCode,
              uf: canonical.uf,
              municipioIbge: canonical.municipioIbge,
            },
      policyVersion,
      createdAt: now,
      expiresAt,
      idempotentReplay: false,
    }
  } catch (error) {
    try {
      // Razão fixa: mensagens de erro do banco podem conter parâmetros da
      // consulta (endereço/documento) e o motivo é exposto pelo ledger da
      // wallet. O detalhe permanece apenas no log estruturado.
      if (ownsAttempt) {
        await withTenant(deps.db, tenant.tenantId, (tx) =>
          consumptionService.releaseConsumption(
            {
              tenantId: tenant.tenantId,
              reservationId: reservation.reservationId,
              attemptId: reservation.attemptId ?? undefined,
              reason: 'falha na execução da validação',
              updatedBy: tenant.userId ?? undefined,
            },
            tx,
          ),
        )
      }
    } catch (cleanupError) {
      // Cleanup nunca substitui a falha original nem o fencing da tentativa
      // atual. O reconciler recupera liberações que ficaram pendentes.
      deps.logger?.error(
        {
          event: 'consumption.financial.release_failed',
          tenantId: tenant.tenantId,
          validationId,
          original_error: error instanceof Error ? error.message : String(error),
          cleanup_error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
        },
        'failed to release consumption; original processing error preserved',
      )
    }
    throw error
  }
}
