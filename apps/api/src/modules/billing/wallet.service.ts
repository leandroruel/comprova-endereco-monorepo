import { randomUUID } from 'node:crypto'
import {
  adjustWallet,
  and,
  desc,
  eq,
  getWalletBalance,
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
        unitPriceMicros: 0,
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
            unitPriceMicros: snapshot.pricePerValidationMicros,
            currency: snapshot.currency,
            hasSufficientBalance:
              enabled &&
              snapshot.pricePerValidationMicros >= 0 &&
              (balance?.availableBalanceMicros ?? 0) >= snapshot.pricePerValidationMicros,
          }
        } catch {
          // Um snapshot inválido nunca deve autorizar excedente nem quebrar a
          // consulta do saldo da franquia.
        }
      }

      return {
        tenantId,
        balance: {
          availableBalanceMicros: balance?.availableBalanceMicros ?? 0,
          reservedBalanceMicros: balance?.reservedBalanceMicros ?? 0,
          totalBalanceMicros: balance?.totalBalanceMicros ?? 0,
          version: balance?.version ?? 0,
          updatedAt: balance?.updatedAt.toISOString() ?? null,
        },
        totals: {
          overageDebitMicros: Number(totals?.overage_debit_micros ?? 0),
          creditMicros: Number(totals?.credit_micros ?? 0),
          releaseMicros: Number(totals?.release_micros ?? 0),
          adjustmentMicros: Number(totals?.adjustment_micros ?? 0),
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
          entryId: entry.entryId,
          entryType: entry.entryType,
          amountMicros: entry.amountMicros,
          balanceAfterMicros: entry.balanceAfterMicros,
          reservedAfterMicros: entry.reservedAfterMicros,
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
          query.status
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
          unitPriceMicros: op.unitPriceMicros,
          amountMicros: op.amountMicros,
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

      const [existing] = await tx.execute<{
        amount_micros: number | string
        reason: string | null
        action: string | null
      }>(sql`
        SELECT amount_micros, reason, metadata->>'action' AS action
        FROM wallet_ledger
        WHERE tenant_id = app_tenant_id() AND idempotency_key = ${body.idempotencyKey}
        LIMIT 1
      `)
      if (
        existing &&
        (Number(existing.amount_micros) !== Math.abs(body.amountMicros) ||
          existing.reason !== body.reason ||
          existing.action !== action)
      ) {
        throw new WalletServiceError(
          409,
          'IDEMPOTENCY_MISMATCH',
          'A chave de idempotência já foi utilizada para outra operação financeira',
        )
      }

      const referenceId = randomUUID()
      const result = await adjustWallet(tx, {
        amountMicros: body.amountMicros,
        referenceId,
        actor: `admin:${actorAdminId}`,
        reason: body.reason,
        idempotencyKey: body.idempotencyKey,
        metadata: { action },
      })
      if (result.status === 'skipped') {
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
          entryId: result.entryId,
          amountMicros: body.amountMicros,
          reason: body.reason,
          idempotencyKey: body.idempotencyKey,
          replayed: result.status === 'replayed',
        },
      })

      return {
        status: result.status,
        entryId: result.entryId,
        balance: {
          availableBalanceMicros: result.availableBalanceMicros,
          reservedBalanceMicros: result.reservedBalanceMicros,
          totalBalanceMicros: result.availableBalanceMicros + result.reservedBalanceMicros,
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
