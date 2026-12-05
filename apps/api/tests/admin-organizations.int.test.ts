import { randomUUID } from 'node:crypto'
import { hashPassword } from 'better-auth/crypto'
import Redis from 'ioredis'
import { afterAll, describe, expect, it } from 'vitest'
import { createLogger, createMetrics } from '@comprova/observability'
import { createDbPool, runMigrations, sql } from '@comprova/db'
import { createVerifierUser, startTestDb, startTestRedis, TEST_APP_DB_PASSWORD } from '@comprova/testing'
import { buildApp } from '../src/app.js'

const ORG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ORG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const ORG_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const PLAN_PRO = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const PLAN_BASIC = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const SERVICE_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
const SUB_OLD = 'abababab-abab-4bab-8bab-abababababab'
const SUB_ACTIVE = 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd'
const INVOICE_OPEN = 'efefefef-efef-4fef-8fef-efefefefefef'
const INVOICE_PAID = 'fafafafa-fafa-4faf-8faf-fafafafafafa'
const INVOICE_VOID = 'acacacac-acac-4aca-8aca-acacacacacac'
const INVOICE_USD = 'bcbcbcbc-bcbc-4bcb-8bcb-bcbcbcbcbcbc'

const db = await startTestDb()
await runMigrations({ adminUrl: db.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
const adminPool = createDbPool(db.adminUrl)
const testRedis = await startTestRedis()
const redis = new Redis(testRedis.url)
await adminPool.db.execute(sql`GRANT USAGE ON SCHEMA public TO app_user`)
await adminPool.db.execute(sql`GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO app_user`)
// Força uma sessão não-UTC para provar que os buckets permanecem em UTC.
await adminPool.db.execute(sql`SET TIME ZONE 'America/Sao_Paulo'`)

// Limites calculados fora do SQL de produção para o teste não reproduzir o
// mesmo erro de timezone que pretende detectar.
const now = new Date()
const currentMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
const nextMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
const currentMonthLastInstant = new Date(nextMonthStart.getTime() - 1)

await adminPool.db.execute(sql`
  INSERT INTO tenant (tenant_id, name, legal_name, document, status, onboarding_status, monthly_quota, created_at)
  VALUES
    (${ORG_A}, 'Alpha Corp', 'Alpha Corp Ltda', '11111111000111', 'active', 'completed', 100, '2026-09-01T00:00:00Z'),
    (${ORG_B}, 'Beta Ltd', 'Beta Ltda', '22222222000122', 'pending', 'pending', NULL, '2026-10-01T00:00:00Z'),
    (${ORG_C}, 'Gamma S/A', NULL, NULL, 'suspended', 'suspended', NULL, '2026-11-01T00:00:00Z')
`)
await adminPool.db.execute(sql`
  INSERT INTO billing_plan (
    plan_id, name, slug, billing_model, provider_name, provider_product_id, provider_price_id,
    interval, interval_count, monthly_price_micros, currency, features, status, is_active, created_at
  ) VALUES
    (${PLAN_PRO}, 'Plano Pro', 'plano-pro', 'postpaid', 'stripe', 'prod_pro', 'price_pro', 'month', 1, 14990000, 'BRL', '{"currency":"BRL","validationsIncluded":100,"overagePriceMicros":20000,"debitMode":"grace","features":[]}', 'active', true, '2026-09-01T00:00:00Z'),
    (${PLAN_BASIC}, 'Plano Basic', 'plano-basic', 'postpaid', 'stripe', 'prod_basic', 'price_basic', 'month', 1, 4990000, 'BRL', '{"currency":"BRL","validationsIncluded":10,"overagePriceMicros":10000,"debitMode":"grace","features":[]}', 'active', true, '2026-09-01T00:00:00Z')
`)
await adminPool.db.execute(sql`
  INSERT INTO catalog_service (service_id, name, slug, description, status, metadata)
  VALUES (${SERVICE_ID}, 'Validação de endereço', 'validacao-endereco', 'Validação principal', 'active', '{}')
`)
await adminPool.db.execute(sql`
  INSERT INTO billing_plan_service (plan_id, service_id, included_quantity, max_usage, enabled, config)
  VALUES (${PLAN_PRO}, ${SERVICE_ID}, 100, 200, true, '{"tier":"gold"}')
`)
await adminPool.db.execute(sql`
  INSERT INTO tenant_subscription (
    subscription_id, tenant_id, plan_id, period_start, period_end, status,
    billing_cycle_anchor, current_period_start, current_period_end, created_at, updated_at
  ) VALUES
    (${SUB_OLD}, ${ORG_A}, ${PLAN_BASIC}, '2026-09-01T00:00:00Z', '2026-10-01T00:00:00Z', 'canceled',
      '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z', '2026-10-01T00:00:00Z', '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z'),
    (${SUB_ACTIVE}, ${ORG_A}, ${PLAN_PRO}, '2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z', 'active',
      '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'),
    (${randomUUID()}, ${ORG_C}, ${PLAN_BASIC}, '2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z', 'canceled',
      '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')
`)
await adminPool.db.execute(sql`
  INSERT INTO tenant_plan_assignment (
    tenant_id, plan_id, subscription_id, started_at, agreed_price_micros, currency,
    commercial_snapshot, source, provider_sync_status
  ) VALUES (
    ${ORG_A}, ${PLAN_PRO}, ${SUB_ACTIVE}, '2026-11-01T00:00:00Z', 14990000, 'BRL',
    '{"version":1,"planName":"Plano Pro"}', 'migration', 'synced'
  )
`)
await adminPool.db.execute(sql`
  INSERT INTO usage_event (event_id, tenant_id, occurred_at, event_type, kind, units, billable, source, idempotency_key)
  VALUES
    (${randomUUID()}, ${ORG_A}, transaction_timestamp(), 'usage_event', 'validation', 3, true, 'validation', ${randomUUID()}),
    (${randomUUID()}, ${ORG_A}, transaction_timestamp(), 'technical_execution', 'ocr', 2, false, 'ocr', ${randomUUID()}),
    (${randomUUID()}, ${ORG_A}, '2026-01-01T00:00:00Z', 'usage_event', 'validation', 5, true, 'validation', ${randomUUID()}),
    (${randomUUID()}, ${ORG_A}, '2026-01-15T00:00:00Z', 'usage_event', 'validation', 4, true, 'validation', ${randomUUID()}),
    (${randomUUID()}, ${ORG_A}, '2026-01-31T23:59:59.999999Z', 'usage_event', 'validation', 7, true, 'validation', ${randomUUID()}),
    (${randomUUID()}, ${ORG_A}, '2026-02-01T00:00:00Z', 'usage_event', 'validation', 11, true, 'validation', ${randomUUID()}),
    (${randomUUID()}, ${ORG_C}, ${currentMonthStart.toISOString()}, 'usage_event', 'validation', 5, true, 'validation', ${randomUUID()}),
    (${randomUUID()}, ${ORG_C}, ${currentMonthLastInstant.toISOString()}, 'usage_event', 'validation', 7, true, 'validation', ${randomUUID()}),
    (${randomUUID()}, ${ORG_C}, ${nextMonthStart.toISOString()}, 'usage_event', 'validation', 13, true, 'validation', ${randomUUID()})
`)
await adminPool.db.execute(sql`
  INSERT INTO invoice (
    invoice_id, tenant_id, number, status, period_start, period_end, currency,
    amount_due_micros, amount_paid_micros, due_date, provider_name, provider_invoice_id, created_at
  ) VALUES
    (${INVOICE_OPEN}, ${ORG_A}, 'in_open', 'open', '2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z', 'BRL', 50000, 20000, '2026-01-01T00:00:00Z', 'stripe', 'in_open_provider', '2026-11-01T00:00:00Z'),
    (${INVOICE_PAID}, ${ORG_A}, 'in_paid', 'paid', '2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z', 'BRL', 10000, 10000, '2026-10-15T00:00:00Z', 'stripe', 'in_paid_provider', '2026-10-01T00:00:00Z'),
    (${INVOICE_VOID}, ${ORG_A}, 'in_void', 'void', '2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z', 'BRL', 99999, 0, NULL, 'stripe', 'in_void_provider', '2026-11-01T00:00:00Z'),
    (${INVOICE_USD}, ${ORG_A}, 'in_usd', 'open', '2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z', 'USD', 7000, 2000, transaction_timestamp() + interval '30 days', 'stripe', 'in_usd_provider', '2026-11-01T00:00:00Z')
`)
await adminPool.db.execute(sql`
  INSERT INTO payment (
    payment_id, tenant_id, invoice_id, amount_micros, currency, status, provider,
    provider_name, provider_payment_id, created_at
  ) VALUES (
    ${randomUUID()}, ${ORG_A}, ${INVOICE_OPEN}, 20000, 'BRL', 'succeeded', 'stripe', 'stripe', 'pi_open', '2026-11-10T00:00:00Z'
  )
`)
const verifierId = randomUUID()
await adminPool.db.execute(sql`
  INSERT INTO verifier_user (id, name, email, email_verified)
  VALUES (${verifierId}, 'Membro Alpha', 'membro@alpha.test', true)
`)
await adminPool.db.execute(sql`
  INSERT INTO organization_member (organization_member_id, tenant_id, user_id, role)
  VALUES (${randomUUID()}, ${ORG_A}, ${verifierId}, 'owner')
`)

const appPool = createDbPool(db.appUrl)
const config = {
  DATABASE_URL: db.appUrl,
  REDIS_URL: testRedis.url,
  API_KEY_PEPPER: 'test-pepper-admin-organizations',
  CREDENTIAL_ISSUER_ORIGIN: 'https://issuer.test',
  CREDENTIAL_SIGNING_KEYS: '[]',
  SIGNING_KEY_PROVIDER: 'local',
  PORT: 3000,
  HOST: '127.0.0.1',
  LOG_LEVEL: 'error',
  POLICY_VERSION: '2026.11.1',
  TERMS_VERSION: '1.0.0',
  TERMS_APPROVED: 'true',
  TERMS_DOCUMENT_HASH: 'sha256:abc123def456',
  WORKER_LOOPS: false,
} as const
const app = await buildApp({
  config,
  db: appPool.db,
  adminDb: adminPool.db,
  redis,
  logger: createLogger({ level: 'silent' }),
  metrics: createMetrics(),
})

afterAll(async () => {
  await app.close()
  redis.disconnect()
  await adminPool.end()
  await appPool.end()
  await testRedis.stop()
  await db.stop()
})

const cookieOf = (setCookie: string | string[] | undefined): string =>
  Array.isArray(setCookie) ? setCookie.join('; ') : (setCookie ?? '')

const adminEmail = `admin-orgs-${Date.now()}@exemplo.com`
const adminPassword = 'SenhaForte123!'
const adminUserId = randomUUID()
await adminPool.db.execute(sql`
  INSERT INTO admin_user (id, name, email, email_verified, role)
  VALUES (${adminUserId}, 'Admin Orgs', ${adminEmail}, true, 'superadmin')
`)
await adminPool.db.execute(sql`
  INSERT INTO admin_account (id, account_id, provider_id, user_id, password)
  VALUES (${randomUUID()}, ${adminUserId}, 'credential', ${adminUserId}, ${await hashPassword(adminPassword)})
`)
const signIn = await app.inject({
  method: 'POST',
  url: '/v1/auth/admin/sign-in/email',
  body: { email: adminEmail, password: adminPassword },
})
expect(signIn.statusCode).toBe(200)
const adminCookie = cookieOf(signIn.headers['set-cookie'])

const verifierEmail = `verifier-orgs-${Date.now()}@exemplo.com`
await createVerifierUser(adminPool.db, {
  email: verifierEmail,
  password: 'SenhaForte123!',
  name: 'Verifier',
})
const verifierSignIn = await app.inject({
  method: 'POST',
  url: '/v1/auth/verifier/sign-in/email',
  body: { email: verifierEmail, password: 'SenhaForte123!' },
})
expect(verifierSignIn.statusCode).toBe(200)
const verifierCookie = cookieOf(verifierSignIn.headers['set-cookie'])

type Route = {
  readonly method: 'GET' | 'POST'
  readonly url: string
  readonly session: 'admin' | 'verifier' | 'none'
  readonly body?: unknown
}

const inject = ({ method, url, session, body }: Route) =>
  app.inject({
    method,
    url,
    body: body as Record<string, unknown> | undefined,
    headers:
      session === 'admin'
        ? { cookie: adminCookie, origin: 'http://admin.localhost:5173' }
        : session === 'verifier'
          ? { cookie: verifierCookie, origin: 'http://verifier.localhost:5174' }
          : {},
  })

const adminGet = (url: string) => inject({ method: 'GET', url, session: 'admin' })
const adminPost = (url: string, body: unknown) => inject({ method: 'POST', url, session: 'admin', body })

describe('Admin organizations API', () => {
  it('exige sessão e role administrativa', async () => {
    expect(
      (await inject({ method: 'GET', url: '/v1/admin/organizations', session: 'none' })).statusCode,
    ).toBe(401)
    expect(
      (await inject({ method: 'GET', url: '/v1/admin/organizations', session: 'verifier' })).statusCode,
    ).toBe(403)
  })

  it('lista todas as organizações globalmente, mesmo sem membership do admin', async () => {
    const res = await adminGet('/v1/admin/organizations')
    expect(res.statusCode).toBe(200)
    const body = res.json() as {
      total: number
      organizations: Array<{ name: string; plan: unknown; subscriptionStatus: unknown }>
    }
    expect(body.total).toBe(3)
    expect(body.organizations.map((org) => org.name)).toEqual(
      expect.arrayContaining(['Alpha Corp', 'Beta Ltd', 'Gamma S/A']),
    )
  })

  it('busca por nome e por identificador', async () => {
    const byName = await adminGet('/v1/admin/organizations?search=Alpha')
    expect(byName.statusCode).toBe(200)
    expect((byName.json() as { total: number }).total).toBe(1)

    const byId = await adminGet(`/v1/admin/organizations?search=${ORG_B}`)
    expect(byId.statusCode).toBe(200)
    const body = byId.json() as { total: number; organizations: Array<{ tenantId: string }> }
    expect(body.total).toBe(1)
    expect(body.organizations[0]?.tenantId).toBe(ORG_B)
  })

  it('filtra status, plano e ausência de assinatura', async () => {
    const active = await adminGet(
      `/v1/admin/organizations?status=active&planId=${PLAN_PRO}&subscriptionStatus=active`,
    )
    expect((active.json() as { total: number }).total).toBe(1)

    const noSubscription = await adminGet('/v1/admin/organizations?subscriptionStatus=none')
    const body = noSubscription.json() as { organizations: Array<{ tenantId: string }> }
    expect(body.organizations.map((org) => org.tenantId)).toContain(ORG_B)
    expect(body.organizations.map((org) => org.tenantId)).not.toContain(ORG_A)
  })

  it('filtra status da organização e do onboarding independentemente', async () => {
    const pendingOnboarding = await adminGet('/v1/admin/organizations?onboardingStatus=pending')
    const pendingBody = pendingOnboarding.json() as {
      total: number
      organizations: Array<{ tenantId: string; status: string; onboardingStatus: string }>
    }
    expect(pendingBody.total).toBe(1)
    expect(pendingBody.organizations[0]).toMatchObject({
      tenantId: ORG_B,
      status: 'pending',
      onboardingStatus: 'pending',
    })

    const activeWithPendingOnboarding = await adminGet(
      '/v1/admin/organizations?status=active&onboardingStatus=pending',
    )
    expect((activeWithPendingOnboarding.json() as { total: number }).total).toBe(0)

    const pendingWithCompletedOnboarding = await adminGet(
      '/v1/admin/organizations?status=pending&onboardingStatus=completed',
    )
    expect((pendingWithCompletedOnboarding.json() as { total: number }).total).toBe(0)
  })

  it('pagina com total e ordenação estável', async () => {
    const first = await adminGet('/v1/admin/organizations?page=1&pageSize=1')
    const second = await adminGet('/v1/admin/organizations?page=2&pageSize=1')
    const third = await adminGet('/v1/admin/organizations?page=3&pageSize=1')
    expect((first.json() as { total: number }).total).toBe(3)
    const names = [first, second, third].map(
      (res) => (res.json() as { organizations: Array<{ name: string }> }).organizations[0]?.name,
    )
    expect(names).toEqual(['Gamma S/A', 'Beta Ltd', 'Alpha Corp'])
  })

  it('combina busca, filtros e paginação', async () => {
    const res = await adminGet('/v1/admin/organizations?search=Gamma&status=suspended&page=1&pageSize=1')
    const body = res.json() as { total: number; organizations: Array<{ name: string }> }
    expect(body.total).toBe(1)
    expect(body.organizations[0]?.name).toBe('Gamma S/A')
  })

  it('detalha a assinatura vigente, serviços e membros', async () => {
    const res = await adminGet(`/v1/admin/organizations/${ORG_A}`)
    expect(res.statusCode).toBe(200)
    const body = res.json() as {
      subscription: { id: string; status: string; plan: { name: string }; services: unknown[] }
      members: Array<{ email: string }>
    }
    expect(body.subscription.id).toBe(SUB_ACTIVE)
    expect(body.subscription.status).toBe('active')
    expect(body.subscription.plan.name).toBe('Plano Pro')
    expect(body.subscription.services).toHaveLength(1)
    expect(body.members[0]?.email).toBe('membro@alpha.test')
  })

  it('distingue ausência de assinatura e organização inexistente', async () => {
    const detail = await adminGet(`/v1/admin/organizations/${ORG_B}`)
    expect((detail.json() as { subscription: unknown }).subscription).toBeNull()
    expect((await adminGet(`/v1/admin/organizations/${randomUUID()}`)).statusCode).toBe(404)
  })

  it('agrega consumo faturável sem confundir eventos técnicos', async () => {
    const res = await adminGet(`/v1/admin/organizations/${ORG_A}`)
    const { usage } = res.json() as {
      usage: { totalEvents: number; billableUnits: number; hasUsageData: boolean; bySource: unknown[] }
    }
    expect(usage.totalEvents).toBe(2)
    expect(usage.billableUnits).toBe(3)
    expect(usage.hasUsageData).toBe(true)
    expect(usage.bySource).toHaveLength(2)
  })

  it('usa os extremos do mês UTC mesmo em sessão com outro fuso', async () => {
    const res = await adminGet('/v1/admin/organizations?search=Gamma')
    const body = res.json() as {
      organizations: Array<{ tenantId: string; usage: { units: number; eventCount: number } }>
    }
    expect(body.organizations[0]).toMatchObject({
      tenantId: ORG_C,
      usage: { units: 12, eventCount: 2 },
    })
  })

  it('separa períodos de consumo incluindo o início e excluindo o fim', async () => {
    const res = await adminGet(
      `/v1/admin/organizations/${ORG_A}/usage?periodStart=2026-01-01T00:00:00.000Z&periodEnd=2026-02-01T00:00:00.000Z`,
    )
    const { usage } = res.json() as {
      usage: {
        billableUnits: number
        totalEvents: number
        hasUsageData: boolean
        history: Array<{ periodStart: string; units: number; eventCount: number }>
      }
    }
    expect(usage.billableUnits).toBe(16)
    expect(usage.totalEvents).toBe(3)
    expect(usage.hasUsageData).toBe(true)
    expect(usage.history).toEqual([{ periodStart: '2026-01-01T00:00:00.000Z', units: 16, eventCount: 3 }])
  })

  it('distingue ausência de eventos de consumo zero', async () => {
    const res = await adminGet(`/v1/admin/organizations/${ORG_B}`)
    const { usage } = res.json() as {
      usage: { hasUsageData: boolean; billableUnits: number; totalEvents: number }
    }
    expect(usage.hasUsageData).toBe(false)
    expect(usage.billableUnits).toBe(0)
    expect(usage.totalEvents).toBe(0)
  })

  it('apresenta resumo financeiro e pagamentos reais', async () => {
    const res = await adminGet(`/v1/admin/organizations/${ORG_A}`)
    const { finance } = res.json() as {
      finance: {
        totals: Array<{
          currency: string
          totalInvoicedMicros: number
          totalPaidMicros: number
          totalPendingMicros: number
        }>
        openInvoicesCount: number
        overdueInvoicesCount: number
        invoices: Array<{ payments: unknown[] }>
      }
    }
    expect(finance.totals).toEqual([
      {
        currency: 'BRL',
        // Void permanece na listagem histórica, mas não compõe totais faturáveis.
        totalInvoicedMicros: 60000,
        totalPaidMicros: 30000,
        totalPendingMicros: 30000,
      },
      {
        currency: 'USD',
        totalInvoicedMicros: 7000,
        totalPaidMicros: 2000,
        totalPendingMicros: 5000,
      },
    ])
    expect(finance.openInvoicesCount).toBe(2)
    expect(finance.overdueInvoicesCount).toBe(1)
    expect(finance.invoices).toHaveLength(4)
    expect(finance.invoices.some((invoice) => invoice.payments.length === 1)).toBe(true)
  })

  it('retorna financeiro vazio quando não há invoices', async () => {
    const res = await adminGet(`/v1/admin/organizations/${ORG_B}`)
    const { finance } = res.json() as {
      finance: {
        totals: unknown[]
        openInvoicesCount: number
        overdueInvoicesCount: number
        invoices: unknown[]
      }
    }
    expect(finance).toEqual({ totals: [], openInvoicesCount: 0, overdueInvoicesCount: 0, invoices: [] })
  })

  it('responde 503 explícito sem DATABASE_ADMIN_URL, sem remover a autorização', async () => {
    const appWithoutAdminDb = await buildApp({
      config,
      db: appPool.db,
      redis,
      logger: createLogger({ level: 'silent' }),
      metrics: createMetrics(),
    })
    try {
      const res = await appWithoutAdminDb.inject({
        method: 'GET',
        url: '/v1/admin/organizations',
        headers: { cookie: adminCookie, origin: 'http://admin.localhost:5173' },
      })
      expect(res.statusCode).toBe(503)
      expect(res.json()).toMatchObject({ code: 'ADMIN_DATABASE_UNAVAILABLE', status: 503 })

      const create = await appWithoutAdminDb.inject({
        method: 'POST',
        url: '/v1/admin/organizations',
        headers: { cookie: adminCookie, origin: 'http://admin.localhost:5173' },
        body: {
          name: 'Sem banco administrativo',
          owner: { name: 'Owner', email: 'owner@exemplo.com' },
          planId: PLAN_PRO,
        },
      })
      expect(create.statusCode).toBe(503)
      expect(create.json()).toMatchObject({ code: 'ADMIN_DATABASE_UNAVAILABLE' })

      const unauthenticated = await appWithoutAdminDb.inject({
        method: 'GET',
        url: '/v1/admin/organizations',
      })
      expect(unauthenticated.statusCode).toBe(401)
    } finally {
      await appWithoutAdminDb.close()
    }
  })

  it('rejeita parâmetros inválidos', async () => {
    expect((await adminGet('/v1/admin/organizations?page=0')).statusCode).toBe(400)
    expect(
      (
        await adminGet(
          `/v1/admin/organizations/${ORG_A}/usage?periodStart=2026-02-01T00:00:00.000Z&periodEnd=2026-01-01T00:00:00.000Z`,
        )
      ).statusCode,
    ).toBe(400)
    expect(
      (await adminGet(`/v1/admin/organizations/${ORG_A}/usage?periodEnd=2026-01-01T00:00:00.000Z`))
        .statusCode,
    ).toBe(400)
  })
})

describe('Admin organization registration', () => {
  const registrationBody = (name: string, email: string, planId = PLAN_PRO) => ({
    name,
    legalName: `${name} Ltda`,
    document: '12345678000199',
    dataRegion: 'sa-east-1',
    owner: { name: 'Responsável Teste', email },
    planId,
    reason: 'Cadastro administrativo',
  })

  const tenantByName = async (name: string) => {
    const rows = await adminPool.db.execute<{ tenant_id: string }>(sql`
      SELECT tenant_id FROM tenant WHERE name = ${name}
    `)
    return rows[0]?.tenant_id
  }

  it('exige sessão administrativa também para cadastro', async () => {
    const body = registrationBody('Sem permissão', 'owner@exemplo.com')
    expect(
      (await inject({ method: 'POST', url: '/v1/admin/organizations', session: 'none', body })).statusCode,
    ).toBe(401)
    expect(
      (await inject({ method: 'POST', url: '/v1/admin/organizations', session: 'verifier', body }))
        .statusCode,
    ).toBe(403)
  })

  it('cadastra organização, convite owner e plano atomicamente, sem assinatura', async () => {
    const email = `novo-owner-${Date.now()}@exemplo.com`
    const res = await adminPost('/v1/admin/organizations', registrationBody('Empresa Convidada', email))
    expect(res.statusCode).toBe(201)
    const body = res.json() as {
      organization: { tenantId: string; onboardingStatus: string; type: string; status: string }
      owner: { state: string; email: string; userId: string | null }
      assignment: { planId?: string; assignmentId: string; createdByAdmin: { id: string } | null }
      invitation: { token: string; expiresAt: string } | null
    }
    expect(body.organization).toMatchObject({
      type: 'organization',
      status: 'active',
      onboardingStatus: 'pending',
    })
    expect(body.owner).toMatchObject({ state: 'invited', email, userId: null })
    expect(body.invitation?.token).toMatch(/[0-9a-f-]{36}/)
    expect(body.assignment.createdByAdmin?.id).toBe(adminUserId)

    const tenantId = body.organization.tenantId
    const members = await adminPool.db.execute(
      sql`SELECT user_id FROM organization_member WHERE tenant_id = ${tenantId}`,
    )
    expect(members).toHaveLength(0)
    const invitations = await adminPool.db.execute<{ role: string; email: string; token_hash: string }>(sql`
      SELECT role, email, token_hash FROM organization_invitation WHERE tenant_id = ${tenantId}
    `)
    expect(invitations).toHaveLength(1)
    expect(invitations[0]).toMatchObject({ role: 'owner', email })
    expect(invitations[0]!.token_hash).not.toBe(body.invitation!.token)
    const subscriptions = await adminPool.db.execute(
      sql`SELECT subscription_id FROM tenant_subscription WHERE tenant_id = ${tenantId}`,
    )
    expect(subscriptions).toHaveLength(0)
    const audits = await adminPool.db.execute(sql`
      SELECT action FROM audit_log WHERE target_id = ${body.assignment.assignmentId}
    `)
    expect(audits).toHaveLength(1)

    const detail = await adminGet(`/v1/admin/organizations/${tenantId}`)
    expect(detail.statusCode).toBe(200)
    const detailBody = detail.json() as { assignment: { plan: { id: string } } | null }
    expect(detailBody.assignment?.plan.id).toBe(PLAN_PRO)
  })

  it('vincula owner Verifier existente sem criar membership duplicada', async () => {
    const res = await adminPost(
      '/v1/admin/organizations',
      registrationBody('Empresa Owner Existente', 'MEMBRO@ALPHA.TEST'),
    )
    expect(res.statusCode).toBe(201)
    const body = res.json() as {
      organization: { tenantId: string }
      owner: { state: string; userId: string | null }
      invitation: unknown
    }
    expect(body.owner).toMatchObject({ state: 'member', userId: verifierId })
    expect(body.invitation).toBeNull()

    const tenantId = body.organization.tenantId
    const members = await adminPool.db.execute<{ user_id: string; role: string }>(sql`
      SELECT user_id, role FROM organization_member WHERE tenant_id = ${tenantId}
    `)
    expect(members).toHaveLength(1)
    expect(members[0]).toMatchObject({ user_id: verifierId, role: 'owner' })
    const invitations = await adminPool.db.execute(sql`
      SELECT organization_invitation_id FROM organization_invitation WHERE tenant_id = ${tenantId}
    `)
    expect(invitations).toHaveLength(0)
    const subscriptions = await adminPool.db.execute(sql`
      SELECT subscription_id FROM tenant_subscription WHERE tenant_id = ${tenantId}
    `)
    expect(subscriptions).toHaveLength(0)
  })

  it('rejeita payload inválido e ausência de plano', async () => {
    expect(
      (await adminPost('/v1/admin/organizations', { name: 'Sem owner', planId: PLAN_PRO })).statusCode,
    ).toBe(400)
    expect(
      (
        await adminPost('/v1/admin/organizations', {
          name: 'Sem plano',
          owner: { name: 'Owner', email: 'owner@exemplo.com' },
        })
      ).statusCode,
    ).toBe(400)
    expect(
      (
        await adminPost('/v1/admin/organizations', {
          name: 'Email inválido',
          owner: { name: 'Owner', email: 'invalido' },
          planId: PLAN_PRO,
        })
      ).statusCode,
    ).toBe(400)
  })

  it('falha com plano inexistente ou inativo sem deixar organização parcial', async () => {
    const missing = await adminPost(
      '/v1/admin/organizations',
      registrationBody('Plano Inexistente', 'owner@exemplo.com', randomUUID()),
    )
    expect(missing.statusCode).toBe(404)
    expect(missing.json()).toMatchObject({ code: 'PLAN_NOT_FOUND' })
    expect(await tenantByName('Plano Inexistente')).toBeUndefined()

    const inactivePlanId = randomUUID()
    await adminPool.db.execute(sql`
      INSERT INTO billing_plan (
        plan_id, name, slug, billing_model, provider_name, provider_product_id, provider_price_id,
        monthly_price_micros, currency, features, status, is_active
      ) VALUES (
        ${inactivePlanId}, 'Plano Inativo', ${`inativo-${inactivePlanId}`}, 'postpaid', 'stripe', 'prod_inativo',
        'price_inativo', 1000, 'BRL', '{}', 'archived', false
      )
    `)
    const inactive = await adminPost(
      '/v1/admin/organizations',
      registrationBody('Plano Inativo', 'owner@exemplo.com', inactivePlanId),
    )
    expect(inactive.statusCode).toBe(409)
    expect(inactive.json()).toMatchObject({ code: 'PLAN_UNAVAILABLE' })
    expect(await tenantByName('Plano Inativo')).toBeUndefined()
    const invitations = await adminPool.db.execute(sql`
      SELECT organization_invitation_id FROM organization_invitation WHERE email = 'owner@exemplo.com'
    `)
    expect(invitations).toHaveLength(0)
  })

  it('reemite convite owner sem owner vinculado e invalida o token anterior', async () => {
    const email = `reissue-${Date.now()}@exemplo.com`
    const created = await adminPost('/v1/admin/organizations', registrationBody('Empresa Reemissão', email))
    expect(created.statusCode).toBe(201)
    const createdBody = created.json() as {
      organization: { tenantId: string }
      invitation: { token: string }
    }
    const tenantId = createdBody.organization.tenantId

    const reissued = await adminPost(`/v1/admin/organizations/${tenantId}/owner-invitation`, { email })
    expect(reissued.statusCode).toBe(200)
    const body = reissued.json() as { invitation: { token: string }; owner: { state: string } }
    expect(body.owner.state).toBe('invited')
    expect(body.invitation.token).not.toBe(createdBody.invitation.token)

    const invitations = await adminPool.db.execute<{ token_hash: string }>(sql`
      SELECT token_hash FROM organization_invitation WHERE tenant_id = ${tenantId} AND accepted_at IS NULL
    `)
    expect(invitations).toHaveLength(1)
    const audits = await adminPool.db.execute(sql`
      SELECT action FROM audit_log WHERE tenant_id = ${tenantId} AND action = 'organization_invitation.reissued'
    `)
    expect(audits).toHaveLength(1)
  })

  it('não reemite convite quando já existe owner ou a organização não existe', async () => {
    const existingOwner = await adminPost(`/v1/admin/organizations/${ORG_A}/owner-invitation`, {
      email: 'outro@exemplo.com',
    })
    expect(existingOwner.statusCode).toBe(409)
    expect(existingOwner.json()).toMatchObject({ code: 'OWNER_ALREADY_ASSIGNED' })

    const missing = await adminPost(`/v1/admin/organizations/${randomUUID()}/owner-invitation`, {
      email: 'outro@exemplo.com',
    })
    expect(missing.statusCode).toBe(404)
    expect(missing.json()).toMatchObject({ code: 'ORGANIZATION_NOT_FOUND' })
  })
})
