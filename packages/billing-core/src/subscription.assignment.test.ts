import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { createDbPool, eq, runMigrations, sql } from '@comprova/db'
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
}

class DeferredProvider {
  readonly name = 'stripe'
  createSubscriptionCalls = 0
  idempotencyKeys: string[] = []
  failure: Error | null = null
  private markStarted: (() => void) | undefined
  private release: (() => void) | undefined
  readonly started = new Promise<void>((resolve) => {
    this.markStarted = resolve
  })
  private readonly gate = new Promise<void>((resolve) => {
    this.release = resolve
  })

  async createCustomer() {
    return { id: 'cus_provider_test' }
  }

  async updateCustomer() {
    return { id: 'cus_provider_test' }
  }

  async attachPaymentMethod() {}

  async createSubscription(input: { idempotencyKey: string }): Promise<ProviderSubscription> {
    this.createSubscriptionCalls++
    this.idempotencyKeys.push(input.idempotencyKey)
    this.markStarted?.()
    await this.gate
    if (this.failure) throw this.failure
    return { ...providerSubscription, id: `sub_${input.idempotencyKey}` }
  }

  complete() {
    this.release?.()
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
const initialAssignment = await assignmentService.assignPlan({
  tenantId: TENANT_ID,
  planId: PLAN_ID,
  adminUserId: ADMIN_ID,
})

const billingContact = {
  email: 'billing@test.local',
  companyName: 'Tenant Billing',
  taxId: '11111111000111',
  address: { street: 'Rua Teste', city: 'São Paulo', state: 'SP', zip: '01000000' },
}

describe('activateBilling + tenant_plan_assignment', () => {
  it('bloqueia substituição durante o provider e faz replay idempotente após concluir', async () => {
    const idempotencyKey = randomUUID()
    const activation = subscriptionService.activateBilling({
      tenantId: TENANT_ID,
      planId: PLAN_ID,
      billingContact,
      idempotencyKey,
    })
    await provider.started

    await expect(
      assignmentService.replaceAssignment({
        tenantId: TENANT_ID,
        planId: OTHER_PLAN_ID,
        expectedAssignmentId: initialAssignment.assignment.assignmentId,
        adminUserId: ADMIN_ID,
      }),
    ).rejects.toMatchObject({ code: 'ASSIGNMENT_LOCKED' })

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
    const [operation] = await pool.db
      .select()
      .from(t.tenantBillingOperation)
      .where(eq(t.tenantBillingOperation.idempotencyKey, idempotencyKey))
    expect(operation).toMatchObject({ status: 'succeeded', providerSubscriptionId: `sub_${idempotencyKey}` })

    const replay = await subscriptionService.activateBilling({
      tenantId: TENANT_ID,
      planId: PLAN_ID,
      billingContact,
      idempotencyKey,
    })
    expect(replay.id).toBe(created.id)
    expect(provider.createSubscriptionCalls).toBe(1)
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
    expect(provider.createSubscriptionCalls).toBe(1)
  })

  it('mantém falha externa bloqueada até retry ou reconciliação e conclui com a mesma chave', async () => {
    const assignment = await assignmentService.assignPlan({
      tenantId: FAIL_TENANT_ID,
      planId: PLAN_ID,
      adminUserId: ADMIN_ID,
    })
    const idempotencyKey = randomUUID()
    provider.failure = new Error('timeout do provider')
    await expect(
      subscriptionService.activateBilling({
        tenantId: FAIL_TENANT_ID,
        planId: PLAN_ID,
        billingContact,
        idempotencyKey,
      }),
    ).rejects.toThrow('timeout do provider')
    provider.failure = null

    await expect(
      assignmentService.replaceAssignment({
        tenantId: FAIL_TENANT_ID,
        planId: OTHER_PLAN_ID,
        expectedAssignmentId: assignment.assignment.assignmentId,
        adminUserId: ADMIN_ID,
      }),
    ).rejects.toMatchObject({ code: 'ASSIGNMENT_LOCKED' })
    const [failed] = await pool.db
      .select()
      .from(t.tenantBillingOperation)
      .where(eq(t.tenantBillingOperation.idempotencyKey, idempotencyKey))
    expect(failed).toMatchObject({ status: 'failed', reconciledAt: null })

    const retry = await subscriptionService.activateBilling({
      tenantId: FAIL_TENANT_ID,
      planId: PLAN_ID,
      billingContact,
      idempotencyKey,
    })
    expect(retry.providerSubscriptionId).toBe(`sub_${idempotencyKey}`)
    const [completed] = await pool.db
      .select()
      .from(t.tenantBillingOperation)
      .where(eq(t.tenantBillingOperation.idempotencyKey, idempotencyKey))
    expect(completed?.status).toBe('succeeded')
    expect(provider.createSubscriptionCalls).toBe(3)
  })
})
