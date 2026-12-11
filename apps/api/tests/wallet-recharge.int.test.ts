import { randomUUID } from 'node:crypto'
import { hashPassword } from 'better-auth/crypto'
import Redis from 'ioredis'
import { afterAll, describe, expect, it } from 'vitest'
import { createLogger, createMetrics } from '@comprova/observability'
import {
  adjustWallet,
  createDbPool,
  creditWallet,
  eq,
  getWalletBalance,
  listWalletLedger,
  runMigrations,
  sql,
  withTenant,
} from '@comprova/db'
import * as t from '@comprova/db'
import {
  createTenant,
  createVerifierUser,
  startTestDb,
  startTestRedis,
  TEST_APP_DB_PASSWORD,
} from '@comprova/testing'
import {
  ProviderRegistry,
  makeRechargeService,
  type BillingProvider,
  type NormalizedWebhookEvent,
  type ProviderRechargeCheckout,
  type ProviderPayment,
  type ProviderRefund,
} from '@comprova/billing-core'
import { buildApp } from '../src/app.js'

const PEPPER = 'test-pepper-wallet-recharge'
const testDb = await startTestDb()
await runMigrations({ adminUrl: testDb.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
const adminPool = createDbPool(testDb.adminUrl)
const appPool = createDbPool(testDb.appUrl)
const testRedis = await startTestRedis()
const redis = new Redis(testRedis.url)

class FakeStripe {
  readonly name = 'stripe'
  readonly sessions = new Map<string, ProviderRechargeCheckout>()
  readonly payments = new Map<string, ProviderPayment>()
  readonly refunds = new Map<string, ProviderRefund>()
  readonly webhookQueue: NormalizedWebhookEvent[] = []
  createCalls = 0

  async createRechargeCheckout(input: {
    readonly rechargeId: string
    readonly amountMicros: bigint
    readonly currency: string
  }): Promise<ProviderRechargeCheckout> {
    this.createCalls++
    const sessionId = `cs_test_${input.rechargeId}`
    const existing = this.sessions.get(sessionId)
    if (existing) return existing
    const session: ProviderRechargeCheckout = {
      sessionId,
      url: `https://checkout.test/${sessionId}`,
      paymentIntentId: `pi_${input.rechargeId}`,
      chargeId: null,
      status: 'open',
      paymentStatus: 'unpaid',
      amountMicros: input.amountMicros,
      currency: input.currency,
    }
    this.sessions.set(sessionId, session)
    return session
  }

  async getRechargeCheckout(sessionId: string): Promise<ProviderRechargeCheckout | null> {
    return this.sessions.get(sessionId) ?? null
  }

  async listRefunds(paymentIntentId: string): Promise<readonly ProviderRefund[]> {
    return [...this.refunds.values()].filter((refund) => refund.paymentIntentId === paymentIntentId)
  }

  async getPayment(id: string): Promise<ProviderPayment | null> {
    return this.payments.get(id) ?? null
  }

  readonly disputes = new Map<
    string,
    { id: string; chargeId: string | null; status: string; amountMicros: bigint; currency: string }
  >()

  async listDisputesForCharge(chargeId: string) {
    const dispute = this.disputes.get(chargeId)
    return dispute ? [dispute] : []
  }

  constructEvent(): { id: string; type: string; createdAt: Date; data: unknown; livemode: boolean } {
    const next = this.webhookQueue[0]
    if (!next) throw new Error('webhook queue is empty')
    return {
      id: next.providerEventId,
      type: next.type,
      createdAt: next.createdAt ?? new Date(),
      data: next.payload,
      livemode: false,
    }
  }

  parseWebhookEvent(): NormalizedWebhookEvent {
    const next = this.webhookQueue.shift()
    if (!next) throw new Error('webhook queue is empty')
    return next
  }
}

const stripe = new FakeStripe()
const registry = new ProviderRegistry()
registry.register(stripe as unknown as BillingProvider)

const app = await buildApp({
  config: {
    DATABASE_URL: testDb.appUrl,
    REDIS_URL: testRedis.url,
    API_KEY_PEPPER: PEPPER,
    CREDENTIAL_ISSUER_ORIGIN: 'https://issuer.test',
    CREDENTIAL_SIGNING_KEYS: '[]',
    SIGNING_KEY_PROVIDER: 'local',
    PORT: 3000,
    HOST: '127.0.0.1',
    LOG_LEVEL: 'silent',
    POLICY_VERSION: '2026.11.1',
    TERMS_VERSION: '1.0.0',
    TERMS_APPROVED: 'true',
    TERMS_DOCUMENT_HASH: 'sha256:abc123def456',
    WORKER_LOOPS: false,
  },
  db: appPool.db,
  adminDb: adminPool.db,
  providerRegistry: registry,
  redis,
  logger: createLogger({ level: 'silent' }),
  metrics: createMetrics(),
})

const service = () =>
  makeRechargeService({ db: appPool.db, adminDb: adminPool.db, providerRegistry: registry })

afterAll(async () => {
  await app.close()
  redis.disconnect()
  await appPool.end()
  await adminPool.end()
  await testRedis.stop()
  await testDb.stop()
})

const cookieOf = (setCookie: string | string[] | undefined): string =>
  Array.isArray(setCookie) ? setCookie.join('; ') : (setCookie ?? '')

const createMember = async (tenantId: string, role: 'owner' | 'member') => {
  const userId = await createVerifierUser(adminPool.db, {
    email: `${role}-${randomUUID()}@exemplo.com`,
    name: `User ${role}`,
  })
  const [user] = await adminPool.db.select().from(t.verifierAuthUser).where(eq(t.verifierAuthUser.id, userId))
  await adminPool.db.insert(t.organizationMember).values({
    organizationMemberId: randomUUID(),
    tenantId,
    userId,
    role,
  })
  const signIn = await app.inject({
    method: 'POST',
    url: '/v1/auth/verifier/sign-in/email',
    body: { email: user!.email, password: 'SenhaForte123!' },
  })
  return { cookie: cookieOf(signIn.headers['set-cookie']), origin: 'http://verifier.localhost:5174' }
}

const adminUserId = randomUUID()
const adminEmail = `admin-recharge-${randomUUID()}@exemplo.com`
await adminPool.db.insert(t.adminAuthUser).values({
  id: adminUserId,
  name: 'Admin Recharge',
  email: adminEmail,
  emailVerified: true,
  role: 'superadmin',
})
await adminPool.db.execute(
  sql`INSERT INTO admin_account (id, account_id, provider_id, user_id, password) VALUES (${randomUUID()}, ${adminUserId}, 'credential', ${adminUserId}, ${await hashPassword('SenhaForte123!')})`,
)
const adminSignIn = await app.inject({
  method: 'POST',
  url: '/v1/auth/admin/sign-in/email',
  body: { email: adminEmail, password: 'SenhaForte123!' },
})
const adminSession = {
  cookie: cookieOf(adminSignIn.headers['set-cookie']),
  origin: 'http://admin.localhost:5173',
}

const inject = async (
  method: 'GET' | 'POST',
  url: string,
  session: { cookie: string; origin: string } | null,
  body?: Record<string, unknown>,
) =>
  app.inject({
    method,
    url,
    ...(body === undefined ? {} : { body }),
    headers: session
      ? { cookie: session.cookie, origin: session.origin, 'content-type': 'application/json' }
      : {},
  })

const balance = async (tenantId: string) => withTenant(appPool.db, tenantId, (tx) => getWalletBalance(tx))
const ledger = async (tenantId: string) =>
  withTenant(appPool.db, tenantId, (tx) => listWalletLedger(tx, { limit: 100, offset: 0 }))

const createRecharge = async (tenantId: string, amountMicros = 100_000_000n, key = randomUUID()) =>
  service().createRecharge({
    tenantId,
    amountMicros,
    currency: 'BRL',
    idempotencyKey: key,
    successUrl: 'https://cliente.test/sucesso',
    cancelUrl: 'https://cliente.test/cancelado',
    actor: 'test',
  })

const eventFor = (
  recharge: { rechargeId: string },
  type: NormalizedWebhookEvent['type'],
  payload: Record<string, unknown>,
  overrides: Partial<NormalizedWebhookEvent> = {},
): NormalizedWebhookEvent => ({
  type,
  providerName: 'stripe',
  providerEventId: `evt_${randomUUID()}`,
  providerCheckoutSessionId: `cs_test_${recharge.rechargeId}`,
  providerPaymentId: `pi_${recharge.rechargeId}`,
  payload: { metadata: { recharge_id: recharge.rechargeId }, ...payload },
  ...overrides,
})

const deliver = async (event: NormalizedWebhookEvent) => {
  stripe.webhookQueue.push(event)
  return app.inject({
    method: 'POST',
    url: '/v1/billing/webhooks',
    headers: { 'stripe-signature': 'fake-signature', 'content-type': 'application/json' },
    payload: JSON.stringify({ id: event.providerEventId }),
  })
}

const markPaid = (rechargeId: string) => {
  const session = stripe.sessions.get(`cs_test_${rechargeId}`)!
  stripe.sessions.set(`cs_test_${rechargeId}`, {
    ...session,
    status: 'complete',
    paymentStatus: 'paid',
    chargeId: `ch_${rechargeId}`,
  })
}

describe('recarga da wallet', () => {
  it('cria a intenção com idempotência e não credita antes da confirmação', async () => {
    const tenantId = await createTenant(adminPool.db)
    const key = randomUUID()
    const first = await createRecharge(tenantId, 100_000_000n, key)
    expect(first.status).toBe('pending')
    expect(first.checkoutUrl).toContain('cs_test_')
    expect(await balance(tenantId)).toBeNull()

    const replay = await createRecharge(tenantId, 100_000_000n, key)
    expect(replay.rechargeId).toBe(first.rechargeId)
    expect(stripe.createCalls).toBe(1)
    expect(await balance(tenantId)).toBeNull()

    await expect(createRecharge(tenantId, 200_000_000n, key)).rejects.toMatchObject({
      code: 'IDEMPOTENCY_MISMATCH',
    })
  })

  it('valida valor mínimo, máximo e múltiplo de centavos', async () => {
    const tenantId = await createTenant(adminPool.db)
    await expect(createRecharge(tenantId, 1n)).rejects.toMatchObject({ code: 'INVALID_AMOUNT' })
    await expect(createRecharge(tenantId, 99_999_999n)).rejects.toMatchObject({ code: 'INVALID_AMOUNT' })
    await expect(createRecharge(tenantId, 100_000_001n)).rejects.toMatchObject({ code: 'INVALID_AMOUNT' })
  })

  it('checkout concluído sem pagamento fica pendente de ação e não credita', async () => {
    const tenantId = await createTenant(adminPool.db)
    const recharge = await createRecharge(tenantId)
    const response = await deliver(
      eventFor(recharge, 'checkout.session.completed', { payment_status: 'unpaid' }),
    )
    expect(response.statusCode).toBe(200)
    expect((await service().getRecharge(tenantId, recharge.rechargeId)).status).toBe('action_required')
    expect(await balance(tenantId)).toBeNull()
  })

  it('pagamento confirmado credita exatamente uma vez, mesmo com eventos duplicados', async () => {
    const tenantId = await createTenant(adminPool.db)
    const recharge = await createRecharge(tenantId)
    markPaid(recharge.rechargeId)
    const event = eventFor(recharge, 'checkout.session.async_payment_succeeded', { payment_status: 'paid' })

    expect((await deliver(event)).statusCode).toBe(200)
    // Mesmo evento entregue de novo (deduplicado pelo claim) e outro evento
    // para o MESMO pagamento (deduplicado pela chave de crédito).
    expect((await deliver(event)).statusCode).toBe(200)
    expect(
      (
        await deliver(
          eventFor(recharge, 'checkout.session.async_payment_succeeded', { payment_status: 'paid' }),
        )
      ).statusCode,
    ).toBe(200)
    expect((await deliver(eventFor(recharge, 'payment_intent.succeeded', {}))).statusCode).toBe(200)

    const entries = await ledger(tenantId)
    expect(entries.filter((entry) => entry.entryType === 'credit')).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      amountMicros: 100_000_000n,
      currency: 'BRL',
      referenceType: 'payment',
      referenceId: recharge.rechargeId,
    })
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 100_000_000n,
      reservedBalanceMicros: 0n,
    })
    expect((await service().getRecharge(tenantId, recharge.rechargeId)).status).toBe('confirmed')
  })

  it('payment_intent.succeeded com metadata da recarga também credita', async () => {
    const tenantId = await createTenant(adminPool.db)
    const recharge = await createRecharge(tenantId)
    await deliver(eventFor(recharge, 'payment_intent.succeeded', {}))
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'credit')).toHaveLength(1)
  })

  it('ignora evento de outro pagamento e evento fora de ordem', async () => {
    const tenantId = await createTenant(adminPool.db)
    const recharge = await createRecharge(tenantId)
    markPaid(recharge.rechargeId)
    await deliver(eventFor(recharge, 'checkout.session.async_payment_succeeded', { payment_status: 'paid' }))

    const other = await createRecharge(tenantId)
    expect(
      await service().handleProviderEvent(eventFor(other, 'charge.refunded', { amount_refunded: 0 })),
    ).toBe(true)
    expect((await service().getRecharge(tenantId, recharge.rechargeId)).status).toBe('confirmed')

    const stale = eventFor(
      recharge,
      'checkout.session.expired',
      {},
      { createdAt: new Date(Date.now() - 86_400_000) },
    )
    await deliver(stale)
    expect((await service().getRecharge(tenantId, recharge.rechargeId)).status).toBe('confirmed')
  })

  it('reembolso parcial e integral geram compensações auditáveis uma única vez', async () => {
    const tenantId = await createTenant(adminPool.db)
    const recharge = await createRecharge(tenantId)
    markPaid(recharge.rechargeId)
    await deliver(eventFor(recharge, 'checkout.session.async_payment_succeeded', { payment_status: 'paid' }))

    const partial = eventFor(recharge, 'charge.refunded', { amount_refunded: 4000 })
    await deliver(partial)
    await deliver(partial)
    let current = await service().getRecharge(tenantId, recharge.rechargeId)
    expect(current.status).toBe('refunded_partial')
    expect(current.refundedMicros).toBe('40000000')
    expect(current.disputedMicros).toBe('0')
    expect(current.compensatedMicros).toBe('40000000')

    await deliver(eventFor(recharge, 'charge.refunded', { amount_refunded: 10000 }))
    current = await service().getRecharge(tenantId, recharge.rechargeId)
    expect(current.status).toBe('refunded_full')
    expect(current.refundedMicros).toBe('100000000')

    const entries = await ledger(tenantId)
    expect(entries.filter((entry) => entry.entryType === 'credit')).toHaveLength(1)
    expect(entries.filter((entry) => entry.entryType === 'adjustment')).toHaveLength(2)
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 0n,
      reservedBalanceMicros: 0n,
    })
  })

  it('reembolso acima do creditado é tratado como divergência, sem compensação', async () => {
    const tenantId = await createTenant(adminPool.db)
    const recharge = await createRecharge(tenantId)
    markPaid(recharge.rechargeId)
    await deliver(eventFor(recharge, 'checkout.session.async_payment_succeeded', { payment_status: 'paid' }))
    await deliver(eventFor(recharge, 'charge.refunded', { amount_refunded: 999999 }))
    const current = await service().getRecharge(tenantId, recharge.rechargeId)
    expect(current.failureReason).toContain('excede')
    expect(current.compensatedMicros).toBe('0')
    expect(await balance(tenantId)).toMatchObject({ availableBalanceMicros: 100_000_000n })
  })

  it('disputa aberta não compensa; disputa perdida compensa integralmente; ganha preserva', async () => {
    const tenantId = await createTenant(adminPool.db)
    const recharge = await createRecharge(tenantId)
    markPaid(recharge.rechargeId)
    await deliver(eventFor(recharge, 'checkout.session.async_payment_succeeded', { payment_status: 'paid' }))
    await deliver(eventFor(recharge, 'charge.dispute.created', { status: 'needs_response' }))
    expect(await service().getRecharge(tenantId, recharge.rechargeId)).toMatchObject({
      status: 'disputed',
      disputeStatus: 'open',
    })
    expect(await balance(tenantId)).toMatchObject({ availableBalanceMicros: 100_000_000n })

    await deliver(eventFor(recharge, 'charge.dispute.closed', { status: 'lost' }))
    expect(await service().getRecharge(tenantId, recharge.rechargeId)).toMatchObject({
      status: 'disputed',
      disputeStatus: 'lost',
      compensatedMicros: '100000000',
    })
    expect(await balance(tenantId)).toMatchObject({ availableBalanceMicros: 0n })

    const second = await createRecharge(tenantId)
    await deliver(eventFor(second, 'checkout.session.async_payment_succeeded', { payment_status: 'paid' }))
    await deliver(eventFor(second, 'charge.dispute.created', { status: 'needs_response' }))
    await deliver(eventFor(second, 'charge.dispute.closed', { status: 'won' }))
    expect(await service().getRecharge(tenantId, second.rechargeId)).toMatchObject({
      status: 'confirmed',
      disputeStatus: 'won',
    })
  })

  it('compensação com saldo já consumido não gera saldo negativo e é retomada', async () => {
    const tenantId = await createTenant(adminPool.db)
    const recharge = await createRecharge(tenantId)
    markPaid(recharge.rechargeId)
    await deliver(eventFor(recharge, 'checkout.session.async_payment_succeeded', { payment_status: 'paid' }))
    await withTenant(appPool.db, tenantId, (tx) =>
      adjustWallet(tx, {
        amountMicros: -100_000_000n,
        referenceId: randomUUID(),
        currency: 'BRL',
        actor: 'test',
        reason: 'consumo anterior ao reembolso',
        idempotencyKey: `spend:${randomUUID()}`,
      }),
    )
    await deliver(eventFor(recharge, 'charge.refunded', { amount_refunded: 10000 }))
    let current = await service().getRecharge(tenantId, recharge.rechargeId)
    expect(current.compensationStatus).toBe('insufficient_balance')
    expect(current.compensatedMicros).toBe('0')
    expect(await balance(tenantId)).toMatchObject({ availableBalanceMicros: 0n })

    await withTenant(appPool.db, tenantId, (tx) =>
      creditWallet(
        tx,
        100_000_000n,
        'payment',
        randomUUID(),
        'test',
        'nova recarga',
        `credit:${randomUUID()}`,
      ),
    )
    current = await service().syncRecharge(tenantId, recharge.rechargeId)
    expect(current.compensationStatus).toBe('applied')
    expect(current.compensatedMicros).toBe('100000000')
    expect(await balance(tenantId)).toMatchObject({ availableBalanceMicros: 0n })
  })

  it('reconciliação recupera pagamento confirmado sem webhook, sem duplicar', async () => {
    const tenantId = await createTenant(adminPool.db)
    const recharge = await createRecharge(tenantId)
    markPaid(recharge.rechargeId)
    const first = await service().syncRecharge(tenantId, recharge.rechargeId)
    expect(first.status).toBe('confirmed')
    const second = await service().syncRecharge(tenantId, recharge.rechargeId)
    expect(second.status).toBe('confirmed')
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'credit')).toHaveLength(1)
  })

  it('isola recargas por tenant', async () => {
    const tenantA = await createTenant(adminPool.db)
    const tenantB = await createTenant(adminPool.db)
    const recharge = await createRecharge(tenantA)
    await expect(service().getRecharge(tenantB, recharge.rechargeId)).rejects.toMatchObject({
      code: 'RECHARGE_NOT_FOUND',
    })
  })
})

