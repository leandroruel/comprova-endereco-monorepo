/**
 * Serviço central de consumo de uso excedente (Etapa 7, PR 4).
 *
 * Implementa o ciclo de vida de reservas de consumo:
 *   - reserveConsumption: reserva uma unidade antes da execução dos checkers
 *     (franquia ou excedente, conforme elegibilidade comercial do snapshot).
 *   - confirmConsumption: confirma o consumo após conclusão faturável da
 *     validação, associando o evento ao período original da reserva.
 *   - releaseConsumption: libera uma reserva quando a execução não resulta em
 *     consumo faturável.
 *   - reconcileConsumptionReservations: processa reservas antigas/ambíguas de
 *     forma idempotente e segura.
 *
 * Todo o cálculo de franquia e excedente é centralizado aqui, usando
 * exclusivamente o snapshot comercial da atribuição vigente (nunca o catálogo
 * atual) e o período de cobrança real da assinatura (nunca mês-calendário).
 *
 * Unidades de excedente também percorrem o ciclo financeiro no wallet:
 *   - reservam fundos antes da execução dos checkers;
 *   - capturam (débito definitivo) na confirmação faturável;
 *   - liberam os fundos em resultados não faturáveis.
 * Unidades de franquia NUNCA debitam wallet. O preço unitário vem
 * exclusivamente do snapshot comercial persistido (`pricePerValidationMicros`),
 * nunca do catálogo atual, e é tratado como inteiro em micros.
 */

import type { Db, DbTx } from '@comprova/db'
import * as t from '@comprova/db'
import {
  and,
  captureConsumptionWallet,
  eq,
  isNull,
  lt,
  releaseConsumptionWallet,
  reserveConsumptionWallet,
  sql,
} from '@comprova/db'
import { makeAssignmentService } from './assignment.service.js'
import { findActiveBillingPeriod, normalizeCommercialSnapshot } from '@comprova/db'
import { randomUUID } from 'node:crypto'
import type { Logger, Metrics } from '@comprova/observability'

export type ConsumptionBucket = 'included' | 'overage'

export type ConsumptionReservationStatus = 'reserved' | 'confirmed' | 'released' | 'expired' | 'ambiguous'

export type ConsumptionFinancialStatus =
  'not_required' | 'reserved' | 'captured' | 'released' | 'failed' | 'ambiguous'

export interface CommercialConditions {
  readonly eligibility: {
    readonly allowed: boolean
    readonly maxOverageUnits: number | null
  }
  readonly includedValidations: number
  readonly pricePerValidationMicros: number
  readonly currency: string
}

/** Estado financeiro apresentado junto com a reserva de consumo. */
export interface ConsumptionFinancialOutput {
  readonly financialOpId: string
  readonly status: ConsumptionFinancialStatus
  readonly amountMicros: number
  readonly unitPriceMicros: number
  readonly currency: string
  readonly usageEventId: string | null
  readonly failureReason: string | null
  readonly capturedAt: string | null
  readonly releasedAt: string | null
}

export interface ConsumptionReservationOutput {
  readonly reservationId: string
  readonly tenantId: string
  readonly validationId: string
  readonly billingPeriodId: string
  readonly billingPeriod: {
    readonly start: string
    readonly end: string
  } | null
  readonly idempotencyKey: string
  readonly bucket: ConsumptionBucket
  readonly units: number
  readonly status: ConsumptionReservationStatus
  readonly usageEventId: string | null
  readonly createdAt: string
  readonly updatedAt: string
  readonly confirmedAt: string | null
  readonly releasedAt: string | null
  readonly expiresAt: string
  readonly updatedBy: string | null
  /** Operação financeira de excedente; null quando a reserva é de franquia. */
  readonly financial: ConsumptionFinancialOutput | null
}

export interface ConsumptionReconciliationOutput {
  readonly confirmed: number
  readonly expired: number
  readonly ambiguous: number
  readonly processed: number
  readonly financialCaptured: number
  readonly financialReleased: number
  readonly financialAmbiguous: number
  readonly divergences: readonly {
    readonly type:
      | 'overage_without_financial_op'
      | 'confirmed_without_capture'
      | 'reserved_financial_without_active_reservation'
      | 'capture_with_reservation_not_confirmed'
      | 'duplicate_capture'
      | 'included_reservation_with_financial_op'
      | 'financial_settlement_failed'
    readonly reservationId: string | null
    readonly financialOpId: string | null
    readonly description: string
  }[]
}

export interface ConsumptionCalculationOutput {
  readonly tenantId: string
  readonly includedValidations: number
  readonly confirmedConsumption: number
  readonly reservedConsumption: number
  readonly confirmedOverage: number
  readonly reservedOverage: number
  readonly commercialEligibility: {
    readonly allowed: boolean
    readonly maxOverageUnits: number | null
  }
  readonly billingPeriod: {
    readonly start: string
    readonly end: string
  } | null
}

export interface ReserveConsumptionInput {
  readonly tenantId: string
  readonly validationId: string
  readonly idempotencyKey: string
  readonly units?: number
  readonly updatedBy?: string
}

export interface ConfirmConsumptionInput {
  readonly tenantId: string
  readonly reservationId: string
  readonly usageEventId: string
  readonly updatedBy?: string
}

export interface ReleaseConsumptionInput {
  readonly tenantId: string
  readonly reservationId: string
  readonly reason: string
  readonly updatedBy?: string
}

export type ConsumptionServiceErrorCode =
  | 'ORGANIZATION_NOT_FOUND'
  | 'PLAN_ASSIGNMENT_REQUIRED'
  | 'COMMERCIAL_SNAPSHOT_INVALID'
  | 'OVERAGE_NOT_ALLOWED'
  | 'OVERAGE_ABOVE_COMMERCIAL_CEILING'
  | 'OVERAGE_UNLIMITED_NOT_ALLOWED'
  | 'INSUFFICIENT_WALLET_BALANCE'
  | 'FINANCIAL_OPERATION_AMBIGUOUS'
  | 'RESERVATION_NOT_FOUND'
  | 'RESERVATION_ALREADY_CONFIRMED'
  | 'RESERVATION_ALREADY_EXPIRED'
  | 'RESERVATION_ALREADY_AMBIGUOUS'
  | 'NO_BILLING_PERIOD'
  | 'UNASSIGNED_CONSUMPTION'
  | 'INVALID_INPUT'

export class ConsumptionServiceError extends Error {
  constructor(
    public readonly code: ConsumptionServiceErrorCode,
    message: string,
    public readonly status: 400 | 402 | 403 | 404 | 409 = 400,
  ) {
    super(message)
    this.name = 'ConsumptionServiceError'
  }
}

const DEFAULT_BUCKET: ConsumptionBucket = 'included'
const DEFAULT_UNITS = 1
const RESERVATION_TTL_MS = 30 * 60 * 1000 // 30 minutos

const normalizeBucket = (value: string): ConsumptionBucket => (value === 'overage' ? 'overage' : 'included')

/**
 * Lê e valida as condições comerciais do snapshot. V1 é normalizado
 * conservadoramente. Dados ausentes ou inválidos nunca concedem elegibilidade.
 */
const readCommercialConditionsFromSnapshot = (snapshotValue: unknown): CommercialConditions | null => {
  if (typeof snapshotValue !== 'object' || snapshotValue === null || Array.isArray(snapshotValue)) {
    return null
  }
  const version = (snapshotValue as { version?: unknown }).version
  if (version !== 1 && version !== 2) {
    return null
  }
  try {
    const snapshot = normalizeCommercialSnapshot(snapshotValue as t.CommercialPlanSnapshot)
    if (
      !Number.isInteger(snapshot.includedValidations) ||
      snapshot.includedValidations < 0 ||
      typeof snapshot.overageAllowed !== 'boolean' ||
      (snapshot.maxOverageUnits !== null &&
        (!Number.isInteger(snapshot.maxOverageUnits) || snapshot.maxOverageUnits < 0)) ||
      !Number.isSafeInteger(snapshot.pricePerValidationMicros) ||
      snapshot.pricePerValidationMicros < 0 ||
      typeof snapshot.currency !== 'string' ||
      snapshot.currency.trim() === ''
    ) {
      return null
    }
    return {
      eligibility: {
        allowed: snapshot.overageAllowed,
        maxOverageUnits: snapshot.maxOverageUnits,
      },
      includedValidations: snapshot.includedValidations,
      pricePerValidationMicros: snapshot.pricePerValidationMicros,
      currency: snapshot.currency,
    }
  } catch {
    return null
  }
}

/**
 * Cria a reserva se ainda não existir (idempotente por idempotency_key) e
 * retorna a linha existente ou criada.
 */
