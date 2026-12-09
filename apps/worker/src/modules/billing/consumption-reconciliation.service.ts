import { makeConsumptionService } from '@comprova/billing-core'
import { sql, withTenant, type Db } from '@comprova/db'
import type { Logger } from '@comprova/observability'

export interface ConsumptionReconciliationTickResult {
  readonly tenants: number
  readonly confirmed: number
  readonly expired: number
  readonly captured: number
  readonly released: number
  readonly ambiguous: number
}

/**
 * Seleciona somente tenants com trabalho financeiro pendente e executa o mesmo
 * reconciler do motor de consumo, com contexto RLS por tenant. O pool admin é
 * usado apenas para descobrir candidatos; as mutações continuam tenant-scoped.
 */
export const consumptionReconciliationTick = async (deps: {
  readonly adminDb: Db
  readonly logger: Logger
  readonly limit?: number
}): Promise<ConsumptionReconciliationTickResult> => {
  const limit = Math.min(Math.max(deps.limit ?? 50, 1), 200)
  const candidates = await deps.adminDb.execute<{ tenant_id: string }>(sql`
    SELECT tenant_id
    FROM (
      SELECT tenant_id FROM tenant_consumption_reservation WHERE status = 'reserved'
      UNION
      SELECT tenant_id FROM tenant_consumption_financial_op WHERE status IN ('reserved', 'released', 'failed')
      UNION
      SELECT r.tenant_id
      FROM tenant_consumption_reservation r
      WHERE r.status = 'confirmed' AND r.bucket = 'overage'
        AND NOT EXISTS (
          SELECT 1 FROM tenant_consumption_financial_op op WHERE op.reservation_id = r.reservation_id
        )
      UNION
      SELECT tenant_id
      FROM (
        SELECT tenant_id, reference_id
        FROM wallet_ledger
        WHERE reference_type = 'consumption_reservation' AND entry_type = 'debit'
        GROUP BY tenant_id, reference_id
        HAVING count(*) > 1
      ) duplicate_captures
    ) candidates
    ORDER BY tenant_id
    LIMIT ${limit}
  `)

  const totals = { tenants: 0, confirmed: 0, expired: 0, captured: 0, released: 0, ambiguous: 0 }
  for (const candidate of candidates) {
    try {
      const result = await withTenant(deps.adminDb, candidate.tenant_id, async (tx) =>
        makeConsumptionService({ db: deps.adminDb, logger: deps.logger }).reconcileConsumptionReservations(
          candidate.tenant_id,
          tx,
        ),
      )
      totals.tenants += 1
      totals.confirmed += result.confirmed
      totals.expired += result.expired
      totals.captured += result.financialCaptured
      totals.released += result.financialReleased
      totals.ambiguous += result.financialAmbiguous
      if (result.divergences.length > 0) {
        deps.logger.warn(
          {
            event: 'consumption.reconciliation.completed',
            tenantId: candidate.tenant_id,
            confirmed: result.confirmed,
            expired: result.expired,
            financialCaptured: result.financialCaptured,
            financialReleased: result.financialReleased,
            financialAmbiguous: result.financialAmbiguous,
            divergenceTypes: [...new Set(result.divergences.map((item) => item.type))],
          },
          'consumption reconciliation found financial divergences',
        )
      }
    } catch (error) {
      // Não ignora a falha: ela é estruturada e o tenant permanece candidato no
      // próximo tick. Os demais tenants não são bloqueados por uma divergência.
      deps.logger.error(
        {
          event: 'consumption.reconciliation.failed',
          tenantId: candidate.tenant_id,
          error_name: error instanceof Error ? error.name : 'unknown',
          error_message: error instanceof Error ? error.message : String(error),
        },
        'consumption reconciliation failed for tenant',
      )
    }
  }
  return totals
}
