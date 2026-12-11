import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createDbPool, desc, eq, runMigrations, sql, withTenant } from '@comprova/db'
import * as t from '@comprova/db'
import { startTestDb, TEST_APP_DB_PASSWORD } from '@comprova/testing'
import type {
  BillingProvider,
  NormalizedWebhookEvent,
  ProviderInvoice,
  ProviderSubscription,
} from './provider.js'
import { ProviderRegistry } from './provider-registry.js'
import { BillingPlanService } from './plan.service.js'
import { CustomerService } from './customer.service.js'
import { InvoiceService } from './invoice.service.js'
import { SubscriptionService } from './subscription.service.js'

const testDb = await startTestDb()
await runMigrations({ adminUrl: testDb.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })

const adminPool = createDbPool(testDb.adminUrl)
const appPool = createDbPool(testDb.appUrl)

const TENANT_ID = '11111111-1111-4111-8111-111111111111'
const PLAN_ID = '22222222-2222-4222-8222-222222222222'
const OTHER_PLAN_ID = '44444444-4444-4444-8444-444444444444'
const SUBSCRIPTION_ID = '33333333-3333-4333-8333-333333333333'
const PROVIDER_CUSTOMER_ID = 'cus_test_billing'
const PROVIDER_SUBSCRIPTION_ID = 'sub_test_billing'

const PERIOD_START = new Date('2026-01-01T00:00:00Z')
const PERIOD_END = new Date('2026-02-01T00:00:00Z')
const LOCAL_PAUSED_AT = new Date('2026-01-10T12:00:00Z')

const makeProviderSubscription = (overrides: Partial<ProviderSubscription> = {}): ProviderSubscription => ({
  id: PROVIDER_SUBSCRIPTION_ID,
  customerId: PROVIDER_CUSTOMER_ID,
  priceId: 'price_test',
  status: 'active',
  currentPeriodStart: PERIOD_START,
  currentPeriodEnd: PERIOD_END,
  trialStart: null,
  trialEnd: null,
  cancelAtPeriodEnd: false,
  canceledAt: null,
  pausedAt: null,
  defaultPaymentMethodId: null,
  pauseCollection: null,
  metadata: {},
  items: [],
  ...overrides,
})

class FakeStripeProvider {
  readonly name = 'stripe'
  subscription: ProviderSubscription = makeProviderSubscription()
  /**
   * Respostas enfileiradas para simular snapshots diferentes em chamadas
   * concorrentes. Quando vazia, `getSubscription` devolve `subscription`.
   */
  subscriptionQueue: ProviderSubscription[] = []
  invoice: ProviderInvoice | null = null
  subscriptionError: Error | null = null
  getSubscriptionCalls = 0
  updateSubscriptionCalls = 0
  cancelSubscriptionCalls = 0

  async updateSubscription(): Promise<void> {
    this.updateSubscriptionCalls++
  }

  async cancelSubscription(): Promise<void> {
    this.cancelSubscriptionCalls++
  }

  async attachPaymentMethod(): Promise<void> {}

  async getSubscription(): Promise<ProviderSubscription | null> {
    this.getSubscriptionCalls++
    if (this.subscriptionError) {
      throw this.subscriptionError
    }
    return this.subscriptionQueue.shift() ?? this.subscription
  }

  async getInvoice(): Promise<ProviderInvoice | null> {
    return this.invoice
  }
}

const provider = new FakeStripeProvider()
const registry = new ProviderRegistry()
registry.register(provider as unknown as BillingProvider)

const customerService = new CustomerService(appPool.db, registry)
const invoiceService = new InvoiceService(appPool.db, registry, customerService)
const service = new SubscriptionService(
  appPool.db,
  registry,
  new BillingPlanService(appPool.db, registry),
  customerService,
  invoiceService,
)

const getBillingPeriods = async (): Promise<t.TenantBillingPeriod[]> =>
  adminPool.db
    .select()
    .from(t.tenantBillingPeriod)
    .where(eq(t.tenantBillingPeriod.subscriptionId, SUBSCRIPTION_ID))
    .orderBy(desc(t.tenantBillingPeriod.periodStart))

const getLocalSubscription = async (): Promise<t.TenantSubscription> => {
  const [subscription] = await adminPool.db
    .select()
    .from(t.tenantSubscription)
    .where(eq(t.tenantSubscription.id, SUBSCRIPTION_ID))
    .limit(1)
  if (!subscription) {
    throw new Error('Local subscription not found')
  }
  return subscription
}

