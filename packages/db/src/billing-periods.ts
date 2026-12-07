import { and, desc, eq, gt, lte } from 'drizzle-orm'
import type { DbTx } from './client.js'
import * as t from './schemas/index.js'

/**
 * Busca o período de cobrança vigente (status `active`) para um tenant em um
 * instante, opcionalmente restrito a uma assinatura.
 *
 * O intervalo é semiaberto: `period_start` é inclusivo e `period_end` é
 * exclusivo. Retorna `null` quando não há período vigente.
 *
 * Primitive de baixo nível usada tanto pelo metering (packages/db) quanto pelo
 * serviço de domínio (packages/billing-core), evitando dependência cíclica
 * entre os pacotes.
 *
 * @param tx Transação já com contexto de tenant (via withTenant).
 */
export const findActiveBillingPeriod = async (
  tx: DbTx,
  tenantId: string,
  at: Date,
  subscriptionId?: string,
): Promise<t.TenantBillingPeriod | null> => {
  const conditions = [
    eq(t.tenantBillingPeriod.tenantId, tenantId),
    eq(t.tenantBillingPeriod.status, 'active'),
    lte(t.tenantBillingPeriod.periodStart, at),
    gt(t.tenantBillingPeriod.periodEnd, at),
  ]
  if (subscriptionId !== undefined) {
    conditions.push(eq(t.tenantBillingPeriod.subscriptionId, subscriptionId))
  }

  const [period] = await tx
    .select()
    .from(t.tenantBillingPeriod)
    .where(and(...conditions))
    .orderBy(desc(t.tenantBillingPeriod.periodStart))
    .limit(1)

  return (period as t.TenantBillingPeriod | undefined) ?? null
}
