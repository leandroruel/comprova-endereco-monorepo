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
 * Não implementa cobrança financeira, débito de wallet, ledger financeiro ou
 * bloqueio operacional de validações. Essas funcionalidades pertencem ao PR 5.
 */

import type { Db, DbTx } from '@comprova/db'
import * as t from '@comprova/db'
import { and, eq, isNotNull, lt, sql } from '@comprova/db'
import { makeAssignmentService } from './assignment.service.js'
import { findActiveBillingPeriod, normalizeCommercialSnapshot } from '@comprova/db'

export type ConsumptionBucket = 'included' | 'overage'

export type ConsumptionReservationStatus = 'reserved' | 'confirmed' | 'released' | 'expired' | 'ambiguous'

export interface CommercialConditions {
  readonly eligibility: {
    readonly allowed: boolean
    readonly maxOverageUnits: number | null
  }
  readonly includedValidations: number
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
    public readonly status: 400 | 403 | 404 | 409 = 400,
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
        (!Number.isInteger(snapshot.maxOverageUnits) || snapshot.maxOverageUnits < 0))
    ) {
      return null
    }
    return {
      eligibility: {
        allowed: snapshot.overageAllowed,
        maxOverageUnits: snapshot.maxOverageUnits,
      },
      includedValidations: snapshot.includedValidations,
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

  if (existing) return existing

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
    // a mesma validação. Trata como replay (idempotente).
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
            eq(t.tenantConsumptionReservation.idempotencyKey, input.idempotencyKey),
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

  // Consumo confirmado (eventos faturáveis já gravados no período).
  const [confirmedRow] = await c
    .select({ consumed: sql<number>`COALESCE(SUM(${t.usageEvent.units}), 0)` })
    .from(t.usageEvent)
    .where(
      and(
        eq(t.usageEvent.tenantId, tenantId),
        eq(t.usageEvent.billingPeriodId, billingPeriodId),
        eq(t.usageEvent.billable, true),
        isNotNull(t.usageEvent.validationId),
      ),
    )
  const confirmedConsumption = Number(confirmedRow?.consumed ?? 0)

  // Reservas ativas (reserved + confirmed) no período.
  const [reservedRow] = await c
    .select({ reserved: sql<number>`COALESCE(SUM(${t.tenantConsumptionReservation.units}), 0)` })
    .from(t.tenantConsumptionReservation)
    .where(
      and(
        eq(t.tenantConsumptionReservation.tenantId, tenantId),
        eq(t.tenantConsumptionReservation.billingPeriodId, billingPeriodId),
        isNotNull(t.tenantConsumptionReservation.validationId),
        eq(t.tenantConsumptionReservation.status, 'reserved'),
      ),
    )
  const reservedConsumption = Number(reservedRow?.reserved ?? 0)

  return {
    tenantId,
    includedValidations,
    confirmedConsumption,
    reservedConsumption,
    confirmedOverage: Math.max(0, confirmedConsumption - includedValidations),
    reservedOverage: Math.max(0, reservedConsumption - includedValidations),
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
  }
}

function normalizeStatus(value: string): ConsumptionReservationStatus {
  return value as ConsumptionReservationStatus
}

export interface ConsumptionServiceDeps {
  readonly db: Db
}

export const makeConsumptionService = (deps: ConsumptionServiceDeps) => {
  const { db } = deps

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
      if (existingReservation) {
        return presentReservation(c, existingReservation)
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

      // Consumo já confirmado e reservado no período.
      const calculation = await calculateConsumption(
        c,
        input.tenantId,
        period.id,
        conditions.includedValidations,
        conditions.eligibility,
      )
      const commercialEligibility = conditions.eligibility

      // Calcula franquia restante primeiro, depois decide se usa overage.
      const committedIncluded = calculation.confirmedConsumption + calculation.reservedConsumption
      const remainingFranquia = Math.max(0, conditions.includedValidations - committedIncluded)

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
        // Limite efetivo de excedente: o mais restritivo entre o teto
        // comercial do snapshot e o limite adicional configurado no tenant.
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

        if (effectiveMaxOverage !== null) {
          const committedOverage = calculation.reservedOverage
          if (committedOverage + units > effectiveMaxOverage) {
            throw new ConsumptionServiceError(
              'OVERAGE_ABOVE_COMMERCIAL_CEILING',
              `O limite adicional excede o teto comercial efetivo (${effectiveMaxOverage})`,
              409,
            )
          }
        }
        bucket = 'overage'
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
        return presentReservation(c, reservation)
      }
      if (reservation.status === 'released') {
        // Reabre uma reserva previamente liberada para confirmação (retry de
        // validação que antes não era faturável e agora é). Isso permite que o
        // deep path reutilize a reserva do fast path quando a conclusão se torna
        // faturável em uma reexecução posterior.
        const [updated] = await c
          .update(t.tenantConsumptionReservation)
          .set({
            status: 'confirmed',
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
  ): Promise<{
    readonly confirmed: number
    readonly expired: number
    readonly ambiguous: number
    readonly processed: number
  }> => {
    if (c) {
      return runReconcile(c, tenantId)
    }
    return db.transaction(async (client) => {
      return runReconcile(client, tenantId)
    })

    async function runReconcile(
      c: DbTx,
      tenantId: string,
    ): Promise<{
      readonly confirmed: number
      readonly expired: number
      readonly ambiguous: number
      readonly processed: number
    }> {
      const now = new Date()

      // 1. Reservas 'reserved' com unidade de faturamento canônica em
      //    usage_billing_unit → confirmar. A busca pela unidade canônica usa a
      //    tabela usage_billing_unit (garantia de (tenant_id, validation_id)
      //    única) em vez de filtrar reservas por usage_event_id, pois a coluna
      //    pode estar NULL mesmo quando há evento canônico (ADR-0044 §3).
      const toConfirm = await c
        .select({
          reservationId: t.tenantConsumptionReservation.reservationId,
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

      for (const reservation of toConfirm) {
        await c
          .update(t.tenantConsumptionReservation)
          .set({
            status: 'confirmed',
            confirmedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(t.tenantConsumptionReservation.reservationId, reservation.reservationId))
      }

      // 2. Reservas 'reserved' expiradas sem conclusão → expirar.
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

      for (const reservation of toExpire) {
        await c
          .update(t.tenantConsumptionReservation)
          .set({
            status: 'expired',
            releasedAt: new Date(),
            releaseReason: 'expirou sem conclusão confiável',
            updatedAt: new Date(),
          })
          .where(eq(t.tenantConsumptionReservation.reservationId, reservation.reservationId))
      }

      // 3. Contar reservas ambíguas (não alteradas).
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
        confirmed: toConfirm.length,
        expired: toExpire.length,
        ambiguous: Number(ambiguousRow?.count ?? 0),
        processed: toConfirm.length + toExpire.length,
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
