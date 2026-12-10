import { and, eq, sql, validationBillingKey, withTenant, type Db } from '@comprova/db'
import * as t from '@comprova/db'
import { randomUUID } from 'node:crypto'
import {
  ConsumptionServiceError,
  makeConsumptionService,
  type ConsumptionReservationOutput,
} from '@comprova/billing-core'
import type { Logger } from '@comprova/observability'
import {
  buildAssessmentExplanation,
  decide,
  evaluateClaim,
  evidenceSetHashOfObservations,
  hasExternalUnavailability,
  isEligibleForCredential,
  observationFromSignal,
  SCORER_VERSION,
  weightedScore,
  type Checker,
  type ClaimObservation,
  type ClaimType,
  type Clock,
  type CredentialIssuerDeps,
  type Policy,
  type Signal,
  type SignalCacheReader,
  type SubjectType,
  type Verdict,
} from '@comprova/core'
import { issueCredential, loadActiveSigningKey } from '@comprova/api/services'
import type { DeepEnrichInput, DeepEnrichResult } from './deep-enrich.schema.js'
import {
  emitOutcomeEvents,
  linkClaimEvidence,
  persistFreshSignals,
  readEvidenceSet,
  readStandaloneEvidenceSet,
  resolveClaimId,
  supersedeIssuedCredentials,
  updateValidationOutcome,
  type StandaloneEvidenceRow,
} from './deep-enrich.persistence.js'
import { runCheckersSequentially, signalFromRow } from './deep-enrich.signals.js'
import { buildCheckContext, loadValidationState } from './deep-enrich.state.js'

/** Logger estruturado do deep enrich (compatível com pino). */
export type DeepEnrichLogger = Logger

export interface DeepEnrichDeps {
  readonly db: Db
  readonly t1Checkers: readonly Checker[]
  readonly t2Checkers?: readonly Checker[]
  readonly policy: Policy
  /**
   * Digest do CONTEÚDO efetivo da policy carregada (`policyHashOf`). Comparar
   * só o veredito e o conjunto de evidências não detecta uma mudança de policy
   * que preserve as evidências, mas mude a conclusão.
   * A3/ADR-0024, Revisão pós-PR #5.
   */
  readonly policyHash: string
  readonly clock: Clock
  readonly signalCache?: SignalCacheReader
  /** Configuração do issuer de credencial (opcional). Se ausente, a emissão automática é pulada. */
  readonly credentialIssuer?: CredentialIssuerDeps
  /** Logger opcional para falhas de emissão automática (best-effort). */
  readonly logger?: DeepEnrichLogger
}

const AMBIGUITY_THRESHOLD = 0.55

const isAmbiguous = (decision: { readonly verdict: Verdict; readonly confidence: number }): boolean =>
  decision.verdict === 'INSUFFICIENT_EVIDENCE' || decision.confidence < AMBIGUITY_THRESHOLD

/**
 * Entrada do assessment: signals legados (com stance de 4 valores, preservando a
 * fidelidade do ADR-0016) mais observações que não têm `signal` — recibo de
 * intake (F1.1), verificação do documento enviado (F1.3) e consulta fiscal (F2).
 * Estas últimas nunca tiveram `neutral` persistido, então entram direto de
 * `claim_evidence`; as ligadas a `signal` ficam de fora para não duplicar o
 * mesmo fato no score.
 */
export const assessmentObservationsOf = (
  signals: readonly Signal[],
  standalone: readonly StandaloneEvidenceRow[],
): readonly ClaimObservation[] => [
  ...signals.map(observationFromSignal),
  ...standalone.map((row) => ({
    checker: row.checker,
    checkerVersion: row.checkerVersion,
    stance: row.stance,
    strength: row.strength,
    confidence: row.confidence,
    source: row.source,
    observedAt: row.observedAt.toISOString(),
    ttlSeconds: row.ttlSeconds,
    detail: row.detail,
  })),
]