const getWebhookRow = async (eventId: string) => {
  const [row] = await adminPool.db
    .select()
    .from(t.providerWebhookEvent)
    .where(
      sql`${t.providerWebhookEvent.providerName} = 'stripe' AND ${t.providerWebhookEvent.providerEventId} = ${eventId}`,
    )
    .limit(1)
  return row
}

const handleSubscriptionEvent = (eventId: string) =>
  service.handleWebhookEvent({
    type: 'subscription.updated',
    providerName: 'stripe',
    providerEventId: eventId,
    providerSubscriptionId: PROVIDER_SUBSCRIPTION_ID,
    providerCustomerId: PROVIDER_CUSTOMER_ID,
    payload: {},
  })

const resetLocalSubscription = async (overrides: Partial<t.NewTenantSubscription> = {}) => {
  await adminPool.db
    .update(t.tenantSubscription)
    .set({
      status: 'active',
      currentPeriodStart: PERIOD_START,
      currentPeriodEnd: PERIOD_END,
      trialStart: null,
      trialEnd: null,
      canceledAt: null,
      cancelAtPeriodEnd: false,
      pausedAt: null,
      paymentMethodId: null,
      ...overrides,
    })
    .where(eq(t.tenantSubscription.id, SUBSCRIPTION_ID))
}

await adminPool.db.insert(t.tenant).values({
  tenantId: TENANT_ID,
  name: 'billing-webhook-test',
  type: 'organization',
  providerName: 'stripe',
  stripeCustomerId: PROVIDER_CUSTOMER_ID,
})

await adminPool.db.insert(t.billingPlan).values([
  {
    id: PLAN_ID,
    name: 'Plano de teste',
    slug: 'plano-de-teste',
    billingModel: 'postpaid',
    currency: 'BRL',
    providerName: 'stripe',
    providerProductId: 'prod_test',
    providerPriceId: 'price_test',
    monthlyPriceMicros: 0,
    includedValidations: 0,
  },
  {
    id: OTHER_PLAN_ID,
    name: 'Outro plano',
    slug: 'outro-plano',
    billingModel: 'postpaid',
    currency: 'BRL',
    providerName: 'stripe',
    providerProductId: 'prod_other',
    providerPriceId: 'price_other',
    monthlyPriceMicros: 0,
    includedValidations: 0,
  },
])

await adminPool.db.insert(t.tenantSubscription).values({
  id: SUBSCRIPTION_ID,
  tenantId: TENANT_ID,
  planId: PLAN_ID,
  providerName: 'stripe',
  providerCustomerId: PROVIDER_CUSTOMER_ID,
  providerSubscriptionId: PROVIDER_SUBSCRIPTION_ID,
  status: 'active',
  currentPeriodStart: PERIOD_START,
  currentPeriodEnd: PERIOD_END,
  periodStart: PERIOD_START,
  periodEnd: PERIOD_END,
  billingCycleAnchor: PERIOD_START,
})

beforeEach(async () => {
  provider.subscription = makeProviderSubscription()
  provider.subscriptionQueue = []
  provider.invoice = null
  provider.subscriptionError = null
  provider.getSubscriptionCalls = 0
  provider.updateSubscriptionCalls = 0
  provider.cancelSubscriptionCalls = 0
  await resetLocalSubscription()
  // Período de cobrança base, como se a assinatura tivesse sido ativada.
  await adminPool.db
    .delete(t.tenantBillingPeriod)
    .where(eq(t.tenantBillingPeriod.subscriptionId, SUBSCRIPTION_ID))
  await adminPool.db.insert(t.tenantBillingPeriod).values({
    tenantId: TENANT_ID,
    subscriptionId: SUBSCRIPTION_ID,
    periodStart: PERIOD_START,
    periodEnd: PERIOD_END,
    status: 'active',
  })
  await adminPool.db.delete(t.providerWebhookEvent)
  await adminPool.db
    .update(t.tenant)
    .set({ stripePaymentMethodId: null })
    .where(eq(t.tenant.tenantId, TENANT_ID))
})

afterAll(async () => {
  await adminPool.end()
  await appPool.end()
  await testDb.stop()
})

