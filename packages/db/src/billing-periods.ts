import { and, desc, eq, gt, inArray, lte } from 'drizzle-orm'
import type { DbTx } from './client.js'
import * as t from './schemas/index.js'

type BillingPeriodStatus = t.TenantBillingPeriod['status']

const findBillingPeriod = async (
  tx: DbTx,
  tenantId: string,
  at: Date,
  statuses: readonly BillingPeriodStatus[],
  subscriptionId?: string,
): Promise<t.TenantBillingPeriod | null> => {
  const conditions = [
    eq(t.tenantBillingPeriod.tenantId, tenantId),
    inArray(t.tenantBillingPeriod.status, statuses),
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
): Promise<t.TenantBillingPeriod | null> => findBillingPeriod(tx, tenantId, at, ['active'], subscriptionId)

/**
 * Busca o período que cobre um instante, independentemente de ele já ter sido
 * encerrado (`active` ou `completed`). Períodos `canceled` são ignorados.
 *
 * Usado pelo metering: o `occurred_at` de um evento é o início da transação,
 * então uma renovação concorrente pode encerrar o período antes da resolução.
 * O evento continua pertencendo ao ciclo em que ocorreu, e a cota deve ser
 * avaliada nesse mesmo ciclo.
 *
 * @param tx Transação já com contexto de tenant (via withTenant).
 */
export const findBillingPeriodAt = async (
  tx: DbTx,
  tenantId: string,
  at: Date,
  subscriptionId?: string,
): Promise<t.TenantBillingPeriod | null> =>
  findBillingPeriod(tx, tenantId, at, ['active', 'completed'], subscriptionId)