/**
 * Para scoring, evita que o mesmo documento fiscal seja contado mais de uma vez
 * por versões diferentes do adapter. A unicidade de `claim_evidence` é
 * `(claim, source, checker, checker_version)`, então um bump de adapter insere
 * uma linha nova para o mesmo documento: sem esta dedup, cada versão com
 * `stance = supports` somaria `0.4 × 0.8 = 0.32`.
 *
 * A dedup é restrita ao caso fiscal/NF3e (`source = fiscal_nf3e`,
 * `checker = nf3e_verification`). Evidências não fiscais (intake F1.1,
 * uploaded_document F1.3) seguem inalteradas.
 *
 * Todas as linhas históricas são mantidas na tabela (auditoria/explicação usam
 * `readEvidenceSet`, que não é dedupada). Para o score, apenas a observação
 * canônica de cada documento contribui: a mais recente, já que
 * `readStandaloneEvidenceSet` retorna ordenada por `observedAt DESC,
 * createdAt DESC`. A versão mais recente prevalece mesmo quando o stance muda
 * entre versões (ex.: v1 `supports`, v2 `inconclusive` → só v2 entra no score,
 * sem força positiva). Linhas sem hash de documento seguem intactas.
 */
const docRefHashOf = (row: StandaloneEvidenceRow): string | null => {
  const detail = row.detail as Record<string, unknown> | undefined
  const verification = detail?.verification as Record<string, unknown> | undefined
  const docRef = verification?.document_ref_hash
  return typeof docRef === 'string' ? docRef : null
}

const isFiscalNf3e = (row: StandaloneEvidenceRow): boolean =>
  row.source === 'fiscal_nf3e' && row.checker === 'nf3e_verification'

export const canonicalStandaloneEvidence = (
  rows: readonly StandaloneEvidenceRow[],
): readonly StandaloneEvidenceRow[] => {
  const seenFiscalDoc = new Set<string>()
  const out: StandaloneEvidenceRow[] = []
  for (const row of rows) {
    // Só fiscal/NF3e entra na dedup de versão; não-fiscais passam direto.
    if (isFiscalNf3e(row)) {
      const docHash = docRefHashOf(row)
      if (docHash !== null) {
        if (seenFiscalDoc.has(docHash)) continue
        seenFiscalDoc.add(docHash)
      }
    }
    out.push(row)
  }
  return out
}

const claimTypeOf = (docType: string): ClaimType =>
  docType === 'CNPJ' ? 'business_registered_address' : 'address_exists'

const subjectTypeOf = (docType: string): SubjectType => (docType === 'CNPJ' ? 'organization' : 'person')

export interface PriorCredentialOutcome {
  readonly status: string
  readonly verdict: Verdict | null
  readonly evidenceSetHash: string | null
  readonly policyHash: string | null
  readonly scorerVersion: string | null
}

export interface NextCredentialOutcome {
  readonly stillPartial: boolean
  readonly verdict: Verdict
  readonly evidenceSetHash: string
  readonly policyHash: string
  readonly scorerVersion: string
}

/**
 * C1/ADR-0024, Revisão pós-PR #5: uma credencial já emitida deixa de
 * representar a conclusão vigente quando o deep path produz OUTRA conclusão —
 * veredito, conjunto de evidências, policy ou scorer diferentes — ou quando a
 * validation deixa de ser terminal (`partial`). Replay idêntico NÃO revoga.
 *
 * `previous.status === 'completed'` é o portão: só existe credencial emitível
 * (e, portanto, possivelmente emitida) depois de uma conclusão. Se não havia
 * conclusão, não há status a revogar e `supersedeIssuedCredentials` seria no-op
 * de qualquer forma, mas evitamos a consulta.
 */
export const outcomeSupersedesCredentials = (
  previous: PriorCredentialOutcome,
  next: NextCredentialOutcome,
): boolean => {
  if (previous.status !== 'completed') return false
  if (next.stillPartial) return true
  return (
    previous.verdict !== next.verdict ||
    previous.evidenceSetHash !== next.evidenceSetHash ||
    previous.policyHash !== next.policyHash ||
    previous.scorerVersion !== next.scorerVersion
  )
}