describe('sync de campos opcionais da subscription', () => {
  it('preenche trial quando o provider passa a informar', async () => {
    const trialStart = new Date('2026-01-02T00:00:00Z')
    const trialEnd = new Date('2026-01-09T00:00:00Z')
    provider.subscription = makeProviderSubscription({ trialStart, trialEnd })

    await handleSubscriptionEvent('evt_trial_set')

    const local = await getLocalSubscription()
    expect(local.trialStart).toEqual(trialStart)
    expect(local.trialEnd).toEqual(trialEnd)
  })

  it('limpa trial quando o provider deixa de ter trial', async () => {
    await resetLocalSubscription({
      trialStart: new Date('2026-01-02T00:00:00Z'),
      trialEnd: new Date('2026-01-09T00:00:00Z'),
    })

    await handleSubscriptionEvent('evt_trial_cleared')

    const local = await getLocalSubscription()
    expect(local.trialStart).toBeNull()
    expect(local.trialEnd).toBeNull()
  })

  it('limpa canceledAt ao descancelar', async () => {
    await resetLocalSubscription({
      status: 'canceled',
      canceledAt: new Date('2026-01-05T00:00:00Z'),
      cancelAtPeriodEnd: true,
    })

    await handleSubscriptionEvent('evt_uncanceled')

    const local = await getLocalSubscription()
    expect(local.status).toBe('active')
    expect(local.canceledAt).toBeNull()
    expect(local.cancelAtPeriodEnd).toBe(false)
  })

  it('atualiza o payment method e limpa quando removido', async () => {
    await resetLocalSubscription({ paymentMethodId: 'pm_old' })
    provider.subscription = makeProviderSubscription({ defaultPaymentMethodId: 'pm_new' })

    await handleSubscriptionEvent('evt_pm_changed')
    expect((await getLocalSubscription()).paymentMethodId).toBe('pm_new')

    provider.subscription = makeProviderSubscription({ defaultPaymentMethodId: null })
    await handleSubscriptionEvent('evt_pm_removed')
    expect((await getLocalSubscription()).paymentMethodId).toBeNull()
  })

  it('campo não informado pelo provider preserva o valor local (tri-state)', async () => {
    const trialStart = new Date('2026-01-02T00:00:00Z')
    const trialEnd = new Date('2026-01-09T00:00:00Z')
    await resetLocalSubscription({ trialStart, trialEnd })

    // Provider omitiu os campos: nada deve ser sobrescrito.
    provider.subscription = makeProviderSubscription({
      trialStart: undefined,
      trialEnd: undefined,
    })

    await handleSubscriptionEvent('evt_trial_absent')

    const local = await getLocalSubscription()
    expect(local.trialStart).toEqual(trialStart)
    expect(local.trialEnd).toEqual(trialEnd)
  })

  it('repetir a sincronização não altera os valores já sincronizados', async () => {
    const trialStart = new Date('2026-01-02T00:00:00Z')
    const trialEnd = new Date('2026-01-09T00:00:00Z')
    provider.subscription = makeProviderSubscription({ trialStart, trialEnd })

    await handleSubscriptionEvent('evt_repeat_1')
    const first = await getLocalSubscription()

    await handleSubscriptionEvent('evt_repeat_2')
    const second = await getLocalSubscription()

    expect(second.trialStart).toEqual(first.trialStart)
    expect(second.trialEnd).toEqual(first.trialEnd)
    expect(second.status).toBe(first.status)
  })
})

