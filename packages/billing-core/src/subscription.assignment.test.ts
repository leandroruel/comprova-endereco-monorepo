import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createDbPool, eq, inArray, runMigrations, sql } from '@comprova/db'
import * as t from '@comprova/db'
import { startTestDb, TEST_APP_DB_PASSWORD } from '@comprova/testing'
import type { BillingProvider, ProviderSubscription } from './provider.js'
import { ProviderRegistry } from './provider-registry.js'
import { BillingPlanService } from './plan.service.js'
import { CustomerService } from './customer.service.js'
import { InvoiceService } from './invoice.service.js'
import { SubscriptionService } from './subscription.service.js'
import { makeAssignmentService } from './assignment.service.js'

const testDb = await startTestDb()
await runMigrations({ adminUrl: testDb.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
const pool = createDbPool(testDb.adminUrl)
afterAll(async () => {
  await pool.end()
  await testDb.stop()
})

const TENANT_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_TENANT_ID = '99999999-9999-4999-8999-999999999999'
const FAIL_TENANT_ID = '88888888-8888-4888-8888-888888888888'
const CUSTOMER_TENANT_ID = '77777777-7777-4777-8777-777777777777'
const PAYMENT_TENANT_ID = '66666666-6666-4666-8666-666666666666'
const PERSISTENCE_TENANT_ID = '55555555-5555-4555-8555-555555555555'
const RECONCILE_TENANT_ID = '44444444-4444-4444-8444-444444444444'
const KEY_TENANT_ID = '12121212-1212-4212-8212-121212121212'
const PLAN_ID = '22222222-2222-4222-8222-222222222222'
const OTHER_PLAN_ID = '33333333-3333-4333-8333-333333333333'
const ADMIN_ID = randomUUID()

await pool.db.execute(sql`
  INSERT INTO admin_user (id, name, email, email_verified, role)
  VALUES (${ADMIN_ID}, 'Admin Billing', ${`billing-${Date.now()}@test.local`}, true, 'admin')
`)
await pool.db.insert(t.tenant).values([
  { tenantId: TENANT_ID, name: 'Tenant Billing' },
  { tenantId: OTHER_TENANT_ID, name: 'Tenant Sem Plano' },
  { tenantId: FAIL_TENANT_ID, name: 'Tenant Falha Provider' },
  { tenantId: CUSTOMER_TENANT_ID, name: 'Tenant Falha Customer' },
  {
    tenantId: PAYMENT_TENANT_ID,
    name: 'Tenant Falha Payment Method',
    providerName: 'stripe',
    stripeCustomerId: 'cus_payment_test',
  },
  {
    tenantId: PERSISTENCE_TENANT_ID,
    name: 'Tenant Falha Persistência',
    providerName: 'stripe',
    stripeCustomerId: 'cus_persistence_test',
  },
  {
    tenantId: RECONCILE_TENANT_ID,
    name: 'Tenant Reconciliação',
    providerName: 'stripe',
    stripeCustomerId: 'cus_reconcile_test',
  },
  {
    tenantId: KEY_TENANT_ID,
    name: 'Tenant Chave',
    providerName: 'stripe',
    stripeCustomerId: 'cus_key_test',
  },
])
await pool.db.insert(t.billingPlan).values([
  {
    id: PLAN_ID,
    name: 'Plano Pro',
    slug: 'plano-pro',
    billingModel: 'postpaid',
    monthlyPriceMicros: 100_000_000,
    currency: 'BRL',
    features: {},
    providerName: 'stripe',
    providerProductId: 'prod_pro',
    providerPriceId: 'price_pro',
  },
  {
    id: OTHER_PLAN_ID,
    name: 'Plano Basic',
    slug: 'plano-basic',
    billingModel: 'postpaid',
    monthlyPriceMicros: 50_000_000,
    currency: 'BRL',
    features: {},
    providerName: 'stripe',
    providerProductId: 'prod_basic',
    providerPriceId: 'price_basic',
  },
])

const providerSubscription: ProviderSubscription = {
  id: 'sub_provider_test',
  customerId: 'cus_provider_test',
  priceId: 'price_pro',
  status: 'incomplete',
  currentPeriodStart: new Date('2026-01-01T00:00:00Z'),
  currentPeriodEnd: new Date('2026-02-01T00:00:00Z'),
  trialStart: null,
  trialEnd: null,
  cancelAtPeriodEnd: false,
  canceledAt: null,
  pausedAt: null,
  defaultPaymentMethodId: null,
  pauseCollection: null,
  metadata: {},
  items: [],
  latestInvoiceId: 'inv_test',
}

/**
 * Provider controlável. `createSubscription` pode ser pausado uma vez para
 * exercitar a concorrência; os demais modos simulam falhas por fase.
 */
class DeferredProvider {
  readonly name = 'stripe'
  createSubscriptionCalls = 0
  getSubscriptionCalls = 0
  updateCustomerCalls = 0
  attachPaymentMethodCalls = 0
  idempotencyKeys: string[] = []
  readonly createInputs: Array<{
    idempotencyKey: string
    priceId: string
    trialDays?: number
    defaultPaymentMethodId?: string
  }> = []
  readonly subscriptions = new Map<string, ProviderSubscription>()
  subscriptionFailure: Error | null = null
  customerFailure: Error | null = null
  paymentMethodFailure: Error | null = null
  customerDelayMs = 0
  private deferNextCreate = false
  private markStarted: (() => void) | null = null
  private releaseCreate: (() => void) | null = null
  started: Promise<void> = Promise.resolve()

  /** Pausa a próxima criação até `complete()`, sinalizando quando começou. */
  deferCreate(): void {
    this.deferNextCreate = true
    this.started = new Promise<void>((resolve) => {
      this.markStarted = resolve
    })
  }

  async createCustomer() {
    if (this.customerDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.customerDelayMs))
    }
    if (this.customerFailure) throw this.customerFailure
    return { id: 'cus_provider_test' }
  }

  async updateCustomer() {
    if (this.customerDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.customerDelayMs))
    }
    this.updateCustomerCalls++
    if (this.customerFailure) throw this.customerFailure
    return { id: 'cus_provider_test' }
  }

  async attachPaymentMethod() {
    this.attachPaymentMethodCalls++
    if (this.paymentMethodFailure) throw this.paymentMethodFailure
  }

  async createSubscription(input: {
    idempotencyKey: string
    priceId: string
    trialDays?: number
    defaultPaymentMethodId?: string
  }): Promise<ProviderSubscription> {
    this.createSubscriptionCalls++
    this.idempotencyKeys.push(input.idempotencyKey)
    this.createInputs.push({
      idempotencyKey: input.idempotencyKey,
      priceId: input.priceId,
      trialDays: input.trialDays,
      defaultPaymentMethodId: input.defaultPaymentMethodId,
    })
    if (this.deferNextCreate) {
      this.deferNextCreate = false
      this.markStarted?.()
      this.markStarted = null
      await new Promise<void>((resolve) => {
        this.releaseCreate = resolve
      })
    }
    if (this.subscriptionFailure) throw this.subscriptionFailure
    const subscription = { ...providerSubscription, id: `sub_${input.idempotencyKey}` }
    this.subscriptions.set(subscription.id, subscription)
    return subscription
  }

  async getSubscription(id: string): Promise<ProviderSubscription | null> {
    this.getSubscriptionCalls++
    return this.subscriptions.get(id) ?? null
  }

  updateSubscriptionCalls = 0
  payInvoiceCalls = 0

  async updateSubscription(id: string, input: { defaultPaymentMethodId?: string }): Promise<void> {
    this.updateSubscriptionCalls++
    const subscription = this.subscriptions.get(id)
    if (subscription) {
      this.subscriptions.set(id, {
        ...subscription,
        defaultPaymentMethodId: input.defaultPaymentMethodId ?? subscription.defaultPaymentMethodId,
      })
    }
  }

  async payInvoice(invoiceId: string, _paymentMethodId?: string): Promise<void> {
    this.payInvoiceCalls++
    for (const [id, subscription] of this.subscriptions) {
      if (subscription.latestInvoiceId === invoiceId) {
        this.subscriptions.set(id, { ...subscription, status: 'active' })
      }
    }
  }

  complete() {
    this.releaseCreate?.()
    this.releaseCreate = null
  }

  resetFailures() {
    this.subscriptionFailure = null
    this.customerFailure = null
    this.paymentMethodFailure = null
    this.customerDelayMs = 0
  }
}

