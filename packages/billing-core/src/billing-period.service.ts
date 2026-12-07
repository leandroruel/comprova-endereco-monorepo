/**
 * Serviço de períodos de cobrança (tenant_billing_period).
 *
 * Representa ciclos de cobrança associados a assinaturas, persistidos
 * localmente para que a apuração de consumo não dependa de consultas ao
 * provider Stripe nem do mês-calendário.
 *
 * Estados:
 * - 'active': período vigente; eventos de consumo podem ser associados a ele.
 * - 'completed': período encerrado; não recebe novos eventos.
 * - 'canceled': período cancelado junto com a assinatura.
 *
 * Todas as operações executam com contexto de tenant (withTenant) para
 * respeitar RLS.
 */

import type { DbTx } from '@comprova/db'
import * as t from '@comprova/db'
import { and, desc, eq, findActiveBillingPeriod, sql } from '@comprova/db'
import { BillingError } from './errors.js'

/**
 * Erro lançado quando não há período de cobrança vigente para o tenant
 * no instante informado.
 */
export class BillingPeriodNotFoundError extends BillingError {
  constructor(tenantId: string, at: Date) {
    super(
      'not_found',
      `Nenhum período de cobrança vigente para o tenant ${tenantId} no instante ${at.toISOString()}`,
    )
    this.name = 'BillingPeriodNotFoundError'
  }
}

/**
 * Erro lançado quando não há período de cobrança vigente para o tenant
 * (sem especificar instante).
 */
export class NoBillingPeriodError extends BillingError {
  constructor(tenantId: string) {
    super('not_found', `Nenhum período de cobrança para o tenant ${tenantId}`)
    this.name = 'NoBillingPeriodError'
  }
}

/**
 * Cria um período de cobrança para uma assinatura.
 *
 * Não cria períodos duplicados: se já existe um período ATIVO com o mesmo
 * (tenant_id, subscription_id, period_start), retorna o existente. Se o
 * período existente estiver encerrado (`completed`/`canceled`), lança conflito
 * em vez de devolvê-lo como se fosse o ciclo corrente.
 *
 * @param tx Transação já com contexto de tenant (via withTenant).
 */
export const createBillingPeriod = async (
  tx: DbTx,
  input: {
    readonly tenantId: string
    readonly subscriptionId: string
    readonly periodStart: Date
    readonly periodEnd: Date
  },
): Promise<t.TenantBillingPeriod> => {
  const { tenantId, subscriptionId, periodStart, periodEnd } = input

  // Validação de integridade: início anterior ao fim.
  if (periodStart >= periodEnd) {
    throw new BillingError(
      'validation',
      `period_start (${periodStart.toISOString()}) deve ser anterior a period_end (${periodEnd.toISOString()})`,
    )
  }

  const [period] = await tx
    .insert(t.tenantBillingPeriod)
    .values({
      tenantId,
      subscriptionId,
      periodStart,
      periodEnd,
      status: 'active',
    })
    .onConflictDoNothing()
    .returning()

  if (period) {
    return period as t.TenantBillingPeriod
  }

  // Conflito na unique constraint: outro processo já criou o mesmo período.
  // Retorna o existente.
  const [existing] = await tx
    .select()
    .from(t.tenantBillingPeriod)
    .where(
      and(
        eq(t.tenantBillingPeriod.tenantId, tenantId),
        eq(t.tenantBillingPeriod.subscriptionId, subscriptionId),
        eq(t.tenantBillingPeriod.periodStart, periodStart),
      ),
    )
    .limit(1)

  if (existing) {
    // Um período encerrado com a mesma chave não é o ciclo corrente. Devolvê-lo
    // faria o chamador tratar um ciclo fechado como vigente; sinaliza conflito.
    if (existing.status !== 'active') {
      throw new BillingError(
        'conflict',
        `Período de cobrança já existe com status '${existing.status}' para a assinatura ${subscriptionId}`,
      )
    }
    return existing as t.TenantBillingPeriod
  }

  // O conflito pode ter vindo do índice parcial (0107) que garante um único
  // período vigente por assinatura: já existe um ciclo ativo com outro início.
  const [otherActive] = await tx
    .select({ periodStart: t.tenantBillingPeriod.periodStart })
    .from(t.tenantBillingPeriod)
    .where(
      and(
        eq(t.tenantBillingPeriod.tenantId, tenantId),
        eq(t.tenantBillingPeriod.subscriptionId, subscriptionId),
        eq(t.tenantBillingPeriod.status, 'active'),
      ),
    )
    .limit(1)

  if (otherActive) {
    throw new BillingError(
      'conflict',
      `Assinatura ${subscriptionId} já possui período vigente iniciado em ${otherActive.periodStart.toISOString()}`,
    )
  }

  throw new BillingError('validation', 'Não foi possível criar nem encontrar o período de cobrança')
}

