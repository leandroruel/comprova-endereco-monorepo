import {
  BillingPlanService,
  CustomerService,
  InvoiceService,
  SubscriptionService,
  makeRechargeService,
  type ProviderRegistry,
} from '@comprova/billing-core'
import { and, asc, notInArray, sql, type Db } from '@comprova/db'
import * as t from '@comprova/db'
import type { Logger, Metrics } from '@comprova/observability'

export interface BillingReconciliationTickResult {
  readonly subscriptions: number
  readonly recharges: number
  readonly divergences: number
  readonly failures: number
  readonly webhookErrors: number
  readonly skipped: boolean
}

const DEFAULT_BATCH_SIZE = 25
/** Evita disputar escrita com um webhook recém-processado. */
const CANDIDATE_MIN_AGE_MINUTES = 2

/**
 * Reconciliação agendada com o provedor: assinaturas não terminais e recargas
 * inconclusivas. Complementa os webhooks (não os substitui) e usa os mesmos
 * caminhos idempotentes de sincronização e crédito.
 *
 * - Lote limitado e ordenado pelo registro mais antigo.
 * - Uma trava advisory global impede execução concorrente entre workers; todas
 *   as operações continuam idempotentes caso dois processos se sobreponham.
 * - Falhas são registradas por item e não abortam o restante do lote.
 */
export const billingReconciliationTick = async (deps: {
  readonly adminDb: Db
  readonly providerRegistry: ProviderRegistry
  readonly logger: Logger
  readonly metrics?: Pick<Metrics, 'billingReconciliation' | 'billingRecharges'>
  readonly batchSize?: number
}): Promise<BillingReconciliationTickResult> => {
  const { adminDb, providerRegistry, logger } = deps
  const batchSize = deps.batchSize ?? DEFAULT_BATCH_SIZE
  const result = {
    subscriptions: 0,
    recharges: 0,
    divergences: 0,
    failures: 0,
    webhookErrors: 0,
    skipped: false,
  }
  const observe = (kind: string, outcome: string) =>
    deps.metrics?.billingReconciliation.labels(kind, outcome).inc()

  // Lock TRANSACIONAL: é liberado automaticamente no commit/rollback, mesmo
  // que o pool use outra conexão para o trabalho do lote. A versão anterior
  // (`pg_try_advisory_lock`) ficava presa na sessão quando lock e unlock
  // caíam em conexões diferentes, impedindo todos os ticks seguintes.
  const [lock] = await adminDb.execute<{ acquired: boolean }>(
    sql`SELECT pg_try_advisory_xact_lock(hashtext('billing-reconciliation')) AS acquired`,
  )
  if (!lock?.acquired) {
    logger.info({ event: 'billing.reconciliation.skipped' }, 'another worker holds the reconciliation lock')
    observe('tick', 'skipped')
    return { ...result, skipped: true }
  }

  const planService = new BillingPlanService(adminDb, providerRegistry)
  const customerService = new CustomerService(adminDb, providerRegistry)
  const invoiceService = new InvoiceService(adminDb, providerRegistry, customerService)
  const subscriptionService = new SubscriptionService(
    adminDb,
    providerRegistry,
    planService,
    customerService,
    invoiceService,
  )
  const rechargeService = makeRechargeService({
    db: adminDb,
    adminDb,
    providerRegistry,
    logger,
    ...(deps.metrics !== undefined ? { metrics: deps.metrics } : {}),
  })

  // 1. Assinaturas não terminais, mais antigas primeiro. A leitura no provedor
  //    é feita agora (não é um evento atrasado) e a escrita segue o mesmo
  //    caminho dos webhooks.
  const subscriptions = await adminDb
    .select({
      tenantId: t.tenantSubscription.tenantId,
      providerSubscriptionId: t.tenantSubscription.providerSubscriptionId,
      providerName: t.tenantSubscription.providerName,
      status: t.tenantSubscription.status,
    })
    .from(t.tenantSubscription)
    .where(
      and(
        notInArray(t.tenantSubscription.status, ['canceled', 'incomplete_expired']),
        sql`${t.tenantSubscription.providerSubscriptionId} IS NOT NULL`,
        sql`${t.tenantSubscription.updatedAt} < now() - make_interval(mins => ${CANDIDATE_MIN_AGE_MINUTES})`,
      ),
    )
    .orderBy(asc(t.tenantSubscription.updatedAt))
    .limit(batchSize)

    // Processar fora da transação principal: não manter conexão aberta durante chamadas externas
    for (const subscription of subscriptions) {
      if (!subscription.providerSubscriptionId) continue
      try {
        await subscriptionService.reconcileSubscription(
          subscription.providerSubscriptionId,
          subscription.providerName,
          subscription.tenantId,
        )
        result.subscriptions++
        observe('subscription', 'synced')
      } catch (error) {
        result.failures++
        observe('subscription', 'failed')
        logger.error(
          {
            event: 'billing.reconciliation.subscription_failed',
            tenantId: subscription.tenantId,
            providerSubscriptionId: subscription.providerSubscriptionId,
            error: error instanceof Error ? error.message : String(error),
          },
          'subscription reconciliation failed',
        )
      }
    }

    // 2. Recargas inconclusivas ou com compensação pendente.
    // Inclui status 'failed' para recuperar pagamentos com sucesso após falha.
    const recharges = await adminDb.execute<{ recharge_id: string; tenant_id: string }>(sql`
      SELECT recharge_id, tenant_id
      FROM wallet_recharge
      WHERE (
        status IN ('pending', 'action_required', 'disputed', 'failed')
        OR compensation_status IN ('pending', 'insufficient_balance')
      )
      AND updated_at < now() - make_interval(mins => ${CANDIDATE_MIN_AGE_MINUTES})
      ORDER BY updated_at ASC
      LIMIT ${batchSize}
    `)
    for (const recharge of recharges) {
      try {
        await rechargeService.syncRecharge(recharge.tenant_id, recharge.recharge_id)
        result.recharges++
        observe('recharge', 'synced')
      } catch (error) {
        result.failures++
        observe('recharge', 'failed')
        logger.error(
          {
            event: 'billing.reconciliation.recharge_failed',
            tenantId: recharge.tenant_id,
            rechargeId: recharge.recharge_id,
            error: error instanceof Error ? error.message : String(error),
          },
          'recharge reconciliation failed',
        )
      }
    }

    // 3. Webhooks com erro persistente viram sinal operacional.
    const [webhookError] = await adminDb.execute<{ count: number }>(sql`
      SELECT count(*)::int AS count
      FROM provider_webhook_event
      WHERE processing_error IS NOT NULL AND processed_at IS NULL
    `)
    result.webhookErrors = Number(webhookError?.count ?? 0)
    if (result.webhookErrors > 0) {
      observe('webhook', 'persistent_error')
      logger.warn(
        { event: 'billing.reconciliation.webhook_errors', count: result.webhookErrors },
        'provider webhooks with persistent processing error',
      )
    }

    logger.info(
      { event: 'billing.reconciliation.completed', ...result },
      'billing reconciliation tick completed',
    )
    return result
}