const ensureReservation = async (
  c: DbTx,
  input: {
    readonly tenantId: string
    readonly validationId: string
    readonly billingPeriodId: string
    readonly idempotencyKey: string
    readonly bucket: ConsumptionBucket
    readonly units: number
    readonly expiresAt: Date
  },
): Promise<t.TenantConsumptionReservation> => {
  const [existing] = await c
    .select()
    .from(t.tenantConsumptionReservation)
    .where(
      and(
        eq(t.tenantConsumptionReservation.tenantId, input.tenantId),
        eq(t.tenantConsumptionReservation.idempotencyKey, input.idempotencyKey),
      ),
    )
    .limit(1)

  // Uma reserva liberada precisa seguir para o caminho de reabertura abaixo,
  // onde bucket e unidades são revalidados. Retorná-la aqui preservaria uma
  // classificação antiga de excedente mesmo quando a franquia foi reaberta.
  if (existing && existing.status !== 'released') return existing

  // Verifica se já existe uma reserva para a validação (independente da
  // idempotency_key). Se existir e estiver liberada, reabre-a em vez de
  // inserir uma nova linha (a constraint única é por validação).
  const [existingForValidation] = await c
    .select()
    .from(t.tenantConsumptionReservation)
    .where(
      and(
        eq(t.tenantConsumptionReservation.tenantId, input.tenantId),
        eq(t.tenantConsumptionReservation.validationId, input.validationId),
      ),
    )
    .limit(1)

  if (existingForValidation) {
    if (existingForValidation.status === 'released') {
      // Reabre a reserva liberada: volta para `reserved` com nova expiração.
      const [reopened] = await c
        .update(t.tenantConsumptionReservation)
        .set({
          status: 'reserved',
          bucket: input.bucket,
          units: input.units,
          expiresAt: input.expiresAt,
          releasedAt: null,
          releaseReason: null,
          updatedAt: new Date(),
          updatedBy: null,
        })
        .where(eq(t.tenantConsumptionReservation.reservationId, existingForValidation.reservationId))
        .returning()
      if (!reopened) {
        throw new ConsumptionServiceError(
          'INVALID_INPUT',
          'Não foi possível reabrir a reserva de consumo',
          409,
        )
      }
      return reopened
    }
    // Se já existe (confirmed/reserved/expired/ambiguous), retorna a existente.
    return existingForValidation
  }

  try {
    const [inserted] = await c
      .insert(t.tenantConsumptionReservation)
      .values({
        tenantId: input.tenantId,
        validationId: input.validationId,
        billingPeriodId: input.billingPeriodId,
        idempotencyKey: input.idempotencyKey,
        bucket: input.bucket,
        units: input.units,
        status: 'reserved',
        expiresAt: input.expiresAt,
      })
      .returning()

    if (!inserted) {
      throw new ConsumptionServiceError('INVALID_INPUT', 'Não foi possível criar a reserva de consumo', 409)
    }
    return inserted
  } catch (error) {
    // Violação de constraint única: outra requisição já criou a reserva para
    // a mesma validação (constraint `(tenant_id, validation_id)`). Trata como
    // replay idempotente: busca a reserva existente por validation_id em vez
    // de idempotency_key, pois a constraint é por validação, não por chave.
    const errorMessage = error instanceof Error ? error.message : String(error)
    if (
      errorMessage.includes('uq_tenant_consumption_reservation_validation') ||
      errorMessage.includes('duplicate key')
    ) {
      const [replay] = await c
        .select()
        .from(t.tenantConsumptionReservation)
        .where(
          and(
            eq(t.tenantConsumptionReservation.tenantId, input.tenantId),
            eq(t.tenantConsumptionReservation.validationId, input.validationId),
          ),
        )
        .limit(1)
      if (replay) return replay
    }
    throw error
  }
}

/**
 * Calcula o estado atual de consumo do período: confirmado, reservado e
 * excedentes. Usado para validar se há franquia/excedente disponível.
 */
const calculateConsumption = async (
  c: DbTx,
  tenantId: string,
  billingPeriodId: string,
  includedValidations: number,
  eligibility: { readonly allowed: boolean; readonly maxOverageUnits: number | null },
): Promise<ConsumptionCalculationOutput> => {
  // Busca o período para retornar bounds na saída.
  const [period] = await c
    .select()
    .from(t.tenantBillingPeriod)
    .where(and(eq(t.tenantBillingPeriod.id, billingPeriodId), eq(t.tenantBillingPeriod.tenantId, tenantId)))
    .limit(1)

  // Snapshot único de consumo confirmado e reservado no período, calculado em
  // uma única consulta SQL para evitar que uma transição concorrente faça uma
  // unidade desaparecer temporariamente dos dois totais (ex.: reserva
  // confirmada entre as duas queries).
  const [snapshot] = await c.execute<{
    confirmed: number | string | null
    reserved: number | string | null
  }>(sql`
    SELECT
      (SELECT COALESCE(SUM(units), 0) FROM usage_event
       WHERE tenant_id = ${tenantId}
         AND billing_period_id = ${billingPeriodId}
         AND billable = true
         AND validation_id IS NOT NULL) AS confirmed,
      (SELECT COALESCE(SUM(units), 0) FROM tenant_consumption_reservation
       WHERE tenant_id = ${tenantId}
         AND billing_period_id = ${billingPeriodId}
         AND status = 'reserved'
         AND validation_id IS NOT NULL) AS reserved
  `)
  const confirmedConsumption = Number(snapshot?.confirmed ?? 0)
  const reservedConsumption = Number(snapshot?.reserved ?? 0)

  // Excedente comprometido = (confirmado + reservado) acima da franquia.
  // Não usa apenas `reservedOverage`, pois isso subestima o excedente quando
  // há consumo confirmado excedente. A unidade confirmada não volta a contar
  // como reserva pendente (status muda para `confirmed`), então precisamos
  // considerar o total comprometido, não só o que está reservado agora.
  const committedTotal = confirmedConsumption + reservedConsumption
  const committedOverage = Math.max(0, committedTotal - includedValidations)

  return {
    tenantId,
    includedValidations,
    confirmedConsumption,
    reservedConsumption,
    confirmedOverage: Math.max(0, confirmedConsumption - includedValidations),
    reservedOverage: committedOverage,
    commercialEligibility: eligibility,
    billingPeriod: period
      ? { start: period.periodStart.toISOString(), end: period.periodEnd.toISOString() }
      : null,
  }
}

/**
 * Apresenta uma linha persistida como saída tipada.
 * Busca o período de cobrança real do banco para retornar start/end corretos.
 */
async function presentReservation(
  c: DbTx,
  reservation: t.TenantConsumptionReservation,
  period?: t.TenantBillingPeriod,
): Promise<ConsumptionReservationOutput> {
  let periodRow = period
  if (!periodRow) {
    const [found] = await c
      .select()
      .from(t.tenantBillingPeriod)
      .where(eq(t.tenantBillingPeriod.id, reservation.billingPeriodId))
      .limit(1)
    periodRow = found
  }

  const [financialOp] = await c
    .select()
    .from(t.tenantConsumptionFinancialOp)
    .where(
      and(
        eq(t.tenantConsumptionFinancialOp.tenantId, reservation.tenantId),
        eq(t.tenantConsumptionFinancialOp.reservationId, reservation.reservationId),
      ),
    )
    .limit(1)

  return {
    reservationId: reservation.reservationId,
    tenantId: reservation.tenantId,
    validationId: reservation.validationId,
    billingPeriodId: reservation.billingPeriodId,
    billingPeriod: periodRow
      ? {
          start: periodRow.periodStart.toISOString(),
          end: periodRow.periodEnd.toISOString(),
        }
      : null,
    idempotencyKey: reservation.idempotencyKey,
    bucket: normalizeBucket(reservation.bucket),
    units: reservation.units,
    status: normalizeStatus(reservation.status),
    usageEventId: reservation.usageEventId ?? null,
    createdAt: reservation.createdAt.toISOString(),
    updatedAt: reservation.updatedAt.toISOString(),
    confirmedAt: reservation.confirmedAt?.toISOString() ?? null,
    releasedAt: reservation.releasedAt?.toISOString() ?? null,
    expiresAt: reservation.expiresAt.toISOString(),
    updatedBy: reservation.updatedBy ?? null,
    financial: financialOp
      ? {
          financialOpId: financialOp.financialOpId,
          status: financialOp.status,
          amountMicros: financialOp.amountMicros,
          unitPriceMicros: financialOp.unitPriceMicros,
          currency: financialOp.currency,
          usageEventId: financialOp.usageEventId ?? null,
          failureReason: financialOp.failureReason ?? null,
          capturedAt: financialOp.capturedAt?.toISOString() ?? null,
          releasedAt: financialOp.releasedAt?.toISOString() ?? null,
        }
      : null,
  }
}

function normalizeStatus(value: string): ConsumptionReservationStatus {
  return value as ConsumptionReservationStatus
}

export interface ConsumptionServiceDeps {
  readonly db: Db
  readonly logger?: Logger
  readonly metrics?: Pick<Metrics, 'consumptionFinancialOperations'>
}