/**
 * Busca o período de cobrança vigente para um tenant em um determinado
 * instante.
 *
 * Retorna o período cujo intervalo [period_start, period_end) contém o
 * instante informado e cujo status é 'active'.
 *
 * Intervalo semiaberto: `period_start` é inclusivo e `period_end` exclusivo.
 * Retorna `null` quando não há período vigente.
 *
 * @param tx Transação já com contexto de tenant (via withTenant).
 */
export const getActiveBillingPeriod = async (
  tenantId: string,
  at: Date,
  tx: DbTx,
): Promise<t.TenantBillingPeriod | null> => {
  return findActiveBillingPeriod(tx, tenantId, at)
}

/**
 * Lista todos os períodos de cobrança de um tenant, ordenados por início
 * decrescente.
 *
 * @param tx Transação já com contexto de tenant (via withTenant).
 */
export const getBillingPeriods = async (
  tenantId: string,
  tx: DbTx,
): Promise<ReadonlyArray<t.TenantBillingPeriod>> => {
  return tx
    .select()
    .from(t.tenantBillingPeriod)
    .where(eq(t.tenantBillingPeriod.tenantId, tenantId))
    .orderBy(desc(t.tenantBillingPeriod.periodStart))
}

/**
 * Marca um período como 'completed' (encerrado).
 *
 * @param tx Transação já com contexto de tenant (via withTenant).
 */
export const completeBillingPeriod = async (
  tx: DbTx,
  billingPeriodId: string,
): Promise<t.TenantBillingPeriod | null> => {
  const [period] = await tx
    .update(t.tenantBillingPeriod)
    .set({ status: 'completed', updatedAt: sql`now()` })
    .where(and(eq(t.tenantBillingPeriod.id, billingPeriodId), eq(t.tenantBillingPeriod.status, 'active')))
    .returning()

  return (period as t.TenantBillingPeriod | undefined) ?? null
}

/**
 * Marca um período como 'canceled'.
 *
 * @param tx Transação já com contexto de tenant (via withTenant).
 */
export const cancelBillingPeriod = async (
  tx: DbTx,
  billingPeriodId: string,
): Promise<t.TenantBillingPeriod | null> => {
  const [period] = await tx
    .update(t.tenantBillingPeriod)
    .set({ status: 'canceled', updatedAt: sql`now()` })
    .where(eq(t.tenantBillingPeriod.id, billingPeriodId))
    .returning()

  return (period as t.TenantBillingPeriod | undefined) ?? null
}

/**
 * Busca ou cria o período de cobrança vigente para uma assinatura em um
 * determinado instante.
 *
 * Se já existe um período ativo que cobre o instante de início, retorna-o.
 * Caso contrário, cria um novo período com os bounds informados.
 *
 * Útil para sincronização de webhooks: se o Stripe reportar um
 * current_period_start/current_period_end, cria ou reutiliza o período.
 *
 * @param tx Transação já com contexto de tenant (via withTenant).
 */
export const getOrCreateBillingPeriod = async (
  tx: DbTx,
  input: {
    readonly tenantId: string
    readonly subscriptionId: string
    readonly periodStart: Date
    readonly periodEnd: Date
  },
): Promise<t.TenantBillingPeriod> => {
  const { tenantId, subscriptionId, periodStart } = input

  // Primeiro, tenta encontrar um período ativo que cobre o instante de início.
  const existing = await findActiveBillingPeriod(tx, tenantId, periodStart, subscriptionId)
  if (existing) {
    return existing
  }

  // Não existe período ativo cobrindo o instante; cria um novo.
  return createBillingPeriod(tx, input)
}

export type BillingPeriodService = {
  readonly createBillingPeriod: typeof createBillingPeriod
  readonly getActiveBillingPeriod: typeof getActiveBillingPeriod
  readonly getBillingPeriods: typeof getBillingPeriods
  readonly completeBillingPeriod: typeof completeBillingPeriod
  readonly cancelBillingPeriod: typeof cancelBillingPeriod
  readonly getOrCreateBillingPeriod: typeof getOrCreateBillingPeriod
}