describe('sincronização de período de cobrança', () => {
  const NEXT_START = new Date('2026-02-01T00:00:00Z')
  const NEXT_END = new Date('2026-03-01T00:00:00Z')

  it('renovação encerra o período anterior e cria o novo como ativo', async () => {
    provider.subscription = makeProviderSubscription({
      currentPeriodStart: NEXT_START,
      currentPeriodEnd: NEXT_END,
    })

    await handleSubscriptionEvent('evt_renew_1')

    const periods = await getBillingPeriods()
    expect(periods).toHaveLength(2)
    expect(periods[0]).toMatchObject({
      periodStart: NEXT_START,
      periodEnd: NEXT_END,
      status: 'active',
    })
    expect(periods[1]).toMatchObject({ periodStart: PERIOD_START, status: 'completed' })
  })

  it('repetir a mesma renovação não duplica o período', async () => {
    provider.subscription = makeProviderSubscription({
      currentPeriodStart: NEXT_START,
      currentPeriodEnd: NEXT_END,
    })

    await handleSubscriptionEvent('evt_renew_dup_1')
    await handleSubscriptionEvent('evt_renew_dup_2')

    expect(await getBillingPeriods()).toHaveLength(2)
  })

  it('webhook de renovação anterior (fora de ordem) não retrocede o período', async () => {
    provider.subscription = makeProviderSubscription({
      currentPeriodStart: NEXT_START,
      currentPeriodEnd: NEXT_END,
    })
    await handleSubscriptionEvent('evt_renew_forward')

    // Um evento atrasado do ciclo antigo chega depois: deve ser ignorado.
    provider.subscription = makeProviderSubscription()
    await handleSubscriptionEvent('evt_renew_stale')

    const periods = await getBillingPeriods()
    expect(periods).toHaveLength(2)
    expect(periods[0]).toMatchObject({
      periodStart: NEXT_START,
      periodEnd: NEXT_END,
      status: 'active',
    })
  })

  it('cancelamento encerra o período ativo', async () => {
    await service.handleWebhookEvent({
      type: 'subscription.canceled',
      providerName: 'stripe',
      providerEventId: 'evt_canceled_period',
      providerSubscriptionId: PROVIDER_SUBSCRIPTION_ID,
      providerCustomerId: PROVIDER_CUSTOMER_ID,
      payload: {},
    })

    const periods = await getBillingPeriods()
    expect(periods).toHaveLength(1)
    expect(periods[0]).toMatchObject({ periodStart: PERIOD_START, status: 'completed' })
  })

  it('snapshot terminal do provider encerra o período e não cria novo ciclo', async () => {
    provider.subscription = makeProviderSubscription({
      status: 'canceled',
      currentPeriodStart: NEXT_START,
      currentPeriodEnd: NEXT_END,
    })

    await handleSubscriptionEvent('evt_terminal_canceled')

    const periods = await getBillingPeriods()
    expect(periods).toHaveLength(1)
    expect(periods[0]).toMatchObject({ periodStart: PERIOD_START, status: 'completed' })
    expect((await getLocalSubscription()).status).toBe('canceled')
  })

  it('assinatura ausente no provider encerra o período ativo', async () => {
    provider.subscription = null as unknown as ProviderSubscription

    await handleSubscriptionEvent('evt_missing_provider')

    const periods = await getBillingPeriods()
    expect(periods).toHaveLength(1)
    expect(periods[0]).toMatchObject({ periodStart: PERIOD_START, status: 'completed' })
    expect((await getLocalSubscription()).status).toBe('canceled')
  })

  it('cancelSubscriptionNow encerra o período na mesma operação', async () => {
    await withTenant(appPool.db, TENANT_ID, (tx) => service.cancelSubscriptionNow(SUBSCRIPTION_ID, tx))

    const local = await getLocalSubscription()
    expect(local.status).toBe('canceled')
    const periods = await getBillingPeriods()
    expect(periods).toHaveLength(1)
    expect(periods[0]).toMatchObject({ periodStart: PERIOD_START, status: 'completed' })
  })
})

