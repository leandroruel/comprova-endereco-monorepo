import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createDbPool, findBillingPeriodAt, runMigrations, withTenant } from '@comprova/db'
import * as t from '@comprova/db'
import { startTestDb, TEST_APP_DB_PASSWORD } from '@comprova/testing'
import {
  createBillingPeriod,
  getActiveBillingPeriod,
  getBillingPeriods,
  completeBillingPeriod,
  cancelBillingPeriod,
  getOrCreateBillingPeriod,
} from './billing-period.service.js'
import { randomUUID } from 'node:crypto'

const db = await startTestDb()
await runMigrations({ adminUrl: db.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
const adminPool = createDbPool(db.adminUrl)

const ADMIN_ID = '00000000-0000-0000-0000-000000000001'

beforeEach(async () => {
  await adminPool.db
    .insert(t.adminAuthUser)
    .values({ id: ADMIN_ID, name: 'Admin', email: 'admin@test.local' })
    .onConflictDoNothing()
  await adminPool.db.delete(t.tenantBillingPeriod)
  await adminPool.db.delete(t.tenantSubscription)
  await adminPool.db.delete(t.billingPlan)
  await adminPool.db.delete(t.tenant)
})

afterAll(async () => {
  try {
    await adminPool.end()
  } finally {
    await db.stop()
  }
})

const createTenant = async (name = 'Test Tenant') => {
  const tenantId = randomUUID()
  await adminPool.db.insert(t.tenant).values({
    tenantId,
    name,
    type: 'organization',
    onboardingStatus: 'completed',
  })
  return tenantId
}

const createSubscription = async (
  tenantId: string,
  subscriptionId = randomUUID(),
  periodStart = new Date('2027-01-01T00:00:00Z'),
  periodEnd = new Date('2027-02-01T00:00:00Z'),
) => {
  const planId = randomUUID()
  await adminPool.db.insert(t.billingPlan).values({
    id: planId,
    name: 'Plano Teste',
    slug: `plano-${planId}`,
    billingModel: 'postpaid',
    currency: 'BRL',
    monthlyPriceMicros: 100000000,
    isActive: true,
    status: 'active',
    providerName: 'stripe',
    interval: 'month',
    intervalCount: 1,
    createdByAdminId: ADMIN_ID,
  })

  await adminPool.db.insert(t.tenantSubscription).values({
    id: subscriptionId,
    tenantId,
    planId,
    billingCycleAnchor: periodStart,
    periodStart,
    periodEnd,
    status: 'active',
    providerName: 'stripe',
    providerSubscriptionId: `sub_${subscriptionId}`,
    createdByAdminId: ADMIN_ID,
  })
}

const JAN_START = new Date('2027-01-01T00:00:00Z')
const JAN_END = new Date('2027-02-01T00:00:00Z')
const FEB_END = new Date('2027-03-01T00:00:00Z')

describe('tenant_billing_period service', () => {
  it('cria um período válido', async () => {
    const tenantId = await createTenant()
    const subscriptionId = randomUUID()
    await createSubscription(tenantId, subscriptionId)

    const period = await withTenant(adminPool.db, tenantId, (tx) =>
      createBillingPeriod(tx, {
        tenantId,
        subscriptionId,
        periodStart: JAN_START,
        periodEnd: JAN_END,
      }),
    )

    expect(period.tenantId).toBe(tenantId)
    expect(period.subscriptionId).toBe(subscriptionId)
    expect(period.status).toBe('active')
  })

  it('rejeita período com início igual ao fim', async () => {
    const tenantId = await createTenant()
    const subscriptionId = randomUUID()
    await createSubscription(tenantId, subscriptionId)

    await expect(
      withTenant(adminPool.db, tenantId, (tx) =>
        createBillingPeriod(tx, {
          tenantId,
          subscriptionId,
          periodStart: JAN_START,
          periodEnd: JAN_START,
        }),
      ),
    ).rejects.toThrow()
  })

  it('rejeita período com início posterior ao fim', async () => {
    const tenantId = await createTenant()
    const subscriptionId = randomUUID()
    await createSubscription(tenantId, subscriptionId)

    await expect(
      withTenant(adminPool.db, tenantId, (tx) =>
        createBillingPeriod(tx, {
          tenantId,
          subscriptionId,
          periodStart: JAN_END,
          periodEnd: JAN_START,
        }),
      ),
    ).rejects.toThrow()
  })

  it('não duplica período para a mesma assinatura e mesmo início', async () => {
    const tenantId = await createTenant()
    const subscriptionId = randomUUID()
    await createSubscription(tenantId, subscriptionId)

    const first = await withTenant(adminPool.db, tenantId, (tx) =>
      createBillingPeriod(tx, {
        tenantId,
        subscriptionId,
        periodStart: JAN_START,
        periodEnd: JAN_END,
      }),
    )

    const second = await withTenant(adminPool.db, tenantId, (tx) =>
      createBillingPeriod(tx, {
        tenantId,
        subscriptionId,
        periodStart: JAN_START,
        periodEnd: JAN_END,
      }),
    )

    expect(second.id).toBe(first.id)
  })

  it('busca período vigente dentro do intervalo semiaberto', async () => {
    const tenantId = await createTenant()
    const subscriptionId = randomUUID()
    await createSubscription(tenantId, subscriptionId)

    await withTenant(adminPool.db, tenantId, (tx) =>
      createBillingPeriod(tx, {
        tenantId,
        subscriptionId,
        periodStart: JAN_START,
        periodEnd: JAN_END,
      }),
    )

    // Início é inclusivo.
    const atStart = await withTenant(adminPool.db, tenantId, (tx) =>
      getActiveBillingPeriod(tenantId, JAN_START, tx),
    )
    expect(atStart?.id).toBeDefined()

    // Meio do período.
    const middle = await withTenant(adminPool.db, tenantId, (tx) =>
      getActiveBillingPeriod(tenantId, new Date('2027-01-15T12:00:00Z'), tx),
    )
    expect(middle?.periodStart).toEqual(JAN_START)

    // Fim é exclusivo.
    const atEnd = await withTenant(adminPool.db, tenantId, (tx) =>
      getActiveBillingPeriod(tenantId, JAN_END, tx),
    )
    expect(atEnd).toBeNull()

    // Fora do intervalo.
    const outside = await withTenant(adminPool.db, tenantId, (tx) =>
      getActiveBillingPeriod(tenantId, new Date('2027-03-01T00:00:00Z'), tx),
    )
    expect(outside).toBeNull()
  })

  it('não associa período a instante anterior ao seu início', async () => {
    const tenantId = await createTenant()
    const subscriptionId = randomUUID()
    await createSubscription(tenantId, subscriptionId)

    await withTenant(adminPool.db, tenantId, (tx) =>
      createBillingPeriod(tx, {
        tenantId,
        subscriptionId,
        periodStart: JAN_START,
        periodEnd: JAN_END,
      }),
    )

    const before = await withTenant(adminPool.db, tenantId, (tx) =>
      getActiveBillingPeriod(tenantId, new Date('2026-12-31T23:59:59Z'), tx),
    )
    expect(before).toBeNull()
  })

  it('lista períodos de um tenant em ordem decrescente de início', async () => {
    const tenantId = await createTenant()
    const subscriptionId = randomUUID()
    await createSubscription(tenantId, subscriptionId)

    const jan = await withTenant(adminPool.db, tenantId, (tx) =>
      createBillingPeriod(tx, {
        tenantId,
        subscriptionId,
        periodStart: JAN_START,
        periodEnd: JAN_END,
      }),
    )
    // Uma assinatura só pode ter um período vigente; o anterior precisa ser
    // encerrado antes de abrir o próximo ciclo.
    await withTenant(adminPool.db, tenantId, (tx) => completeBillingPeriod(tx, jan.id))
    await withTenant(adminPool.db, tenantId, (tx) =>
      createBillingPeriod(tx, {
        tenantId,
        subscriptionId,
        periodStart: JAN_END,
        periodEnd: FEB_END,
      }),
    )

    const periods = await withTenant(adminPool.db, tenantId, (tx) => getBillingPeriods(tenantId, tx))
    expect(periods).toHaveLength(2)
    expect(periods[0].periodStart).toEqual(JAN_END)
    expect(periods[1].periodStart).toEqual(JAN_START)
  })

  it('não expõe período de outro tenant', async () => {
    const tenantA = await createTenant('Tenant A')
    const tenantB = await createTenant('Tenant B')
    const subscriptionA = randomUUID()
    await createSubscription(tenantA, subscriptionA)

    await withTenant(adminPool.db, tenantA, (tx) =>
      createBillingPeriod(tx, {
        tenantId: tenantA,
        subscriptionId: subscriptionA,
        periodStart: JAN_START,
        periodEnd: JAN_END,
      }),
    )

    const periodsB = await withTenant(adminPool.db, tenantB, (tx) => getBillingPeriods(tenantB, tx))
    expect(periodsB).toHaveLength(0)
  })

  it('finaliza período como completed e deixa de ser vigente', async () => {
    const tenantId = await createTenant()
    const subscriptionId = randomUUID()
    await createSubscription(tenantId, subscriptionId)

    const period = await withTenant(adminPool.db, tenantId, (tx) =>
      createBillingPeriod(tx, {
        tenantId,
        subscriptionId,
        periodStart: JAN_START,
        periodEnd: JAN_END,
      }),
    )

    const completed = await withTenant(adminPool.db, tenantId, (tx) => completeBillingPeriod(tx, period.id))
    expect(completed?.status).toBe('completed')

    const active = await withTenant(adminPool.db, tenantId, (tx) =>
      getActiveBillingPeriod(tenantId, new Date('2027-01-15T00:00:00Z'), tx),
    )
    expect(active).toBeNull()
  })

  it('encerra período como canceled', async () => {
    const tenantId = await createTenant()
    const subscriptionId = randomUUID()
    await createSubscription(tenantId, subscriptionId)

    const period = await withTenant(adminPool.db, tenantId, (tx) =>
      createBillingPeriod(tx, {
        tenantId,
        subscriptionId,
        periodStart: JAN_START,
        periodEnd: JAN_END,
      }),
    )

    const canceled = await withTenant(adminPool.db, tenantId, (tx) => cancelBillingPeriod(tx, period.id))
    expect(canceled?.status).toBe('canceled')
  })

  it('getOrCreateBillingPeriod é idempotente para o mesmo período', async () => {
    const tenantId = await createTenant()
    const subscriptionId = randomUUID()
    await createSubscription(tenantId, subscriptionId)

    const first = await withTenant(adminPool.db, tenantId, (tx) =>
      getOrCreateBillingPeriod(tx, {
        tenantId,
        subscriptionId,
        periodStart: JAN_START,
        periodEnd: JAN_END,
      }),
    )
    expect(first.status).toBe('active')

    const second = await withTenant(adminPool.db, tenantId, (tx) =>
      getOrCreateBillingPeriod(tx, {
        tenantId,
        subscriptionId,
        periodStart: JAN_START,
        periodEnd: JAN_END,
      }),
    )
    expect(second.id).toBe(first.id)
  })

  it('getOrCreateBillingPeriod cria novo período quando o instante não é coberto', async () => {
    const tenantId = await createTenant()
    const subscriptionId = randomUUID()
    await createSubscription(tenantId, subscriptionId)

    const jan = await withTenant(adminPool.db, tenantId, (tx) =>
      createBillingPeriod(tx, {
        tenantId,
        subscriptionId,
        periodStart: JAN_START,
        periodEnd: JAN_END,
      }),
    )
    await withTenant(adminPool.db, tenantId, (tx) => completeBillingPeriod(tx, jan.id))

    const feb = await withTenant(adminPool.db, tenantId, (tx) =>
      getOrCreateBillingPeriod(tx, {
        tenantId,
        subscriptionId,
        periodStart: JAN_END,
        periodEnd: FEB_END,
      }),
    )

    expect(feb.id).not.toBe(jan.id)
    expect(feb.periodStart).toEqual(JAN_END)
  })

  it('rejeita um segundo período vigente para a mesma assinatura', async () => {
    const tenantId = await createTenant()
    const subscriptionId = randomUUID()
    await createSubscription(tenantId, subscriptionId)

    await withTenant(adminPool.db, tenantId, (tx) =>
      createBillingPeriod(tx, {
        tenantId,
        subscriptionId,
        periodStart: JAN_START,
        periodEnd: JAN_END,
      }),
    )

    // O índice parcial da 0107 impede dois ciclos vigentes; o serviço
    // converte o conflito em erro de domínio em vez de vazar o erro do banco.
    await expect(
      withTenant(adminPool.db, tenantId, (tx) =>
        createBillingPeriod(tx, {
          tenantId,
          subscriptionId,
          periodStart: JAN_END,
          periodEnd: FEB_END,
        }),
      ),
    ).rejects.toMatchObject({ kind: 'conflict' })

    const periods = await withTenant(adminPool.db, tenantId, (tx) => getBillingPeriods(tenantId, tx))
    expect(periods).toHaveLength(1)
  })

  it('rejeita período cuja assinatura pertence a outro tenant', async () => {
    const tenantA = await createTenant('Tenant A')
    const tenantB = await createTenant('Tenant B')
    const subscriptionA = randomUUID()
    await createSubscription(tenantA, subscriptionA)

    await expect(
      withTenant(adminPool.db, tenantB, (tx) =>
        createBillingPeriod(tx, {
          tenantId: tenantB,
          subscriptionId: subscriptionA,
          periodStart: JAN_START,
          periodEnd: JAN_END,
        }),
      ),
    ).rejects.toThrow()
  })

  it('criações concorrentes do mesmo período convergem para uma linha', async () => {
    const tenantId = await createTenant()
    const subscriptionId = randomUUID()
    await createSubscription(tenantId, subscriptionId)

    const [a, b] = await Promise.all([
      withTenant(adminPool.db, tenantId, (tx) =>
        createBillingPeriod(tx, {
          tenantId,
          subscriptionId,
          periodStart: JAN_START,
          periodEnd: JAN_END,
        }),
      ),
      withTenant(adminPool.db, tenantId, (tx) =>
        createBillingPeriod(tx, {
          tenantId,
          subscriptionId,
          periodStart: JAN_START,
          periodEnd: JAN_END,
        }),
      ),
    ])

    expect(a.id).toBe(b.id)
    const periods = await withTenant(adminPool.db, tenantId, (tx) => getBillingPeriods(tenantId, tx))
    expect(periods).toHaveLength(1)
  })

  it('retorna null quando não há período vigente', async () => {
    const tenantId = await createTenant()
    await createSubscription(tenantId, randomUUID())

    const active = await withTenant(adminPool.db, tenantId, (tx) =>
      getActiveBillingPeriod(tenantId, new Date('2027-01-15T00:00:00Z'), tx),
    )
    expect(active).toBeNull()
  })

  it('getOrCreateBillingPeriod rejeita período encerrado em vez de devolvê-lo como vigente', async () => {
    const tenantId = await createTenant()
    const subscriptionId = randomUUID()
    await createSubscription(tenantId, subscriptionId)

    const period = await withTenant(adminPool.db, tenantId, (tx) =>
      createBillingPeriod(tx, {
        tenantId,
        subscriptionId,
        periodStart: JAN_START,
        periodEnd: JAN_END,
      }),
    )
    await withTenant(adminPool.db, tenantId, (tx) => completeBillingPeriod(tx, period.id))

    await expect(
      withTenant(adminPool.db, tenantId, (tx) =>
        getOrCreateBillingPeriod(tx, {
          tenantId,
          subscriptionId,
          periodStart: JAN_START,
          periodEnd: JAN_END,
        }),
      ),
    ).rejects.toMatchObject({ kind: 'conflict' })
  })

  it('findBillingPeriodAt encontra período completed e ignora canceled', async () => {
    const tenantId = await createTenant()
    const subscriptionId = randomUUID()
    await createSubscription(tenantId, subscriptionId)

    const period = await withTenant(adminPool.db, tenantId, (tx) =>
      createBillingPeriod(tx, {
        tenantId,
        subscriptionId,
        periodStart: JAN_START,
        periodEnd: JAN_END,
      }),
    )

    await withTenant(adminPool.db, tenantId, (tx) => completeBillingPeriod(tx, period.id))
    const completed = await withTenant(adminPool.db, tenantId, (tx) =>
      findBillingPeriodAt(tx, tenantId, new Date('2027-01-15T00:00:00Z')),
    )
    expect(completed?.id).toBe(period.id)

    await withTenant(adminPool.db, tenantId, (tx) => cancelBillingPeriod(tx, period.id))
    const canceled = await withTenant(adminPool.db, tenantId, (tx) =>
      findBillingPeriodAt(tx, tenantId, new Date('2027-01-15T00:00:00Z')),
    )
    expect(canceled).toBeNull()
  })
})
