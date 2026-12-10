import {
  and,
  desc,
  eq,
  inArray,
  isNull,
  QuotaExceededError,
  sql,
  recordUsageEventInTx,
  validationBillingKey,
  type DbTx,
} from '@comprova/db'
import * as t from '@comprova/db'
import type { ClaimType, Signal, SubjectType, Verdict } from '@comprova/core'
import { randomUUID } from 'node:crypto'
import { ConsumptionServiceError } from '@comprova/billing-core'
import type { PriorSignalRow } from './deep-enrich.signals.js'
import { makeConsumptionService } from '@comprova/billing-core'
import type { Logger } from '@comprova/observability'

export interface ClaimKey {
  readonly tenantId: string
  readonly validationId: string
  readonly subjectId: string
  readonly addressId: string | null
  readonly claimType: ClaimType
  readonly subjectType: SubjectType
}

/**
 * Reusa o claim criado pelo fast path; cria um se ausente (validação legada ou
 * criada fora do fast path). A unicidade `(validation_id, type)` evita duplicata.
 */
export const resolveClaimId = async (tx: DbTx, key: ClaimKey): Promise<string | null> => {
  const existing = await tx
    .select({ claimId: t.claim.claimId })
    .from(t.claim)
    .where(eq(t.claim.validationId, key.validationId))
    .limit(1)
  const existingId = existing[0]?.claimId ?? null
  if (existingId !== null) return existingId

  await tx
    .insert(t.claim)
    .values({
      claimId: randomUUID(),
      tenantId: key.tenantId,
      validationId: key.validationId,
      subjectId: key.subjectId,
      addressId: key.addressId,
      type: key.claimType,
      subjectType: key.subjectType,
      targetType: 'address',
    })
    .onConflictDoNothing()

  const recreated = await tx
    .select({ claimId: t.claim.claimId })
    .from(t.claim)
    .where(eq(t.claim.validationId, key.validationId))
    .limit(1)
  return recreated[0]?.claimId ?? null
}

export interface FreshSignalsWrite {
  readonly validationId: string
  readonly addressId: string | null
  readonly signals: readonly Signal[]
  /**
   * Referência de tempo do cache por endereço (`now + ttl`). É o instante de
   * avaliação, não o de conclusão: o `observed_at` de cada sinal vem do próprio
   * sinal.
   */
  readonly now: Date
}

/** Persiste sinais novos e o cache por endereço; devolve os `signal_id` gerados. */
export const persistFreshSignals = async (tx: DbTx, write: FreshSignalsWrite): Promise<readonly string[]> => {
  if (write.signals.length === 0) return []
  const addressId = write.addressId
  const signalIds = write.signals.map(() => randomUUID())

  await tx.insert(t.signal).values(
    write.signals.map((s, index) => ({
      signalId: signalIds[index] ?? randomUUID(),
      validationId: write.validationId,
      checkerId: s.checkerId,
      checkerVersion: s.checkerVersion,
      stance: s.stance,
      strength: s.strength,
      confidence: s.confidence,
      source: s.source,
      observedAt: new Date(s.observedAt),
      ttlSeconds: s.ttlSeconds,
      detail: s.detail,
      evidenceId: s.evidenceId ?? null,
    })),
  )

  if (addressId !== null) {
    await tx
      .insert(t.addressSignalCache)
      .values(
        write.signals.map((s) => ({
          addressId,
          checkerId: s.checkerId,
          checkerVersion: s.checkerVersion,
          stance: s.stance,
          strength: s.strength,
          confidence: s.confidence,
          source: s.source,
          observedAt: new Date(s.observedAt),
          expiresAt: new Date(write.now.getTime() + s.ttlSeconds * 1000),
          detail: s.detail,
        })),
      )
      .onConflictDoNothing()
  }

  return signalIds
}

export interface ClaimEvidenceWrite {
  readonly tenantId: string
  readonly claimId: string | null
  readonly priorSignals: readonly PriorSignalRow[]
  readonly freshSignals: readonly Signal[]
  readonly freshSignalIds: readonly string[]
}

/**
 * FASE 7: toda observação de uma validation com claim tem um `claim_evidence`.
 * Aqui garantimos idempotentemente o vínculo dos T0 pré-existentes (validações
 * legadas) e dos novos T1/T2, sem duplicar linhas já persistidas.
 */