describe('períodos de cobrança — concorrência e ordem dos eventos', () => {
  const FEB_START = new Date('2026-02-01T00:00:00Z')
  const FEB_END = new Date('2026-03-01T00:00:00Z')
  const MAR_START = new Date('2026-03-01T00:00:00Z')
  const MAR_END = new Date('2026-04-01T00:00:00Z')

  const snapshot = (start: Date, end: Date) =>
    makeProviderSubscription({ currentPeriodStart: start, currentPeriodEnd: end })

  it('duas entregas concorrentes da mesma renovação criam um único período', async () => {
    provider.subscription = snapshot(FEB_START, FEB_END)

    await Promise.all([
      handleSubscriptionEvent('evt_concurrent_renewal'),
      handleSubscriptionEvent('evt_concurrent_renewal'),
    ])

    const periods = await getBillingPeriods()
    expect(periods.filter((period) => period.periodStart.getTime() === FEB_START.getTime())).toHaveLength(1)
    expect(periods.filter((period) => period.status === 'active')).toHaveLength(1)
  })

  it('renovações concorrentes de ciclos distintos mantêm um único período vigente', async () => {
    // Duas entregas diferentes, cada uma lendo um snapshot do provider. A
    // fila força ciclos distintos mesmo com chamadas simultâneas.
    provider.subscriptionQueue = [snapshot(FEB_START, FEB_END), snapshot(MAR_START, MAR_END)]

    await Promise.all([handleSubscriptionEvent('evt_renew_a'), handleSubscriptionEvent('evt_renew_b')])

    const periods = await getBillingPeriods()
    const active = periods.filter((period) => period.status === 'active')

    // O ciclo mais recente vence, independentemente da ordem de commit; o
    // anterior é encerrado e nunca ficam dois vigentes.
    expect(active).toHaveLength(1)
    expect(active[0]!.periodStart).toEqual(MAR_START)
    expect(periods).toHaveLength(3)
    expect(periods.filter((period) => period.periodStart.getTime() === FEB_START.getTime())).toHaveLength(1)
    expect(periods.find((period) => period.periodStart.getTime() === FEB_START.getTime())?.status).toBe(
      'completed',
    )

    const local = await getLocalSubscription()
    expect(local.currentPeriodStart).toEqual(MAR_START)
  })

  it('snapshot atrasado não reabre ciclo encerrado nem retrocede o ponteiro local', async () => {
    provider.subscription = snapshot(FEB_START, FEB_END)
    await handleSubscriptionEvent('evt_forward_feb')

    provider.subscription = snapshot(MAR_START, MAR_END)
    await handleSubscriptionEvent('evt_forward_mar')

    // Snapshot capturado no ciclo de fevereiro, gravado depois do de março.
    provider.subscription = snapshot(FEB_START, FEB_END)
    await handleSubscriptionEvent('evt_stale_feb')

    const periods = await getBillingPeriods()
    const active = periods.filter((period) => period.status === 'active')
    expect(active).toHaveLength(1)
    expect(active[0]!.periodStart).toEqual(MAR_START)
    expect(periods.filter((period) => period.periodStart.getTime() === FEB_START.getTime())).toHaveLength(1)
    expect(periods.find((period) => period.periodStart.getTime() === FEB_START.getTime())?.status).toBe(
      'completed',
    )

    const local = await getLocalSubscription()
    expect(local.currentPeriodStart).toEqual(MAR_START)
    expect(local.currentPeriodEnd).toEqual(MAR_END)
  })
})

describe('subscriptions pausadas', () => {
  it('subscription ativa sem pause_collection permanece ativa e limpa pausedAt', async () => {
    await resetLocalSubscription({ pausedAt: LOCAL_PAUSED_AT })

    await handleSubscriptionEvent('evt_not_paused')

    const local = await getLocalSubscription()
    expect(local.status).toBe('active')
    expect(local.pausedAt).toBeNull()
  })

  it('pause_collection ativa marca a subscription local como paused sem inventar data', async () => {
    await resetLocalSubscription({ status: 'paused', pausedAt: LOCAL_PAUSED_AT })
    provider.subscription = makeProviderSubscription({
      status: 'active',
      pausedAt: undefined,
      pauseCollection: { behavior: 'keep_as_draft', resumesAt: null },
    })

    await handleSubscriptionEvent('evt_collection_paused')

    const local = await getLocalSubscription()
    expect(local.status).toBe('paused')
    expect(local.pausedAt).toEqual(LOCAL_PAUSED_AT)
  })

  it('retomada após pausa volta para active e limpa pausedAt', async () => {
    await resetLocalSubscription({ status: 'paused', pausedAt: LOCAL_PAUSED_AT })

    await handleSubscriptionEvent('evt_resumed')

    const local = await getLocalSubscription()
    expect(local.status).toBe('active')
    expect(local.pausedAt).toBeNull()
  })

  it('past_due sob pausa de cobrança preserva o status de ciclo de vida', async () => {
    await resetLocalSubscription({ status: 'past_due' })
    provider.subscription = makeProviderSubscription({
      status: 'past_due',
      pauseCollection: { behavior: 'mark_uncollectible', resumesAt: null },
    })

    await handleSubscriptionEvent('evt_past_due_paused')

    // A pausa de cobrança não apaga o ciclo de vida: só subscription ativa
    // colapsa para 'paused'.
    expect((await getLocalSubscription()).status).toBe('past_due')
  })

  it('sincronizações repetidas não geram um novo pausedAt', async () => {
    await resetLocalSubscription({ status: 'paused', pausedAt: LOCAL_PAUSED_AT })
    provider.subscription = makeProviderSubscription({
      status: 'active',
      pausedAt: undefined,
      pauseCollection: { behavior: 'void', resumesAt: null },
    })

    await handleSubscriptionEvent('evt_paused_repeat_1')
    await handleSubscriptionEvent('evt_paused_repeat_2')

    const local = await getLocalSubscription()
    expect(local.status).toBe('paused')
    expect(local.pausedAt).toEqual(LOCAL_PAUSED_AT)
  })
})

