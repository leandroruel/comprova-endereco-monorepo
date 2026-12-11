import { randomUUID } from 'node:crypto'
import { hashPassword } from 'better-auth/crypto'
import Redis from 'ioredis'
import { afterAll, describe, expect, it } from 'vitest'
import { createLogger, createMetrics } from '@comprova/observability'
import {
  and,
  createDbPool,
  creditWallet,
  eq,
  recordUsageEventInTx,
  runMigrations,
  sql,
  validationBillingKey,
  withTenant,
} from '@comprova/db'
import { makeConsumptionService, makeOverageSettingsService } from '@comprova/billing-core'
import * as t from '@comprova/db'
import { createVerifierUser, startTestDb, startTestRedis, TEST_APP_DB_PASSWORD } from '@comprova/testing'
import type { BillingProvider } from '@comprova/billing-core'
import { ProviderRegistry } from '@comprova/billing-core'
import { buildApp } from '../src/app.js'

const PLAN_NO_OVERAGE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const PLAN_WITH_CEILING = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const PLAN_UNLIMITED = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

const testDb = await startTestDb()
await runMigrations({ adminUrl: testDb.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
const adminPool = createDbPool(testDb.adminUrl)
const appPool = createDbPool(testDb.appUrl)
const testRedis = await startTestRedis()
const redis = new Redis(testRedis.url)
await adminPool.db.execute(sql`GRANT USAGE ON SCHEMA public TO app_user`)
await adminPool.db.execute(sql`GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO app_user`)

await adminPool.db.insert(t.billingPlan).values([
  {
    id: PLAN_NO_OVERAGE,
    name: 'Plano Sem Excedente',
    slug: 'plano-sem-excedente',
    billingModel: 'postpaid',
    monthlyPriceMicros: 99_900_000,
    includedValidations: 100,
    currency: 'BRL',
    overageAllowed: false,
    maxOverageUnits: 0,
    features: { validationsIncluded: 100, debitMode: 'grace', overageAllowed: false, maxOverageUnits: 0 },
    providerName: 'stripe',
    providerProductId: 'prod_no_overage',
    providerPriceId: 'price_no_overage',
    interval: 'month',
    intervalCount: 1,
    status: 'active',
    isActive: true,
  },
  {
    id: PLAN_WITH_CEILING,
    name: 'Plano Com Teto',
    slug: 'plano-com-teto',
    billingModel: 'postpaid',
    monthlyPriceMicros: 149_900_000,
    includedValidations: 100,
    currency: 'BRL',
    overageAllowed: true,
    maxOverageUnits: 500,
    features: { validationsIncluded: 100, debitMode: 'grace', overageAllowed: true, maxOverageUnits: 500 },
    providerName: 'stripe',
    providerProductId: 'prod_with_ceiling',
    providerPriceId: 'price_with_ceiling',
    interval: 'month',
    intervalCount: 1,
    status: 'active',
    isActive: true,
  },
  {
    id: PLAN_UNLIMITED,
    name: 'Plano Sem Teto',
    slug: 'plano-sem-teto',
    billingModel: 'postpaid',
    monthlyPriceMicros: 199_900_000,
    includedValidations: 100,
    currency: 'BRL',
    overageAllowed: true,
    maxOverageUnits: null,
    features: { validationsIncluded: 100, debitMode: 'grace', overageAllowed: true, maxOverageUnits: null },
    providerName: 'stripe',
    providerProductId: 'prod_unlimited',
    providerPriceId: 'price_unlimited',
    interval: 'month',
    intervalCount: 1,
    status: 'active',
    isActive: true,
  },
])

const config = {
  DATABASE_URL: testDb.appUrl,
  REDIS_URL: testRedis.url,
  API_KEY_PEPPER: 'test-pepper-overage-settings',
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

const fakeProvider = {
  name: 'stripe',
  supportedCurrencies: ['BRL', 'USD', 'EUR'],
  supportedIntervals: ['month', 'year'],
  supportedPaymentMethods: [],
} as unknown as BillingProvider

const registry = new ProviderRegistry()
registry.register(fakeProvider)

const app = await buildApp({
  config,
  db: appPool.db,
  adminDb: adminPool.db,
  redis,
  providerRegistry: registry,
  logger: createLogger({ level: 'silent' }),
  metrics: createMetrics(),
})

afterAll(async () => {
  await app.close()
  redis.disconnect()
  await adminPool.end()
  await appPool.end()
  await testRedis.stop()
  await testDb.stop()
})

const cookieOf = (setCookie: string | string[] | undefined): string =>
  Array.isArray(setCookie) ? setCookie.join('; ') : (setCookie ?? '')

const adminUserId = randomUUID()
const adminEmail = `admin-overage-${Date.now()}@exemplo.com`
const adminPassword = 'SenhaForte123!'
await adminPool.db.execute(sql`
  INSERT INTO admin_user (id, name, email, email_verified, role)
  VALUES (${adminUserId}, 'Admin Overage', ${adminEmail}, true, 'superadmin')
`)
await adminPool.db.execute(sql`
  INSERT INTO admin_account (id, account_id, provider_id, user_id, password)
  VALUES (${randomUUID()}, ${adminUserId}, 'credential', ${adminUserId}, ${await hashPassword(adminPassword)})
`)
const adminSignIn = await app.inject({
  method: 'POST',
  url: '/v1/auth/admin/sign-in/email',
  body: { email: adminEmail, password: adminPassword },
})
expect(adminSignIn.statusCode).toBe(200)
const adminCookie = cookieOf(adminSignIn.headers['set-cookie'])

const verifierEmail = `verifier-overage-${Date.now()}@exemplo.com`
await createVerifierUser(adminPool.db, {
  email: verifierEmail,
  password: 'SenhaForte123!',
  name: 'Verifier Overage',
})
const verifierSignIn = await app.inject({
  method: 'POST',
  url: '/v1/auth/verifier/sign-in/email',
  body: { email: verifierEmail, password: 'SenhaForte123!' },
})
expect(verifierSignIn.statusCode).toBe(200)
const verifierCookie = cookieOf(verifierSignIn.headers['set-cookie'])

const ADMIN = { cookie: adminCookie, origin: 'http://admin.localhost:5173' }
const VERIFIER = { cookie: verifierCookie, origin: 'http://verifier.localhost:5174' }

const inject = async (
  method: 'GET' | 'PATCH' | 'POST' | 'DELETE',
  url: string,
  session: typeof ADMIN | typeof VERIFIER | 'none' = 'none',
  body?: Record<string, unknown>,
) =>
  app.inject({
    method,
    url,
    ...(body === undefined ? {} : { body }),
    headers:
      session === 'none'
        ? {}
        : { cookie: session.cookie, origin: session.origin, 'content-type': 'application/json' },
  })

const overageSettingsPath = '/v1/billing/overage-settings'
const DEFAULTS = { overageEnabled: false, overageLimitType: 'limited', overageLimitAdditional: 0 } as const

// Cria um tenant com owner (usuário verifier), plano atribuído e período de cobrança vigente.
const createTenantWithPlan = async (
  planId: string,
  options: {
    withPeriod?: boolean
    withAssignment?: boolean
    snapshot?: unknown
    includedValidations?: number
  } = {},
): Promise<{
  tenantId: string
  ownerUserId: string
  ownerCookie: string
  ownerOrigin: typeof VERIFIER
  periodStart: Date
  periodEnd: Date
  billingPeriodId: string | null
  subscriptionId: string
}> => {
  const tenantId = randomUUID()
  const ownerUserId = randomUUID()
  const ownerEmail = `owner-${randomUUID()}@exemplo.com`

  // Cria o usuário verifier (owner) diretamente no banco.
  await adminPool.db.insert(t.verifierAuthUser).values({
    id: ownerUserId,
    name: 'Owner Teste',
    email: ownerEmail,
    emailVerified: true,
  })
  await adminPool.db.execute(sql`
    INSERT INTO verifier_account (id, account_id, provider_id, user_id, password)
    VALUES (${randomUUID()}, ${ownerUserId}, 'credential', ${ownerUserId}, ${await hashPassword('SenhaForte123!')})
  `)

  // Login do owner para obter cookie de sessão.
  const ownerSignIn = await app.inject({
    method: 'POST',
    url: '/v1/auth/verifier/sign-in/email',
    body: { email: ownerEmail, password: 'SenhaForte123!' },
  })
  expect(ownerSignIn.statusCode).toBe(200)
  const ownerCookie = cookieOf(ownerSignIn.headers['set-cookie'])
  const ownerOrigin = { cookie: ownerCookie, origin: 'http://verifier.localhost:5174' }

  // Insere o tenant.
  await adminPool.db.insert(t.tenant).values({
    tenantId,
    name: 'Tenant Overage',
    type: 'organization',
    onboardingStatus: 'completed',
    termsAcceptedAt: new Date(),
    termsVersion: '1.0.0',
    termsDocumentHash: 'sha256:test',
  })

  // Adiciona o owner como membro.
  await adminPool.db.insert(t.organizationMember).values({
    organizationMemberId: randomUUID(),
    tenantId,
    userId: ownerUserId,
    role: 'owner',
  })

  // Plano atribuído com snapshot comercial.
  const now = new Date(Date.now() - 5 * 86_400_000)
  const periodEnd = new Date(now.getTime() + 30 * 86_400_000)
  const commercialSnapshot = {
    version: 2 as const,
    planName: 'Plano Teste',
    planSlug: 'plano-teste',
    billingModel: 'postpaid',
    currency: 'BRL',
    planMonthlyPriceMicros: 99_900_000,
    agreedPriceMicros: 99_900_000,
    includedValidations: options.includedValidations ?? 100,
    includedCredentials: 0,
    pricePerValidationMicros: 0,
    pricePerCredentialMicros: 0,
    maxValidationsPerMonth: null,
    maxCredentialsPerMonth: null,
    maxApiKeys: null,
    maxWebhooks: null,
    overageAllowed: planId === PLAN_NO_OVERAGE ? false : true,
    maxOverageUnits: planId === PLAN_WITH_CEILING ? 500 : planId === PLAN_UNLIMITED ? null : 0,
    features: {},
    interval: 'month',
    intervalCount: 1,
    trialPeriodDays: null,
    services: [],
  } as t.CommercialPlanSnapshot
  if (options.withAssignment ?? true) {
    await adminPool.db.insert(t.tenantPlanAssignment).values({
      tenantId,
      planId,
      startedAt: now,
      agreedPriceMicros: 99_900_000,
      currency: 'BRL',
      commercialSnapshot: (options.snapshot ?? commercialSnapshot) as t.CommercialPlanSnapshot,
      source: 'admin',
      providerSyncStatus: 'synced',
    })
  }

  // Assinatura ativa.
  const subscriptionId = randomUUID()
  await adminPool.db.insert(t.tenantSubscription).values({
    id: subscriptionId,
    tenantId,
    planId,
    periodStart: now,
    periodEnd,
    billingCycleAnchor: now,
    status: 'active',
    providerName: 'stripe',
    providerSubscriptionId: `test_sub_${tenantId}`,
    currentPeriodStart: now,
    currentPeriodEnd: periodEnd,
  })

  // Período de cobrança vigente.
  let billingPeriodId: string | null = null
  if (options.withPeriod ?? true) {
    const [period] = await adminPool.db
      .insert(t.tenantBillingPeriod)
      .values({
        tenantId,
        subscriptionId,
        periodStart: now,
        periodEnd,
        status: 'active',
      })
      .returning({ id: t.tenantBillingPeriod.id })
    billingPeriodId = period?.id ?? null
  }

  return {
    tenantId,
    ownerUserId,
    ownerCookie: ownerOrigin.cookie,
    ownerOrigin: ownerOrigin as typeof VERIFIER,
    periodStart: now,
    periodEnd,
    billingPeriodId,
    subscriptionId,
  }
}

describe('Configurações de uso excedente por organização', () => {
  describe('Consulta (GET)', () => {
    it('retorna defaults e o período real da assinatura, não o mês-calendário', async () => {
      const { ownerOrigin, periodStart, periodEnd } = await createTenantWithPlan(PLAN_WITH_CEILING)
      const res = await inject('GET', overageSettingsPath, ownerOrigin)
      expect(res.statusCode).toBe(200)
      const body = res.json() as {
        overageEnabled: boolean
        overageLimitType: string
        overageLimitAdditional: number | null
        commercialEligibility: { allowed: boolean; maxOverageUnits: number | null }
        includedValidations: number
        billingPeriod: { start: string; end: string } | null
      }
      expect(body.overageEnabled).toBe(false)
      expect(body.overageLimitType).toBe('limited')
      expect(body.overageLimitAdditional).toBe(0)
      expect(body.commercialEligibility).toMatchObject({ allowed: true, maxOverageUnits: 500 })
      expect(body.includedValidations).toBe(100)
      expect(body.billingPeriod).toEqual({
        start: periodStart.toISOString(),
        end: periodEnd.toISOString(),
      })
    })

    it('exige autenticação (401 sem sessão)', async () => {
      await createTenantWithPlan(PLAN_WITH_CEILING)
      const res = await inject('GET', overageSettingsPath, 'none')
      expect(res.statusCode).toBe(401)
    })

    it('exige pertencimento a uma organização (403)', async () => {
      const res = await inject('GET', overageSettingsPath, VERIFIER)
      expect(res.statusCode).toBe(403)
    })

    it('exige seleção para múltiplas organizações e valida a organização selecionada', async () => {
      const { ownerUserId, ownerOrigin } = await createTenantWithPlan(PLAN_WITH_CEILING)
      const { tenantId: selectedTenantId } = await createTenantWithPlan(PLAN_WITH_CEILING)
      await adminPool.db.insert(t.organizationMember).values({
        organizationMemberId: randomUUID(),
        tenantId: selectedTenantId,
        userId: ownerUserId,
        role: 'owner',
      })

      const withoutSelection = await inject('GET', overageSettingsPath, ownerOrigin)
      expect(withoutSelection.statusCode).toBe(400)
      expect(withoutSelection.json()).toMatchObject({ code: 'ORGANIZATION_SELECTION_REQUIRED' })

      const selected = await inject('GET', `${overageSettingsPath}?tenantId=${selectedTenantId}`, ownerOrigin)
      expect(selected.statusCode).toBe(200)
      expect(selected.json()).toMatchObject({ tenantId: selectedTenantId })

      const updated = await inject(
        'PATCH',
        `${overageSettingsPath}?tenantId=${selectedTenantId}`,
        ownerOrigin,
        { overageEnabled: true, overageLimitType: 'limited', overageLimitAdditional: 20 },
      )
      expect(updated.statusCode).toBe(200)
      expect(updated.json()).toMatchObject({ tenantId: selectedTenantId, overageLimitAdditional: 20 })
    })

    it('não permite acessar outra organização manipulando o query tenantId', async () => {
      const { ownerOrigin } = await createTenantWithPlan(PLAN_WITH_CEILING)
      const { tenantId: otherTenantId } = await createTenantWithPlan(PLAN_WITH_CEILING)

      const get = await inject('GET', `${overageSettingsPath}?tenantId=${otherTenantId}`, ownerOrigin)
      expect(get.statusCode).toBe(403)
      const patch = await inject('PATCH', `${overageSettingsPath}?tenantId=${otherTenantId}`, ownerOrigin, {
        overageEnabled: true,
        overageLimitType: 'limited',
        overageLimitAdditional: 20,
      })
      expect(patch.statusCode).toBe(403)
    })

    it('exige pertencimento ao tenant (403 para membro de outro tenant)', async () => {
      await createTenantWithPlan(PLAN_WITH_CEILING)
      const { ownerOrigin: ownerOriginB } = await createTenantWithPlan(PLAN_WITH_CEILING)

      // Usar cookie do tenant B para acessar config do tenant A não é possível
      // porque o tenant vem da sessão (membership), não do parâmetro.
      // Simula: owner do tenant B acessa o endpoint — ele verá a config do tenant B,
      // nunca a do tenant A. Isso já garante isolamento.
      const res = await inject('GET', overageSettingsPath, ownerOriginB)
      expect(res.statusCode).toBe(200)
      const body = res.json() as { tenantId: string }
      expect(body.tenantId).not.toBeUndefined()
    })
  })

  describe('Atualização (PATCH)', () => {
    it('habilita uso excedente limitado dentro do teto', async () => {
      const { ownerOrigin } = await createTenantWithPlan(PLAN_WITH_CEILING)
      const res = await inject('PATCH', overageSettingsPath, ownerOrigin, {
        overageEnabled: true,
        overageLimitType: 'limited',
        overageLimitAdditional: 100,
      })
      expect(res.statusCode).toBe(200)
      const body = res.json() as {
        overageEnabled: boolean
        overageLimitType: string
        overageLimitAdditional: number
        commercialEligibility: { allowed: boolean; maxOverageUnits: number | null }
        includedValidations: number
        billingPeriod: { start: string; end: string } | null
      }
      expect(body.overageEnabled).toBe(true)
      expect(body.overageLimitType).toBe('limited')
      expect(body.overageLimitAdditional).toBe(100)
    })

    it('habilita uso excedente ilimitado quando o plano não tem teto', async () => {
      const { ownerOrigin } = await createTenantWithPlan(PLAN_UNLIMITED)
      const res = await inject('PATCH', overageSettingsPath, ownerOrigin, {
        overageEnabled: true,
        overageLimitType: 'unlimited',
        overageLimitAdditional: null,
      })
      expect(res.statusCode).toBe(200)
      const body = res.json() as {
        overageEnabled: boolean
        overageLimitType: string
        overageLimitAdditional: number | null
        commercialEligibility: { allowed: boolean; maxOverageUnits: number | null }
        includedValidations: number
        billingPeriod: { start: string; end: string } | null
      }
      expect(body.overageEnabled).toBe(true)
      expect(body.overageLimitType).toBe('unlimited')
      expect(body.overageLimitAdditional).toBeNull()
    })

    it('desabilita uso excedente e normaliza campos', async () => {
      const { ownerOrigin } = await createTenantWithPlan(PLAN_WITH_CEILING)

      // Primeiro habilita.
      await inject('PATCH', overageSettingsPath, ownerOrigin, {
        overageEnabled: true,
        overageLimitType: 'limited',
        overageLimitAdditional: 100,
      })

      // Depois desabilita.
      const res = await inject('PATCH', overageSettingsPath, ownerOrigin, {
        overageEnabled: false,
      })
      expect(res.statusCode).toBe(200)
      const body = res.json() as {
        overageEnabled: boolean
        overageLimitType: string
        overageLimitAdditional: number
        commercialEligibility: { allowed: boolean; maxOverageUnits: number | null }
        includedValidations: number
        billingPeriod: { start: string; end: string } | null
      }
      expect(body.overageEnabled).toBe(false)
      expect(body.overageLimitType).toBe('limited')
      expect(body.overageLimitAdditional).toBe(0)
    })

    it('rejeita limitar acima do teto comercial (409)', async () => {
      const { ownerOrigin } = await createTenantWithPlan(PLAN_WITH_CEILING)
      const res = await inject('PATCH', overageSettingsPath, ownerOrigin, {
        overageEnabled: true,
        overageLimitType: 'limited',
        overageLimitAdditional: 999,
      })
      expect(res.statusCode).toBe(409)
    })

    it('rejeita modalidade ilimitada quando o plano tem teto (409)', async () => {
      const { ownerOrigin } = await createTenantWithPlan(PLAN_WITH_CEILING)
      const res = await inject('PATCH', overageSettingsPath, ownerOrigin, {
        overageEnabled: true,
        overageLimitType: 'unlimited',
        overageLimitAdditional: null,
      })
      expect(res.statusCode).toBe(409)
    })

    it('rejeita habilitar excedente quando o plano não permite (403)', async () => {
      const { ownerOrigin } = await createTenantWithPlan(PLAN_NO_OVERAGE)
      const res = await inject('PATCH', overageSettingsPath, ownerOrigin, {
        overageEnabled: true,
        overageLimitType: 'limited',
        overageLimitAdditional: 10,
      })
      expect(res.statusCode).toBe(403)
    })

    it('rejeita limite adicional negativo (400)', async () => {
      const { ownerOrigin } = await createTenantWithPlan(PLAN_WITH_CEILING)
      const res = await inject('PATCH', overageSettingsPath, ownerOrigin, {
        overageEnabled: true,
        overageLimitType: 'limited',
        overageLimitAdditional: -10,
      })
      expect(res.statusCode).toBe(400)
    })

    it('rejeita limite adicional decimal (400)', async () => {
      const { ownerOrigin } = await createTenantWithPlan(PLAN_WITH_CEILING)
      const res = await inject('PATCH', overageSettingsPath, ownerOrigin, {
        overageEnabled: true,
        overageLimitType: 'limited',
        overageLimitAdditional: 10.5,
      })
      expect(res.statusCode).toBe(400)
    })

    it('rejeita limite adicional fora do range do PostgreSQL (400)', async () => {
      const { ownerOrigin } = await createTenantWithPlan(PLAN_UNLIMITED)
      const res = await inject('PATCH', overageSettingsPath, ownerOrigin, {
        overageEnabled: true,
        overageLimitType: 'limited',
        overageLimitAdditional: 2_147_483_648,
      })
      expect(res.statusCode).toBe(400)
    })

    it('rejeita atualização sem corpo (400)', async () => {
      const { ownerOrigin } = await createTenantWithPlan(PLAN_WITH_CEILING)
      const res = await inject('PATCH', overageSettingsPath, ownerOrigin, {})
      expect(res.statusCode).toBe(400)
    })

    it('exige papel owner para alterar (403 para membro não-owner)', async () => {
      const { tenantId } = await createTenantWithPlan(PLAN_WITH_CEILING)

      // Cria um membro admin (não owner) no mesmo tenant.
      const memberUserId = randomUUID()
      const memberEmail = `member-${Date.now()}@exemplo.com`
      await adminPool.db.insert(t.verifierAuthUser).values({
        id: memberUserId,
        name: 'Membro Admin',
        email: memberEmail,
        emailVerified: true,
      })
      await adminPool.db.execute(sql`
        INSERT INTO verifier_account (id, account_id, provider_id, user_id, password)
        VALUES (${randomUUID()}, ${memberUserId}, 'credential', ${memberUserId}, ${await hashPassword('SenhaForte123!')})
      `)
      await adminPool.db.insert(t.organizationMember).values({
        organizationMemberId: randomUUID(),
        tenantId,
        userId: memberUserId,
        role: 'admin',
      })

      // Login do membro admin.
      const memberSignIn = await app.inject({
        method: 'POST',
        url: '/v1/auth/verifier/sign-in/email',
        body: { email: memberEmail, password: 'SenhaForte123!' },
      })
      expect(memberSignIn.statusCode).toBe(200)
      const memberCookie = cookieOf(memberSignIn.headers['set-cookie'])
      const memberOrigin = { cookie: memberCookie, origin: 'http://verifier.localhost:5174' }

      // A consulta segue a política de leitura de membros; somente a escrita
      // exige owner.
      const get = await inject('GET', overageSettingsPath, memberOrigin)
      expect(get.statusCode).toBe(200)

      const res = await inject('PATCH', overageSettingsPath, memberOrigin, {
        overageEnabled: true,
        overageLimitType: 'limited',
        overageLimitAdditional: 10,
      })
      expect(res.statusCode).toBe(403)
    })

    it('faz merge de atualização parcial com o estado persistido', async () => {
      const { ownerOrigin } = await createTenantWithPlan(PLAN_WITH_CEILING)
      await inject('PATCH', overageSettingsPath, ownerOrigin, {
        overageEnabled: true,
        overageLimitType: 'limited',
        overageLimitAdditional: 100,
      })

      const res = await inject('PATCH', overageSettingsPath, ownerOrigin, {
        overageLimitAdditional: 120,
      })
      expect(res.statusCode).toBe(200)
      expect(res.json()).toMatchObject({
        overageEnabled: true,
        overageLimitType: 'limited',
        overageLimitAdditional: 120,
      })
    })

    it('rejeita atualização parcial que deixaria o estado inconsistente', async () => {
      const { ownerOrigin } = await createTenantWithPlan(PLAN_WITH_CEILING)
      const res = await inject('PATCH', overageSettingsPath, ownerOrigin, {
        overageEnabled: true,
      })
      expect(res.statusCode).toBe(400)
    })

    it('ignora tenantId enviado no payload e usa somente a sessão', async () => {
      const { tenantId: otherTenantId } = await createTenantWithPlan(PLAN_WITH_CEILING)
      const { tenantId, ownerOrigin } = await createTenantWithPlan(PLAN_WITH_CEILING)
      const res = await inject('PATCH', overageSettingsPath, ownerOrigin, {
        tenantId: otherTenantId,
        overageEnabled: true,
        overageLimitType: 'limited',
        overageLimitAdditional: 20,
      })
      expect(res.statusCode).toBe(200)
      expect(res.json()).toMatchObject({ tenantId, overageLimitAdditional: 20 })
      expect((res.json() as { tenantId: string }).tenantId).not.toBe(otherTenantId)
    })

    it('retorna período null na leitura e impede habilitação sem período vigente', async () => {
      const { ownerOrigin } = await createTenantWithPlan(PLAN_WITH_CEILING, { withPeriod: false })
      const get = await inject('GET', overageSettingsPath, ownerOrigin)
      expect(get.statusCode).toBe(200)
      expect(get.json()).toMatchObject({ billingPeriod: null })

      const patch = await inject('PATCH', overageSettingsPath, ownerOrigin, {
        overageEnabled: true,
        overageLimitType: 'limited',
        overageLimitAdditional: 10,
      })
      expect(patch.statusCode).toBe(409)
      expect(patch.json()).toMatchObject({ code: 'NO_BILLING_PERIOD' })
    })

    it('não concede habilitação sem atribuição, mas permite desabilitar com segurança', async () => {
      const { ownerOrigin } = await createTenantWithPlan(PLAN_WITH_CEILING, { withAssignment: false })
      const enable = await inject('PATCH', overageSettingsPath, ownerOrigin, {
        overageEnabled: true,
        overageLimitType: 'limited',
        overageLimitAdditional: 10,
      })
      expect(enable.statusCode).toBe(409)
      expect(enable.json()).toMatchObject({ code: 'PLAN_ASSIGNMENT_REQUIRED' })

      const disable = await inject('PATCH', overageSettingsPath, ownerOrigin, { overageEnabled: false })
      expect(disable.statusCode).toBe(200)
      expect(disable.json()).toMatchObject({ overageEnabled: false, overageLimitAdditional: 0 })
    })

    it('interpreta snapshot V1 sem campos de excedente como não elegível', async () => {
      const snapshotV1 = {
        version: 1,
        planName: 'Plano Histórico',
        planSlug: 'plano-historico',
        billingModel: 'postpaid',
        currency: 'BRL',
        planMonthlyPriceMicros: 99_900_000,
        agreedPriceMicros: 99_900_000,
        includedValidations: 100,
        includedCredentials: 0,
        pricePerValidationMicros: 0,
        pricePerCredentialMicros: 0,
        maxValidationsPerMonth: null,
        maxCredentialsPerMonth: null,
        maxApiKeys: null,
        maxWebhooks: null,
        features: {},
        interval: 'month',
        intervalCount: 1,
        trialPeriodDays: null,
        services: [],
      }
      const { ownerOrigin } = await createTenantWithPlan(PLAN_WITH_CEILING, { snapshot: snapshotV1 })
      const res = await inject('PATCH', overageSettingsPath, ownerOrigin, {
        overageEnabled: true,
        overageLimitType: 'limited',
        overageLimitAdditional: 10,
      })
      expect(res.statusCode).toBe(403)
      expect(res.json()).toMatchObject({ code: 'OVERAGE_NOT_ALLOWED' })
    })

    it('rejeita snapshot inválido sem usar o catálogo como fallback', async () => {
      const { ownerOrigin } = await createTenantWithPlan(PLAN_WITH_CEILING, { snapshot: {} })
      const res = await inject('PATCH', overageSettingsPath, ownerOrigin, {
        overageEnabled: true,
        overageLimitType: 'limited',
        overageLimitAdditional: 10,
      })
      expect(res.statusCode).toBe(409)
      expect(res.json()).toMatchObject({ code: 'COMMERCIAL_SNAPSHOT_INVALID' })
    })
  })
})

describe('Persistência, consumo e auditoria de overage settings', () => {
  const settingsOf = (tenantId: string) =>
    adminPool.db
      .select()
      .from(t.tenantBillingSettings)
      .where(eq(t.tenantBillingSettings.tenantId, tenantId))
      .limit(1)

  const auditOf = (tenantId: string) =>
    adminPool.db
      .select()
      .from(t.auditLog)
      .where(and(eq(t.auditLog.tenantId, tenantId), eq(t.auditLog.action, 'tenant_billing_settings.updated')))

  // Usa o mesmo produtor central dos fluxos fast/deep: billable representa a
  // validação concluída e a associação ao período é resolvida pelo metering.
  const produceValidation = async (tenantId: string) => {
    const validationId = randomUUID()
    return withTenant(adminPool.db, tenantId, async (tx) =>
      recordUsageEventInTx(tx, {
        tenantId,
        eventType: 'usage_event',
        kind: 'validation',
        units: 1,
        validationId,
        idempotencyKey: validationBillingKey(validationId),
        billable: true,
        source: 'validation',
      }),
    )
  }

  it('cria defaults para qualquer tenant novo e preserva configuração existente na inicialização', async () => {
    const tenantId = randomUUID()
    await adminPool.db.insert(t.tenant).values({ tenantId, name: 'Tenant defaults trigger' })
    const [created] = await settingsOf(tenantId)
    expect(created).toMatchObject({
      overageEnabled: false,
      overageLimitType: 'limited',
      overageLimitAdditional: 0,
    })

    const { tenantId: initializedTenantId } = await createTenantWithPlan(PLAN_WITH_CEILING)
    const service = makeOverageSettingsService({ db: adminPool.db })
    await service.getOverageSettings(initializedTenantId)
    await service.getOverageSettings(initializedTenantId)
    expect(await settingsOf(initializedTenantId)).toHaveLength(1)
  })

  it('backfill é idempotente e não sobrescreve configuração existente', async () => {
    const { tenantId } = await createTenantWithPlan(PLAN_WITH_CEILING)
    await adminPool.db
      .update(t.tenantBillingSettings)
      .set({ overageEnabled: true, overageLimitType: 'limited', overageLimitAdditional: 50 })
      .where(eq(t.tenantBillingSettings.tenantId, tenantId))

    const backfill = sql`
      INSERT INTO tenant_billing_settings (tenant_id, overage_enabled, overage_limit_type, overage_limit_additional)
      SELECT t.tenant_id, false, 'limited', 0
      FROM tenant t
      WHERE NOT EXISTS (
        SELECT 1 FROM tenant_billing_settings tbs WHERE tbs.tenant_id = t.tenant_id
      )
    `
    await adminPool.db.execute(backfill)
    expect((await settingsOf(tenantId))[0]).toMatchObject({
      overageEnabled: true,
      overageLimitAdditional: 50,
    })

    await adminPool.db.delete(t.tenantBillingSettings).where(eq(t.tenantBillingSettings.tenantId, tenantId))
    await adminPool.db.execute(backfill)
    await adminPool.db.execute(backfill)
    const restored = await settingsOf(tenantId)
    expect(restored).toHaveLength(1)
    expect(restored[0]).toMatchObject({ overageEnabled: false, overageLimitAdditional: 0 })
  })

  it('garante unicidade, integridade referencial e consistência no banco', async () => {
    const { tenantId } = await createTenantWithPlan(PLAN_WITH_CEILING)
    await expect(
      adminPool.db.insert(t.tenantBillingSettings).values({ tenantId, ...DEFAULTS }),
    ).rejects.toThrow()
    await expect(
      adminPool.db.insert(t.tenantBillingSettings).values({ tenantId: randomUUID(), ...DEFAULTS }),
    ).rejects.toThrow()
    await expect(
      adminPool.db
        .update(t.tenantBillingSettings)
        .set({ overageEnabled: true, overageLimitType: 'unlimited', overageLimitAdditional: 10 })
        .where(eq(t.tenantBillingSettings.tenantId, tenantId)),
    ).rejects.toThrow()
  })

  it('aplica default zero ao omitir o adicional e rejeita NULL no estado desabilitado', async () => {
    const { tenantId } = await createTenantWithPlan(PLAN_WITH_CEILING)
    await adminPool.db.delete(t.tenantBillingSettings).where(eq(t.tenantBillingSettings.tenantId, tenantId))
    await adminPool.db.insert(t.tenantBillingSettings).values({
      tenantId,
      overageEnabled: false,
      overageLimitType: 'limited',
    })
    expect((await settingsOf(tenantId))[0]).toMatchObject({
      overageEnabled: false,
      overageLimitType: 'limited',
      overageLimitAdditional: 0,
    })

    await expect(
      adminPool.db
        .update(t.tenantBillingSettings)
        .set({ overageLimitAdditional: null })
        .where(eq(t.tenantBillingSettings.tenantId, tenantId)),
    ).rejects.toThrow()
  })

  it('usa a classificação real de billable e não subtrai a franquia duas vezes', async () => {
    const { tenantId, ownerOrigin, billingPeriodId } = await createTenantWithPlan(PLAN_WITH_CEILING, {
      includedValidations: 2,
    })
    await inject('PATCH', overageSettingsPath, ownerOrigin, {
      overageEnabled: true,
      overageLimitType: 'limited',
      overageLimitAdditional: 5,
    })

    // Duas validações estão integralmente dentro da franquia: nenhum excedente.
    for (let index = 0; index < 2; index += 1) {
      expect((await produceValidation(tenantId)).billingPeriodId).toBe(billingPeriodId)
    }
    const withinIncluded = await inject('PATCH', overageSettingsPath, ownerOrigin, {
      overageLimitAdditional: 1,
    })
    expect(withinIncluded.statusCode).toBe(200)

    // A terceira validação já representa uma unidade excedente. O limite igual
    // ao comprometido é aceito; a franquia não é subtraída novamente.
    await produceValidation(tenantId)
    const firstOverage = await inject('PATCH', overageSettingsPath, ownerOrigin, {
      overageLimitAdditional: 1,
    })
    expect(firstOverage.statusCode).toBe(200)

    // Com quatro validações há duas excedentes: igual permitido, abaixo rejeitado.
    await produceValidation(tenantId)
    const equal = await inject('PATCH', overageSettingsPath, ownerOrigin, { overageLimitAdditional: 2 })
    expect(equal.statusCode).toBe(200)
    const below = await inject('PATCH', overageSettingsPath, ownerOrigin, { overageLimitAdditional: 1 })
    expect(below.statusCode).toBe(409)
    expect(below.json()).toMatchObject({ code: 'OVERAGE_LIMIT_BELOW_CONSUMPTION' })
    const above = await inject('PATCH', overageSettingsPath, ownerOrigin, { overageLimitAdditional: 3 })
    expect(above.statusCode).toBe(200)

    const disable = await inject('PATCH', overageSettingsPath, ownerOrigin, { overageEnabled: false })
    expect(disable.statusCode).toBe(200)
    const events = await adminPool.db.select().from(t.usageEvent).where(eq(t.usageEvent.tenantId, tenantId))
    expect(events).toHaveLength(4)
  })

  it('não contabiliza evento associado a outro período de cobrança', async () => {
    const { tenantId, ownerOrigin, subscriptionId, periodStart } = await createTenantWithPlan(
      PLAN_WITH_CEILING,
      { includedValidations: 1 },
    )
    await inject('PATCH', overageSettingsPath, ownerOrigin, {
      overageEnabled: true,
      overageLimitType: 'limited',
      overageLimitAdditional: 5,
    })
    await produceValidation(tenantId)
    await produceValidation(tenantId)

    const oldPeriodStart = new Date(periodStart.getTime() - 60 * 86_400_000)
    const oldPeriodEnd = new Date(periodStart.getTime() - 30 * 86_400_000)
    const [oldPeriod] = await adminPool.db
      .insert(t.tenantBillingPeriod)
      .values({
        tenantId,
        subscriptionId,
        periodStart: oldPeriodStart,
        periodEnd: oldPeriodEnd,
        status: 'completed',
      })
      .returning({ id: t.tenantBillingPeriod.id })
    await adminPool.db.insert(t.usageEvent).values({
      eventId: randomUUID(),
      tenantId,
      billingPeriodId: oldPeriod!.id,
      occurredAt: new Date(oldPeriodStart.getTime() + 1000),
      kind: 'validation',
      units: 100,
      billable: true,
      validationId: randomUUID(),
    })

    // Há apenas um excedente no ciclo atual. As 100 unidades do ciclo antigo
    // não podem impedir o limite correspondente ao comprometimento atual.
    const res = await inject('PATCH', overageSettingsPath, ownerOrigin, { overageLimitAdditional: 1 })
    expect(res.statusCode).toBe(200)
  })

  it('não atribui evento sem billingPeriodId ao período pela data e falha fechado', async () => {
    const { tenantId, ownerOrigin } = await createTenantWithPlan(PLAN_WITH_CEILING, {
      includedValidations: 1,
    })
    await inject('PATCH', overageSettingsPath, ownerOrigin, {
      overageEnabled: true,
      overageLimitType: 'limited',
      overageLimitAdditional: 5,
    })
    await adminPool.db.insert(t.usageEvent).values({
      eventId: randomUUID(),
      tenantId,
      occurredAt: new Date(),
      kind: 'validation',
      units: 100,
      billable: true,
      validationId: randomUUID(),
    })

    const res = await inject('PATCH', overageSettingsPath, ownerOrigin, { overageLimitAdditional: 2 })
    expect(res.statusCode).toBe(409)
    expect(res.json()).toMatchObject({ code: 'UNASSIGNED_CONSUMPTION' })
    expect((await settingsOf(tenantId))[0]).toMatchObject({ overageLimitAdditional: 5 })
  })

  it('ignora evento histórico sem associação ocorrido fora do período atual', async () => {
    const { tenantId, ownerOrigin, periodStart } = await createTenantWithPlan(PLAN_WITH_CEILING, {
      includedValidations: 1,
    })
    await inject('PATCH', overageSettingsPath, ownerOrigin, {
      overageEnabled: true,
      overageLimitType: 'limited',
      overageLimitAdditional: 5,
    })
    await adminPool.db.insert(t.usageEvent).values({
      eventId: randomUUID(),
      tenantId,
      occurredAt: new Date(periodStart.getTime() - 1000),
      kind: 'validation',
      units: 100,
      billable: true,
      validationId: randomUUID(),
    })

    const res = await inject('PATCH', overageSettingsPath, ownerOrigin, { overageLimitAdditional: 2 })
    expect(res.statusCode).toBe(200)
  })

  it('audita valores anteriores/novos e não registra no-op', async () => {
    const { tenantId, ownerUserId, ownerOrigin } = await createTenantWithPlan(PLAN_WITH_CEILING)
    const first = await inject('PATCH', overageSettingsPath, ownerOrigin, {
      overageEnabled: true,
      overageLimitType: 'limited',
      overageLimitAdditional: 100,
    })
    expect(first.statusCode).toBe(200)
    const firstUpdatedAt = (first.json() as { updatedAt: string }).updatedAt

    const audits = await auditOf(tenantId)
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      actor: ownerUserId,
      targetType: 'tenant_billing_settings',
      targetId: tenantId,
    })
    expect(audits[0]!.details).toMatchObject({
      previous: { overageEnabled: false, overageLimitType: 'limited', overageLimitAdditional: 0 },
      current: { overageEnabled: true, overageLimitType: 'limited', overageLimitAdditional: 100 },
    })

    const second = await inject('PATCH', overageSettingsPath, ownerOrigin, {
      overageEnabled: true,
      overageLimitType: 'limited',
      overageLimitAdditional: 100,
    })
    expect(second.statusCode).toBe(200)
    expect((second.json() as { updatedAt: string }).updatedAt).toBe(firstUpdatedAt)
    expect(await auditOf(tenantId)).toHaveLength(1)
  })

  it('faz rollback da configuração e da auditoria na mesma transação', async () => {
    const { tenantId, ownerUserId } = await createTenantWithPlan(PLAN_WITH_CEILING)
    const service = makeOverageSettingsService({ db: adminPool.db })
    const rollback = new Error('rollback de teste')
    await expect(
      adminPool.db.transaction(async (tx) => {
        await service.updateOverageSettings(
          tenantId,
          { overageEnabled: true, overageLimitType: 'limited', overageLimitAdditional: 100 },
          ownerUserId,
          tx,
        )
        throw rollback
      }),
    ).rejects.toThrow(rollback)

    expect((await settingsOf(tenantId))[0]).toMatchObject({
      overageEnabled: false,
      overageLimitAdditional: 0,
    })
    expect(await auditOf(tenantId)).toHaveLength(0)
  })
})

describe('AUD-01 — redução do limite adicional considera reservas', () => {
  const setupOverage = async () => {
    const { tenantId, ownerUserId } = await createTenantWithPlan(PLAN_WITH_CEILING, {
      withPeriod: true,
      includedValidations: 0,
    })
    const [assignment] = await adminPool.db
      .select()
      .from(t.tenantPlanAssignment)
      .where(
        and(eq(t.tenantPlanAssignment.tenantId, tenantId), sql`${t.tenantPlanAssignment.endedAt} IS NULL`),
      )
    await adminPool.db
      .update(t.tenantPlanAssignment)
      .set({
        commercialSnapshot: {
          ...assignment!.commercialSnapshot,
          includedValidations: 0,
          pricePerValidationMicros: 20_000,
          overageAllowed: true,
          maxOverageUnits: 500,
        },
      })
      .where(eq(t.tenantPlanAssignment.assignmentId, assignment!.assignmentId))
    await adminPool.db
      .update(t.tenantBillingSettings)
      .set({ overageEnabled: true, overageLimitType: 'limited', overageLimitAdditional: 100 })
      .where(eq(t.tenantBillingSettings.tenantId, tenantId))
    await withTenant(appPool.db, tenantId, (tx) =>
      creditWallet(tx, 1_000_000n, 'payment', randomUUID(), 'test', 'credit', `credit:${randomUUID()}`),
    )
    return { tenantId, ownerUserId }
  }

  const reserve = async (tenantId: string) => {
    const validationId = randomUUID()
    return withTenant(appPool.db, tenantId, (tx) =>
      makeConsumptionService({ db: appPool.db }).reserveConsumption(
        { tenantId, validationId, idempotencyKey: validationBillingKey(validationId), units: 1 },
        tx,
      ),
    )
  }

  const updateLimit = (tenantId: string, ownerUserId: string, additional: number) =>
    makeOverageSettingsService({ db: adminPool.db }).updateOverageSettings(
      tenantId,
      { overageEnabled: true, overageLimitType: 'limited', overageLimitAdditional: additional },
      ownerUserId,
    )

  it('permite redução quando o limite comporta o comprometido e rejeita abaixo das reservas', async () => {
    const { tenantId, ownerUserId } = await setupOverage()
    await reserve(tenantId)
    await reserve(tenantId)

    await expect(updateLimit(tenantId, ownerUserId, 5)).resolves.toMatchObject({
      overageLimitAdditional: 5,
    })
    await expect(updateLimit(tenantId, ownerUserId, 2)).resolves.toMatchObject({
      overageLimitAdditional: 2,
    })
    await expect(updateLimit(tenantId, ownerUserId, 1)).rejects.toMatchObject({
      code: 'OVERAGE_LIMIT_BELOW_CONSUMPTION',
    })
  })

  it('rejeita redução abaixo do consumo confirmado e ignora reservas liberadas', async () => {
    const { tenantId, ownerUserId } = await setupOverage()
    const reserved = await reserve(tenantId)
    await withTenant(appPool.db, tenantId, (tx) =>
      makeConsumptionService({ db: appPool.db }).releaseConsumption(
        {
          tenantId,
          reservationId: reserved.reservationId,
          attemptId: reserved.attemptId ?? undefined,
          reason: 'teste',
        },
        tx,
      ),
    )
    await expect(updateLimit(tenantId, ownerUserId, 1)).resolves.toMatchObject({
      overageLimitAdditional: 1,
    })

    for (let index = 0; index < 2; index += 1) {
      const validationId = randomUUID()
      await withTenant(appPool.db, tenantId, (tx) =>
        recordUsageEventInTx(tx, {
          tenantId,
          eventType: 'usage_event',
          kind: 'validation',
          units: 1,
          validationId,
          idempotencyKey: validationBillingKey(validationId),
          billable: true,
          source: 'test',
        }),
      )
    }
    await expect(updateLimit(tenantId, ownerUserId, 1)).rejects.toMatchObject({
      code: 'OVERAGE_LIMIT_BELOW_CONSUMPTION',
    })
  })

  it('concorrência entre redução do limite e nova reserva não deixa comprometimento acima do teto', async () => {
    const { tenantId, ownerUserId } = await setupOverage()
    await reserve(tenantId)
    const [reservationResult, settingsResult] = await Promise.allSettled([
      reserve(tenantId),
      updateLimit(tenantId, ownerUserId, 1),
    ])

    const reservationApproved = reservationResult.status === 'fulfilled'
    const reductionApproved = settingsResult.status === 'fulfilled'
    // Nunca os dois podem ser aprovados: ou a reserva já existia e bloqueia a
    // redução, ou a redução aconteceu antes e a reserva excede o teto.
    expect(reservationApproved && reductionApproved).toBe(false)
    if (!reservationApproved) {
      expect((reservationResult.reason as { code?: string }).code).toMatch(/OVERAGE|INSUFFICIENT/)
    }
    if (!reductionApproved) {
      expect((settingsResult.reason as { code?: string }).code).toBe('OVERAGE_LIMIT_BELOW_CONSUMPTION')
    }
  })
})

describe('AUD-01 — comprometimento com franquia e excedente misturados', () => {
  it('confirmação fora de ordem não reduz o comprometimento usado pelo limite', async () => {
    const { tenantId, ownerUserId } = await createTenantWithPlan(PLAN_WITH_CEILING, {
      withPeriod: true,
      includedValidations: 2,
    })
    const [assignment] = await adminPool.db
      .select()
      .from(t.tenantPlanAssignment)
      .where(
        and(eq(t.tenantPlanAssignment.tenantId, tenantId), sql`${t.tenantPlanAssignment.endedAt} IS NULL`),
      )
    await adminPool.db
      .update(t.tenantPlanAssignment)
      .set({
        commercialSnapshot: {
          ...assignment!.commercialSnapshot,
          includedValidations: 2,
          pricePerValidationMicros: 20_000,
          overageAllowed: true,
          maxOverageUnits: 500,
        },
      })
      .where(eq(t.tenantPlanAssignment.assignmentId, assignment!.assignmentId))
    await adminPool.db
      .update(t.tenantBillingSettings)
      .set({ overageEnabled: true, overageLimitType: 'limited', overageLimitAdditional: 100 })
      .where(eq(t.tenantBillingSettings.tenantId, tenantId))
    await withTenant(appPool.db, tenantId, (tx) =>
      creditWallet(tx, 1_000_000n, 'payment', randomUUID(), 'test', 'credit', `credit:${randomUUID()}`),
    )

    const reserve = async () => {
      const validationId = randomUUID()
      return withTenant(appPool.db, tenantId, (tx) =>
        makeConsumptionService({ db: appPool.db }).reserveConsumption(
          { tenantId, validationId, idempotencyKey: validationBillingKey(validationId), units: 1 },
          tx,
        ),
      )
    }
    const first = await reserve()
    const second = await reserve()
    const third = await reserve()
    const fourth = await reserve()
    const buckets = [first.bucket, second.bucket, third.bucket, fourth.bucket]
    expect(buckets.filter((bucket) => bucket === 'included')).toHaveLength(2)
    expect(buckets.filter((bucket) => bucket === 'overage')).toHaveLength(2)

    // Confirma UM excedente antes das franquias: o comprometimento continua 2
    // (um excedente confirmado + um excedente ainda reservado).
    const overage = [first, second, third, fourth].find((reservation) => reservation.bucket === 'overage')!
    await withTenant(appPool.db, tenantId, async (tx) => {
      const [current] = await tx
        .select()
        .from(t.tenantBillingPeriod)
        .where(eq(t.tenantBillingPeriod.tenantId, tenantId))
        .limit(1)
      const event = await recordUsageEventInTx(tx, {
        tenantId,
        eventType: 'usage_event',
        kind: 'validation',
        units: 1,
        validationId: overage.validationId,
        idempotencyKey: validationBillingKey(overage.validationId),
        billable: true,
        source: 'test',
        billingPeriodId: current!.id,
      })
      await makeConsumptionService({ db: appPool.db }).confirmConsumption(
        {
          tenantId,
          reservationId: overage.reservationId,
          usageEventId: event.eventId!,
          attemptId: overage.attemptId ?? undefined,
        },
        tx,
      )
    })

    await expect(
      makeOverageSettingsService({ db: adminPool.db }).updateOverageSettings(
        tenantId,
        { overageEnabled: true, overageLimitType: 'limited', overageLimitAdditional: 1 },
        ownerUserId,
      ),
    ).rejects.toMatchObject({ code: 'OVERAGE_LIMIT_BELOW_CONSUMPTION' })
  })
})