export const linkClaimEvidence = async (tx: DbTx, write: ClaimEvidenceWrite): Promise<void> => {
  const claimId = write.claimId
  if (claimId === null) return

  const existingEvidenceSignalIds = new Set(
    (
      await tx
        .select({ signalId: t.claimEvidence.signalId })
        .from(t.claimEvidence)
        .where(eq(t.claimEvidence.claimId, claimId))
    )
      .map((row) => row.signalId)
      .filter((id): id is string => id !== null),
  )

  const priorToBackfill = write.priorSignals.filter((row) => !existingEvidenceSignalIds.has(row.signalId))

  // BAIXO-8: `signal.evidence_id` pode carregar semântica legada (apontar para um
  // `claim_evidence_id`, não para `evidence`). Só propagamos para
  // `claim_evidence.evidence_id` os ids que existem de fato em `evidence`.
  const candidateEvidenceIds = [
    ...priorToBackfill.map((row) => row.evidenceId),
    ...write.freshSignals.map((s) => s.evidenceId ?? null),
  ].filter((id): id is string => id !== null && id.length > 0)

  // V-3: além de existir, o material precisa do digest para o binding durável em
  // `claim_evidence.evidence_sha256`.
  const materialRows =
    candidateEvidenceIds.length > 0
      ? await tx
          .select({ evidenceId: t.evidence.evidenceId, sha256: t.evidence.sha256 })
          .from(t.evidence)
          .where(inArray(t.evidence.evidenceId, [...new Set(candidateEvidenceIds)]))
      : []
  const materialShaByEvidenceId: ReadonlyMap<string, Buffer> = new Map(
    materialRows.map((row) => [row.evidenceId, Buffer.from(row.sha256)]),
  )
  const materialEvidenceIdOf = (candidate: string | null): string | null =>
    candidate !== null && materialShaByEvidenceId.has(candidate) ? candidate : null
  const materialShaOf = (materialId: string | null): Buffer | null =>
    materialId === null ? null : (materialShaByEvidenceId.get(materialId) ?? null)

  const observations = [
    ...priorToBackfill.map((row) => {
      const materialId = materialEvidenceIdOf(row.evidenceId)
      return {
        claimEvidenceId: randomUUID(),
        tenantId: write.tenantId,
        claimId,
        signalId: row.signalId,
        // Vínculo opcional com artefato material; nulo para T0 sem arquivo (ou
        // para ids legados que não existem em `evidence`).
        evidenceId: materialId,
        evidenceSha256: materialShaOf(materialId),
        checker: row.checkerId,
        checkerVersion: row.checkerVersion,
        stance: row.stance === 'neutral' ? ('unknown' as const) : row.stance,
        strength: row.strength,
        confidence: row.confidence,
        source: row.source,
        observedAt: row.observedAt,
        ttlSeconds: row.ttlSeconds,
        expiresAt: new Date(row.observedAt.getTime() + row.ttlSeconds * 1000),
        detail: row.detail,
      }
    }),
    ...write.freshSignals.map((s, index) => {
      const materialId = materialEvidenceIdOf(s.evidenceId ?? null)
      return {
        claimEvidenceId: randomUUID(),
        tenantId: write.tenantId,
        claimId,
        signalId: write.freshSignalIds[index] ?? null,
        evidenceId: materialId,
        evidenceSha256: materialShaOf(materialId),
        checker: s.checkerId,
        checkerVersion: s.checkerVersion,
        stance: s.stance === 'neutral' ? ('unknown' as const) : s.stance,
        strength: s.strength,
        confidence: s.confidence,
        source: s.source,
        observedAt: new Date(s.observedAt),
        ttlSeconds: s.ttlSeconds,
        expiresAt: new Date(Date.parse(s.observedAt) + s.ttlSeconds * 1000),
        detail: s.detail,
      }
    }),
  ]

  if (observations.length > 0) {
    await tx.insert(t.claimEvidence).values(observations)
  }
}

