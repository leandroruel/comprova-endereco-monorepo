import { randomUUID } from 'node:crypto'
import {
  adjustWallet,
  and,
  desc,
  eq,
  findActiveBillingPeriod,
  getWalletBalance,
  inArray,
  listWalletLedger,
  normalizeCommercialSnapshot,
  sql,
  withTenant,
  type Db,
} from '@comprova/db'
import * as t from '@comprova/db'
import { makeAssignmentService, makeConsumptionService } from '@comprova/billing-core'
import type { Logger, Metrics } from '@comprova/observability'
import type {
  AdminWalletAdjustmentBody,
  AdminWalletMutationBody,
  WalletEntriesQuery,
  WalletOperationsQuery,
} from './wallet.schema.js'

export class WalletServiceError extends Error {
  constructor(
    readonly status: 400 | 402 | 404 | 409,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'WalletServiceError'
  }
}

const metadataString = (metadata: Record<string, unknown>, key: string): string | null => {
  const value = metadata[key]
  return typeof value === 'string' && value.length > 0 ? value : null
}

export const makeWalletService = (deps: {
  readonly db: Db
  readonly logger?: Logger
  readonly metrics?: Pick<Metrics, 'consumptionFinancialOperations'>
}) => {
  const { db, logger, metrics } = deps

  const getOverview = async (tenantId: string) =>
    withTenant(db, tenantId, async (tx) => {
      const balance = await getWalletBalance(tx)
      const [totals] = await tx.execute<{
        overage_debit_micros: number | string | null
        credit_micros: number | string | null
        release_micros: number | string | null
        adjustment_micros: number | string | null
      }>(sql`
        SELECT
          COALESCE(SUM(amount_micros) FILTER (
            WHERE entry_type = 'debit' AND reference_type = 'consumption_reservation'
          ), 0) AS overage_debit_micros,
          COALESCE(SUM(amount_micros) FILTER (WHERE entry_type = 'credit'), 0) AS credit_micros,
          COALESCE(SUM(amount_micros) FILTER (WHERE entry_type = 'release'), 0) AS release_micros,
          COALESCE(SUM(amount_micros) FILTER (WHERE entry_type = 'adjustment'), 0) AS adjustment_micros
        FROM wallet_ledger
        WHERE tenant_id = app_tenant_id()
      `)

      const assignment = await makeAssignmentService({ db }).getActiveAssignment(tenantId, tx)
      let overage = {
        enabled: false,
        unitPriceMicros: '0',
        currency: 'BRL',
        hasSufficientBalance: false,
      }
      if (assignment) {
        try {
          const snapshot = normalizeCommercialSnapshot(assignment.assignment.commercialSnapshot)
          const [settings] = await tx
            .select({ overageEnabled: t.tenantBillingSettings.overageEnabled })
            .from(t.tenantBillingSettings)
            .where(eq(t.tenantBillingSettings.tenantId, tenantId))
            .limit(1)
          const enabled = snapshot.overageAllowed && (settings?.overageEnabled ?? false)
          overage = {
            enabled,
            unitPriceMicros: BigInt(snapshot.pricePerValidationMicros).toString(),
            currency: snapshot.currency,
            hasSufficientBalance:
              enabled &&
              snapshot.pricePerValidationMicros >= 0 &&
              (balance?.availableBalanceMicros ?? 0n) >= BigInt(snapshot.pricePerValidationMicros),
          }
        } catch {
          // Um snapshot inválido nunca deve autorizar excedente nem quebrar a
          // consulta do saldo da franquia.
        }
      }

      // Consumo do ciclo vigente para a área do cliente: franquia contratada,
      // consumida/restante e excedente confirmado, reservado e disponível.
      let consumption: {
        includedValidations: number
        confirmedUnits: number
        remainingIncludedUnits: number
        overageConfirmedUnits: number
        overageReservedUnits: number
        overageEnabled: boolean
        overageLimitType: 'limited' | 'unlimited'
        overageLimitAdditional: number
        availableOverageUnits: number | null
        periodStart: string
        periodEnd: string
      } | null = null
      if (assignment) {
        const snapshot = normalizeCommercialSnapshot(assignment.assignment.commercialSnapshot)
        const period = await findActiveBillingPeriod(tx, tenantId, new Date())
        if (period) {
          const [usage] = await tx.execute<{ confirmed: number | string }>(sql`
            SELECT COALESCE(SUM(units), 0)::int AS confirmed
            FROM usage_event
            WHERE tenant_id = app_tenant_id()
              AND billing_period_id = ${period.id}
              AND billable = true
              AND validation_id IS NOT NULL
          `)
          const [reserved] = await tx.execute<{ units: number | string }>(sql`
            SELECT COALESCE(SUM(op.units), 0)::int AS units
            FROM tenant_consumption_financial_op op
            JOIN tenant_consumption_reservation r
              ON r.tenant_id = op.tenant_id
             AND r.reservation_id = op.reservation_id
             AND r.authorization_id = op.authorization_id
            WHERE op.tenant_id = app_tenant_id()
              AND r.billing_period_id = ${period.id}
              AND r.status = 'reserved'
              AND op.status IN ('reserved', 'not_required')
          `)
          const [settings] = await tx
            .select({
              overageEnabled: t.tenantBillingSettings.overageEnabled,
              overageLimitType: t.tenantBillingSettings.overageLimitType,
              overageLimitAdditional: t.tenantBillingSettings.overageLimitAdditional,
            })
            .from(t.tenantBillingSettings)
            .where(eq(t.tenantBillingSettings.tenantId, tenantId))
            .limit(1)
          const confirmed = Number(usage?.confirmed ?? 0)
          const confirmedOverage = Math.max(0, confirmed - snapshot.includedValidations)
          const reservedOverage = Number(reserved?.units ?? 0)
          const limitType = settings?.overageLimitType ?? 'limited'
          const limitAdditional = settings?.overageLimitAdditional ?? 0
          consumption = {
            includedValidations: snapshot.includedValidations,
            confirmedUnits: confirmed,
            remainingIncludedUnits: Math.max(0, snapshot.includedValidations - confirmed),
            overageConfirmedUnits: confirmedOverage,
            overageReservedUnits: reservedOverage,
            overageEnabled: settings?.overageEnabled ?? false,
            overageLimitType: limitType,
            overageLimitAdditional: limitAdditional,
            availableOverageUnits:
              limitType === 'unlimited'
                ? null
                : Math.max(0, limitAdditional - confirmedOverage - reservedOverage),
            periodStart: period.periodStart.toISOString(),
            periodEnd: period.periodEnd.toISOString(),
          }
        }
      }

      return {
        tenantId,
        currency: balance?.currency ?? overage.currency,
        consumption,
        balance: {
          availableBalanceMicros: (balance?.availableBalanceMicros ?? 0n).toString(),
          reservedBalanceMicros: (balance?.reservedBalanceMicros ?? 0n).toString(),
          totalBalanceMicros: (balance?.totalBalanceMicros ?? 0n).toString(),
          version: balance?.version ?? 0,
          updatedAt: balance?.updatedAt.toISOString() ?? null,
        },
        totals: {
          overageDebitMicros: BigInt(totals?.overage_debit_micros ?? 0).toString(),
          creditMicros: BigInt(totals?.credit_micros ?? 0).toString(),
          releaseMicros: BigInt(totals?.release_micros ?? 0).toString(),
          adjustmentMicros: BigInt(totals?.adjustment_micros ?? 0).toString(),
        },
        overage,
      }
    })

  const listEntries = async (tenantId: string, query: WalletEntriesQuery) =>
    withTenant(db, tenantId, async (tx) => {
      const entries = await listWalletLedger(tx, query)
      return {
        limit: query.limit,
        offset: query.offset,
        entries: entries.map((entry) => ({
          entryId: entry.entryId.toString(),
          entryType: entry.entryType,
          amountMicros: entry.amountMicros.toString(),
          balanceAfterMicros: entry.balanceAfterMicros.toString(),
          reservedAfterMicros: entry.reservedAfterMicros.toString(),
          currency: entry.currency,
          referenceType: entry.referenceType,
          referenceId: entry.referenceId,
          validationId: metadataString(entry.metadata, 'validation_id'),
          usageEventId: metadataString(entry.metadata, 'usage_event_id'),
          billingPeriodId: metadataString(entry.metadata, 'billing_period_id'),
          actor: entry.actor,
          reason: entry.reason,
          createdAt: entry.createdAt.toISOString(),
        })),
      }
    })

  const listOperations = async (tenantId: string, query: WalletOperationsQuery) =>
    withTenant(db, tenantId, async (tx) => {
      const operations = await tx
        .select()
        .from(t.tenantConsumptionFinancialOp)
        .where(
          query.pending
            ? and(
                eq(t.tenantConsumptionFinancialOp.tenantId, tenantId),
                inArray(t.tenantConsumptionFinancialOp.status, ['reserved', 'failed', 'ambiguous']),
              )
            : query.status
              ? and(
                  eq(t.tenantConsumptionFinancialOp.tenantId, tenantId),
                  eq(t.tenantConsumptionFinancialOp.status, query.status),
                )
              : eq(t.tenantConsumptionFinancialOp.tenantId, tenantId),
        )
        .orderBy(desc(t.tenantConsumptionFinancialOp.createdAt))
        .limit(query.limit)
        .offset(query.offset)
      return {
        limit: query.limit,
        offset: query.offset,
        operations: operations.map((op) => ({
          financialOpId: op.financialOpId,
          reservationId: op.reservationId,
          validationId: op.validationId,
          billingPeriodId: op.billingPeriodId,
          usageEventId: op.usageEventId,
          status: op.status,
          units: op.units,
          unitPriceMicros: op.unitPriceMicros.toString(),
          amountMicros: op.amountMicros.toString(),
          currency: op.currency,
          failureReason: op.failureReason,
          createdAt: op.createdAt.toISOString(),
          updatedAt: op.updatedAt.toISOString(),
          capturedAt: op.capturedAt?.toISOString() ?? null,
          releasedAt: op.releasedAt?.toISOString() ?? null,
        })),
      }
    })

  const mutateAdminWallet = async (
    tenantId: string,
    actorAdminId: string,
    body: AdminWalletMutationBody | AdminWalletAdjustmentBody,
    action: 'wallet.credit' | 'wallet.adjust',
  ) =>
    withTenant(db, tenantId, async (tx) => {
      const [tenant] = await tx
        .select({ tenantId: t.tenant.tenantId })
        .from(t.tenant)
        .where(eq(t.tenant.tenantId, tenantId))
        .limit(1)
      if (!tenant) throw new WalletServiceError(404, 'ORGANIZATION_NOT_FOUND', 'Organização não encontrada')

      const amountMicros = BigInt(body.amountMicros)
      const wallet = await getWalletBalance(tx)
      const currency = wallet?.currency ?? body.currency ?? 'BRL'
      if (wallet && body.currency !== undefined && body.currency !== wallet.currency) {
        throw new WalletServiceError(
          409,
          'WALLET_CURRENCY_MISMATCH',
          'A moeda informada é diferente da moeda da wallet',
        )
      }
      const expectedEntryType = amountMicros > 0n ? 'credit' : 'adjustment'

      const [existing] = await tx.execute<{
        amount_micros: number | string
        reason: string | null
        action: string | null
        entry_type: string
        currency: string
      }>(sql`
        SELECT amount_micros, reason, metadata->>'action' AS action, entry_type, currency
        FROM wallet_ledger
        WHERE tenant_id = app_tenant_id() AND idempotency_key = ${body.idempotencyKey}
        LIMIT 1
      `)
      if (
        existing &&
        (BigInt(existing.amount_micros) !== (amountMicros < 0n ? -amountMicros : amountMicros) ||
          existing.reason !== body.reason ||
          existing.action !== action ||
          existing.entry_type !== expectedEntryType ||
          existing.currency !== currency)
      ) {
        throw new WalletServiceError(
          409,
          'IDEMPOTENCY_MISMATCH',
          'A chave de idempotência já foi utilizada para outra operação financeira',
        )
      }

      const referenceId = randomUUID()
      const result = await adjustWallet(tx, {
        amountMicros,
        referenceId,
        currency,
        actor: `admin:${actorAdminId}`,
        reason: body.reason,
        idempotencyKey: body.idempotencyKey,
        metadata: { action },
      })
      if (result.status === 'skipped') {
        if (result.reason === 'currency_mismatch') {
          throw new WalletServiceError(
            409,
            'WALLET_CURRENCY_MISMATCH',
            'A moeda da operação é diferente da moeda da wallet',
          )
        }
        if (result.reason === 'balance_overflow') {
          throw new WalletServiceError(
            409,
            'WALLET_BALANCE_OVERFLOW',
            'O crédito excede o saldo máximo suportado pela wallet',
          )
        }
        if (result.reason === 'idempotency_mismatch') {
          throw new WalletServiceError(
            409,
            'IDEMPOTENCY_MISMATCH',
            'A chave de idempotência já foi utilizada para outra operação financeira',
          )
        }
        throw new WalletServiceError(
          result.reason === 'no_wallet' ? 404 : 402,
          result.reason === 'no_wallet' ? 'WALLET_NOT_FOUND' : 'INSUFFICIENT_WALLET_BALANCE',
          result.reason === 'no_wallet'
            ? 'A organização ainda não possui wallet'
            : 'Saldo insuficiente para o ajuste negativo',
        )
      }

      await tx.insert(t.auditLog).values({
        tenantId,
        actor: `admin:${actorAdminId}`,
        action,
        targetType: 'wallet',
        targetId: tenantId,
        details: {
          entryId: result.entryId.toString(),
          amountMicros: amountMicros.toString(),
          reason: body.reason,
          idempotencyKey: body.idempotencyKey,
          replayed: result.status === 'replayed',
        },
      })

      return {
        status: result.status,
        entryId: result.entryId.toString(),
        currency,
        balance: {
          availableBalanceMicros: result.availableBalanceMicros.toString(),
          reservedBalanceMicros: result.reservedBalanceMicros.toString(),
          totalBalanceMicros: (result.availableBalanceMicros + result.reservedBalanceMicros).toString(),
        },
      }
    })

  const reconcile = async (tenantId: string) =>
    withTenant(db, tenantId, async (tx) => {
      const result = await makeConsumptionService({
        db,
        ...(logger !== undefined ? { logger } : {}),
        ...(metrics !== undefined ? { metrics } : {}),
      }).reconcileConsumptionReservations(tenantId, tx)
      return { ...result, divergences: [...result.divergences] }
    })

  return { getOverview, listEntries, listOperations, mutateAdminWallet, reconcile }
}

export type WalletService = ReturnType<typeof makeWalletService>