export const makeConsumptionService = (deps: ConsumptionServiceDeps) => {
  const { db, logger, metrics } = deps

  const observeFinancial = (
    operation: 'reserve' | 'capture' | 'release' | 'reconcile',
    outcome: string,
    fields: Record<string, unknown> = {},
    level: 'info' | 'warn' | 'error' = 'info',
  ): void => {
    metrics?.consumptionFinancialOperations.labels(operation, outcome).inc()
    logger?.[level](
      { event: `consumption.financial.${operation}`, outcome, ...fields },
      `consumption financial ${operation}: ${outcome}`,
    )
  }

  // ==========================================================================
  // Ciclo financeiro da reserva de excedente (wallet + ledger)
  // ==========================================================================

  const findFinancialOp = async (
    c: DbTx,
    tenantId: string,
    reservationId: string,
  ): Promise<t.TenantConsumptionFinancialOp | undefined> => {
    const [op] = await c
      .select()
      .from(t.tenantConsumptionFinancialOp)
      .where(
        and(
          eq(t.tenantConsumptionFinancialOp.tenantId, tenantId),
          eq(t.tenantConsumptionFinancialOp.reservationId, reservationId),
        ),
      )
      .limit(1)
    return op
  }

  /**
   * Calcula o valor da operação financeira em micros.
   *
   * O preço é o do snapshot comercial persistido. Um preço zero é válido e
   * significa excedente sem cobrança (nunca inventamos um preço de catálogo).
   */
  const computeFinancialAmountMicros = (units: number, unitPriceMicros: number): number => {
    if (!Number.isSafeInteger(unitPriceMicros) || unitPriceMicros < 0) {
      throw new ConsumptionServiceError(
        'COMMERCIAL_SNAPSHOT_INVALID',
        'O snapshot comercial não define um preço de excedente válido',
        409,
      )
    }
    const amountMicros = units * unitPriceMicros
    if (!Number.isSafeInteger(amountMicros) || amountMicros < 0) {
      throw new ConsumptionServiceError(
        'INVALID_INPUT',
        'O valor financeiro da reserva excede o limite representável',
        400,
      )
    }
    return amountMicros
  }

  /**
   * Registra uma falha de reserva financeira e devolve o erro de negócio
   * correspondente. Não executa débito nem deixa saldo negativo.
   */
  const failFinancialReservation = async (
    c: DbTx,
    op: t.TenantConsumptionFinancialOp,
    reason: string,
  ): Promise<never> => {
    observeFinancial(
      'reserve',
      reason,
      { tenantId: op.tenantId, validationId: op.validationId, financialOpId: op.financialOpId },
      'warn',
    )
    await c
      .update(t.tenantConsumptionFinancialOp)
      .set({
        status: 'failed',
        failureReason: reason,
        updatedAt: new Date(),
      })
      .where(eq(t.tenantConsumptionFinancialOp.financialOpId, op.financialOpId))
    throw new ConsumptionServiceError(
      'INSUFFICIENT_WALLET_BALANCE',
      `Saldo insuficiente no wallet para reservar o excedente (${reason})`,
      402,
    )
  }

  /** Tenta reservar os fundos da operação (estado released/failed → reserved). */
  const attemptFinancialReserve = async (
    c: DbTx,
    op: t.TenantConsumptionFinancialOp,
    reason = 'reserva de excedente antes da execução',
  ): Promise<t.TenantConsumptionFinancialOp> => {
    const attempt = op.reserveAttempts + 1
    const idempotencyKey = `consumption-reserve:${op.financialOpId}:${attempt}`
    const result = await reserveConsumptionWallet(c, {
      amountMicros: op.amountMicros,
      reservationId: op.reservationId,
      idempotencyKey,
      reason,
      metadata: {
        financial_op_id: op.financialOpId,
        validation_id: op.validationId,
        billing_period_id: op.billingPeriodId,
        units: op.units,
        unit_price_micros: op.unitPriceMicros,
      },
    })

    if (result.status === 'skipped') {
      return failFinancialReservation(c, op, result.reason)
    }

    const [updated] = await c
      .update(t.tenantConsumptionFinancialOp)
      .set({
        status: 'reserved',
        reserveAttempts: attempt,
        reserveLedgerEntryId: result.entryId,
        reserveIdempotencyKey: idempotencyKey,
        failureReason: null,
        updatedAt: new Date(),
      })
      .where(eq(t.tenantConsumptionFinancialOp.financialOpId, op.financialOpId))
      .returning()
    if (!updated) {
      throw new ConsumptionServiceError(
        'INVALID_INPUT',
        'Não foi possível atualizar a operação financeira da reserva',
        409,
      )
    }
    observeFinancial('reserve', result.status, {
      tenantId: op.tenantId,
      validationId: op.validationId,
      financialOpId: op.financialOpId,
    })
    return updated
  }

  /** Libera os fundos de uma operação. Nunca libera uma captura. */
  const releaseFinancialOp = async (
    c: DbTx,
    op: t.TenantConsumptionFinancialOp,
    reason: string,
  ): Promise<t.TenantConsumptionFinancialOp> => {
    if (op.status === 'released') return op
    if (op.status === 'captured') {
      throw new ConsumptionServiceError(
        'RESERVATION_ALREADY_CONFIRMED',
        'Não é possível liberar uma operação financeira já capturada',
        409,
      )
    }
    if (op.status === 'ambiguous') {
      throw new ConsumptionServiceError(
        'FINANCIAL_OPERATION_AMBIGUOUS',
        'A operação financeira está marcada como ambígua e requer revisão manual',
        409,
      )
    }
    if (op.status === 'not_required') {
      // Não há fundos a devolver nem transição financeira necessária. Em
      // particular, não podemos mudar para `released`: a constraint exige
      // amount_micros = 0 somente em `not_required`.
      return op
    }
    if (op.status === 'failed') {
      const [updated] = await c
        .update(t.tenantConsumptionFinancialOp)
        .set({
          status: 'released',
          releasedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(t.tenantConsumptionFinancialOp.financialOpId, op.financialOpId))
        .returning()
      observeFinancial('release', 'released', {
        tenantId: op.tenantId,
        validationId: op.validationId,
        financialOpId: op.financialOpId,
      })
      return updated ?? op
    }

    const attempt = op.releaseAttempts + 1
    const idempotencyKey = `consumption-release:${op.financialOpId}:${attempt}`
    const result = await releaseConsumptionWallet(c, {
      amountMicros: op.amountMicros,
      reservationId: op.reservationId,
      idempotencyKey,
      reason,
      metadata: {
        financial_op_id: op.financialOpId,
        validation_id: op.validationId,
        billing_period_id: op.billingPeriodId,
        units: op.units,
        unit_price_micros: op.unitPriceMicros,
      },
    })

    if (result.status === 'skipped') {
      if (result.reason === 'already_captured') {
        throw new ConsumptionServiceError(
          'RESERVATION_ALREADY_CONFIRMED',
          'Não é possível liberar uma operação financeira já capturada',
          409,
        )
      }
      observeFinancial(
        'release',
        'ambiguous',
        {
          tenantId: op.tenantId,
          validationId: op.validationId,
          financialOpId: op.financialOpId,
          reason: result.reason,
        },
        'error',
      )
      await c
        .update(t.tenantConsumptionFinancialOp)
        .set({
          status: 'ambiguous',
          failureReason: result.reason,
          updatedAt: new Date(),
        })
        .where(eq(t.tenantConsumptionFinancialOp.financialOpId, op.financialOpId))
      throw new ConsumptionServiceError(
        'FINANCIAL_OPERATION_AMBIGUOUS',
        `Não foi possível liberar a reserva financeira (${result.reason})`,
        409,
      )
    }

    const [updated] = await c
      .update(t.tenantConsumptionFinancialOp)
      .set({
        status: 'released',
        releaseAttempts: attempt,
        releaseLedgerEntryId: result.entryId,
        releaseIdempotencyKey: idempotencyKey,
        releasedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(t.tenantConsumptionFinancialOp.financialOpId, op.financialOpId))
      .returning()
    observeFinancial('release', result.status, {
      tenantId: op.tenantId,
      validationId: op.validationId,
      financialOpId: op.financialOpId,
    })
    return updated ?? op
  }

  /** Captura os fundos da operação. Reabre uma liberação antes de capturar. */
  const captureFinancialOp = async (
    c: DbTx,
    op: t.TenantConsumptionFinancialOp,
    params: { readonly usageEventId: string | null; readonly actor?: string },
  ): Promise<t.TenantConsumptionFinancialOp> => {
    if (op.status === 'captured') {
      if (op.usageEventId === null && params.usageEventId !== null) {
        const [updated] = await c
          .update(t.tenantConsumptionFinancialOp)
          .set({ usageEventId: params.usageEventId, updatedAt: new Date() })
          .where(eq(t.tenantConsumptionFinancialOp.financialOpId, op.financialOpId))
          .returning()
        return updated ?? op
      }
      return op
    }
    if (op.status === 'ambiguous') {
      throw new ConsumptionServiceError(
        'FINANCIAL_OPERATION_AMBIGUOUS',
        'A operação financeira está marcada como ambígua e requer revisão manual',
        409,
      )
    }
    if (op.status === 'not_required') {
      const [updated] = await c
        .update(t.tenantConsumptionFinancialOp)
        .set({
          usageEventId: params.usageEventId,
          updatedAt: new Date(),
        })
        .where(eq(t.tenantConsumptionFinancialOp.financialOpId, op.financialOpId))
        .returning()
      return updated ?? op
    }

    let current = op
    if (current.status === 'released' || current.status === 'failed') {
      current = await attemptFinancialReserve(c, current, 're-reserva antes da captura do excedente')
    }

    const idempotencyKey = `consumption-capture:${current.financialOpId}`
    const result = await captureConsumptionWallet(c, {
      amountMicros: current.amountMicros,
      reservationId: current.reservationId,
      idempotencyKey,
      reason: 'captura de excedente confirmado',
      metadata: {
        financial_op_id: current.financialOpId,
        validation_id: current.validationId,
        usage_event_id: params.usageEventId,
        billing_period_id: current.billingPeriodId,
        units: current.units,
        unit_price_micros: current.unitPriceMicros,
      },
    })

    if (result.status === 'skipped') {
      observeFinancial(
        'capture',
        'ambiguous',
        {
          tenantId: current.tenantId,
          validationId: current.validationId,
          financialOpId: current.financialOpId,
          reason: result.reason,
        },
        'error',
      )
      await c
        .update(t.tenantConsumptionFinancialOp)
        .set({
          status: 'ambiguous',
          failureReason: result.reason,
          updatedAt: new Date(),
        })
        .where(eq(t.tenantConsumptionFinancialOp.financialOpId, current.financialOpId))
      throw new ConsumptionServiceError(
        'FINANCIAL_OPERATION_AMBIGUOUS',
        `Não foi possível capturar a reserva financeira (${result.reason})`,
        409,
      )
    }

    const [updated] = await c
      .update(t.tenantConsumptionFinancialOp)
      .set({
        status: 'captured',
        captureLedgerEntryId: result.entryId,
        captureIdempotencyKey: idempotencyKey,
        usageEventId: params.usageEventId,
        capturedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(t.tenantConsumptionFinancialOp.financialOpId, current.financialOpId))
      .returning()
    observeFinancial('capture', result.status, {
      tenantId: current.tenantId,
      validationId: current.validationId,
      financialOpId: current.financialOpId,
      usageEventId: params.usageEventId,
    })
    return updated ?? current
  }

  /**
   * Garante que a reserva de excedente tenha uma operação financeira ativa.
   *
   * - Franquia: libera qualquer operação residual e não cria nada.
   * - Excedente com preço zero no snapshot: cria/retorna `not_required`.
   * - Excedente com preço positivo: reserva fundos (ou reabre uma liberação).
   *
   * O preço é congelado na criação da operação; mudanças posteriores no
   * snapshot não reescrevem uma operação existente.
   */
  const ensureFinancialReservation = async (
    c: DbTx,
    params: {
      readonly tenantId: string
      readonly reservationId: string
      readonly validationId: string
      readonly billingPeriodId: string
      readonly units: number
      readonly bucket: ConsumptionBucket
      readonly conditions: CommercialConditions
    },
  ): Promise<t.TenantConsumptionFinancialOp | null> => {
    const existing = await findFinancialOp(c, params.tenantId, params.reservationId)

    if (params.bucket !== 'overage') {
      if (existing && existing.status === 'reserved') {
        await releaseFinancialOp(c, existing, 'reserva reclassificada para franquia')
      }
      return existing ?? null
    }

    if (existing) {
      if (existing.status === 'ambiguous') {
        throw new ConsumptionServiceError(
          'FINANCIAL_OPERATION_AMBIGUOUS',
          'A operação financeira da reserva está ambígua e requer revisão manual',
          409,
        )
      }
      if (
        existing.status === 'captured' ||
        existing.status === 'not_required' ||
        existing.status === 'reserved'
      ) {
        return existing
      }
      return attemptFinancialReserve(c, existing)
    }

    const unitPriceMicros = params.conditions.pricePerValidationMicros
    const amountMicros = computeFinancialAmountMicros(params.units, unitPriceMicros)
    const financialOpId = randomUUID()
    const status: t.TenantConsumptionFinancialOp['status'] = amountMicros === 0 ? 'not_required' : 'failed'

    const [inserted] = await c
      .insert(t.tenantConsumptionFinancialOp)
      .values({
        financialOpId,
        tenantId: params.tenantId,
        reservationId: params.reservationId,
        validationId: params.validationId,
        billingPeriodId: params.billingPeriodId,
        bucket: 'overage',
        units: params.units,
        unitPriceMicros,
        amountMicros,
        currency: params.conditions.currency,
        status,
        reserveIdempotencyKey: `consumption-reserve:${financialOpId}:0`,
        failureReason: amountMicros === 0 ? null : 'reserva pendente',
        metadata: {
          source: 'consumption.service',
          snapshot_version: 2,
        },
      })
      .onConflictDoNothing()
      .returning()

    const op = inserted ?? (await findFinancialOp(c, params.tenantId, params.reservationId))
    if (!op) {
      throw new ConsumptionServiceError(
        'INVALID_INPUT',
        'Não foi possível criar a operação financeira da reserva',
        409,
      )
    }
    if (op.status === 'not_required') return op
    return attemptFinancialReserve(c, op)
  }

  /** Captura a operação financeira existente, se houver (replay idempotente). */
  const captureExistingFinancial = async (
    c: DbTx,
    reservation: t.TenantConsumptionReservation,
    usageEventId: string | null,
  ): Promise<boolean> => {
    const op = await findFinancialOp(c, reservation.tenantId, reservation.reservationId)
    if (reservation.bucket !== 'overage') {
      // Uma reserva reclassificada para franquia nunca captura a antiga
      // operação de excedente. Saldos ainda reservados são devolvidos; uma
      // captura divergente exige análise e nunca é estornada silenciosamente.
      if (op?.status === 'captured') {
        throw new ConsumptionServiceError(
          'FINANCIAL_OPERATION_AMBIGUOUS',
          'Existe captura financeira associada a uma reserva de franquia',
          409,
        )
      }
      if (op && (op.status === 'reserved' || op.status === 'failed')) {
        await releaseFinancialOp(c, op, 'reserva confirmada como franquia')
      }
      return true
    }
    if (!op) return false
    await captureFinancialOp(c, op, { usageEventId })
    return true
  }

  /** Libera a operação financeira existente, se houver. */
  const releaseExistingFinancial = async (
    c: DbTx,
    tenantId: string,
    reservationId: string,
    reason: string,
  ): Promise<void> => {
    const op = await findFinancialOp(c, tenantId, reservationId)
    if (!op) return
    await releaseFinancialOp(c, op, reason)
  }

  /**
   * Reserva uma unidade de consumo antes da execução dos checkers.
   *
   * Reserva antes da execução para evitar que duas requisições simultâneas
   * consumam a mesma unidade de franquia ou excedente. A confirmação ocorre
   * apenas após a conclusão faturável da validação.
   *
   * @throws ConsumptionServiceError quando as condições comerciais não
   *   permitem a reserva (excedente não permitido, acima do teto, etc.).
   */
  const reserveConsumption = async (
    input: ReserveConsumptionInput,
    tx?: DbTx,
  ): Promise<ConsumptionReservationOutput> => {
    if (tx) {
      return runReserve(tx, input)
    }
    return db.transaction(async (c) => {
      return runReserve(c, input)
    })

    async function runReserve(
      c: DbTx,
      input: ReserveConsumptionInput,
    ): Promise<ConsumptionReservationOutput> {
      // Lock do tenant para serializar reservas concorrentes.
      await c.execute(sql`SELECT 1 FROM tenant WHERE tenant_id = ${input.tenantId} FOR UPDATE`)

      const [tenantRow] = await c
        .select({ tenantId: t.tenant.tenantId })
        .from(t.tenant)
        .where(eq(t.tenant.tenantId, input.tenantId))
        .limit(1)
      if (!tenantRow) {
        throw new ConsumptionServiceError('ORGANIZATION_NOT_FOUND', 'Organização não encontrada', 404)
      }

      // === Resolve replay primeiro: se já existe reserva para a validação,
      // retorna-a com o validationId original (não gera novo UUID).
      const [existingReservation] = await c
        .select()
        .from(t.tenantConsumptionReservation)
        .where(
          and(
            eq(t.tenantConsumptionReservation.tenantId, input.tenantId),
            eq(t.tenantConsumptionReservation.validationId, input.validationId),
          ),
        )
        .limit(1)

      // Reserva já confirmada: replay puro, não consome nova unidade.
      if (existingReservation?.status === 'confirmed') {
        return presentReservation(c, existingReservation)
      }
      // Reserva ativa (`reserved`): replay puro, reutiliza a mesma reserva.
      if (existingReservation?.status === 'reserved') {
        return presentReservation(c, existingReservation)
      }
      // Reserva expirada: não pode ser reaberta sem nova autorização.
      if (existingReservation?.status === 'expired') {
        throw new ConsumptionServiceError(
          'RESERVATION_ALREADY_EXPIRED',
          'A reserva expirou; é necessária uma nova autorização',
          409,
        )
      }
      // Reserva ambígua: não pode ser confirmada sem revisão manual.
      if (existingReservation?.status === 'ambiguous') {
        throw new ConsumptionServiceError(
          'RESERVATION_ALREADY_AMBIGUOUS',
          'A reserva está marcada como ambígua e requer revisão manual',
          409,
        )
      }

      // Atribuição comercial vigente + snapshot.
      const assignmentService = makeAssignmentService({ db })
      const active = await assignmentService.getActiveAssignmentForUpdate(input.tenantId, c)
      if (!active) {
        throw new ConsumptionServiceError(
          'PLAN_ASSIGNMENT_REQUIRED',
          'A organização não possui uma atribuição comercial vigente',
          409,
        )
      }

      const conditions = readCommercialConditionsFromSnapshot(active.assignment.commercialSnapshot)
      if (!conditions) {
        throw new ConsumptionServiceError(
          'COMMERCIAL_SNAPSHOT_INVALID',
          'Não foi possível determinar as condições comerciais da organização',
          409,
        )
      }

      // Configurações de excedente do tenant (opt-in). Sobrescreve/restringe
      // a elegibilidade do snapshot: se o tenant não habilitou excedente, nunca
      // se reserva em overage, independentemente do snapshot.
      const [settingsRow] = await c
        .select({
          overageEnabled: t.tenantBillingSettings.overageEnabled,
          overageLimitAdditional: t.tenantBillingSettings.overageLimitAdditional,
        })
        .from(t.tenantBillingSettings)
        .where(eq(t.tenantBillingSettings.tenantId, input.tenantId))
        .limit(1)
      const overageEnabledByTenant = settingsRow?.overageEnabled ?? false
      const overageLimitAdditional = settingsRow?.overageLimitAdditional ?? null

      const units = input.units ?? DEFAULT_UNITS
      if (!Number.isSafeInteger(units) || units <= 0) {
        throw new ConsumptionServiceError('INVALID_INPUT', 'As unidades devem ser um inteiro positivo', 400)
      }

      // Período de cobrança vigente.
      const now = new Date()
      const period = await findActiveBillingPeriod(c, input.tenantId, now)
      if (!period) {
        throw new ConsumptionServiceError(
          'NO_BILLING_PERIOD',
          'Não há período de cobrança vigente para reservar consumo',
          409,
        )
      }

      // Determina o bucket com base nas condições comerciais e estado atual.
      let bucket: ConsumptionBucket = DEFAULT_BUCKET

      // Para reservas liberadas, usa o período ORIGINAL da reserva para
      // calcular consumo e decidir o bucket. O período da reserva nunca muda
      // após a criação, mesmo em rollover de ciclo.
      const periodIdForCalculation = existingReservation?.billingPeriodId ?? period.id

      // Consumo já confirmado e reservado no período.
      const calculation = await calculateConsumption(
        c,
        input.tenantId,
        periodIdForCalculation,
        conditions.includedValidations,
        conditions.eligibility,
      )
      const commercialEligibility = conditions.eligibility

      // Calcula franquia restante primeiro, depois decide se usa overage.
      const committedIncluded = calculation.confirmedConsumption + calculation.reservedConsumption
      const remainingFranquia = Math.max(0, conditions.includedValidations - committedIncluded)
      // Em reservas com múltiplas unidades, somente a parcela acima da
      // franquia é limitada/cobrada como excedente. A reserva de consumo
      // mantém `units` total; a operação financeira usa `overageUnits`.
      const overageUnits = Math.max(0, units - remainingFranquia)

      // Limite efetivo de excedente: o mais restritivo entre o teto comercial
      // do snapshot e o limite adicional configurado no tenant. Calculado
      // antes do bucket para que esteja disponível tanto para a autorização
      // quanto para a revalidação de reservas liberadas.
      const snapshotMaxOverage = commercialEligibility.maxOverageUnits
      let effectiveMaxOverage: number | null = null
      if (snapshotMaxOverage !== null && overageLimitAdditional !== null) {
        effectiveMaxOverage = Math.min(snapshotMaxOverage, overageLimitAdditional)
      } else if (snapshotMaxOverage !== null) {
        effectiveMaxOverage = snapshotMaxOverage
      } else if (overageLimitAdditional !== null) {
        effectiveMaxOverage = overageLimitAdditional
      }
      // effectiveMaxOverage === null → ilimitado

      if (units <= remainingFranquia) {
        bucket = 'included'
      } else {
        // Franquia esgotada: precisa de excedente.
        // O tenant deve ter optado por excedente (overage_enabled) e o
        // snapshot deve permitir. Usa o mais restritivo entre o teto do
        // snapshot e o limite adicional do tenant.
        if (!overageEnabledByTenant || !commercialEligibility.allowed) {
          throw new ConsumptionServiceError(
            'OVERAGE_NOT_ALLOWED',
            'O plano atribuído à organização não permite uso excedente',
            403,
          )
        }

        if (effectiveMaxOverage !== null) {
          const committedOverage = calculation.reservedOverage
          if (committedOverage + overageUnits > effectiveMaxOverage) {
            throw new ConsumptionServiceError(
              'OVERAGE_ABOVE_COMMERCIAL_CEILING',
              `O limite adicional excede o teto comercial efetivo (${effectiveMaxOverage})`,
              409,
            )
          }
        }
        bucket = 'overage'
      }

      // Se a reserva existente estava liberada, precisamos revalidar
      // capacidade antes de reabri-la. A liberação não garante que ainda haja
      // franquia ou excedente disponível para esta operação.
      if (existingReservation?.status === 'released') {
        if (bucket === 'included' && remainingFranquia < units) {
          throw new ConsumptionServiceError(
            'OVERAGE_NOT_ALLOWED',
            'Não há franquia disponível para reabrir esta reserva',
            403,
          )
        }
        if (bucket === 'overage') {
          const committedOverage = calculation.reservedOverage
          if (effectiveMaxOverage !== null && committedOverage + overageUnits > effectiveMaxOverage) {
            throw new ConsumptionServiceError(
              'OVERAGE_ABOVE_COMMERCIAL_CEILING',
              `Não há excedente disponível para reabrir esta reserva (${effectiveMaxOverage})`,
              409,
            )
          }
        }
      }

      const expiresAt = new Date(now.getTime() + RESERVATION_TTL_MS)

      const reservation = await ensureReservation(c, {
        tenantId: input.tenantId,
        validationId: input.validationId,
        billingPeriodId: period.id,
        idempotencyKey: input.idempotencyKey,
        bucket,
        units,
        expiresAt,
      })

      // Ciclo financeiro: apenas excedente reserva fundos. A reserva de
      // consumo e a reserva financeira são atômicas nesta transação. Em caso
      // de saldo insuficiente, a reserva é marcada como liberada antes de
      // propagar o erro (importante quando o chamador continua a transação,
      // como no fluxo profundo) — nunca fica reserva ativa órfã.
      try {
        await ensureFinancialReservation(c, {
          tenantId: input.tenantId,
          reservationId: reservation.reservationId,
          validationId: reservation.validationId,
          billingPeriodId: reservation.billingPeriodId,
          units: overageUnits,
          bucket,
          conditions,
        })
      } catch (error) {
        if (error instanceof ConsumptionServiceError) {
          await c
            .update(t.tenantConsumptionReservation)
            .set({
              status: 'released',
              releasedAt: new Date(),
              releaseReason:
                error.code === 'INSUFFICIENT_WALLET_BALANCE'
                  ? 'saldo insuficiente no wallet'
                  : `falha financeira: ${error.code}`,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(t.tenantConsumptionReservation.reservationId, reservation.reservationId),
                eq(t.tenantConsumptionReservation.status, 'reserved'),
              ),
            )
        }
        throw error
      }

      return presentReservation(c, reservation, period)
    }
  }

  /**
   * Confirma uma reserva existente, associando o evento de consumo confirmado.
   *
   * A confirmação é idempotente: reservar a mesma validação duas vezes retorna
   * a reserva original sem duplicar consumo.
   *
   * @throws ConsumptionServiceError se a reserva não existir ou já estiver em
   *   estado terminal incompatível.
   */
  const confirmConsumption = async (
    input: ConfirmConsumptionInput,
    tx?: DbTx,
  ): Promise<ConsumptionReservationOutput> => {
    if (tx) {
      return runConfirm(tx, input)
    }
    return db.transaction(async (c) => {
      return runConfirm(c, input)
    })

    async function runConfirm(
      c: DbTx,
      input: ConfirmConsumptionInput,
    ): Promise<ConsumptionReservationOutput> {
      await c.execute(sql`SELECT 1 FROM tenant WHERE tenant_id = ${input.tenantId} FOR UPDATE`)

      const [reservation] = await c
        .select()
        .from(t.tenantConsumptionReservation)
        .where(
          and(
            eq(t.tenantConsumptionReservation.reservationId, input.reservationId),
            eq(t.tenantConsumptionReservation.tenantId, input.tenantId),
          ),
        )
        .limit(1)
      if (!reservation) {
        throw new ConsumptionServiceError('RESERVATION_NOT_FOUND', 'Reserva não encontrada', 404)
      }

      if (reservation.status === 'confirmed') {
        // Replay: garante que a operação financeira existente esteja capturada.
        // Se não houver operação (ex.: franquia ou dado legado), não cria
        // débito retroativo — a reconciliação sinaliza o caso ambíguo.
        await captureExistingFinancial(c, reservation, input.usageEventId)
        return presentReservation(c, reservation)
      }
      if (reservation.status === 'released') {
        // Reabertura de reserva liberada exige revalidação de capacidade.
        // A liberação não garante que ainda haja franquia ou excedente
        // disponível para esta operação. Primeiro validamos o evento real.
        const [eventRow] = await c
          .select({
            eventId: t.usageEvent.eventId,
            billable: t.usageEvent.billable,
            units: t.usageEvent.units,
          })
          .from(t.usageEvent)
          .where(eq(t.usageEvent.eventId, input.usageEventId))
          .limit(1)
        if (!eventRow || !eventRow.billable) {
          throw new ConsumptionServiceError(
            'INVALID_INPUT',
            'Não é possível confirmar a reserva sem um evento faturável válido',
            400,
          )
        }
        const eventUnits = eventRow.units

        // Revalida capacidade antes de reabrir: busca a atribuição e o período
        // originais da reserva, e calcula o consumo atual para verificar se
        // ainda há espaço. Se a franquia/excedente foi esgotado por outras
        // operações, a reabertura é bloqueada.
        const assignmentService = makeAssignmentService({ db })
        const active = await assignmentService.getActiveAssignmentForUpdate(input.tenantId, c)
        if (!active) {
          throw new ConsumptionServiceError(
            'PLAN_ASSIGNMENT_REQUIRED',
            'A organização não possui uma atribuição comercial vigente',
            409,
          )
        }
        const conditions = readCommercialConditionsFromSnapshot(active.assignment.commercialSnapshot)
        if (!conditions) {
          throw new ConsumptionServiceError(
            'COMMERCIAL_SNAPSHOT_INVALID',
            'Não foi possível determinar as condições comerciais da organização',
            409,
          )
        }

        // Revalida capacidade antes de reabrir: busca a atribuição e o período
        // originais da reserva, e calcula o consumo atual para verificar se
        // ainda há espaço. Se a franquia/excedente foi esgotado por outras
        // operações, a reabertura é bloqueada.
        //
        // O evento sendo confirmado já foi registrado em recordUsageEventInTx,
        // então ele já está contado no consumo confirmado. Para evitar contar
        // a mesma unidade duas vezes (evento + reserva), subtraímos as unidades
        // da reserva do total comprometido ao revalidar.
        const calculation = await calculateConsumption(
          c,
          input.tenantId,
          reservation.billingPeriodId,
          conditions.includedValidations,
          conditions.eligibility,
        )
        const committedIncluded = calculation.confirmedConsumption + calculation.reservedConsumption
        // Subtrai as unidades do evento sendo confirmado do total comprometido
        // para não contar a mesma unidade duas vezes (o evento já está no
        // confirmado). A unidade autoritativa é a do evento persistido.
        const remainingFranquia = Math.max(
          0,
          conditions.includedValidations - (committedIncluded - eventUnits),
        )

        // Reclassifica nos dois sentidos: uma reserva de excedente liberada
        // pode voltar para a franquia se capacidade foi aberta, e uma reserva
        // de franquia pode virar excedente se a franquia foi esgotada.
        const overageUnits = Math.max(0, eventUnits - remainingFranquia)
        const bucket: ConsumptionBucket = overageUnits === 0 ? 'included' : 'overage'
        if (bucket === 'overage' && !conditions.eligibility.allowed) {
          throw new ConsumptionServiceError(
            'OVERAGE_NOT_ALLOWED',
            'O plano atribuído à organização não permite uso excedente',
            403,
          )
        }

        if (bucket === 'overage') {
          const [settingsRow] = await c
            .select({
              overageEnabled: t.tenantBillingSettings.overageEnabled,
              overageLimitAdditional: t.tenantBillingSettings.overageLimitAdditional,
            })
            .from(t.tenantBillingSettings)
            .where(eq(t.tenantBillingSettings.tenantId, input.tenantId))
            .limit(1)
          const overageEnabledByTenant = settingsRow?.overageEnabled ?? false
          const overageLimitAdditional = settingsRow?.overageLimitAdditional ?? null
          if (!overageEnabledByTenant || !conditions.eligibility.allowed) {
            throw new ConsumptionServiceError(
              'OVERAGE_NOT_ALLOWED',
              'O plano atribuído à organização não permite uso excedente',
              403,
            )
          }
          const snapshotMaxOverage = conditions.eligibility.maxOverageUnits
          let effectiveMaxOverage: number | null = null
          if (snapshotMaxOverage !== null && overageLimitAdditional !== null) {
            effectiveMaxOverage = Math.min(snapshotMaxOverage, overageLimitAdditional)
          } else if (snapshotMaxOverage !== null) {
            effectiveMaxOverage = snapshotMaxOverage
          } else if (overageLimitAdditional !== null) {
            effectiveMaxOverage = overageLimitAdditional
          }
          if (effectiveMaxOverage !== null) {
            // O evento já está no consumo confirmado, então
            // `calculated.reservedOverage` já inclui a unidade sendo
            // confirmada. Somar `eventUnits` de novo contaria duas vezes.
            const committedOverage = calculation.reservedOverage
            if (committedOverage > effectiveMaxOverage) {
              throw new ConsumptionServiceError(
                'OVERAGE_ABOVE_COMMERCIAL_CEILING',
                `O limite adicional excede o teto comercial efetivo (${effectiveMaxOverage})`,
                409,
              )
            }
          }
        }

        // Reabre a reserva: status volta para `confirmed` com o evento real.
        // O bucket e as unidades são atualizados para a decisão revalidada
        // (uma reserva liberada pode ter sido reclassificada).
        const [updated] = await c
          .update(t.tenantConsumptionReservation)
          .set({
            status: 'confirmed',
            bucket,
            units: eventUnits,
            usageEventId: input.usageEventId,
            confirmedAt: new Date(),
            releasedAt: null,
            releaseReason: null,
            updatedAt: new Date(),
            updatedBy: input.updatedBy ?? null,
          })
          .where(eq(t.tenantConsumptionReservation.reservationId, input.reservationId))
          .returning()
        if (!updated) {
          throw new ConsumptionServiceError(
            'RESERVATION_NOT_FOUND',
            'Falha ao reabrir e confirmar a reserva',
            409,
          )
        }

        // Ciclo financeiro: garante a reserva financeira no bucket final e
        // captura o valor. Se a reserva anterior era de franquia e agora é de
        // excedente, a operação é criada com o preço do snapshot vigente e
        // capturada na mesma transação.
        await ensureFinancialReservation(c, {
          tenantId: input.tenantId,
          reservationId: updated.reservationId,
          validationId: updated.validationId,
          billingPeriodId: updated.billingPeriodId,
          units: overageUnits,
          bucket,
          conditions,
        })
        await captureExistingFinancial(c, updated, input.usageEventId)

        return presentReservation(c, updated)
      }
      if (reservation.status === 'expired') {
        throw new ConsumptionServiceError('RESERVATION_ALREADY_EXPIRED', 'A reserva já expirou', 409)
      }
      if (reservation.status === 'ambiguous') {
        throw new ConsumptionServiceError(
          'RESERVATION_ALREADY_AMBIGUOUS',
          'A reserva está marcada como ambígua e requer revisão manual',
          409,
        )
      }

      // Valida o evento real e faturável antes de confirmar. Não confirma
      // uma reserva sem um evento de consumo persistido válido.
      const [eventRow] = await c
        .select({ eventId: t.usageEvent.eventId, billable: t.usageEvent.billable })
        .from(t.usageEvent)
        .where(eq(t.usageEvent.eventId, input.usageEventId))
        .limit(1)
      if (!eventRow || !eventRow.billable) {
        throw new ConsumptionServiceError(
          'INVALID_INPUT',
          'Não é possível confirmar a reserva sem um evento faturável válido',
          400,
        )
      }

      // Confirma a reserva e grava o evento de consumo na mesma transação.
      const [updated] = await c
        .update(t.tenantConsumptionReservation)
        .set({
          status: 'confirmed',
          usageEventId: input.usageEventId,
          confirmedAt: new Date(),
          updatedAt: new Date(),
          updatedBy: input.updatedBy ?? null,
        })
        .where(eq(t.tenantConsumptionReservation.reservationId, input.reservationId))
        .returning()
      if (!updated) {
        throw new ConsumptionServiceError('RESERVATION_NOT_FOUND', 'Falha ao confirmar a reserva', 409)
      }

      // Ciclo financeiro: captura a reserva de excedente na mesma transação
      // da confirmação do consumo. A operação foi criada na reserva. Um
      // excedente sem operação financeira é ambíguo e NÃO pode ser confirmado
      // silenciosamente sem débito; fica para revisão/reconciliação.
      const financialCaptured = await captureExistingFinancial(c, updated, input.usageEventId)
      if (updated.bucket === 'overage' && !financialCaptured) {
        throw new ConsumptionServiceError(
          'FINANCIAL_OPERATION_AMBIGUOUS',
          'A reserva de excedente não possui operação financeira para captura',
          409,
        )
      }

      return presentReservation(c, updated)
    }
  }

  /**
   * Libera uma reserva quando a execução não resulta em consumo faturável.
   *
   * A liberação é idempotente e não afeta consumo já confirmado.
   */
  const releaseConsumption = async (
    input: ReleaseConsumptionInput,
    tx?: DbTx,
  ): Promise<ConsumptionReservationOutput> => {
    if (tx) {
      return runRelease(tx, input)
    }
    return db.transaction(async (c) => {
      return runRelease(c, input)
    })

    async function runRelease(
      c: DbTx,
      input: ReleaseConsumptionInput,
    ): Promise<ConsumptionReservationOutput> {
      await c.execute(sql`SELECT 1 FROM tenant WHERE tenant_id = ${input.tenantId} FOR UPDATE`)

      const [reservation] = await c
        .select()
        .from(t.tenantConsumptionReservation)
        .where(
          and(
            eq(t.tenantConsumptionReservation.reservationId, input.reservationId),
            eq(t.tenantConsumptionReservation.tenantId, input.tenantId),
          ),
        )
        .limit(1)
      if (!reservation) {
        throw new ConsumptionServiceError('RESERVATION_NOT_FOUND', 'Reserva não encontrada', 404)
      }

      if (reservation.status === 'released') {
        // Replay de liberação também conclui uma eventual liberação financeira
        // pendente. Uma captura existente nunca é revertida por este retry.
        await releaseExistingFinancial(c, input.tenantId, input.reservationId, input.reason)
        return presentReservation(c, reservation)
      }
      if (reservation.status === 'confirmed') {
        throw new ConsumptionServiceError(
          'RESERVATION_ALREADY_CONFIRMED',
          'Não é possível liberar uma reserva já confirmada',
          409,
        )
      }
      if (reservation.status === 'expired') {
        throw new ConsumptionServiceError('RESERVATION_ALREADY_EXPIRED', 'A reserva já expirou', 409)
      }
      if (reservation.status === 'ambiguous') {
        throw new ConsumptionServiceError(
          'RESERVATION_ALREADY_AMBIGUOUS',
          'A reserva está marcada como ambígua e requer revisão manual',
          409,
        )
      }

      // Ciclo financeiro: devolve os fundos reservados antes de marcar a
      // reserva como liberada. Nunca libera uma operação já capturada.
      await releaseExistingFinancial(c, input.tenantId, input.reservationId, input.reason)

      const [updated] = await c
        .update(t.tenantConsumptionReservation)
        .set({
          status: 'released',
          releasedAt: new Date(),
          releaseReason: input.reason,
          updatedAt: new Date(),
          updatedBy: input.updatedBy ?? null,
        })
        .where(eq(t.tenantConsumptionReservation.reservationId, input.reservationId))
        .returning()
      if (!updated) {
        throw new ConsumptionServiceError('RESERVATION_NOT_FOUND', 'Falha ao liberar a reserva', 409)
      }

      return presentReservation(c, updated)
    }
  }

  /**
   * Calcula o estado de consumo de um período sem efetuar reservas.
   * Útil para consultas de saldo e autorização prévia.
   */
  const calculateConsumptionOutput = async (
    tenantId: string,
    billingPeriodId: string,
    includedValidations: number,
    eligibility: { readonly allowed: boolean; readonly maxOverageUnits: number | null },
    c?: DbTx,
  ): Promise<ConsumptionCalculationOutput> => {
    if (c) {
      return calculateConsumption(c, tenantId, billingPeriodId, includedValidations, eligibility)
    }
    return db.transaction(async (client) => {
      return calculateConsumption(client, tenantId, billingPeriodId, includedValidations, eligibility)
    })
  }

  /**
   * Reconcilia reservas antigas e resultados ambíguos de forma idempotente.
   *
   * Regras:
   *   - Reservas 'reserved' com evento de consumo já existente → confirmadas.
   *   - Reservas 'reserved' expiradas (expires_at < now) sem conclusão →
   *     'expired'.
   *   - Reservas 'ambiguous' permanecem para revisão manual (não alteradas
   *     silenciosamente).
   *   - Reservas 'reserved' com evento canônico existente → confirmadas.
   *
   * Não libera reservas com execução ativa.
   *
   * @returns Estatísticas da reconciliação para observabilidade.
   */
  const reconcileConsumptionReservations = async (
    tenantId: string,
    c?: DbTx,
  ): Promise<ConsumptionReconciliationOutput> => {
    if (c) {
      return runReconcile(c, tenantId)
    }
    return db.transaction(async (client) => {
      return runReconcile(client, tenantId)
    })

    async function runReconcile(c: DbTx, tenantId: string): Promise<ConsumptionReconciliationOutput> {
      // Serializa com reserve/confirm/release e com outro reconciler do mesmo
      // tenant. As funções do wallet continuam sendo a segunda barreira de
      // idempotência entre processos.
      await c.execute(sql`SELECT 1 FROM tenant WHERE tenant_id = ${tenantId} FOR UPDATE`)
      const now = new Date()
      const divergences: Array<ConsumptionReconciliationOutput['divergences'][number]> = []
      let financialCaptured = 0
      let financialReleased = 0
      let financialAmbiguous = 0

      const recordDivergence = (divergence: ConsumptionReconciliationOutput['divergences'][number]): void => {
        divergences.push(divergence)
        observeFinancial(
          'reconcile',
          divergence.type,
          {
            tenantId,
            reservationId: divergence.reservationId,
            financialOpId: divergence.financialOpId,
          },
          'warn',
        )
      }

      const markReservationAmbiguous = async (reservationId: string, reason: string): Promise<void> => {
        await c
          .update(t.tenantConsumptionReservation)
          .set({
            status: 'ambiguous',
            releaseReason: reason,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(t.tenantConsumptionReservation.reservationId, reservationId),
              eq(t.tenantConsumptionReservation.status, 'reserved'),
            ),
          )
      }

      const markFinancialAmbiguous = async (financialOpId: string, reason: string): Promise<void> => {
        await c
          .update(t.tenantConsumptionFinancialOp)
          .set({
            status: 'ambiguous',
            failureReason: reason,
            updatedAt: new Date(),
          })
          .where(eq(t.tenantConsumptionFinancialOp.financialOpId, financialOpId))
      }

      // 1. Reservas 'reserved' com unidade de faturamento canônica em
      //    usage_billing_unit → confirmar (e capturar o financeiro, se houver).
      const toConfirm = await c
        .select({
          reservationId: t.tenantConsumptionReservation.reservationId,
          bucket: t.tenantConsumptionReservation.bucket,
          eventId: t.usageBillingUnit.eventId,
        })
        .from(t.tenantConsumptionReservation)
        .innerJoin(
          t.usageBillingUnit,
          and(
            eq(t.usageBillingUnit.tenantId, t.tenantConsumptionReservation.tenantId),
            eq(t.usageBillingUnit.validationId, t.tenantConsumptionReservation.validationId),
          ),
        )
        .where(
          and(
            eq(t.tenantConsumptionReservation.tenantId, tenantId),
            eq(t.tenantConsumptionReservation.status, 'reserved'),
          ),
        )

      let confirmedCount = 0
      for (const reservation of toConfirm) {
        const op = await findFinancialOp(c, tenantId, reservation.reservationId)
        if (reservation.bucket === 'included' && op?.status === 'captured') {
          financialAmbiguous++
          recordDivergence({
            type: 'included_reservation_with_financial_op',
            reservationId: reservation.reservationId,
            financialOpId: op.financialOpId,
            description: 'Reserva de franquia possui captura financeira; revisão manual necessária',
          })
          await markFinancialAmbiguous(op.financialOpId, 'captura associada a reserva de franquia')
          await markReservationAmbiguous(
            reservation.reservationId,
            'captura financeira em reserva de franquia',
          )
          continue
        }
        if (op && reservation.bucket === 'included' && (op.status === 'reserved' || op.status === 'failed')) {
          try {
            await releaseFinancialOp(c, op, 'reserva confirmada como franquia')
            financialReleased++
          } catch (error) {
            if (!(error instanceof ConsumptionServiceError)) throw error
            financialAmbiguous++
            recordDivergence({
              type: 'financial_settlement_failed',
              reservationId: reservation.reservationId,
              financialOpId: op.financialOpId,
              description: error.message,
            })
            await markReservationAmbiguous(reservation.reservationId, 'falha ao liberar saldo da franquia')
            continue
          }
        } else if (op && reservation.bucket === 'overage') {
          try {
            const captured = await captureFinancialOp(c, op, {
              usageEventId: reservation.eventId,
              actor: 'reconciler',
            })
            if (captured.status === 'captured') financialCaptured++
          } catch (error) {
            if (!(error instanceof ConsumptionServiceError)) throw error
            financialAmbiguous++
            recordDivergence({
              type: 'financial_settlement_failed',
              reservationId: reservation.reservationId,
              financialOpId: op.financialOpId,
              description: error.message,
            })
            await markReservationAmbiguous(reservation.reservationId, 'falha na liquidação financeira')
            continue
          }
        } else if (reservation.bucket === 'overage') {
          // Excedente sem operação financeira: não debitamos retroativamente.
          financialAmbiguous++
          recordDivergence({
            type: 'overage_without_financial_op',
            reservationId: reservation.reservationId,
            financialOpId: null,
            description: 'Reserva de excedente sem operação financeira; requer revisão administrativa',
          })
          await markReservationAmbiguous(
            reservation.reservationId,
            'reserva de excedente sem operação financeira',
          )
          continue
        }

        if (reservation.eventId === null) {
          // A constraint exige usage_event_id quando o status é confirmed.
          financialAmbiguous++
          recordDivergence({
            type: 'financial_settlement_failed',
            reservationId: reservation.reservationId,
            financialOpId: op?.financialOpId ?? null,
            description: 'Unidade de faturamento sem event_id; não é possível confirmar a reserva',
          })
          continue
        }

        // UPDATE condicional: só confirma se ainda estiver `reserved`.
        const [updated] = await c
          .update(t.tenantConsumptionReservation)
          .set({
            status: 'confirmed',
            usageEventId: reservation.eventId,
            confirmedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(t.tenantConsumptionReservation.reservationId, reservation.reservationId),
              eq(t.tenantConsumptionReservation.status, 'reserved'),
            ),
          )
          .returning({ reservationId: t.tenantConsumptionReservation.reservationId })
        if (updated) confirmedCount++
      }

      // 2. Reservas 'reserved' expiradas sem conclusão → liberar financeiro e
      //    expirar.
      const toExpire = await c
        .select({
          reservationId: t.tenantConsumptionReservation.reservationId,
        })
        .from(t.tenantConsumptionReservation)
        .where(
          and(
            eq(t.tenantConsumptionReservation.tenantId, tenantId),
            eq(t.tenantConsumptionReservation.status, 'reserved'),
            lt(t.tenantConsumptionReservation.expiresAt, now),
          ),
        )

      let expiredCount = 0
      for (const reservation of toExpire) {
        const op = await findFinancialOp(c, tenantId, reservation.reservationId)
        if (op) {
          if (op.status === 'captured') {
            // Captura sem consumo confirmado: não estornamos automaticamente.
            await markFinancialAmbiguous(op.financialOpId, 'captura com consumo ainda não confirmado')
            await markReservationAmbiguous(reservation.reservationId, 'captura financeira sem confirmação')
            financialAmbiguous++
            recordDivergence({
              type: 'capture_with_reservation_not_confirmed',
              reservationId: reservation.reservationId,
              financialOpId: op.financialOpId,
              description: 'Captura financeira existe, mas o consumo não foi confirmado',
            })
            continue
          }
          if (op.status === 'reserved' || op.status === 'failed') {
            try {
              await releaseFinancialOp(c, op, 'expirou sem conclusão confiável')
              financialReleased++
            } catch (error) {
              if (!(error instanceof ConsumptionServiceError)) throw error
              await markFinancialAmbiguous(op.financialOpId, 'falha ao liberar reserva expirada')
              await markReservationAmbiguous(reservation.reservationId, 'falha ao liberar reserva financeira')
              financialAmbiguous++
              recordDivergence({
                type: 'financial_settlement_failed',
                reservationId: reservation.reservationId,
                financialOpId: op.financialOpId,
                description: error.message,
              })
              continue
            }
          }
        }

        const [updated] = await c
          .update(t.tenantConsumptionReservation)
          .set({
            status: 'expired',
            releasedAt: new Date(),
            releaseReason: 'expirou sem conclusão confiável',
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(t.tenantConsumptionReservation.reservationId, reservation.reservationId),
              eq(t.tenantConsumptionReservation.status, 'reserved'),
              lt(t.tenantConsumptionReservation.expiresAt, now),
            ),
          )
          .returning({ reservationId: t.tenantConsumptionReservation.reservationId })
        if (updated) expiredCount++
      }

      // 3. Varredura de divergências financeiras (repeat-safe; cada correção
      //    usa as funções idempotentes do wallet).
      const financialOps = await c
        .select({
          op: t.tenantConsumptionFinancialOp,
          reservationStatus: t.tenantConsumptionReservation.status,
          reservationBucket: t.tenantConsumptionReservation.bucket,
        })
        .from(t.tenantConsumptionFinancialOp)
        .innerJoin(
          t.tenantConsumptionReservation,
          and(
            eq(t.tenantConsumptionReservation.tenantId, t.tenantConsumptionFinancialOp.tenantId),
            eq(t.tenantConsumptionReservation.reservationId, t.tenantConsumptionFinancialOp.reservationId),
          ),
        )
        .where(eq(t.tenantConsumptionFinancialOp.tenantId, tenantId))

      for (const { op, reservationStatus, reservationBucket } of financialOps) {
        if (reservationBucket === 'included') {
          if (op.status === 'reserved' || op.status === 'failed') {
            try {
              await releaseFinancialOp(c, op, 'reserva de franquia não deve reter saldo')
              financialReleased++
              recordDivergence({
                type: 'included_reservation_with_financial_op',
                reservationId: op.reservationId,
                financialOpId: op.financialOpId,
                description: 'Saldo retido por reserva de franquia foi liberado',
              })
            } catch (error) {
              if (!(error instanceof ConsumptionServiceError)) throw error
              financialAmbiguous++
              recordDivergence({
                type: 'financial_settlement_failed',
                reservationId: op.reservationId,
                financialOpId: op.financialOpId,
                description: error.message,
              })
            }
          } else if (op.status === 'captured') {
            await markFinancialAmbiguous(op.financialOpId, 'captura associada a reserva de franquia')
            financialAmbiguous++
            recordDivergence({
              type: 'included_reservation_with_financial_op',
              reservationId: op.reservationId,
              financialOpId: op.financialOpId,
              description: 'Captura financeira associada a franquia; revisão manual necessária',
            })
          }
          continue
        }

        if (
          (op.status === 'reserved' && reservationStatus === 'confirmed') ||
          (op.status === 'released' && reservationStatus === 'confirmed') ||
          (op.status === 'failed' && reservationStatus === 'confirmed')
        ) {
          try {
            const captured = await captureFinancialOp(c, op, {
              usageEventId: op.usageEventId,
              actor: 'reconciler',
            })
            if (captured.status === 'captured') {
              financialCaptured++
              recordDivergence({
                type: 'confirmed_without_capture',
                reservationId: op.reservationId,
                financialOpId: op.financialOpId,
                description: 'Consumo confirmado sem captura financeira; captura aplicada',
              })
            }
          } catch (error) {
            if (!(error instanceof ConsumptionServiceError)) throw error
            await markFinancialAmbiguous(op.financialOpId, 'falha ao capturar consumo confirmado')
            financialAmbiguous++
            recordDivergence({
              type: 'financial_settlement_failed',
              reservationId: op.reservationId,
              financialOpId: op.financialOpId,
              description: error.message,
            })
          }
          continue
        }

        if (
          op.status === 'reserved' &&
          (reservationStatus === 'released' || reservationStatus === 'expired')
        ) {
          try {
            await releaseFinancialOp(c, op, 'reserva de consumo não está mais ativa')
            financialReleased++
            recordDivergence({
              type: 'reserved_financial_without_active_reservation',
              reservationId: op.reservationId,
              financialOpId: op.financialOpId,
              description: 'Reserva financeira ativa sem reserva de consumo ativa; fundos liberados',
            })
          } catch (error) {
            if (!(error instanceof ConsumptionServiceError)) throw error
            await markFinancialAmbiguous(op.financialOpId, 'falha ao liberar reserva sem consumo ativo')
            financialAmbiguous++
            recordDivergence({
              type: 'financial_settlement_failed',
              reservationId: op.reservationId,
              financialOpId: op.financialOpId,
              description: error.message,
            })
          }
          continue
        }

        if (op.status === 'captured' && reservationStatus !== 'confirmed') {
          await markFinancialAmbiguous(op.financialOpId, 'captura sem consumo confirmado')
          financialAmbiguous++
          recordDivergence({
            type: 'capture_with_reservation_not_confirmed',
            reservationId: op.reservationId,
            financialOpId: op.financialOpId,
            description: 'Captura financeira com consumo não confirmado; revisão manual necessária',
          })
        }
      }

      // 3.1 Capturas duplicadas no ledger para a mesma reserva.
      const duplicates = await c.execute<{ reference_id: string; debit_count: number }>(sql`
        SELECT reference_id, count(*)::int AS debit_count
        FROM wallet_ledger
        WHERE tenant_id = ${tenantId}
          AND reference_type = 'consumption_reservation'
          AND reference_id IS NOT NULL
          AND entry_type = 'debit'
        GROUP BY reference_id
        HAVING count(*) > 1
      `)
      for (const duplicate of duplicates) {
        const op = await findFinancialOp(c, tenantId, duplicate.reference_id)
        if (op) await markFinancialAmbiguous(op.financialOpId, 'capturas duplicadas no ledger')
        financialAmbiguous++
        recordDivergence({
          type: 'duplicate_capture',
          reservationId: duplicate.reference_id,
          financialOpId: op?.financialOpId ?? null,
          description: `Ledger possui ${Number(duplicate.debit_count)} capturas para a mesma reserva`,
        })
      }

      // 3.2 Consumo de excedente confirmado sem operação financeira.
      const missingFinancial = await c
        .select({ reservationId: t.tenantConsumptionReservation.reservationId })
        .from(t.tenantConsumptionReservation)
        .leftJoin(
          t.tenantConsumptionFinancialOp,
          and(
            eq(t.tenantConsumptionFinancialOp.tenantId, t.tenantConsumptionReservation.tenantId),
            eq(t.tenantConsumptionFinancialOp.reservationId, t.tenantConsumptionReservation.reservationId),
          ),
        )
        .where(
          and(
            eq(t.tenantConsumptionReservation.tenantId, tenantId),
            eq(t.tenantConsumptionReservation.status, 'confirmed'),
            eq(t.tenantConsumptionReservation.bucket, 'overage'),
            isNull(t.tenantConsumptionFinancialOp.financialOpId),
          ),
        )
      for (const missing of missingFinancial) {
        financialAmbiguous++
        recordDivergence({
          type: 'overage_without_financial_op',
          reservationId: missing.reservationId,
          financialOpId: null,
          description: 'Consumo de excedente confirmado sem operação financeira; revisão manual necessária',
        })
      }

      // 4. Contar reservas ambíguas (não alteradas).
      const [ambiguousRow] = await c
        .select({ count: sql<number>`count(*)::int` })
        .from(t.tenantConsumptionReservation)
        .where(
          and(
            eq(t.tenantConsumptionReservation.tenantId, tenantId),
            eq(t.tenantConsumptionReservation.status, 'ambiguous'),
          ),
        )

      return {
        confirmed: confirmedCount,
        expired: expiredCount,
        ambiguous: Number(ambiguousRow?.count ?? 0),
        processed: confirmedCount + expiredCount,
        financialCaptured,
        financialReleased,
        financialAmbiguous,
        divergences,
      }
    }
  }

  return {
    reserveConsumption,
    confirmConsumption,
    releaseConsumption,
    calculateConsumption: calculateConsumptionOutput,
    reconcileConsumptionReservations,
  }
}

export type ConsumptionService = ReturnType<typeof makeConsumptionService>