/** §9/§10: evidências duráveis do conjunto usado pelo resultado final. */
export const readEvidenceSet = async (tx: DbTx, claimId: string | null) =>
  claimId === null
    ? []
    : await tx
        .select({
          id: t.claimEvidence.claimEvidenceId,
          checker: t.claimEvidence.checker,
          checkerVersion: t.claimEvidence.checkerVersion,
          stance: t.claimEvidence.stance,
          strength: t.claimEvidence.strength,
          confidence: t.claimEvidence.confidence,
          source: t.claimEvidence.source,
          observedAt: t.claimEvidence.observedAt,
          evidenceSha256: t.claimEvidence.evidenceSha256,
          detail: t.claimEvidence.detail,
        })
        .from(t.claimEvidence)
        .where(eq(t.claimEvidence.claimId, claimId))

/** Observação materializada diretamente em `claim_evidence`, sem `signal`. */
export interface StandaloneEvidenceRow {
  readonly id: string
  readonly checker: string
  readonly checkerVersion: string
  readonly stance: 'supports' | 'contradicts' | 'unknown'
  readonly strength: number
  readonly confidence: number
  readonly source: string
  readonly observedAt: Date
  readonly ttlSeconds: number
  readonly detail: Record<string, unknown>
  readonly createdAt: Date
}

/**
 * Observações que NÃO vieram de um checker legado (`signal_id IS NULL`):
 * recibo de intake (F1.1), verificação do documento enviado (F1.3) e consulta
 * fiscal (F2). Elas já estão no conjunto durável (`readEvidenceSet`), mas
 * precisam entrar também na avaliação, sem duplicar as observações ligadas a
 * `signal`. Hoje todos esses produtores gravam `strength`/`confidence` neutros.
 *
 * Ordenadas por `observedAt DESC, createdAt DESC` para que a versão mais
 * recente de um mesmo documento fiscal venha primeiro — usado pela dedup de
 * scoring em `canonicalStandaloneEvidence`.
 */
export const readStandaloneEvidenceSet = async (
  tx: DbTx,
  claimId: string | null,
): Promise<readonly StandaloneEvidenceRow[]> =>
  claimId === null
    ? []
    : await tx
        .select({
          id: t.claimEvidence.claimEvidenceId,
          checker: t.claimEvidence.checker,
          checkerVersion: t.claimEvidence.checkerVersion,
          stance: t.claimEvidence.stance,
          strength: t.claimEvidence.strength,
          confidence: t.claimEvidence.confidence,
          source: t.claimEvidence.source,
          observedAt: t.claimEvidence.observedAt,
          ttlSeconds: t.claimEvidence.ttlSeconds,
          detail: t.claimEvidence.detail,
          createdAt: t.claimEvidence.createdAt,
        })
        .from(t.claimEvidence)
        .where(and(eq(t.claimEvidence.claimId, claimId), isNull(t.claimEvidence.signalId)))
        .orderBy(desc(t.claimEvidence.observedAt), desc(t.claimEvidence.createdAt))

export interface ValidationOutcomeWrite {
  readonly validationId: string
  readonly stillPartial: boolean
  readonly verdict: Verdict
  readonly score: number
  readonly confidence: number
  readonly evidenceSetHash: string
  /**
   * Policy/scorer efetivamente usados nesta execução. Vão para
   * `last_evaluated_*`, não para o binding imutável `policy_hash`/
   * `scorer_version` (A3/C1).
   */
  readonly policyHash: string
  readonly scorerVersion: string
  readonly explanation: {
    readonly summary: string
    readonly code: string
    readonly supporting_evidence: readonly string[]
    readonly contradicting_evidence: readonly string[]
  }
  /**
   * Instante a registrar como conclusão (`completed_at`): o instante real da
   * conclusão quando é uma conclusão NOVA, ou o `completed_at` original quando a
   * execução é replay de um resultado terminal já persistido (ADR-0024 §5).
   * Ignorado quando `stillPartial`: aí `completed_at` fica NULL, porque a
   * validação ainda pode ser concluída por outra execução.
   */
  readonly completedAt: Date
}

export const updateValidationOutcome = async (tx: DbTx, write: ValidationOutcomeWrite): Promise<void> => {
  await tx
    .update(t.validation)
    .set({
      status: write.stillPartial ? 'partial' : 'completed',
      verdict: write.verdict,
      score: Math.tanh(write.score),
      confidence: write.confidence,
      evidenceSetHash: write.evidenceSetHash,
      lastEvaluatedPolicyHash: write.policyHash,
      lastEvaluatedScorerVersion: write.scorerVersion,
      explanation: {
        summary: write.explanation.summary,
        code: write.explanation.code,
        supporting_evidence: [...write.explanation.supporting_evidence],
        contradicting_evidence: [...write.explanation.contradicting_evidence],
      },
      completedAt: write.stillPartial ? null : write.completedAt,
    })
    .where(eq(t.validation.validationId, write.validationId))
}