describe('API de recarga e permissões', () => {
  it('owner cria e lista recargas pela API; member não acessa dados financeiros', async () => {
    const tenantId = await createTenant(adminPool.db)
    const owner = await createMember(tenantId, 'owner')
    const member = await createMember(tenantId, 'member')

    const created = await inject('POST', `/v1/organizations/${tenantId}/wallet/recharges`, owner, {
      amountMicros: '100000000',
      idempotencyKey: randomUUID(),
    })
    expect(created.statusCode).toBe(200)
    const body = created.json()
    expect(body.checkoutUrl).toContain('cs_test_')

    const list = await inject('GET', `/v1/organizations/${tenantId}/wallet/recharges`, owner)
    expect(list.statusCode).toBe(200)
    expect(list.json().recharges).toHaveLength(1)

    const forbidden = await inject('POST', `/v1/organizations/${tenantId}/wallet/recharges`, member, {
      amountMicros: '100000000',
      idempotencyKey: randomUUID(),
    })
    expect(forbidden.statusCode).toBe(403)
    expect((await inject('GET', `/v1/organizations/${tenantId}/wallet/recharges`, member)).statusCode).toBe(
      403,
    )
    expect((await inject('GET', `/v1/organizations/${tenantId}/wallet`, member)).statusCode).toBe(403)
    expect((await inject('GET', `/v1/organizations/${tenantId}/wallet/entries`, member)).statusCode).toBe(403)

    const admin = await inject('GET', `/v1/admin/organizations/${tenantId}/wallet`, adminSession)
    expect(admin.statusCode).toBe(200)
  })

  it('owner de outra organização não cria recarga no tenant alheio', async () => {
    const tenantA = await createTenant(adminPool.db)
    const tenantB = await createTenant(adminPool.db)
    const ownerA = await createMember(tenantA, 'owner')
    const response = await inject('POST', `/v1/organizations/${tenantB}/wallet/recharges`, ownerA, {
      amountMicros: '100000000',
      idempotencyKey: randomUUID(),
    })
    expect(response.statusCode).toBe(403)
  })
})