describe('persistência e idempotência de webhooks', () => {
  it('primeiro recebimento processa e marca o evento como concluído', async () => {
    provider.subscription = makeProviderSubscription({
      trialStart: new Date('2026-01-02T00:00:00Z'),
    })

    await handleSubscriptionEvent('evt_first')

    const row = await getWebhookRow('evt_first')
    expect(row?.processedAt).not.toBeNull()
    expect(row?.processingError).toBeNull()
    expect(row?.retryCount).toBe(0)
    expect(provider.getSubscriptionCalls).toBe(1)
    expect((await getLocalSubscription()).trialStart).toEqual(new Date('2026-01-02T00:00:00Z'))
  })

  it('evento já processado não executa os efeitos de negócio novamente', async () => {
    provider.subscription = makeProviderSubscription({
      trialStart: new Date('2026-01-02T00:00:00Z'),
    })
    await handleSubscriptionEvent('evt_duplicate')

    const processedAt = (await getWebhookRow('evt_duplicate'))?.processedAt

    // Se o evento fosse reprocessado, o trial local mudaria.
    provider.subscription = makeProviderSubscription({
      trialStart: new Date('2026-01-03T00:00:00Z'),
    })
    await handleSubscriptionEvent('evt_duplicate')

    const row = await getWebhookRow('evt_duplicate')
    expect(provider.getSubscriptionCalls).toBe(1)
    expect(row?.processedAt).toEqual(processedAt)
    expect((await getLocalSubscription()).trialStart).toEqual(new Date('2026-01-02T00:00:00Z'))
  })

  it('duas entregas concorrentes do mesmo evento processam uma única vez', async () => {
    await Promise.all([handleSubscriptionEvent('evt_concurrent'), handleSubscriptionEvent('evt_concurrent')])

    const row = await getWebhookRow('evt_concurrent')
    expect(provider.getSubscriptionCalls).toBe(1)
    expect(row?.processedAt).not.toBeNull()
  })

  it('falha durante o processamento registra o erro e não marca como concluído', async () => {
    provider.subscriptionError = new Error('provider unavailable')

    await expect(handleSubscriptionEvent('evt_failed')).rejects.toThrow('provider unavailable')

    // O rollback remove o claim, mas o upsert de falha recria o registro
    // para diagnóstico — a entrega seguinte retoma o processamento.
    const row = await getWebhookRow('evt_failed')
    expect(row?.processedAt).toBeNull()
    expect(row?.processingError).toContain('provider unavailable')
    // A transação de negócio foi revertida.
    expect((await getLocalSubscription()).trialStart).toBeNull()
  })

  it('reprocessa um evento que falhou anteriormente', async () => {
    provider.subscriptionError = new Error('provider unavailable')
    await expect(handleSubscriptionEvent('evt_retry')).rejects.toThrow('provider unavailable')

    provider.subscriptionError = null
    provider.subscription = makeProviderSubscription({
      trialStart: new Date('2026-01-02T00:00:00Z'),
    })
    await handleSubscriptionEvent('evt_retry')

    const row = await getWebhookRow('evt_retry')
    expect(row?.processedAt).not.toBeNull()
    expect(row?.processingError).toBeNull()
    expect(row?.retryCount).toBe(1)
    expect((await getLocalSubscription()).trialStart).toEqual(new Date('2026-01-02T00:00:00Z'))
  })

  it('falhas repetidas preservam o retryCount', async () => {
    provider.subscriptionError = new Error('provider unavailable')

    await expect(handleSubscriptionEvent('evt_failed_twice')).rejects.toThrow('provider unavailable')
    await expect(handleSubscriptionEvent('evt_failed_twice')).rejects.toThrow('provider unavailable')

    const row = await getWebhookRow('evt_failed_twice')
    expect(row?.processedAt).toBeNull()
    expect(row?.processingError).toContain('provider unavailable')
    // 1ª entrega = claim inicial (0); 2ª = retry (1). O incremento do claim
    // foi revertido, então o upsert de falha precisa repô-lo.
    expect(row?.retryCount).toBe(1)
  })

  it('eventos diferentes para a mesma subscription são processados', async () => {
    await handleSubscriptionEvent('evt_same_sub_1')
    await handleSubscriptionEvent('evt_same_sub_2')

    expect(provider.getSubscriptionCalls).toBe(2)
    expect((await getWebhookRow('evt_same_sub_1'))?.processedAt).not.toBeNull()
    expect((await getWebhookRow('evt_same_sub_2'))?.processedAt).not.toBeNull()
  })

  it('não confia em tenant informado no payload: usa o customer do provider', async () => {
    const event: NormalizedWebhookEvent = {
      type: 'subscription.updated',
      providerName: 'stripe',
      providerEventId: 'evt_foreign_tenant',
      providerSubscriptionId: PROVIDER_SUBSCRIPTION_ID,
      providerCustomerId: PROVIDER_CUSTOMER_ID,
      payload: { comprova_tenant_id: '99999999-9999-4999-8999-999999999999' },
    }

    await service.handleWebhookEvent(event)

    expect((await getWebhookRow('evt_foreign_tenant'))?.processedAt).not.toBeNull()
    expect((await getLocalSubscription()).tenantId).toBe(TENANT_ID)
  })
})