const runDeepEnrich = async (
  deps: DeepEnrichDeps,
  input: DeepEnrichInput,
  attemptId: string,
  attemptOwned: boolean,
): Promise<DeepEnrichResult> => {
  /**
   * Instante de AVALIAÇÃO: referência única dos cálculos (freshness/score/
   * decisão, em T1 e no resultado final) e do TTL dos sinais em cache. Os
   * verificadores podem levar tempo, então este instante NÃO é o de conclusão —
   * `completed_at` é lido separadamente onde o resultado terminal fica pronto
   * (ver `completedAt` em `updateValidationOutcome`).
   */
  const evaluatedAt = deps.clock.now()
  const state = await loadValidationState(deps.db, input.tenantId, input.validationId)
  const signals = state.priorSignals.map(signalFromRow)

  const ctx = buildCheckContext({
    validation: state.validation,
    subject: state.subject,
    addressRow: state.addressRow,
    priorSignals: signals,
    clock: deps.clock,
  })

  const newSignals = await runCheckersSequentially({
    checkers: deps.t1Checkers,
    prior: signals,
    ctx,
    docType: state.subject.docType,
    addressId: state.validation.addressId,
    ...(deps.signalCache !== undefined ? { signalCache: deps.signalCache } : {}),
  })

  const signalsAfterT1: readonly Signal[] = [...signals, ...newSignals]
  const scoreAfterT1 = weightedScore(signalsAfterT1, deps.policy, evaluatedAt)
  const decisionAfterT1 = decide({
    signals: signalsAfterT1,
    score: scoreAfterT1,
    policy: deps.policy,
    now: evaluatedAt,
  })
  const maxTier = input.maxTier ?? 2
  const t2Signals =
    isAmbiguous(decisionAfterT1) && maxTier >= 2 && deps.t2Checkers !== undefined
      ? await runCheckersSequentially({
          checkers: deps.t2Checkers,
          prior: signalsAfterT1,
          ctx,
          docType: state.subject.docType,
          addressId: state.validation.addressId,
          ...(deps.signalCache !== undefined ? { signalCache: deps.signalCache } : {}),
        })
      : []

  const claimType = claimTypeOf(state.subject.docType)
  const subjectType = subjectTypeOf(state.subject.docType)

  let isCompleted: 'completed' | 'partial' | 'blocked_quota' = 'partial'
  const outcome = await withTenant(deps.db, input.tenantId, async (tx) => {
    const existingCheckerIds = new Set(signals.map((s) => `${s.checkerId}@${s.checkerVersion}`))
    const freshSignals = [...newSignals, ...t2Signals].filter(
      (s) => !existingCheckerIds.has(`${s.checkerId}@${s.checkerVersion}`),
    )

    const claimId = await resolveClaimId(tx, {
      tenantId: input.tenantId,
      validationId: input.validationId,
      subjectId: state.validation.subjectId,
      addressId: state.validation.addressId,
      claimType,
      subjectType,
    })

    // F1.3/F2: observações sem `signal` já persistidas no claim participam da
    // avaliação existente. Com `strength`/`confidence` neutros (0), o score e o
    // veredito não mudam; a F3 decide peso/força. Versões repetidas de um mesmo
    // documento fiscal são dedupadas para scoring (uma linha `supports` por
    // `document_ref_hash`) para não somar força duas vezes.
    const standaloneEvidence = canonicalStandaloneEvidence(await readStandaloneEvidenceSet(tx, claimId))
    const { score, decision } = evaluateClaim({
      claim: { id: claimId ?? '', type: claimType },
      evidence: assessmentObservationsOf([...signalsAfterT1, ...t2Signals], standaloneEvidence),
      policy: deps.policy,
      now: evaluatedAt,
    })
    const stillPartial = isAmbiguous(decision)

    const freshSignalIds = await persistFreshSignals(tx, {
      validationId: input.validationId,
      addressId: state.validation.addressId,
      signals: freshSignals,
      now: evaluatedAt,
    })

    await linkClaimEvidence(tx, {
      tenantId: input.tenantId,
      claimId,
      priorSignals: state.priorSignals,
      freshSignals,
      freshSignalIds,
    })

    const evidenceRows = await readEvidenceSet(tx, claimId)
    const explanationDetail = buildAssessmentExplanation(
      decision,
      evidenceRows.map((row) => ({ id: row.id, stance: row.stance })),
    )
    const evidenceSetHash = evidenceSetHashOfObservations(evidenceRows)

    /**
     * Instante de CONCLUSÃO (`completed_at`) — ADR-0024 §5. É o instante em que a
     * validação se tornou terminal PELA PRIMEIRA VEZ, não o horário da última
     * execução do worker:
     *
     * - `partial` não conclui: `updateValidationOutcome` mantém `completed_at`
     *   NULL (e uma conclusão anterior fica retraída junto com o status);
     * - replay que REPRODUZ o resultado terminal persistido (mesmo veredito,
     *   mesmo conjunto de evidências, mesma policy e mesmo scorer) PRESERVA o
     *   `completed_at` original: reexecutar o worker não é reconcluir, e mover o
     *   instante mudaria o `validFrom` de credenciais emitidas depois, sem
     *   conclusão nova;
     * - resultado terminal NOVO (veredito, evidências, policy ou scorer
     *   diferentes — a primeira conclusão de uma validação `queued`/`partial`,
     *   ou um registro legado concluído sem timestamp) grava o instante real,
     *   lido aqui, depois de todos os verificadores (T1/T2), dos cálculos e do
     *   resultado final.
     *
     * A comparação usa veredito + hash do conjunto de evidências + policy/scorer
     * da ÚLTIMA AVALIAÇÃO (`last_evaluated_*`, com fallback para o binding
     * imutável em linhas legadas); `score`/`confidence` ficam de fora porque são
     * colunas `real` (float4) e a comparação de float não é confiável. Sem os
     * dois últimos, uma policy nova que reordenasse/alterasse a conclusão sobre
     * as MESMAS evidências seria tratada como replay e manteria um
     * `completed_at` (e um `validFrom`) que já não corresponde à conclusão
     * vigente. Comparar só o binding imutável faria o contrário: toda reexecução
     * sob a policy nova pareceria uma conclusão nova.
     */
    const previous = state.validation
    const previousOutcome = {
      ...previous,
      policyHash: previous.lastEvaluatedPolicyHash ?? previous.policyHash,
      scorerVersion: previous.lastEvaluatedScorerVersion ?? previous.scorerVersion,
    }
    const completedAt =
      // Replay do mesmo resultado terminal: preserva o `completed_at` original.
      previousOutcome.status === 'completed' &&
      previousOutcome.completedAt !== null &&
      !stillPartial &&
      decision.verdict === previousOutcome.verdict &&
      evidenceSetHash === previousOutcome.evidenceSetHash &&
      previousOutcome.policyHash === deps.policyHash &&
      previousOutcome.scorerVersion === SCORER_VERSION
        ? previousOutcome.completedAt
        : deps.clock.now()

    await updateValidationOutcome(tx, {
      validationId: input.validationId,
      stillPartial,
      verdict: decision.verdict,
      score,
      confidence: decision.confidence,
      evidenceSetHash,
      policyHash: deps.policyHash,
      scorerVersion: SCORER_VERSION,
      explanation: {
        summary: decision.explanation,
        code: explanationDetail.code,
        supporting_evidence: explanationDetail.supportingEvidenceIds,
        contradicting_evidence: explanationDetail.contradictingEvidenceIds,
      },
      completedAt,
    })

    // C1: mesma transação da nova conclusão. Se a revogação falhar, o novo
    // resultado NÃO é persistido — não existe janela com credencial ACTIVE
    // apontando para uma conclusão que já mudou.
    if (
      outcomeSupersedesCredentials(previousOutcome, {
        stillPartial,
        verdict: decision.verdict,
        evidenceSetHash,
        policyHash: deps.policyHash,
        scorerVersion: SCORER_VERSION,
      })
    ) {
      await supersedeIssuedCredentials(tx, input.tenantId, input.validationId)
    }

    const { blockedByQuota } = await emitOutcomeEvents(tx, {
      tenantId: input.tenantId,
      validationId: input.validationId,
      claimId,
      claimType,
      stillPartial,
      verdict: decision.verdict,
      // Mesma política de faturabilidade do fast path (ADR-0044 §3): timeout
      // de checker, fonte externa indisponível ou falha interna tornam a
      // conclusão não faturável. Considera APENAS os sinais desta execução
      // (T1 = newSignals, T2 = t2Signals): um timeout antigo do checker do
      // fast path (sinal herdado em `signalsAfterT1`) não torna não-faturável
      // uma conclusão bem-sucedida do deep.
      externalUnavailability: hasExternalUnavailability([...newSignals, ...t2Signals]),
      attemptId,
      attemptOwned,
      ...(deps.logger !== undefined ? { logger: deps.logger } : {}),
    })

    // Se a cota hard bloqueou o faturamento, a validação foi marcada como
    // blocked_quota dentro de emitOutcomeEvents. O processamento foi concluído
    // (mesmo que sem cobrança), então o status é 'blocked_quota' e não
    // 'completed' nem 'partial'.
    isCompleted = blockedByQuota ? 'blocked_quota' : !stillPartial ? 'completed' : 'partial'

    // Emissão automática de credencial para validações elegíveis.
    //
    // Roda na mesma transação da conclusão, mas dentro de um SAVEPOINT: a
    // emissão é best-effort e não pode abortar a validação já concluída. Sem o
    // savepoint, qualquer erro do Postgres durante a emissão abortaria a
    // transação inteira e o `catch` não conseguiria salvá-la (Postgres marca a
    // transação como failed). O savepoint isola a falha e preserva o commit da
    // validação/uso; a credencial pode ser reemitida depois pelo endpoint
    // manual, que é idempotente (`ensureFirstCredentialIssuance`).
    //
    // Requisitos de elegibilidade:
    //   - Validation status = 'completed' (não blocked_quota, não partial)
    //   - Veredito elegível (CONFIRMED_COMMERCIAL, SHARED_VIRTUAL, etc.)
    //   - Tenant tem chave de assinatura ativa
    //   - credentialIssuer configurado
    if (
      isCompleted === 'completed' &&
      isEligibleForCredential(decision.verdict) &&
      deps.credentialIssuer !== undefined
    ) {
      const credentialIssuer = deps.credentialIssuer
      try {
        await tx.transaction(async (savepoint) => {
          const signingKey = await loadActiveSigningKey(savepoint, input.tenantId)
          if (signingKey === null) return
          await issueCredential(savepoint, input.tenantId, input.validationId, {
            ...credentialIssuer,
            now: deps.clock.now,
          })
        })
      } catch (error) {
        deps.logger?.warn(
          { err: error, tenantId: input.tenantId, validationId: input.validationId },
          'automatic credential issuance failed; validation completion preserved',
        )
      }
    }

    return { score, decision, stillPartial: blockedByQuota ? false : stillPartial }
  })

  return {
    status: isCompleted,
    verdict: outcome.decision.verdict,
    confidence: outcome.decision.confidence,
    score: Math.tanh(outcome.score),
    explanation: outcome.decision.explanation,
    newSignals: newSignals.length + t2Signals.length,
    t2Signals: t2Signals.length,
  }
}