const provider = new DeferredProvider()
const registry = new ProviderRegistry()
registry.register(provider as unknown as BillingProvider)
const customerService = new CustomerService(pool.db, registry)
const subscriptionService = new SubscriptionService(
  pool.db,
  registry,
  new BillingPlanService(pool.db, registry),
  customerService,
  new InvoiceService(pool.db, registry, customerService),
)
const assignmentService = makeAssignmentService({ db: pool.db })

const assign = (tenantId: string, planId = PLAN_ID) =>
  assignmentService.assignPlan({ tenantId, planId, adminUserId: ADMIN_ID })

const initialAssignment = await assign(TENANT_ID)
const customerAssignment = await assign(CUSTOMER_TENANT_ID)
const paymentAssignment = await assign(PAYMENT_TENANT_ID)
const persistenceAssignment = await assign(PERSISTENCE_TENANT_ID)
const reconcileAssignment = await assign(RECONCILE_TENANT_ID)
await assign(KEY_TENANT_ID)

const billingContact = {
  email: 'billing@test.local',
  companyName: 'Tenant Billing',
  taxId: '11111111000111',
  address: { street: 'Rua Teste', city: 'São Paulo', state: 'SP', zip: '01000000' },
}

const operationOf = async (idempotencyKey: string) => {
  const [operation] = await pool.db
    .select()
    .from(t.tenantBillingOperation)
    .where(eq(t.tenantBillingOperation.idempotencyKey, idempotencyKey))
  return operation
}