/**
 * Revoga, na MESMA transação da nova conclusão, as credenciais já emitidas
 * desta validation (C1/ADR-0024, Revisão pós-PR #5). O vínculo é
 * `credential_issuance.validation_id`
 * → `credential_id`; sem emissão, é no-op. Idempotente: só casa ACTIVE, então
 * reexecuções não reescrevem `revoked_at` nem o motivo.
 *
 * O motivo `superseded` distingue a revogação automática da manual; o endpoint
 * público continua expondo apenas ACTIVE/REVOKED.
 */
export const supersedeIssuedCredentials = async (
  tx: DbTx,
  tenantId: string,
  validationId: string,
): Promise<number> => {
  const issuances = await tx
    .select({ credentialId: t.credentialIssuance.credentialId })
    .from(t.credentialIssuance)
    .where(eq(t.credentialIssuance.validationId, validationId))
  if (issuances.length === 0) return 0

  const revoked = await tx
    .update(t.credentialStatus)
    .set({
      status: 'REVOKED',
      revokedAt: sql`now()`,
      revocationReason: 'superseded',
    })
    .where(
      and(
        eq(t.credentialStatus.tenantId, tenantId),
        inArray(
          t.credentialStatus.credentialId,
          issuances.map((row) => row.credentialId),
        ),
        eq(t.credentialStatus.status, 'ACTIVE'),
      ),
    )
    .returning({ credentialId: t.credentialStatus.credentialId })
  return revoked.length
}

export interface OutcomeEventsWrite {
  readonly tenantId: string
  readonly validationId: string
  readonly claimId: string | null
  readonly claimType: ClaimType
  readonly stillPartial: boolean
  readonly verdict: Verdict
  /**
   * Indisponibilidade de fonte externa detectada nos sinais desta execução
   * (`hasExternalUnavailability`, ADR-0044 §3): torna a conclusão NÃO
   * faturável, sem alterar o status técnico da validação.
   */
  readonly externalUnavailability: boolean
  readonly attemptId: string
  /**
   * Indica se esta execução é proprietária da reserva. Apenas o proprietário
   * libera fundos; um replay concorrente compartilha o token para confirmar,
   * mas nunca devolve o saldo de uma execução ainda ativa.
   */
  readonly attemptOwned: boolean
  readonly logger?: Logger
}

/**
 * Emite os eventos de resultado de uma validação (outbox + evento de uso).
 *
 * Publica `validation.completed` (ou `validation.updated` quando ainda parcial)
 * na tabela `outbox`. Somente validações concluídas (`stillPartial === false`)
 * geram a unidade comercial faturável e consomem cota; resultados parciais
 * retornam cedo sem reclamar identidade comercial.
 *
 * O evento de uso é idempotente e compartilha a identidade comercial com o
 * fast path (ADR-0044 §3): faturáveis usam a chave canônica
 * `validation:<validationId>` (garantia de `usage_billing_unit`), não
 * faturáveis usam chave própria para não bloquear faturamento futuro.
 *
 * @param tx transação aberta (mesma da conclusão da validação)
 * @param write dados do evento de resultado (tenant, validação, claim, parcial, veredito, indisponibilidade externa)
 */
