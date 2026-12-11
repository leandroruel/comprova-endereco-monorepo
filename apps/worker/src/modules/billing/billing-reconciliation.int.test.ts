import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { createLogger } from '@comprova/observability'
import {
  and,
  createDbPool,
  eq,
  getWalletBalance,
  listWalletLedger,
  runMigrations,
  sql,
  withTenant,
} from '@comprova/db'
import * as t from '@comprova/db'
import { createTenant, startTestDb, TEST_APP_DB_PASSWORD } from '@comprova/testing'
import {
  ProviderRegistry,
  makeRechargeService,
  type BillingProvider,
  type ProviderRechargeCheckout,
  type ProviderPayment,
  type ProviderRefund,
  type ProviderSubscription,
} from '@comprova/billing-core'
import { billingReconciliationTick } from './billing-reconciliation.service.js'

const testDb = await startTestDb()
await runMigrations({ adminUrl: testDb.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
const adminPool = createDbPool(testDb.adminUrl)
const appPool = createDbPool(testDb.appUrl)

afterAll(async () => {
  await appPool.end()
  await adminPool.end()
  await testDb.stop()
})

const PERIOD_START = new Date('2026-01-01T00:00:00Z')
const PERIOD_END = new Date('2026-02-01T00:00:00Z')

class FakeStripe {
  readonly name = 'stripe'
  readonly sessions = new Map<string, ProviderRechargeCheckout>()
  subscription: ProviderSubscription = {
    id: 'sub_reconcile',
    customerId: 'cus_reconcile',
    priceId: 'price_reconcile',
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
  }
  failNextCheckoutRead = false

  async createRechargeCheckout(input: {
    readonly rechargeId: string
    readonly amountMicros: bigint
    readonly currency: string
  }): Promise<ProviderRechargeCheckout> {
    const sessionId = `cs_${input.rechargeId}`
    const existing = this.sessions.get(sessionId)
    if (existing) return existing
    const session: ProviderRechargeCheckout = {
      sessionId,
      url: `https://checkout.test/${sessionId}`,
      paymentIntentId: `pi_${input.rechargeId}`,
      chargeId: null,
      status: 'open',
      paymentStatus: 'unpaid',
      amountMicros: Number(input.amountMicros),
      currency: input.currency,
    }
    this.sessions.set(sessionId, session)
    return session
  }

  async getRechargeCheckout(sessionId: string): Promise<ProviderRechargeCheckout | null> {
    if (this.failNextCheckoutRead) {
      this.failNextCheckoutRead = false
      throw new Error('stripe timeout')
    }
    return this.sessions.get(sessionId) ?? null
  }

  async listRefunds(): Promise<readonly ProviderRefund[]> {
    return []
  }

  async getPayment(): Promise<ProviderPayment | null> {
    return null
  }

  async getSubscription(): Promise<ProviderSubscription | null> {
    return this.subscription
  }

  async listDisputesForCharge(): Promise<readonly never[]> {
    return []
  }
}

const stripe = new FakeStripe()
const registry = new ProviderRegistry()
registry.register(stripe as unknown as BillingProvider)
const logger = createLogger({ level: 'silent' })

const tick = () =>
  billingReconciliationTick({
    adminDb: adminPool.db,
    providerRegistry: registry,
    logger,
  })

const rechargeService = () =>
  makeRechargeService({ db: appPool.db, adminDb: adminPool.db, providerRegistry: registry })

const createRecharge = async (tenantId: string) =>
  rechargeService().createRecharge({
    tenantId,
    amountMicros: 100_000_000n,
    currency: 'BRL',
    idempotencyKey: randomUUID(),
    successUrl: 'https://cliente.test/ok',
    cancelUrl: 'https://cliente.test/cancel',
    actor: 'test',
  })

const markPaid = (rechargeId: string) => {
  const session = stripe.sessions.get(`cs_${rechargeId}`)!
  stripe.sessions.set(`cs_${rechargeId}`, { ...session, status: 'complete', paymentStatus: 'paid' })
}

const createSubscription = async (tenantId: string, updatedAt: Date) => {
  const planId = randomUUID()
  await adminPool.db.insert(t.billingPlan).values({
    id: planId,
    name: 'Plano Reconciliação',
    slug: `plano-${planId}`,
    billingModel: 'postpaid',
    monthlyPriceMicros: 100,
    includedValidations: 100,
    currency: 'BRL',
    overageAllowed: false,
    features: {},
    providerName: 'stripe',
    providerProductId: `prod_${planId}`,
    providerPriceId: `price_${planId}`,
    interval: 'month',
    intervalCount: 1,
    status: 'active',
    isActive: true,
  })
  await adminPool.db.insert(t.tenantSubscription).values({
    id: randomUUID(),
    tenantId,
    planId,
    providerName: 'stripe',
    providerSubscriptionId: `sub_${tenantId}`,
    status: 'active',
    periodStart: PERIOD_START,
    periodEnd: PERIOD_END,
    agreedPriceMicros: 100,
    billingCycleAnchor: PERIOD_START,
    currentPeriodStart: PERIOD_START,
    currentPeriodEnd: PERIOD_END,
    updatedAt,
  })
}

const statusOf = async (tenantId: string) => {
  const [row] = await adminPool.db
    .select({ status: t.tenantSubscription.status })
    .from(t.tenantSubscription)
    .where(
      and(
        eq(t.tenantSubscription.tenantId, tenantId),
        eq(t.tenantSubscription.providerSubscriptionId, `sub_${tenantId}`),
      ),
    )
  return row?.status
}

describe('reconciliação agendada com o provedor', () => {
  it('recupera pagamento confirmado sem webhook e não duplica na execução seguinte', async () => {
    const tenantId = await createTenant(adminPool.db)
    const recharge = await createRecharge(tenantId)
    await adminPool.db.execute(sql`UPDATE wallet_recharge SET updated_at = now() - interval '1 day'`)
    markPaid(recharge.rechargeId)

    const first = await tick()
    expect(first.recharges).toBe(1)
    expect((await rechargeService().getRecharge(tenantId, recharge.rechargeId)).status).toBe('confirmed')
    const entries = await withTenant(appPool.db, tenantId, (tx) =>
      listWalletLedger(tx, { limit: 10, offset: 0 }),
    )
    expect(entries.filter((entry) => entry.entryType === 'credit')).toHaveLength(1)

    const second = await tick()
    expect(second.recharges).toBe(0)
    expect(
      (await withTenant(appPool.db, tenantId, (tx) => listWalletLedger(tx, { limit: 10, offset: 0 }))).length,
    ).toBe(1)
  })

  it('corrige assinatura divergente do provedor e preserva atualização local recente', async () => {
    const tenantId = await createTenant(adminPool.db)
    await createSubscription(tenantId, new Date(Date.now() - 86_400_000))
    stripe.subscription = { ...stripe.subscription, status: 'past_due' }

    const result = await tick()
    expect(result.subscriptions).toBe(1)
    expect(await statusOf(tenantId)).toBe('past_due')

    // Atualização local recém-gravada NÃO é candidata nesta janela: a leitura
    // do provedor não pode regredir um estado acabado de ser sincronizado.
    const other = await createTenant(adminPool.db)
    await createSubscription(other, new Date())
    stripe.subscription = { ...stripe.subscription, status: 'canceled' }
    await tick()
    expect(await statusOf(other)).toBe('active')
    const [otherRow] = await adminPool.db
      .select({ metadata: t.tenantSubscription.metadata })
      .from(t.tenantSubscription)
      .where(
        and(
          eq(t.tenantSubscription.tenantId, other),
          eq(t.tenantSubscription.providerSubscriptionId, `sub_${other}`),
        ),
      )
    // Sem `lastSyncedAt`: a atualização local recente não foi reprocessada.
    expect(otherRow?.metadata).not.toHaveProperty('lastSyncedAt')
  })

  it('execuções concorrentes não duplicam crédito e uma é ignorada pela trava', async () => {
    const tenantId = await createTenant(adminPool.db)
    const recharge = await createRecharge(tenantId)
    await adminPool.db.execute(sql`UPDATE wallet_recharge SET updated_at = now() - interval '1 day'`)
    markPaid(recharge.rechargeId)

    const results = await Promise.all([tick(), tick()])
    expect(results.filter((result) => result.skipped).length).toBeLessThanOrEqual(1)
    const entries = await withTenant(appPool.db, tenantId, (tx) =>
      listWalletLedger(tx, { limit: 10, offset: 0 }),
    )
    expect(entries.filter((entry) => entry.entryType === 'credit')).toHaveLength(1)
    expect(await withTenant(appPool.db, tenantId, (tx) => getWalletBalance(tx))).toMatchObject({
      availableBalanceMicros: 100_000_000n,
    })
  })

  it('registra falha por item e recupera na execução seguinte', async () => {
    const tenantId = await createTenant(adminPool.db)
    const recharge = await createRecharge(tenantId)
    await adminPool.db.execute(sql`UPDATE wallet_recharge SET updated_at = now() - interval '1 day'`)
    markPaid(recharge.rechargeId)
    stripe.failNextCheckoutRead = true

    const failed = await tick()
    expect(failed.failures).toBe(1)
    expect((await rechargeService().getRecharge(tenantId, recharge.rechargeId)).status).toBe('pending')

    const recovered = await tick()
    expect(recovered.recharges).toBe(1)
    expect((await rechargeService().getRecharge(tenantId, recharge.rechargeId)).status).toBe('confirmed')
  })

  it('sinaliza webhooks com erro persistente', async () => {
    await adminPool.db.insert(t.providerWebhookEvent).values({
      providerName: 'stripe',
      providerEventId: `evt_${randomUUID()}`,
      eventType: 'invoice.paid',
      processingError: 'boom',
      payload: {},
    })
    const result = await tick()
    expect(result.webhookErrors).toBeGreaterThan(0)
  })
})
