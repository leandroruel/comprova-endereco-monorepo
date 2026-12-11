/**
 * Serviço de configurações de uso excedente por organização (tenant).
 *
 * A referência comercial é o snapshot da atribuição vigente, nunca o catálogo
 * atual. Toda mutação serializa o tenant com FOR UPDATE e grava a auditoria na
 * mesma transação da configuração.
 *
 * O comprometimento atual considera eventos billable confirmados no período e
 * unidades de excedente ainda reservadas: o excedente é o consumo que ultrapassa
 * a franquia incluída no snapshot somado às reservas não finalizadas.
 */

import type { Db, DbTx } from '@comprova/db'
import * as t from '@comprova/db'
import { and, eq, gte, isNotNull, isNull, lt, sql, withTenant } from '@comprova/db'
import { makeAssignmentService } from './assignment.service.js'
import { findActiveBillingPeriod, normalizeCommercialSnapshot } from '@comprova/db'

export type OverageSettingsErrorCode =
  | 'ORGANIZATION_NOT_FOUND'
  | 'PLAN_ASSIGNMENT_REQUIRED'
  | 'COMMERCIAL_SNAPSHOT_INVALID'
  | 'OVERAGE_NOT_ALLOWED'
  | 'OVERAGE_ABOVE_COMMERCIAL_CEILING'
  | 'OVERAGE_UNLIMITED_NOT_ALLOWED'
  | 'OVERAGE_LIMIT_BELOW_CONSUMPTION'
  | 'UNASSIGNED_CONSUMPTION'
  | 'OVERAGE_LIMIT_INVALID'
  | 'NO_BILLING_PERIOD'
  | 'SETTINGS_NOT_FOUND'

export class OverageSettingsError extends Error {
  constructor(
    public readonly code: OverageSettingsErrorCode,
    message: string,
    public readonly status: 400 | 403 | 404 | 409 = 400,
  ) {
    super(message)
    this.name = 'OverageSettingsError'
  }
}

export type OverageLimitType = 'limited' | 'unlimited'

export interface OverageSettingsInput {
  readonly overageEnabled?: boolean
  readonly overageLimitType?: OverageLimitType
  readonly overageLimitAdditional?: number | null
}

export interface CommercialEligibility {
  readonly allowed: boolean
  readonly maxOverageUnits: number | null
}

export interface OverageSettingsOutput {
  readonly tenantId: string
  readonly overageEnabled: boolean
  readonly overageLimitType: OverageLimitType
  readonly overageLimitAdditional: number | null
  readonly commercialEligibility: CommercialEligibility
  readonly includedValidations: number
  readonly billingPeriod: {
    readonly start: string
    readonly end: string
  } | null
  readonly updatedAt: string | null
}

interface CommercialConditions {
  readonly eligibility: CommercialEligibility
  readonly includedValidations: number
}

const DEFAULT_SETTINGS = {
  overageEnabled: false,
  overageLimitType: 'limited' as const,
  overageLimitAdditional: 0,
}

const INELIGIBLE_COMMERCIAL_CONDITIONS: CommercialConditions = {
  eligibility: { allowed: false, maxOverageUnits: null },
  includedValidations: 0,
}

const normalizeLimitType = (value: string): OverageLimitType =>
  value === 'unlimited' ? 'unlimited' : 'limited'

/**
 * Lê e valida o snapshot em runtime. V1 é normalizado conservadoramente para
 * overageAllowed=false/maxOverageUnits=0. Dados ausentes ou inválidos nunca
 * concedem elegibilidade.
 */