describe('efeitos de negócio por tipo de evento', () => {
  it('trial_will_end re-sincroniza a subscription', async () => {
    await service.handleWebhookEvent({
      type: 'subscription.trial_will_end',
      providerName: 'stripe',
      providerEventId: 'evt_trial_will_end',
      providerSubscriptionId: PROVIDER_SUBSCRIPTION_ID,
      providerCustomerId: PROVIDER_CUSTOMER_ID,
      payload: {},
    })

    expect(provider.getSubscriptionCalls).toBe(1)
    expect((await getWebhookRow('evt_trial_will_end'))?.processedAt).not.toBeNull()
  })

  it('payment_method.attached persiste o payment method no tenant', async () => {
    await service.handleWebhookEvent({
      type: 'payment_method.attached',
      providerName: 'stripe',
      providerEventId: 'evt_pm_attached',
      providerCustomerId: PROVIDER_CUSTOMER_ID,
      providerPaymentMethodId: 'pm_attached_1',
      payload: { id: 'pm_attached_1' },
    })

    const [tenant] = await adminPool.db
      .select()
      .from(t.tenant)
      .where(eq(t.tenant.tenantId, TENANT_ID))
      .limit(1)
    expect(tenant?.stripePaymentMethodId).toBe('pm_attached_1')
    expect((await getWebhookRow('evt_pm_attached'))?.processedAt).not.toBeNull()
  })

  it('invoice.paid persiste as linhas da fatura (amounts, quantidade, descrição, período, preço)', async () => {
    provider.invoice = {
      id: 'in_test_lines',
      subscriptionId: PROVIDER_SUBSCRIPTION_ID,
      customerId: PROVIDER_CUSTOMER_ID,
      status: 'paid',
      amountDueMicros: 12_340_000,
      amountPaidMicros: 12_340_000,
      currency: 'BRL',
      periodStart: PERIOD_START,
      periodEnd: PERIOD_END,
      paidAt: new Date('2026-01-15T00:00:00Z'),
      lines: [
        {
          id: 'il_test_1',
          priceId: 'price_test',
          quantity: 2,
          amountMicros: 12_340_000,
          description: 'Mensalidade plano teste',
          type: 'subscription',
          periodStart: PERIOD_START,
          periodEnd: PERIOD_END,
        },
        {
          id: 'il_test_2',
          priceId: '',
          quantity: 1,
          amountMicros: 990_000,
          description: 'Imposto',
          type: 'tax',
          periodStart: PERIOD_START,
          periodEnd: PERIOD_END,
        },
      ],
      metadata: {},
    }

    await service.handleWebhookEvent({
      type: 'invoice.paid',
      providerName: 'stripe',
      providerEventId: 'evt_invoice_paid',
      providerInvoiceId: 'in_test_lines',
      providerCustomerId: PROVIDER_CUSTOMER_ID,
      payload: {},
    })

    const [invoice] = await adminPool.db
      .select()
      .from(t.invoice)
      .where(eq(t.invoice.providerInvoiceId, 'in_test_lines'))
      .limit(1)

    expect(invoice).toBeDefined()
    const items = invoice?.items as ReadonlyArray<Record<string, unknown>>
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({
      id: 'il_test_1',
      priceId: 'price_test',
      quantity: 2,
      amountMicros: 12_340_000,
      description: 'Mensalidade plano teste',
      type: 'subscription',
    })
    // Taxa não é reclassificada como crédito/cobrança.
    expect(items[1]).toMatchObject({ id: 'il_test_2', type: 'tax', amountMicros: 990_000 })
    expect((await getWebhookRow('evt_invoice_paid'))?.processedAt).not.toBeNull()
  })
})