const replacePlan = (tenantId: string, expectedAssignmentId: string, planId = OTHER_PLAN_ID) =>
  assignmentService.replaceAssignment({
    tenantId,
    planId,
    expectedAssignmentId,
    adminUserId: ADMIN_ID,
  })

beforeEach(() => {
  provider.resetFailures()
  provider.createSubscriptionCalls = 0
  provider.getSubscriptionCalls = 0
  provider.updateSubscriptionCalls = 0
  provider.payInvoiceCalls = 0
  provider.updateCustomerCalls = 0
  provider.attachPaymentMethodCalls = 0
  provider.idempotencyKeys = []
  provider.createInputs.length = 0
  provider.subscriptions.clear()
})

describe('activateBilling + tenant_plan_assignment', () => {
  it('bloqueia substituição durante o provider e faz replay idempotente após concluir', async () => {
    const idempotencyKey = randomUUID()
    provider.deferCreate()
    const activation = subscriptionService.activateBilling({
      tenantId: TENANT_ID,
      planId: PLAN_ID,
      billingContact,
      idempotencyKey,
    })
    await provider.started

    await expect(replacePlan(TENANT_ID, initialAssignment.assignment.assignmentId)).rejects.toMatchObject({
      code: 'ASSIGNMENT_LOCKED',
    })

    provider.complete()
    const created = await activation
    expect(created.providerSubscriptionId).toBe(`sub_${idempotencyKey}`)
    expect(provider.idempotencyKeys).toEqual([idempotencyKey])

    const linked = await assignmentService.getActiveAssignment(TENANT_ID)
    expect(linked?.assignment).toMatchObject({
      assignmentId: initialAssignment.assignment.assignmentId,
      subscriptionId: created.id,
      providerSyncStatus: 'synced',
    })
    const operation = await operationOf(idempotencyKey)
    expect(operation).toMatchObject({
      status: 'succeeded',
      providerSubscriptionId: `sub_${idempotencyKey}`,
    })

    const replay = await subscriptionService.activateBilling({
      tenantId: TENANT_ID,
      planId: PLAN_ID,
      billingContact,
      idempotencyKey,
    })
    expect(replay.id).toBe(created.id)
    expect(provider.createSubscriptionCalls).toBe(1)
    expect(await operationOf(idempotencyKey)).toMatchObject({ operationId: operation?.operationId })
  })

  it('exige atribuição vigente antes de qualquer chamada ao provider', async () => {
    await expect(
      subscriptionService.activateBilling({
        tenantId: OTHER_TENANT_ID,
        planId: PLAN_ID,
        billingContact,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'PLAN_ASSIGNMENT_REQUIRED' })
    expect(provider.createSubscriptionCalls).toBe(0)
  })

  it.each([
    ['curta', 'curta'],
    ['com caractere inválido', 'chave com espaço e tamanho suficiente'],
    ['longa demais', 'a'.repeat(256)],
  ])('rejeita chave de idempotência inválida (%s) antes de qualquer efeito', async (_label, key) => {
    await expect(
      subscriptionService.activateBilling({
        tenantId: OTHER_TENANT_ID,
        planId: PLAN_ID,
        billingContact,
        idempotencyKey: key,
      }),
    ).rejects.toMatchObject({ kind: 'validation' })

    expect(provider.createSubscriptionCalls).toBe(0)
    const [operation] = await pool.db
      .select()
      .from(t.tenantBillingOperation)
      .where(eq(t.tenantBillingOperation.idempotencyKey, key))
    expect(operation).toBeUndefined()
  })

  it('rejeita reutilização da mesma chave para outra operação comercial', async () => {
    const idempotencyKey = randomUUID()
    await subscriptionService.activateBilling({
      tenantId: KEY_TENANT_ID,
      planId: PLAN_ID,
      billingContact,
      idempotencyKey,
    })

    await expect(
      subscriptionService.activateBilling({
        tenantId: KEY_TENANT_ID,
        planId: OTHER_PLAN_ID,
        billingContact,
        idempotencyKey,
      }),
    ).rejects.toMatchObject({ kind: 'validation' })

    const operations = await pool.db
      .select()
      .from(t.tenantBillingOperation)
      .where(eq(t.tenantBillingOperation.tenantId, KEY_TENANT_ID))
    expect(operations).toHaveLength(1)
    expect(operations[0]).toMatchObject({ idempotencyKey, planId: PLAN_ID, status: 'succeeded' })
  })

  it('rejeita retry com a mesma chave quando a atribuição foi substituída', async () => {
    const tenantId = randomUUID()
    await pool.db.insert(t.tenant).values({ tenantId, name: 'Tenant Atribuição Substituída' })
    const assignment = await assign(tenantId)
    const idempotencyKey = randomUUID()

    provider.customerFailure = new Error('falha ao criar customer')
    await expect(
      subscriptionService.activateBilling({
        tenantId,
        planId: PLAN_ID,
        billingContact,
        idempotencyKey,
      }),
    ).rejects.toThrow('falha ao criar customer')
    provider.resetFailures()

    await assignmentService.replaceAssignment({
      tenantId,
      planId: PLAN_ID,
      expectedAssignmentId: assignment.assignment.assignmentId,
      adminUserId: ADMIN_ID,
    })

    await expect(
      subscriptionService.activateBilling({
        tenantId,
        planId: PLAN_ID,
        billingContact,
        idempotencyKey,
      }),
    ).rejects.toMatchObject({ kind: 'validation' })

    expect(provider.createSubscriptionCalls).toBe(0)
    expect(await operationOf(idempotencyKey)).toMatchObject({
      status: 'failed',
      failureClass: 'pre_provider',
      assignmentId: assignment.assignment.assignmentId,
    })
  })

  it('falha na criação do Customer é definitiva e libera a atribuição', async () => {
    provider.customerFailure = new Error('falha ao criar customer')
    const idempotencyKey = randomUUID()

    await expect(
      subscriptionService.activateBilling({
        tenantId: CUSTOMER_TENANT_ID,
        planId: PLAN_ID,
        billingContact,
        idempotencyKey,
      }),
    ).rejects.toThrow('falha ao criar customer')

    expect(provider.createSubscriptionCalls).toBe(0)
    expect(await operationOf(idempotencyKey)).toMatchObject({
      status: 'failed',
      failureClass: 'pre_provider',
      providerSubscriptionId: null,
      reconciledAt: null,
    })

    const replaced = await replacePlan(CUSTOMER_TENANT_ID, customerAssignment.assignment.assignmentId)
    expect(replaced.assignment.planId).toBe(OTHER_PLAN_ID)
  })

  it('falha ao anexar Payment Method é definitiva e libera a atribuição', async () => {
    provider.paymentMethodFailure = new Error('falha ao anexar payment method')
    const idempotencyKey = randomUUID()

    await expect(
      subscriptionService.activateBilling({
        tenantId: PAYMENT_TENANT_ID,
        planId: PLAN_ID,
        billingContact,
        paymentMethodId: 'pm_test',
        idempotencyKey,
      }),
    ).rejects.toThrow('falha ao anexar payment method')

    expect(provider.createSubscriptionCalls).toBe(0)
    expect(provider.attachPaymentMethodCalls).toBe(1)
    expect(await operationOf(idempotencyKey)).toMatchObject({
      status: 'failed',
      failureClass: 'pre_provider',
      providerSubscriptionId: null,
    })

    const replaced = await replacePlan(PAYMENT_TENANT_ID, paymentAssignment.assignment.assignmentId)
    expect(replaced.assignment.planId).toBe(OTHER_PLAN_ID)
  })

  it('timeout na criação é incerto, bloqueia atribuição e conclui com a mesma chave', async () => {
    const assignment = await assign(FAIL_TENANT_ID)
    const idempotencyKey = randomUUID()
    provider.subscriptionFailure = new Error('timeout do provider')
    await expect(
      subscriptionService.activateBilling({
        tenantId: FAIL_TENANT_ID,
        planId: PLAN_ID,
        billingContact,
        idempotencyKey,
      }),
    ).rejects.toThrow('timeout do provider')
    provider.resetFailures()

    await expect(replacePlan(FAIL_TENANT_ID, assignment.assignment.assignmentId)).rejects.toMatchObject({
      code: 'ASSIGNMENT_LOCKED',
    })
    const failed = await operationOf(idempotencyKey)
    expect(failed).toMatchObject({
      status: 'failed',
      failureClass: 'uncertain',
      providerSubscriptionId: null,
      reconciledAt: null,
    })

    const retry = await subscriptionService.activateBilling({
      tenantId: FAIL_TENANT_ID,
      planId: PLAN_ID,
      billingContact,
      idempotencyKey,
    })
    expect(retry.providerSubscriptionId).toBe(`sub_${idempotencyKey}`)
    expect(provider.idempotencyKeys).toEqual([idempotencyKey, idempotencyKey])

    const operations = await pool.db
      .select()
      .from(t.tenantBillingOperation)
      .where(eq(t.tenantBillingOperation.tenantId, FAIL_TENANT_ID))
    expect(operations).toHaveLength(1)
    expect(operations[0]).toMatchObject({
      status: 'succeeded',
      providerSubscriptionId: `sub_${idempotencyKey}`,
    })
  })

  it('provider cria a assinatura mas persistência local falha: preserva ID e permite retry', async () => {
    const idempotencyKey = randomUUID()
    await pool.db.execute(sql`DROP FUNCTION IF EXISTS fail_subscription_insert() CASCADE`)
    await pool.db.execute(sql`
      CREATE FUNCTION fail_subscription_insert() RETURNS trigger AS $$
      BEGIN
        IF NEW.tenant_id = '55555555-5555-4555-8555-555555555555'::uuid THEN
          RAISE EXCEPTION 'falha forçada de persistência';
        END IF;
        RETURN NEW;
      END
      $$ LANGUAGE plpgsql
    `)
    await pool.db.execute(sql`
      CREATE TRIGGER fail_subscription_insert
      BEFORE INSERT ON tenant_subscription
      FOR EACH ROW EXECUTE FUNCTION fail_subscription_insert()
    `)

    try {
      await expect(
        subscriptionService.activateBilling({
          tenantId: PERSISTENCE_TENANT_ID,
          planId: PLAN_ID,
          billingContact,
          idempotencyKey,
        }),
      ).rejects.toThrow()
    } finally {
      await pool.db.execute(sql`DROP TRIGGER IF EXISTS fail_subscription_insert ON tenant_subscription`)
      await pool.db.execute(sql`DROP FUNCTION IF EXISTS fail_subscription_insert() CASCADE`)
    }

    expect(await operationOf(idempotencyKey)).toMatchObject({
      status: 'failed',
      failureClass: 'persistence',
      providerSubscriptionId: `sub_${idempotencyKey}`,
    })
    await expect(
      replacePlan(PERSISTENCE_TENANT_ID, persistenceAssignment.assignment.assignmentId),
    ).rejects.toMatchObject({ code: 'ASSIGNMENT_LOCKED' })

    const retry = await subscriptionService.activateBilling({
      tenantId: PERSISTENCE_TENANT_ID,
      planId: PLAN_ID,
      billingContact,
      idempotencyKey,
    })
    expect(retry.providerSubscriptionId).toBe(`sub_${idempotencyKey}`)
    // O ID confirmado é recuperado do provider; não se cria outra assinatura.
    expect(provider.idempotencyKeys).toEqual([idempotencyKey])
    expect(provider.getSubscriptionCalls).toBe(1)
    expect(await operationOf(idempotencyKey)).toMatchObject({
      status: 'succeeded',
      providerSubscriptionId: `sub_${idempotencyKey}`,
    })

    const subscriptions = await pool.db
      .select()
      .from(t.tenantSubscription)
      .where(eq(t.tenantSubscription.tenantId, PERSISTENCE_TENANT_ID))
    expect(subscriptions).toHaveLength(1)
  })

  it('reutiliza os termos do provider congelados na reserva durante o retry', async () => {
    const tenantId = randomUUID()
    await pool.db.insert(t.tenant).values({ tenantId, name: 'Tenant Termos Congelados' })
    await assign(tenantId)
    const idempotencyKey = randomUUID()

    provider.subscriptionFailure = new Error('timeout do provider')
    await expect(
      subscriptionService.activateBilling({
        tenantId,
        planId: PLAN_ID,
        billingContact,
        idempotencyKey,
      }),
    ).rejects.toThrow('timeout do provider')
    provider.resetFailures()

    // O catálogo muda depois da primeira tentativa, mas o retry precisa enviar
    // exatamente o preço/trial originais sob a mesma idempotency key.
    await pool.db
      .update(t.billingPlan)
      .set({ providerPriceId: 'price_changed', trialPeriodDays: 30 })
      .where(eq(t.billingPlan.id, PLAN_ID))
    try {
      const retry = await subscriptionService.activateBilling({
        tenantId,
        planId: PLAN_ID,
        billingContact,
        idempotencyKey,
      })
      expect(retry.providerSubscriptionId).toBe(`sub_${idempotencyKey}`)
    } finally {
      await pool.db
        .update(t.billingPlan)
        .set({ providerPriceId: 'price_pro', trialPeriodDays: null })
        .where(eq(t.billingPlan.id, PLAN_ID))
    }

    expect(provider.createInputs).toHaveLength(2)
    expect(provider.createInputs[0]).toMatchObject({ idempotencyKey, priceId: 'price_pro' })
    // O segundo envio é idêntico ao primeiro, apesar da mudança no catálogo.
    expect(provider.createInputs[1]).toEqual(provider.createInputs[0])
  })

  it('bloqueia retry após a janela de idempotência quando o provider não confirmou a assinatura', async () => {
    const tenantId = randomUUID()
    await pool.db.insert(t.tenant).values({ tenantId, name: 'Tenant Janela Expirada' })
    const assignment = await assign(tenantId)
    const idempotencyKey = randomUUID()

    provider.subscriptionFailure = new Error('timeout do provider')
    await expect(
      subscriptionService.activateBilling({
        tenantId,
        planId: PLAN_ID,
        billingContact,
        idempotencyKey,
      }),
    ).rejects.toThrow('timeout do provider')
    provider.resetFailures()

    await pool.db
      .update(t.tenantBillingOperation)
      .set({ createdAt: sql`now() - interval '25 hours'` })
      .where(eq(t.tenantBillingOperation.idempotencyKey, idempotencyKey))

    await expect(
      subscriptionService.activateBilling({
        tenantId,
        planId: PLAN_ID,
        billingContact,
        idempotencyKey,
      }),
    ).rejects.toMatchObject({ code: 'BILLING_RECONCILIATION_REQUIRED' })

    expect(provider.createSubscriptionCalls).toBe(1)
    expect(await operationOf(idempotencyKey)).toMatchObject({
      status: 'failed',
      failureClass: 'uncertain',
    })
    await expect(replacePlan(tenantId, assignment.assignment.assignmentId)).rejects.toMatchObject({
      code: 'ASSIGNMENT_LOCKED',
    })
  })

  it('retry de operação incerta não rebaixa a incerteza para pre_provider', async () => {
    const tenantId = randomUUID()
    await pool.db.insert(t.tenant).values({ tenantId, name: 'Tenant Incerteza no Retry' })
    const assignment = await assign(tenantId)
    const idempotencyKey = randomUUID()

    provider.subscriptionFailure = new Error('timeout do provider')
    await expect(
      subscriptionService.activateBilling({
        tenantId,
        planId: PLAN_ID,
        billingContact,
        paymentMethodId: 'pm_test',
        idempotencyKey,
      }),
    ).rejects.toThrow('timeout do provider')
    expect(await operationOf(idempotencyKey)).toMatchObject({
      status: 'failed',
      failureClass: 'uncertain',
    })

    provider.resetFailures()
    provider.paymentMethodFailure = new Error('falha ao anexar payment method')
    await expect(
      subscriptionService.activateBilling({
        tenantId,
        planId: PLAN_ID,
        billingContact,
        paymentMethodId: 'pm_test',
        idempotencyKey,
      }),
    ).rejects.toThrow('falha ao anexar payment method')

    expect(provider.createSubscriptionCalls).toBe(1)
    expect(await operationOf(idempotencyKey)).toMatchObject({
      status: 'failed',
      failureClass: 'uncertain',
      providerSubscriptionId: null,
    })
    await expect(replacePlan(tenantId, assignment.assignment.assignmentId)).rejects.toMatchObject({
      code: 'ASSIGNMENT_LOCKED',
    })
  })

  it('rejeita contratação quando o preço do catálogo diverge do preço atribuído', async () => {
    const tenantId = randomUUID()
    await pool.db.insert(t.tenant).values({ tenantId, name: 'Tenant Preço Divergente' })
    await assign(tenantId)
    const idempotencyKey = randomUUID()

    await pool.db
      .update(t.billingPlan)
      .set({ monthlyPriceMicros: 150_000_000 })
      .where(eq(t.billingPlan.id, PLAN_ID))
    try {
      await expect(
        subscriptionService.activateBilling({
          tenantId,
          planId: PLAN_ID,
          billingContact,
          idempotencyKey,
        }),
      ).rejects.toMatchObject({ code: 'PLAN_PRICE_CHANGED' })
    } finally {
      await pool.db
        .update(t.billingPlan)
        .set({ monthlyPriceMicros: 100_000_000 })
        .where(eq(t.billingPlan.id, PLAN_ID))
    }

    expect(provider.createSubscriptionCalls).toBe(0)
    expect(await operationOf(idempotencyKey)).toBeUndefined()
  })

  it.each([
    ['moeda', { currency: 'USD' }],
    ['periodicidade', { interval: 'year', intervalCount: 2 }],
    ['trial', { trialPeriodDays: 30 }],
    ['providerPriceId', { providerPriceId: 'price_outro' }],
  ])('bloqueia contratação quando o catálogo altera %s após a atribuição', async (_label, changes) => {
    const tenantId = randomUUID()
    await pool.db.insert(t.tenant).values({ tenantId, name: 'Tenant Snapshot' })
    await assign(tenantId)
    const idempotencyKey = randomUUID()

    await pool.db.update(t.billingPlan).set(changes).where(eq(t.billingPlan.id, PLAN_ID))
    try {
      await expect(
        subscriptionService.activateBilling({
          tenantId,
          planId: PLAN_ID,
          billingContact,
          idempotencyKey,
        }),
      ).rejects.toMatchObject({ code: 'PLAN_PRICE_CHANGED' })
    } finally {
      await pool.db
        .update(t.billingPlan)
        .set({
          currency: 'BRL',
          interval: 'month',
          intervalCount: 1,
          trialPeriodDays: 0,
          providerPriceId: 'price_pro',
        })
        .where(eq(t.billingPlan.id, PLAN_ID))
    }

    expect(provider.createSubscriptionCalls).toBe(0)
    expect(await operationOf(idempotencyKey)).toBeUndefined()
  })

  it('permite contratação quando o catálogo permanece compatível com o snapshot', async () => {
    const tenantId = randomUUID()
    await pool.db.insert(t.tenant).values({ tenantId, name: 'Tenant Snapshot Compatível' })
    await assign(tenantId)
    const idempotencyKey = randomUUID()

    const created = await subscriptionService.activateBilling({
      tenantId,
      planId: PLAN_ID,
      billingContact,
      idempotencyKey,
    })
    expect(created.providerSubscriptionId).toBe(`sub_${idempotencyKey}`)
  })

  it('recheca a janela de idempotência imediatamente antes de criar a assinatura', async () => {
    const tenantId = randomUUID()
    await pool.db.insert(t.tenant).values({
      tenantId,
      name: 'Tenant Janela Atrasada',
      providerName: 'stripe',
      stripeCustomerId: 'cus_boundary_test',
    })
    const assignment = await assign(tenantId)
    const idempotencyKey = randomUUID()

    provider.subscriptionFailure = new Error('timeout do provider')
    await expect(
      subscriptionService.activateBilling({
        tenantId,
        planId: PLAN_ID,
        billingContact,
        idempotencyKey,
      }),
    ).rejects.toThrow('timeout do provider')
    provider.resetFailures()

    // Dentro da janela na reserva, mas o Customer atrasa o retry até depois
    // das 24h. A criação não pode ocorrer com chave possivelmente expirada.
    await pool.db
      .update(t.tenantBillingOperation)
      .set({ createdAt: sql`now() - interval '24 hours' + interval '150 milliseconds'` })
      .where(eq(t.tenantBillingOperation.idempotencyKey, idempotencyKey))
    provider.customerDelayMs = 800

    await expect(
      subscriptionService.activateBilling({
        tenantId,
        planId: PLAN_ID,
        billingContact,
        idempotencyKey,
      }),
    ).rejects.toMatchObject({ code: 'BILLING_RECONCILIATION_REQUIRED' })

    expect(provider.createSubscriptionCalls).toBe(1)
    expect(await operationOf(idempotencyKey)).toMatchObject({
      status: 'failed',
      failureClass: 'uncertain',
    })
    await expect(replacePlan(tenantId, assignment.assignment.assignmentId)).rejects.toMatchObject({
      code: 'ASSIGNMENT_LOCKED',
    })
  })

  it('retry incerto não permite trocar o Payment Method sob a mesma chave', async () => {
    const tenantId = randomUUID()
    await pool.db.insert(t.tenant).values({ tenantId, name: 'Tenant PM Congelado' })
    await assign(tenantId)
    const idempotencyKey = randomUUID()

    provider.subscriptionFailure = new Error('timeout do provider')
    await expect(
      subscriptionService.activateBilling({
        tenantId,
        planId: PLAN_ID,
        billingContact,
        paymentMethodId: 'pm_first',
        idempotencyKey,
      }),
    ).rejects.toThrow('timeout do provider')
    provider.resetFailures()

    await expect(
      subscriptionService.activateBilling({
        tenantId,
        planId: PLAN_ID,
        billingContact,
        paymentMethodId: 'pm_second',
        idempotencyKey,
      }),
    ).rejects.toMatchObject({ kind: 'validation' })

    expect(provider.createSubscriptionCalls).toBe(1)
    expect(provider.createInputs[0]).toMatchObject({ defaultPaymentMethodId: 'pm_first' })
    expect(await operationOf(idempotencyKey)).toMatchObject({
      status: 'failed',
      failureClass: 'uncertain',
      providerPaymentMethodId: 'pm_first',
    })
  })

  it('pagamento recusado permite trocar o Payment Method sem criar outra assinatura', async () => {
    const tenantId = randomUUID()
    await pool.db.insert(t.tenant).values({ tenantId, name: 'Tenant Pagamento Recusado' })
    await assign(tenantId)
    const idempotencyKey = randomUUID()

    const first = await subscriptionService.activateBilling({
      tenantId,
      planId: PLAN_ID,
      billingContact,
      paymentMethodId: 'pm_first',
      idempotencyKey,
    })
    expect(first.status).toBe('incomplete')

    const retry = await subscriptionService.activateBilling({
      tenantId,
      planId: PLAN_ID,
      billingContact,
      paymentMethodId: 'pm_second',
      idempotencyKey,
    })

    expect(provider.payInvoiceCalls).toBe(1)
    expect(retry.status).toBe('active')
    expect(provider.createSubscriptionCalls).toBe(1)
    expect(provider.updateSubscriptionCalls).toBe(1)
    expect(provider.payInvoiceCalls).toBe(1)
    const subscriptions = await pool.db
      .select()
      .from(t.tenantSubscription)
      .where(eq(t.tenantSubscription.tenantId, tenantId))
    expect(subscriptions).toHaveLength(1)
  })

  it('provider não registrado falha a operação em vez de deixá-la em andamento', async () => {
    const tenantId = randomUUID()
    const planId = randomUUID()
    await pool.db.insert(t.tenant).values({ tenantId, name: 'Tenant Provider Ausente' })
    await pool.db.insert(t.billingPlan).values({
      id: planId,
      name: 'Plano Provider Ausente',
      slug: `provider-ausente-${planId}`,
      billingModel: 'postpaid',
      monthlyPriceMicros: 10_000_000,
      currency: 'BRL',
      features: {},
      providerName: 'provider-nao-registrado',
      providerProductId: 'prod_ausente',
      providerPriceId: 'price_ausente',
    })
    const assignment = await assign(tenantId, planId)
    const idempotencyKey = randomUUID()

    await expect(
      subscriptionService.activateBilling({
        tenantId,
        planId,
        billingContact,
        idempotencyKey,
      }),
    ).rejects.toThrow()

    expect(await operationOf(idempotencyKey)).toMatchObject({
      status: 'failed',
      failureClass: 'pre_provider',
      providerSubscriptionId: null,
    })
    const replaced = await replacePlan(tenantId, assignment.assignment.assignmentId)
    expect(replaced.assignment.planId).toBe(OTHER_PLAN_ID)
  })

  it('reconciliação manual de resultado incerto libera a atribuição', async () => {
    const idempotencyKey = randomUUID()
    provider.subscriptionFailure = new Error('timeout sem confirmação')
    await expect(
      subscriptionService.activateBilling({
        tenantId: RECONCILE_TENANT_ID,
        planId: PLAN_ID,
        billingContact,
        idempotencyKey,
      }),
    ).rejects.toThrow('timeout sem confirmação')
    provider.resetFailures()

    await expect(
      replacePlan(RECONCILE_TENANT_ID, reconcileAssignment.assignment.assignmentId),
    ).rejects.toMatchObject({ code: 'ASSIGNMENT_LOCKED' })

    await pool.db
      .update(t.tenantBillingOperation)
      .set({ reconciledAt: sql`now()`, updatedAt: sql`now()` })
      .where(eq(t.tenantBillingOperation.idempotencyKey, idempotencyKey))

    const replaced = await replacePlan(RECONCILE_TENANT_ID, reconcileAssignment.assignment.assignmentId)
    expect(replaced.assignment.planId).toBe(OTHER_PLAN_ID)
  })

  it('contratações legítimas distintas usam chaves distintas', async () => {
    const tenantA = randomUUID()
    const tenantB = randomUUID()
    await pool.db.insert(t.tenant).values([
      { tenantId: tenantA, name: 'Tenant Chave A' },
      { tenantId: tenantB, name: 'Tenant Chave B' },
    ])
    await assign(tenantA)
    await assign(tenantB)

    const keyA = randomUUID()
    const keyB = randomUUID()
    await subscriptionService.activateBilling({
      tenantId: tenantA,
      planId: PLAN_ID,
      billingContact,
      idempotencyKey: keyA,
    })
    await subscriptionService.activateBilling({
      tenantId: tenantB,
      planId: PLAN_ID,
      billingContact,
      idempotencyKey: keyB,
    })

    const operations = await pool.db
      .select()
      .from(t.tenantBillingOperation)
      .where(inArray(t.tenantBillingOperation.tenantId, [tenantA, tenantB]))
    expect(operations.map((operation) => operation.idempotencyKey).sort()).toEqual([keyA, keyB].sort())
    expect(provider.idempotencyKeys).toEqual(expect.arrayContaining([keyA, keyB]))
  })
})