describe('recarga — desfechos de disputa e bordas', () => {
  it('warning_closed (inquiry) não gera compensação', async () => {
    const tenantId = await createTenant(adminPool.db)
    const recharge = await createRecharge(tenantId)
    markPaid(recharge.rechargeId)
    await deliver(eventFor(recharge, 'checkout.session.async_payment_succeeded', { payment_status: 'paid' }))
    await deliver(eventFor(recharge, 'charge.dispute.created', { status: 'needs_response' }))
    await deliver(eventFor(recharge, 'charge.dispute.closed', { status: 'warning_closed', amount: 10000 }))
    const current = await service().getRecharge(tenantId, recharge.rechargeId)
    expect(current.status).toBe('confirmed')
    expect(current.compensatedMicros).toBe('0')
    expect(await balance(tenantId)).toMatchObject({ availableBalanceMicros: 100_000_000n })
  })

  it('disputa perdida parcial compensa apenas o valor disputado', async () => {
    const tenantId = await createTenant(adminPool.db)
    const recharge = await createRecharge(tenantId)
    markPaid(recharge.rechargeId)
    await deliver(eventFor(recharge, 'checkout.session.async_payment_succeeded', { payment_status: 'paid' }))
    await deliver(eventFor(recharge, 'charge.dispute.closed', { status: 'lost', amount: 4000 }))
    const current = await service().getRecharge(tenantId, recharge.rechargeId)
    expect(current.disputeStatus).toBe('lost')
    expect(current.refundedMicros).toBe('0')
    expect(current.disputedMicros).toBe('40000000')
    expect(current.compensatedMicros).toBe('40000000')
    expect(await balance(tenantId)).toMatchObject({ availableBalanceMicros: 60_000_000n })
  })

  it('reembolso antes do crédito não debita saldo de outra operação', async () => {
    const tenantId = await createTenant(adminPool.db)
    await withTenant(appPool.db, tenantId, (tx) =>
      creditWallet(
        tx,
        100_000_000n,
        'payment',
        randomUUID(),
        'test',
        'outro crédito',
        `credit:${randomUUID()}`,
      ),
    )
    const recharge = await createRecharge(tenantId)
    await deliver(eventFor(recharge, 'charge.refunded', { amount_refunded: 4000 }))
    expect(await balance(tenantId)).toMatchObject({ availableBalanceMicros: 100_000_000n })
    expect((await service().getRecharge(tenantId, recharge.rechargeId)).refundedMicros).toBe('0')

    markPaid(recharge.rechargeId)
    await deliver(eventFor(recharge, 'checkout.session.async_payment_succeeded', { payment_status: 'paid' }))
    expect(await balance(tenantId)).toMatchObject({ availableBalanceMicros: 200_000_000n })
  })

  it('sucesso verificado após tentativa falha credita normalmente', async () => {
    const tenantId = await createTenant(adminPool.db)
    const recharge = await createRecharge(tenantId)
    await deliver(eventFor(recharge, 'payment_intent.payment_failed', {}))
    expect((await service().getRecharge(tenantId, recharge.rechargeId)).status).toBe('failed')

    markPaid(recharge.rechargeId)
    await deliver(eventFor(recharge, 'checkout.session.async_payment_succeeded', { payment_status: 'paid' }))
    expect((await service().getRecharge(tenantId, recharge.rechargeId)).status).toBe('confirmed')
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'credit')).toHaveLength(1)
  })

  it('recupera recarga sem referência do provedor em vez de deixar na fila', async () => {
    const tenantId = await createTenant(adminPool.db)
    const recharge = await createRecharge(tenantId)
    // Simula o processo morrendo entre o insert e a criação da sessão.
    await adminPool.db
      .update(t.walletRecharge)
      .set({
        providerCheckoutSessionId: null,
        providerPaymentId: null,
        providerChargeId: null,
        checkoutUrl: null,
      })
      .where(eq(t.walletRecharge.rechargeId, recharge.rechargeId))
    markPaid(recharge.rechargeId)

    const synced = await service().syncRecharge(tenantId, recharge.rechargeId)
    expect(synced.status).toBe('confirmed')
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'credit')).toHaveLength(1)
  })

  it('total de reembolso lido antes de outra escrita não regride o acumulado', async () => {
    const tenantId = await createTenant(adminPool.db)
    const recharge = await createRecharge(tenantId)
    markPaid(recharge.rechargeId)
    await deliver(eventFor(recharge, 'checkout.session.async_payment_succeeded', { payment_status: 'paid' }))
    await deliver(eventFor(recharge, 'charge.refunded', { amount_refunded: 4000 }))
    expect((await service().getRecharge(tenantId, recharge.rechargeId)).refundedMicros).toBe('40000000')

    // Entre a leitura do snapshot e a escrita sob lock, um webhook MAIOR é
    // registrado. O total lido pelo sync (R$20) não pode regredir o acumulado.
    const originalListRefunds = stripe.listRefunds.bind(stripe)
    stripe.listRefunds = async (paymentIntentId: string) => {
      await service().handleProviderEvent(eventFor(recharge, 'charge.refunded', { amount_refunded: 8000 }))
      stripe.listRefunds = originalListRefunds
      return originalListRefunds(paymentIntentId)
    }
    stripe.refunds.set(`refund_${recharge.rechargeId}`, {
      refundId: `re_${recharge.rechargeId}`,
      paymentIntentId: `pi_${recharge.rechargeId}`,
      chargeId: `ch_${recharge.rechargeId}`,
      amountMicros: 20_000_000n,
      currency: 'BRL',
      status: 'succeeded',
      createdAt: new Date(),
    })
    const synced = await service().syncRecharge(tenantId, recharge.rechargeId)
    expect(synced.refundedMicros).toBe('80000000')
    expect(synced.compensatedMicros).toBe('80000000')
  })

  it('lookup cross-tenant sem pool admin falha o processamento em vez de reconhecer', async () => {
    const tenantId = await createTenant(adminPool.db)
    const recharge = await createRecharge(tenantId)
    const serviceWithoutAdmin = makeRechargeService({ db: appPool.db, providerRegistry: registry })
    await expect(
      serviceWithoutAdmin.handleProviderEvent(eventFor(recharge, 'checkout.session.expired', {})),
    ).rejects.toThrow('adminDb')
  })
})

describe('recarga — reconciliação de disputa sem webhook', () => {
  it('recupera desfecho de disputa perdida pelo provedor', async () => {
    const tenantId = await createTenant(adminPool.db)
    const recharge = await createRecharge(tenantId)
    markPaid(recharge.rechargeId)
    await deliver(eventFor(recharge, 'checkout.session.async_payment_succeeded', { payment_status: 'paid' }))
    // Webhook de disputa NUNCA chega: a reconciliação lê a disputa no provedor.
    stripe.disputes.set(`ch_${recharge.rechargeId}`, {
      id: `dp_${recharge.rechargeId}`,
      chargeId: `ch_${recharge.rechargeId}`,
      status: 'lost',
      amountMicros: 100_000_000n,
      currency: 'BRL',
    })
    const synced = await service().syncRecharge(tenantId, recharge.rechargeId)
    expect(synced.status).toBe('disputed')
    expect(synced.disputeStatus).toBe('lost')
    expect(synced.disputedMicros).toBe('100000000')
    expect(synced.refundedMicros).toBe('0')
    expect(synced.compensatedMicros).toBe('100000000')
    expect(await balance(tenantId)).toMatchObject({ availableBalanceMicros: 0n })
  })
})