describe('privacidade do ledger de webhooks', () => {
  it('não persiste client_secret do PaymentIntent', async () => {
    await service.handleWebhookEvent({
      type: 'payment_intent.requires_action',
      providerName: 'stripe',
      providerEventId: 'evt_client_secret',
      payload: {
        id: 'pi_secret',
        client_secret: 'pi_secret_123',
        nested: { client_secret: 'outro_segredo' },
      },
    })

    const row = await getWebhookRow('evt_client_secret')
    expect(row?.processedAt).not.toBeNull()
    expect(JSON.stringify(row?.payload)).not.toContain('client_secret')
    expect(JSON.stringify(row?.payload)).toContain('pi_secret')
  })
})

describe('updateSubscription', () => {
  it('preserva atualizações comuns de cancelamento, trial e payment method', async () => {
    const trialEnd = new Date('2026-02-15T00:00:00Z')
    const updated = await withTenant(appPool.db, TENANT_ID, (tx) =>
      service.updateSubscription(
        SUBSCRIPTION_ID,
        {
          cancelAtPeriodEnd: true,
          trialEnd,
          paymentMethodId: 'pm_updated',
        },
        tx,
      ),
    )

    expect(updated).toMatchObject({
      cancelAtPeriodEnd: true,
      trialEnd,
      paymentMethodId: 'pm_updated',
      planId: PLAN_ID,
    })
    expect(provider.cancelSubscriptionCalls).toBe(1)
    expect(provider.updateSubscriptionCalls).toBe(2)
  })

  it('rejeita mudança isolada de plano sem chamar provider nem alterar a atribuição', async () => {
    const [assignment] = await adminPool.db
      .insert(t.tenantPlanAssignment)
      .values({
        tenantId: TENANT_ID,
        planId: PLAN_ID,
        agreedPriceMicros: 0,
        commercialSnapshot: { version: 1 } as t.CommercialPlanSnapshot,
      })
      .returning()

    await expect(
      withTenant(appPool.db, TENANT_ID, (tx) =>
        service.updateSubscription(SUBSCRIPTION_ID, { planId: OTHER_PLAN_ID }, tx),
      ),
    ).rejects.toMatchObject({
      kind: 'conflict',
      code: 'SUBSCRIPTION_PLAN_CHANGE_UNSUPPORTED',
    })

    expect(provider.updateSubscriptionCalls).toBe(0)
    expect(provider.cancelSubscriptionCalls).toBe(0)
    expect((await getLocalSubscription()).planId).toBe(PLAN_ID)
    const [currentAssignment] = await adminPool.db
      .select()
      .from(t.tenantPlanAssignment)
      .where(eq(t.tenantPlanAssignment.assignmentId, assignment!.assignmentId))
    expect(currentAssignment).toMatchObject({ planId: PLAN_ID, endedAt: null })
  })
})

describe('sync — snapshot antigo no mesmo ciclo', () => {
  it('não sobrescreve uma pausa gravada depois da leitura inicial', async () => {
    provider.subscription = makeProviderSubscription({ status: 'active' })
    const original = provider.getSubscription.bind(provider)
    provider.getSubscription = async (id: string) => {
      // Outro processo grava a pausa DEPOIS do início deste sync, no mesmo ciclo.
      await adminPool.db
        .update(t.tenantSubscription)
        .set({ status: 'paused', updatedAt: new Date() })
        .where(eq(t.tenantSubscription.providerSubscriptionId, id))
      return original(id)
    }

    await handleSubscriptionEvent('evt_stale_active_same_cycle')

    expect((await getLocalSubscription()).status).toBe('paused')
  })
})