/**
 * Executa o deep path com a reserva de consumo/financeira feita ANTES dos
 * checkers. O `emitOutcomeEvents` reutiliza essa mesma reserva de forma
 * idempotente para confirmar ou liberar no resultado final.
 *
 * Se o processo falhar depois da reserva, o wrapper libera os fundos (quando a
 * reserva ainda estava ativa). Uma reserva previamente confirmada nunca é
 * liberada por um retry posterior.
 */
export const deepEnrich = async (deps: DeepEnrichDeps, input: DeepEnrichInput): Promise<DeepEnrichResult> => {
  const consumptionService = makeConsumptionService({
    db: deps.db,
    ...(deps.logger !== undefined ? { logger: deps.logger } : {}),
  })
  const attemptId = randomUUID()
  let reservation: ConsumptionReservationOutput
  try {
    reservation = await withTenant(deps.db, input.tenantId, (tx) =>
      consumptionService.reserveConsumption(
        {
          tenantId: input.tenantId,
          validationId: input.validationId,
          idempotencyKey: validationBillingKey(input.validationId),
          units: 1,
          attemptId,
        },
        tx,
      ),
    )
  } catch (error) {
    const denied =
      error instanceof ConsumptionServiceError &&
      (error.code === 'OVERAGE_NOT_ALLOWED' ||
        error.code === 'OVERAGE_ABOVE_COMMERCIAL_CEILING' ||
        error.code === 'OVERAGE_UNLIMITED_NOT_ALLOWED' ||
        error.code === 'INSUFFICIENT_WALLET_BALANCE')
    if (!denied) throw error

    // Admissão negada não é processamento pendente: persiste o bloqueio sem
    // executar checkers e devolve um resultado terminal ao worker.
    const state = await loadValidationState(deps.db, input.tenantId, input.validationId)
    const reason = error instanceof Error ? error.message : String(error)
    const denialPersisted = await withTenant(deps.db, input.tenantId, async (tx) => {
      // Uma negação antiga não pode sobrescrever uma conclusão mais recente
      // (ex.: outra tentativa já capturou após recarga do wallet). O evento de
      // bloqueio só é publicado se a transição realmente acontecer.
      const [blocked] = await tx
        .update(t.validation)
        .set({ status: 'blocked_quota', quotaBlockedReason: reason, completedAt: null })
        .where(
          and(eq(t.validation.validationId, input.validationId), sql`${t.validation.status} <> 'completed'`),
        )
        .returning({ validationId: t.validation.validationId })
      if (!blocked) return false
      // Invariante C1: ao deixar de estar concluída, a validação não pode
      // manter credenciais ativas emitidas pela conclusão anterior.
      await supersedeIssuedCredentials(tx, input.tenantId, input.validationId)
      const payload = {
        tenant_id: input.tenantId,
        validation_id: input.validationId,
        claim_id: null,
        claim_type: claimTypeOf(state.subject.docType),
        verdict: state.validation.verdict,
        quota_blocked_reason: reason,
      }
      const existing = await tx
        .select({ outboxId: t.outbox.outboxId })
        .from(t.outbox)
        .where(
          and(
            eq(t.outbox.aggregate, 'validation'),
            eq(t.outbox.aggregateId, input.validationId),
            eq(t.outbox.eventType, 'validation.blocked_quota'),
            sql`${t.outbox.payload} = ${JSON.stringify(payload)}::jsonb`,
          ),
        )
        .limit(1)
      if (existing.length === 0) {
        await tx.insert(t.outbox).values({
          aggregate: 'validation',
          aggregateId: input.validationId,
          eventType: 'validation.blocked_quota',
          payload,
        })
      }
      return true
    })
    if (!denialPersisted) {
      // Outra tentativa concluiu a validação enquanto esta era negada: o
      // chamador precisa distinguir "negação aplicada" de "tentativa
      // substituída", em vez de receber um terminal que não foi persistido.
      return {
        status: 'superseded',
        verdict: state.validation.verdict ?? 'INSUFFICIENT_EVIDENCE',
        confidence: 0,
        score: 0,
        explanation: 'Outra tentativa já concluiu esta validação; a negação de cota foi descartada',
        newSignals: 0,
        t2Signals: 0,
      }
    }
    return {
      status: 'blocked_quota',
      verdict: state.validation.verdict ?? 'INSUFFICIENT_EVIDENCE',
      confidence: 0,
      score: 0,
      explanation: reason,
      newSignals: 0,
      t2Signals: 0,
    }
  }

  // Reutiliza o token do proprietário ativo da reserva (retry/concorrência).
  // Nunca assume um token que o dono atual não reconheceria.
  const reservationAttemptId = reservation.attemptId ?? attemptId
  // Somente a tentativa proprietária pode LIBERAR a reserva. Um replay
  // concorrente compartilha o token para confirmar, mas uma falha dele não pode
  // devolver os fundos de uma execução que ainda está em andamento.
  const attemptOwned = reservation.attemptId === attemptId
  try {
    return await runDeepEnrich(deps, input, reservationAttemptId, attemptOwned)
  } catch (error) {
    if (attemptOwned && reservation.status === 'reserved') {
      try {
        await withTenant(deps.db, input.tenantId, (tx) =>
          consumptionService.releaseConsumption(
            {
              tenantId: input.tenantId,
              reservationId: reservation.reservationId,
              attemptId: reservationAttemptId,
              // Razão fixa: o motivo é persistido no ledger da wallet e exposto
              // pela API; mensagens de erro podem conter dados da validação.
              reason: 'falha na execução do deep enrich',
            },
            tx,
          ),
        )
      } catch (cleanupError) {
        deps.logger?.error(
          {
            event: 'consumption.financial.release_failed',
            tenantId: input.tenantId,
            validationId: input.validationId,
            original_error: error instanceof Error ? error.message : String(error),
            cleanup_error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
          },
          'deep enrich cleanup failed; original processing error preserved',
        )
      }
    }
    throw error
  }
}