export const emitOutcomeEvents = async (
  tx: DbTx,
  write: OutcomeEventsWrite,
): Promise<{ readonly blockedByQuota: boolean }> => {
  // Evento de uso (F3.3): somente validações concluídas (stillPartial === false)
  // geram a unidade comercial. Resultados parciais (queued/partial) não
  // claimam a identidade comercial nem consomem cota — a conclusão será
  // registrada por esta mesma função quando o deep path de fato terminar
  // (CodeRabbit k). A cota hard é aplicada a todo evento faturável dentro da
  // mesma transação (CodeRabbit l).
  //
  // Identidade comercial compartilhada com o fast path (ADR-0044 §3): eventos
  // FATURÁVEIS usam a chave canônica `validation:<id>` e a garantia estrutural
  // de `usage_billing_unit (tenant_id, validation_id)` — se o fast já faturou
  // esta validação, aqui é replay (não há segunda cobrança). Eventos NÃO
  // faturáveis (indisponibilidade de fonte externa) usam chave própria, para
  // nunca bloquearem um faturamento legítimo de uma reexecução posterior.
  if (write.stillPartial) {
    // Resultado parcial ainda não é faturável: libera a reserva aberta antes
    // dos checkers. Uma execução futura pode reabri-la com nova autorização em
    // vez de deixar saldo retido até expirar e impedir o retry.
    const [partialReservation] = await tx
      .select({
        reservationId: t.tenantConsumptionReservation.reservationId,
        status: t.tenantConsumptionReservation.status,
      })
      .from(t.tenantConsumptionReservation)
      .where(
        and(
          eq(t.tenantConsumptionReservation.tenantId, write.tenantId),
          eq(t.tenantConsumptionReservation.validationId, write.validationId),
        ),
      )
      .limit(1)
    if (write.attemptOwned && partialReservation?.status === 'reserved') {
      const consumptionService = makeConsumptionService({
        db: tx as unknown as import('@comprova/db').Db,
        ...(write.logger !== undefined ? { logger: write.logger } : {}),
      })
      await consumptionService.releaseConsumption(
        {
          tenantId: write.tenantId,
          reservationId: partialReservation.reservationId,
          attemptId: write.attemptId,
          reason: 'resultado parcial; consumo ainda não faturável',
        },
        tx,
      )
    }

    // Idempotência: não duplica o mesmo evento lógico em retry de Activity.
    // A chave de idempotência é (aggregate, aggregateId, eventType, payload),
    // que representa a transição lógica e não apenas o tipo do evento.
    const updatedPayload = {
      tenant_id: write.tenantId,
      validation_id: write.validationId,
      claim_id: write.claimId,
      claim_type: write.claimType,
      verdict: write.verdict,
    }
    const existing = await tx
      .select({ outboxId: t.outbox.outboxId })
      .from(t.outbox)
      .where(
        and(
          eq(t.outbox.aggregate, 'validation'),
          eq(t.outbox.aggregateId, write.validationId),
          eq(t.outbox.eventType, 'validation.updated'),
          sql`${t.outbox.payload} = ${JSON.stringify(updatedPayload)}::jsonb`,
        ),
      )
      .limit(1)
    if (existing.length > 0) {
      return { blockedByQuota: false }
    }
    await tx.insert(t.outbox).values({
      aggregate: 'validation',
      aggregateId: write.validationId,
      eventType: 'validation.updated',
      payload: updatedPayload,
    })
    return { blockedByQuota: false }
  }

  const billable = !write.externalUnavailability

  // Não faturável: não reserva nem confirma cota. Apenas registra o evento
  // de rastreabilidade e publica o evento de conclusão, sem exigir período
  // de cobrança ativo. A conclusão técnica (`completed`) continua válida
  // mesmo quando não é faturável (ADR-0044 §3).
  if (!billable) {
    await recordUsageEventInTx(tx, {
      tenantId: write.tenantId,
      eventType: 'processing_attempt',
      kind: 'deep',
      units: 1,
      validationId: write.validationId,
      billable: false,
      source: 'deep',
    })

    // Se uma reserva foi aberta antes dos checkers, o resultado não faturável
    // devolve franquia/excedente e libera os fundos na mesma transação. A
    // ausência de reserva é válida em replays antigos e não cria cobrança.
    const [pendingReservation] = await tx
      .select({
        reservationId: t.tenantConsumptionReservation.reservationId,
        status: t.tenantConsumptionReservation.status,
      })
      .from(t.tenantConsumptionReservation)
      .where(
        and(
          eq(t.tenantConsumptionReservation.tenantId, write.tenantId),
          eq(t.tenantConsumptionReservation.validationId, write.validationId),
        ),
      )
      .limit(1)
    if (write.attemptOwned && pendingReservation?.status === 'reserved') {
      const consumptionService = makeConsumptionService({
        db: tx as unknown as import('@comprova/db').Db,
        ...(write.logger !== undefined ? { logger: write.logger } : {}),
      })
      await consumptionService.releaseConsumption(
        {
          tenantId: write.tenantId,
          reservationId: pendingReservation.reservationId,
          attemptId: write.attemptId,
          reason: 'conclusão não faturável (indisponibilidade de fonte externa)',
        },
        tx,
      )
    }

    // Publica validation.completed para conclusões não faturáveis também.
    const nonBillablePayload = {
      tenant_id: write.tenantId,
      validation_id: write.validationId,
      claim_id: write.claimId,
      claim_type: write.claimType,
      verdict: write.verdict,
    }
    const existingNonBillable = await tx
      .select({ outboxId: t.outbox.outboxId })
      .from(t.outbox)
      .where(
        and(
          eq(t.outbox.aggregate, 'validation'),
          eq(t.outbox.aggregateId, write.validationId),
          eq(t.outbox.eventType, 'validation.completed'),
          sql`${t.outbox.payload} = ${JSON.stringify(nonBillablePayload)}::jsonb`,
        ),
      )
      .limit(1)
    if (existingNonBillable.length === 0) {
      await tx.insert(t.outbox).values({
        aggregate: 'validation',
        aggregateId: write.validationId,
        eventType: 'validation.completed',
        payload: nonBillablePayload,
      })
    }
    return { blockedByQuota: false }
  }

  // O advisory lock do tenant precisa ser adquirido ANTES do savepoint:
  // `ROLLBACK TO SAVEPOINT` libera locks tomados depois dele, e a limpeza de
  // quota precisa continuar serializada com a reconciliação.
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${write.tenantId.toLowerCase()}::text, 0))`,
  )
  // Savepoint da liquidação: se a metragem dura rejeitar a unidade, desfazemos
  // também uma NOVA autorização aberta por este replay (que não é proprietário
  // da reserva). Sem isso, o commit de `blocked_quota` deixaria saldo retido
  // até a expiração. O savepoint não afeta holds de um concorrente ativo.
  await tx.execute(sql`SAVEPOINT outcome_financial_settlement`)
  try {
    // Reserva de consumo (PR 4): reserva antes da execução dos checkers para
    // evitar que duas requisições simultâneas consumam a mesma unidade.
    const consumptionService = makeConsumptionService({
      db: tx as unknown as import('@comprova/db').Db,
      ...(write.logger !== undefined ? { logger: write.logger } : {}),
    })
    const reservation = await consumptionService.reserveConsumption({
      tenantId: write.tenantId,
      validationId: write.validationId,
      idempotencyKey: validationBillingKey(write.validationId),
      units: 1,
      attemptId: write.attemptId,
      updatedBy: undefined,
    })

    // Registra o evento de uso faturável primeiro, para obter o eventId real.
    const usageEventRecorded = await recordUsageEventInTx(tx, {
      tenantId: write.tenantId,
      eventType: 'usage_event',
      kind: 'deep',
      units: 1,
      costMicros: null,
      validationId: write.validationId,
      idempotencyKey: validationBillingKey(write.validationId),
      billable,
      source: 'deep',
      // Preserva o período original da reserva: se a operação atravessa
      // ciclos (reserva em P1, confirmação em P2), o evento permanece
      // associado ao ciclo da reserva original (P1), não ao timestamp atual.
      billingPeriodId: reservation.billingPeriodId,
    })

    // Confirma a reserva com o eventId real do evento de consumo.
    await consumptionService.confirmConsumption({
      tenantId: write.tenantId,
      reservationId: reservation.reservationId,
      usageEventId: usageEventRecorded.eventId as string,
      attemptId: write.attemptId,
      updatedBy: undefined,
    })

    // PR 5: a captura financeira do excedente ocorre dentro de
    // confirmConsumption, na mesma transação da confirmação do consumo.
    await tx.execute(sql`RELEASE SAVEPOINT outcome_financial_settlement`)
  } catch (err) {
    // Somente erros que representam efetivamente falta de capacidade seguem
    // o fluxo `blocked_quota`. Erros de configuração, snapshot inválido,
    // organização não encontrada e erros de finalização são propagados como
    // erros inesperados, preservando rollback e observabilidade.
    const isCapacityError =
      (err instanceof ConsumptionServiceError &&
        (err.code === 'OVERAGE_NOT_ALLOWED' ||
          err.code === 'OVERAGE_ABOVE_COMMERCIAL_CEILING' ||
          err.code === 'OVERAGE_UNLIMITED_NOT_ALLOWED' ||
          err.code === 'INSUFFICIENT_WALLET_BALANCE')) ||
      err instanceof QuotaExceededError

    if (isCapacityError) {
      // Desfaz a reserva/confirmação tentada neste savepoint (inclusive uma
      // autorização nova aberta por replay) antes de registrar o bloqueio.
      await tx.execute(sql`ROLLBACK TO SAVEPOINT outcome_financial_settlement`)
      // Se a autorização/capacidade mudou entre a reserva anterior aos
      // checkers e a confirmação, não deixe consumo nem saldo retidos.
      const [blockedReservation] = await tx
        .select({
          reservationId: t.tenantConsumptionReservation.reservationId,
          status: t.tenantConsumptionReservation.status,
        })
        .from(t.tenantConsumptionReservation)
        .where(
          and(
            eq(t.tenantConsumptionReservation.tenantId, write.tenantId),
            eq(t.tenantConsumptionReservation.validationId, write.validationId),
          ),
        )
        .limit(1)
      if (write.attemptOwned && blockedReservation?.status === 'reserved') {
        const consumptionService = makeConsumptionService({
          db: tx as unknown as import('@comprova/db').Db,
          ...(write.logger !== undefined ? { logger: write.logger } : {}),
        })
        await consumptionService.releaseConsumption(
          {
            tenantId: write.tenantId,
            reservationId: blockedReservation.reservationId,
            attemptId: write.attemptId,
            reason: err instanceof Error ? err.message : String(err),
          },
          tx,
        )
      }

      await tx
        .update(t.validation)
        .set({
          status: 'blocked_quota',
          quotaBlockedReason: err instanceof Error ? err.message : String(err),
          completedAt: null,
        })
        .where(eq(t.validation.validationId, write.validationId))

      const blockedPayload = {
        tenant_id: write.tenantId,
        validation_id: write.validationId,
        claim_id: write.claimId,
        claim_type: write.claimType,
        verdict: write.verdict,
        quota_blocked_reason: err instanceof Error ? err.message : String(err),
      }
      const existingBlocked = await tx
        .select({ outboxId: t.outbox.outboxId })
        .from(t.outbox)
        .where(
          and(
            eq(t.outbox.aggregate, 'validation'),
            eq(t.outbox.aggregateId, write.validationId),
            eq(t.outbox.eventType, 'validation.blocked_quota'),
            sql`${t.outbox.payload} = ${JSON.stringify(blockedPayload)}::jsonb`,
          ),
        )
        .limit(1)
      if (existingBlocked.length > 0) {
        return { blockedByQuota: true }
      }
      await tx.insert(t.outbox).values({
        aggregate: 'validation',
        aggregateId: write.validationId,
        eventType: 'validation.blocked_quota',
        payload: blockedPayload,
      })

      return { blockedByQuota: true }
    }
    throw err
  }

  // O evento de uso foi gravado com sucesso. Agora publica o evento de
  // conclusão na outbox (idempotente: não duplica o mesmo evento lógico em
  // retry de Activity). Publicar ANTES de recordUsageEventInTx arriscaria
  // emitir validation.completed para uma validação que acabou sendo bloqueada
  // por cota. Publicar DEPOIS garante consistência entre o estado persistido e
  // o evento publicado.
  const completedPayload = {
    tenant_id: write.tenantId,
    validation_id: write.validationId,
    claim_id: write.claimId,
    claim_type: write.claimType,
    verdict: write.verdict,
  }
  const existingCompleted = await tx
    .select({ outboxId: t.outbox.outboxId })
    .from(t.outbox)
    .where(
      and(
        eq(t.outbox.aggregate, 'validation'),
        eq(t.outbox.aggregateId, write.validationId),
        eq(t.outbox.eventType, 'validation.completed'),
        sql`${t.outbox.payload} = ${JSON.stringify(completedPayload)}::jsonb`,
      ),
    )
    .limit(1)
  if (existingCompleted.length > 0) {
    return { blockedByQuota: false }
  }
  await tx.insert(t.outbox).values({
    aggregate: 'validation',
    aggregateId: write.validationId,
    eventType: 'validation.completed',
    payload: completedPayload,
  })

  // Quando o evento é gravado com sucesso, limpa o motivo de bloqueio por
  // quota (se houver de uma tentativa anterior falhada).
  await tx
    .update(t.validation)
    .set({ quotaBlockedReason: null })
    .where(eq(t.validation.validationId, write.validationId))

  return { blockedByQuota: false }
}