export const readCommercialConditions = (snapshotValue: unknown): CommercialConditions | null => {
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

/** Cria os defaults se ausentes e retorna a linha persistida, sem sobrescrevê-la. */
const ensureSettings = async (
  client: Db | DbTx,
  tenantId: string,
  forUpdate = false,
): Promise<t.TenantBillingSettings> => {
  await client
    .insert(t.tenantBillingSettings)
    .values({ tenantId, ...DEFAULT_SETTINGS })
    .onConflictDoNothing()

  const query = client
    .select()
    .from(t.tenantBillingSettings)
    .where(eq(t.tenantBillingSettings.tenantId, tenantId))
    .limit(1)
  const [settings] = await (forUpdate ? query.for('update') : query)
  if (!settings) {
    throw new OverageSettingsError(
      'SETTINGS_NOT_FOUND',
      'Não foi possível inicializar as configurações de excedente',
      409,
    )
  }
  return settings
}

/** Merge parcial com o estado atual e validação da combinação efetiva. */
export const resolveEffectiveSettings = (
  input: OverageSettingsInput,
  previous: t.TenantBillingSettings,
): {
  overageEnabled: boolean
  overageLimitType: OverageLimitType
  overageLimitAdditional: number | null
} => {
  const overageEnabled = input.overageEnabled ?? previous.overageEnabled
  if (!overageEnabled) return DEFAULT_SETTINGS

  const overageLimitType = input.overageLimitType ?? normalizeLimitType(previous.overageLimitType)
  if (overageLimitType === 'limited') {
    const additional =
      input.overageLimitAdditional !== undefined
        ? input.overageLimitAdditional
        : previous.overageLimitType === 'limited'
          ? previous.overageLimitAdditional
          : null
    if (
      additional === null ||
      !Number.isSafeInteger(additional) ||
      additional <= 0 ||
      additional > 2_147_483_647
    ) {
      throw new OverageSettingsError(
        'OVERAGE_LIMIT_INVALID',
        'Para o tipo limitado, o limite adicional deve ser um inteiro positivo',
      )
    }
    return { overageEnabled: true, overageLimitType: 'limited', overageLimitAdditional: additional }
  }

  if (input.overageLimitAdditional !== null && input.overageLimitAdditional !== undefined) {
    throw new OverageSettingsError(
      'OVERAGE_LIMIT_INVALID',
      'Para o tipo ilimitado, o limite adicional deve ser nulo',
    )
  }
  return { overageEnabled: true, overageLimitType: 'unlimited', overageLimitAdditional: null }
}

/**
 * Soma o consumo faturável de validações associado explicitamente ao período.
 *
 * `billable` representa toda validação concluída e faturável, dentro ou acima
 * da franquia. Não representa apenas excedente. A franquia é descontada uma
 * única vez pelo chamador. A associação `billing_period_id`, e não a data, é a
 * referência de pertencimento ao ciclo.
 */
const getConfirmedConsumption = async (
  tx: DbTx,
  tenantId: string,
  billingPeriodId: string,
): Promise<number> => {
  const [row] = await tx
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
  return Number(row?.consumed ?? 0)
}

/**
 * Unidades de excedente ainda reservadas (não finalizadas) no ciclo. A
 * operação financeira guarda exatamente a parcela excedente da reserva, então
 * unidades de franquia não entram na conta. Reservas liberadas/expiradas não
 * comprometem mais o limite.
 */
const getReservedOverageUnits = async (
  tx: DbTx,
  tenantId: string,
  billingPeriodId: string,
): Promise<number> => {
  const [row] = await tx.execute<{ units: number | string }>(sql`
    SELECT COALESCE(SUM(op.units), 0)::int AS units
    FROM tenant_consumption_financial_op op
    JOIN tenant_consumption_reservation r
      ON r.tenant_id = op.tenant_id
     AND r.reservation_id = op.reservation_id
     AND r.authorization_id = op.authorization_id
    WHERE op.tenant_id = ${tenantId}
      AND r.billing_period_id = ${billingPeriodId}
      AND r.status = 'reserved'
      AND op.status IN ('reserved', 'not_required')
  `)
  return Number(row?.units ?? 0)
}

/**
 * Detecta consumo faturável sem associação que ocorreu durante o ciclo. A data
 * é usada apenas para identificar a incerteza, nunca para atribuir o evento ao
 * período. Eventos históricos fora da janela corrente não interferem.
 */
const hasUnassignedConsumption = async (
  tx: DbTx,
  tenantId: string,
  periodStart: Date,
  periodEnd: Date,
): Promise<boolean> => {
  const [row] = await tx
    .select({ eventId: t.usageEvent.eventId })
    .from(t.usageEvent)
    .where(
      and(
        eq(t.usageEvent.tenantId, tenantId),
        isNull(t.usageEvent.billingPeriodId),
        eq(t.usageEvent.billable, true),
        isNotNull(t.usageEvent.validationId),
        gte(t.usageEvent.occurredAt, periodStart),
        lt(t.usageEvent.occurredAt, periodEnd),
      ),
    )
    .limit(1)
  return row !== undefined
}

const present = (
  settings: t.TenantBillingSettings,
  conditions: CommercialConditions,
  period: t.TenantBillingPeriod | null,
): OverageSettingsOutput => ({
  tenantId: settings.tenantId,
  overageEnabled: settings.overageEnabled,
  overageLimitType: normalizeLimitType(settings.overageLimitType),
  overageLimitAdditional: settings.overageLimitAdditional,
  commercialEligibility: conditions.eligibility,
  includedValidations: conditions.includedValidations,
  billingPeriod: period
    ? { start: period.periodStart.toISOString(), end: period.periodEnd.toISOString() }
    : null,
  updatedAt: settings.updatedAt.toISOString(),
})

export interface OverageSettingsServiceDeps {
  readonly db: Db
}

export const makeOverageSettingsService = (deps: OverageSettingsServiceDeps) => {
  const { db } = deps

  const getOverageSettings = async (tenantId: string, tx?: Db | DbTx): Promise<OverageSettingsOutput> => {
    const run = async (client: Db | DbTx): Promise<OverageSettingsOutput> => {
      const [tenantRow] = await client
        .select({ tenantId: t.tenant.tenantId })
        .from(t.tenant)
        .where(eq(t.tenant.tenantId, tenantId))
        .limit(1)
      if (!tenantRow) {
        throw new OverageSettingsError('ORGANIZATION_NOT_FOUND', 'Organização não encontrada', 404)
      }

      const settings = await ensureSettings(client, tenantId)
      const active = await makeAssignmentService({ db }).getActiveAssignment(tenantId, client as DbTx)
      if (!active) {
        throw new OverageSettingsError(
          'PLAN_ASSIGNMENT_REQUIRED',
          'A organização não possui uma atribuição comercial vigente',
          409,
        )
      }
      const conditions = readCommercialConditions(active.assignment.commercialSnapshot)
      if (!conditions) {
        throw new OverageSettingsError(
          'COMMERCIAL_SNAPSHOT_INVALID',
          'Não foi possível determinar as condições comerciais da organização',
          409,
        )
      }
      const period = await findActiveBillingPeriod(client as DbTx, tenantId, new Date())
      return present(settings, conditions, period)
    }

    return tx ? run(tx) : withTenant(db, tenantId, run)
  }

  const updateOverageSettings = async (
    tenantId: string,
    input: OverageSettingsInput,
    updatedBy: string,
    tx?: DbTx,
  ): Promise<OverageSettingsOutput> => {
    const run = async (client: DbTx): Promise<OverageSettingsOutput> => {
      // O advisory lock do motor de consumo serializa alterações de
      // configuração e reservas. O `FOR UPDATE` na linha do tenant é no-op sob
      // RLS para tenants `technical`, então ele não pode ser o único lock.
      await client.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId.toLowerCase()}::text, 0))`,
      )
      // O mesmo lock do metering serializa alterações de configuração e consumo.
      const [tenantRow] = await client
        .select({ tenantId: t.tenant.tenantId })
        .from(t.tenant)
        .where(eq(t.tenant.tenantId, tenantId))
        .for('update')
        .limit(1)
      if (!tenantRow) {
        throw new OverageSettingsError('ORGANIZATION_NOT_FOUND', 'Organização não encontrada', 404)
      }

      const previous = await ensureSettings(client, tenantId, true)
      const effective = resolveEffectiveSettings(input, previous)

      const active = await makeAssignmentService({ db }).getActiveAssignmentForUpdate(tenantId, client)
      const conditions = active ? readCommercialConditions(active.assignment.commercialSnapshot) : null

      if (effective.overageEnabled && !active) {
        throw new OverageSettingsError(
          'PLAN_ASSIGNMENT_REQUIRED',
          'A organização não possui uma atribuição comercial vigente',
          409,
        )
      }
      if (effective.overageEnabled && !conditions) {
        throw new OverageSettingsError(
          'COMMERCIAL_SNAPSHOT_INVALID',
          'Não foi possível determinar as condições comerciais da organização',
          409,
        )
      }

      const safeConditions = conditions ?? INELIGIBLE_COMMERCIAL_CONDITIONS
      if (effective.overageEnabled && !safeConditions.eligibility.allowed) {
        throw new OverageSettingsError(
          'OVERAGE_NOT_ALLOWED',
          'O plano atribuído à organização não permite uso excedente',
          403,
        )
      }

      const maxOverageUnits = safeConditions.eligibility.maxOverageUnits
      if (
        effective.overageEnabled &&
        effective.overageLimitType === 'limited' &&
        maxOverageUnits !== null &&
        effective.overageLimitAdditional !== null &&
        effective.overageLimitAdditional > maxOverageUnits
      ) {
        throw new OverageSettingsError(
          'OVERAGE_ABOVE_COMMERCIAL_CEILING',
          `O limite adicional (${effective.overageLimitAdditional}) excede o teto comercial do plano (${maxOverageUnits})`,
          409,
        )
      }
      if (
        effective.overageEnabled &&
        effective.overageLimitType === 'unlimited' &&
        maxOverageUnits !== null
      ) {
        throw new OverageSettingsError(
          'OVERAGE_UNLIMITED_NOT_ALLOWED',
          'O plano atribuído impõe um teto comercial de excedente; a modalidade ilimitada não está disponível',
          409,
        )
      }

      const period = await findActiveBillingPeriod(client, tenantId, new Date())
      if (effective.overageEnabled && !period) {
        throw new OverageSettingsError(
          'NO_BILLING_PERIOD',
          'Não há período de cobrança vigente para validar a configuração',
          409,
        )
      }

      if (period && effective.overageEnabled && effective.overageLimitType === 'limited') {
        if (await hasUnassignedConsumption(client, tenantId, period.periodStart, period.periodEnd)) {
          // Não atribuímos eventos sem billing_period_id pela data: isso
          // alteraria retroativamente o comprometimento. Sem uma apuração
          // confiável, qualquer configuração limitada falha fechado.
          throw new OverageSettingsError(
            'UNASSIGNED_CONSUMPTION',
            'Existe consumo faturável no período sem associação ao ciclo de cobrança; regularize a associação antes de configurar um limite',
            409,
          )
        }
        const confirmed = await getConfirmedConsumption(client, tenantId, period.id)
        // billable inclui consumo da franquia e excedente; a franquia é
        // descontada somente aqui, nunca pelo produtor do evento. Reservas
        // ativas também comprometem o limite: reduzir abaixo delas permitiria
        // capturas acima do teto recém-configurado.
        const reservedOverage = await getReservedOverageUnits(client, tenantId, period.id)
        const committedOverage =
          Math.max(0, confirmed - safeConditions.includedValidations) + reservedOverage
        if (
          effective.overageLimitAdditional !== null &&
          effective.overageLimitAdditional < committedOverage
        ) {
          throw new OverageSettingsError(
            'OVERAGE_LIMIT_BELOW_CONSUMPTION',
            `O limite adicional (${effective.overageLimitAdditional}) é inferior ao excedente confirmado no período (${committedOverage})`,
            409,
          )
        }
      }

      const changed =
        previous.overageEnabled !== effective.overageEnabled ||
        previous.overageLimitType !== effective.overageLimitType ||
        previous.overageLimitAdditional !== effective.overageLimitAdditional

      // No-op não altera updated_by/updated_at nem gera auditoria.
      if (!changed) return present(previous, safeConditions, period)

      const [persisted] = await client
        .update(t.tenantBillingSettings)
        .set({
          overageEnabled: effective.overageEnabled,
          overageLimitType: effective.overageLimitType,
          overageLimitAdditional: effective.overageLimitAdditional,
          updatedBy,
          updatedAt: new Date(),
        })
        .where(eq(t.tenantBillingSettings.tenantId, tenantId))
        .returning()
      if (!persisted) {
        throw new OverageSettingsError('SETTINGS_NOT_FOUND', 'Falha ao atualizar configurações', 409)
      }

      await client.insert(t.auditLog).values({
        tenantId,
        actor: updatedBy,
        action: 'tenant_billing_settings.updated',
        targetType: 'tenant_billing_settings',
        targetId: tenantId,
        details: {
          source: 'verifier_api',
          previous: {
            overageEnabled: previous.overageEnabled,
            overageLimitType: previous.overageLimitType,
            overageLimitAdditional: previous.overageLimitAdditional,
          },
          current: {
            overageEnabled: effective.overageEnabled,
            overageLimitType: effective.overageLimitType,
            overageLimitAdditional: effective.overageLimitAdditional,
          },
          commercialEligibility: safeConditions.eligibility,
          includedValidations: safeConditions.includedValidations,
          billingPeriod: period
            ? { start: period.periodStart.toISOString(), end: period.periodEnd.toISOString() }
            : null,
        },
      })

      return present(persisted, safeConditions, period)
    }

    return tx ? run(tx) : withTenant(db, tenantId, run)
  }

  return { getOverageSettings, updateOverageSettings }
}

export type OverageSettingsService = ReturnType<typeof makeOverageSettingsService>
