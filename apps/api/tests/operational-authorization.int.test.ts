import { randomUUID } from 'node:crypto'
import { createDbPool, eq, runMigrations } from '@comprova/db'
import * as t from '@comprova/db'
import { ProviderRegistry, type BillingProvider, type ProviderSubscription } from '@comprova/billing-core'
import { createLogger, createMetrics } from '@comprova/observability'
import {
  createApiKey,
  createTenant,
  createVerifierUser,
  startTestDb,
  startTestRedis,
  TEST_APP_DB_PASSWORD,
} from '@comprova/testing'
import Redis from 'ioredis'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { makeAuthorizationService } from '../src/modules/authorization/authorization.service.js'

/**
 * Etapa 7 — autorização operacional centralizada.
 *
 * Cobre a matriz de estados comerciais, o uso da mesma política por sessão de
 * usuário e por credencial M2M, o isolamento entre tenants e a distinção entre
 * rotas operacionais protegidas e rotas de onboarding/billing que continuam
 * acessíveis durante o bloqueio.
 *
 * A avaliação roda com o pool `app_user` (`appPool.db`) para exercitar a RLS:
 * `tenant`, `tenant_plan_assignment` e `tenant_subscription` só são visíveis
 * dentro de `withTenant` (`app.tenant_id`).
 */

const db = await startTestDb()
await runMigrations({ adminUrl: db.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
const adminPool = createDbPool(db.adminUrl)
const appPool = createDbPool(db.appUrl)
const testRedis = await startTestRedis()
const redis = new Redis(testRedis.url)

const PEPPER = 'test-pepper-operational-authz'
const PASSWORD = 'SenhaForte123!'

/**
 * Provider fake: o teste de rota acessível consulta o billing state, que faz
 * refresh da assinatura. Devolver uma assinatura ativa evita que o refresh
 * marque a assinatura local como cancelada por ausência no provider.
 */
const fakeProvider = {
  name: 'stripe',
  supportedCurrencies: ['BRL'],
  supportedIntervals: ['month'],
  supportedPaymentMethods: ['card'],
  createCustomer: async () => ({ id: 'cus_operational_authz' }),
  updateCustomer: async () => undefined,
  getPaymentMethod: async (id: string) => ({ id, type: 'card', customerId: null }),
  attachPaymentMethod: async () => undefined,
  createSubscription: async () => {
    throw new Error('não usado neste teste')
  },
  getSubscription: async (id: string): Promise<ProviderSubscription> => ({
    id,
    customerId: 'cus_operational_authz',
    priceId: 'price_operational_authz',
    status: 'active',
    currentPeriodStart: new Date('2026-01-01T00:00:00Z'),
    currentPeriodEnd: new Date('2026-02-01T00:00:00Z'),
    cancelAtPeriodEnd: false,
    trialStart: null,
    trialEnd: null,
    canceledAt: null,
    pausedAt: null,
    defaultPaymentMethodId: null,
    pauseCollection: null,
    metadata: {},
    items: [],
  }),
} as unknown as BillingProvider

const providerRegistry = new ProviderRegistry()
providerRegistry.register(fakeProvider)

const app = await buildApp({
  config: {
    DATABASE_URL: db.appUrl,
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
  redis,
  logger: createLogger({ level: 'silent' }),
  metrics: createMetrics(),
  providerRegistry,
})

const authorization = makeAuthorizationService({ db: appPool.db })
/** Mesma configuração usada pelo app (`TERMS_VERSION = 1.0.0`). */
const authorizationWithTerms = makeAuthorizationService({ db: appPool.db, termsVersion: '1.0.0' })

/** Tenant já operacional (onboarding, termos, plano e assinatura ativa). */
const operationalTenant = async (name: string): Promise<string> => createTenant(adminPool.db, { name })

/** Tenant sem nenhum estado comercial (não passa de onboarding/plano). */
const bareTenant = async (name: string): Promise<string> =>
  createTenant(adminPool.db, { name, operational: false })

const setOnboarding = async (tenantId: string, status: 'pending' | 'completed'): Promise<void> => {
  await adminPool.db.update(t.tenant).set({ onboardingStatus: status }).where(eq(t.tenant.tenantId, tenantId))
}

const clearTerms = async (tenantId: string): Promise<void> => {
  await adminPool.db
    .update(t.tenant)
    .set({ termsAcceptedAt: null, termsAcceptedBy: null, termsVersion: null, termsDocumentHash: null })
    .where(eq(t.tenant.tenantId, tenantId))
}

const setSubscriptionStatus = async (
  tenantId: string,
  status: t.TenantSubscription['status'],
): Promise<void> => {
  await adminPool.db
    .update(t.tenantSubscription)
    .set({ status })
    .where(eq(t.tenantSubscription.tenantId, tenantId))
}

const clearProviderSubscriptionId = async (tenantId: string): Promise<void> => {
  await adminPool.db
    .update(t.tenantSubscription)
    .set({ providerSubscriptionId: null })
    .where(eq(t.tenantSubscription.tenantId, tenantId))
}

const deleteSubscriptions = async (tenantId: string): Promise<void> => {
  await adminPool.db.delete(t.tenantSubscription).where(eq(t.tenantSubscription.tenantId, tenantId))
}

const activeAssignmentOf = async (tenantId: string) => {
  const [assignment] = await adminPool.db
    .select()
    .from(t.tenantPlanAssignment)
    .where(eq(t.tenantPlanAssignment.tenantId, tenantId))
    .limit(1)
  if (!assignment) throw new Error(`tenant ${tenantId} sem atribuição`)
  return assignment
}

const insertBillingOperation = async (
  tenantId: string,
  values: { status: 'in_progress' | 'failed'; failureClass?: 'uncertain' | 'persistence' },
): Promise<void> => {
  const assignment = await activeAssignmentOf(tenantId)
  await adminPool.db.insert(t.tenantBillingOperation).values({
    tenantId,
    planId: assignment.planId,
    assignmentId: assignment.assignmentId,
    idempotencyKey: randomUUID(),
    status: values.status,
    failureClass: values.failureClass ?? null,
    completedAt: values.status === 'failed' ? new Date() : null,
  })
}

const addMember = async (tenantId: string, userId: string): Promise<void> => {
  await adminPool.db.insert(t.organizationMember).values({
    organizationMemberId: randomUUID(),
    tenantId,
    userId,
    role: 'owner',
  })
}

const cookieOf = (setCookie: string | string[] | undefined): string =>
  Array.isArray(setCookie) ? setCookie.join('; ') : (setCookie ?? '')

const signUpAndLogin = async (email: string, name: string): Promise<{ userId: string; cookie: string }> => {
  const userId = await createVerifierUser(adminPool.db, { email, name, password: PASSWORD })
  const res = await app.inject({
    method: 'POST',
    url: '/v1/auth/verifier/sign-in/email',
    body: { email, password: PASSWORD },
  })
  expect(res.statusCode).toBe(200)
  return { userId, cookie: cookieOf(res.headers['set-cookie']) }
}

afterAll(async () => {
  await app.close()
  redis.disconnect()
  await adminPool.end()
  await appPool.end()
  await testRedis.stop()
  await db.stop()
})

describe('AuthorizationService — matriz de estados comerciais', () => {
  it('bloqueia onboarding pendente', async () => {
    const tenantId = await operationalTenant('authz-onboarding-pending')
    await setOnboarding(tenantId, 'pending')

    const result = await authorization.checkOperationalAccess(tenantId)
    expect(result).toMatchObject({
      authorized: false,
      blockedReason: 'ONBOARDING_INCOMPLETE',
      details: { onboardingStatus: 'pending' },
    })
  })

  it('bloqueia organização sem atribuição de plano', async () => {
    const tenantId = await bareTenant('authz-no-assignment')
    await setOnboarding(tenantId, 'completed')

    const result = await authorization.checkOperationalAccess(tenantId)
    expect(result).toMatchObject({
      authorized: false,
      blockedReason: 'PLAN_ASSIGNMENT_REQUIRED',
      details: { hasAssignment: false },
    })
  })

  it('bloqueia quando os termos não foram aceitos', async () => {
    const tenantId = await operationalTenant('authz-no-terms')
    await clearTerms(tenantId)

    const result = await authorization.checkOperationalAccess(tenantId)
    expect(result).toMatchObject({
      authorized: false,
      blockedReason: 'TERMS_ACCEPTANCE_REQUIRED',
      details: { hasAssignment: true },
    })
  })

  it('bloqueia quando não existe assinatura para o plano atribuído', async () => {
    const tenantId = await operationalTenant('authz-no-subscription')
    await deleteSubscriptions(tenantId)

    const result = await authorization.checkOperationalAccess(tenantId)
    expect(result).toMatchObject({
      authorized: false,
      blockedReason: 'SUBSCRIPTION_NOT_FOUND',
      details: { hasAssignment: true },
    })
  })

  it.each([
    ['incomplete', 'SUBSCRIPTION_INCOMPLETE'],
    ['past_due', 'SUBSCRIPTION_PAST_DUE'],
    ['paused', 'SUBSCRIPTION_PAUSED'],
    ['unpaid', 'SUBSCRIPTION_UNPAID'],
    ['canceled', 'SUBSCRIPTION_CANCELED'],
    ['incomplete_expired', 'SUBSCRIPTION_INCOMPLETE_EXPIRED'],
  ] as const)('bloqueia assinatura com status %s (%s)', async (status, blockedReason) => {
    const tenantId = await operationalTenant(`authz-status-${status}`)
    await setSubscriptionStatus(tenantId, status)

    const result = await authorization.checkOperationalAccess(tenantId)
    expect(result).toMatchObject({
      authorized: false,
      blockedReason,
      details: { hasAssignment: true, hasSubscription: true, subscriptionStatus: status },
    })
  })

  it.each(['active', 'trialing'] as const)('autoriza assinatura %s vinculada ao provider', async (status) => {
    const tenantId = await operationalTenant(`authz-effective-${status}`)
    await setSubscriptionStatus(tenantId, status)

    const result = await authorization.checkOperationalAccess(tenantId)
    expect(result.authorized).toBe(true)
    expect(result.blockedReason).toBeNull()
    expect(result.details).toMatchObject({ hasAssignment: true, hasSubscription: true })
  })

  it('não autoriza assinatura efetiva sem vínculo com o provider', async () => {
    const tenantId = await operationalTenant('authz-no-provider-id')
    await clearProviderSubscriptionId(tenantId)

    const result = await authorization.checkOperationalAccess(tenantId)
    expect(result.authorized).toBe(false)
    expect(result.blockedReason).toBe('SUBSCRIPTION_NOT_FOUND')
  })

  it('bloqueia contratação em andamento', async () => {
    const tenantId = await operationalTenant('authz-contracting')
    await insertBillingOperation(tenantId, { status: 'in_progress' })

    const result = await authorization.checkOperationalAccess(tenantId)
    expect(result).toMatchObject({
      authorized: false,
      blockedReason: 'CONTRACTING_IN_PROGRESS',
      details: { hasAssignment: true, operationStatus: 'in_progress' },
    })
  })

  it('bloqueia contratação com resultado incerto aguardando reconciliação', async () => {
    const tenantId = await operationalTenant('authz-reconciliation')
    await insertBillingOperation(tenantId, { status: 'failed', failureClass: 'uncertain' })

    const result = await authorization.checkOperationalAccess(tenantId)
    expect(result).toMatchObject({
      authorized: false,
      blockedReason: 'CONTRACTING_IN_PROGRESS',
      details: { operationStatus: 'failed', operationFailureClass: 'uncertain' },
    })
  })

  it('exige aceite na versão vigente dos termos quando ela está configurada', async () => {
    const tenantId = await operationalTenant('authz-outdated-terms')
    await adminPool.db.update(t.tenant).set({ termsVersion: '0.9.0' }).where(eq(t.tenant.tenantId, tenantId))

    const result = await authorizationWithTerms.checkOperationalAccess(tenantId)
    expect(result).toMatchObject({
      authorized: false,
      blockedReason: 'TERMS_ACCEPTANCE_REQUIRED',
    })
  })

  it('não libera por outra assinatura ativa quando a vinculada à atribuição está pausada', async () => {
    const tenantId = await operationalTenant('authz-linked-subscription')
    const assignment = await activeAssignmentOf(tenantId)
    const now = new Date()

    // Segunda assinatura ativa no mesmo plano, não vinculada à atribuição.
    await adminPool.db.insert(t.tenantSubscription).values({
      id: randomUUID(),
      tenantId,
      planId: assignment.planId,
      periodStart: now,
      periodEnd: new Date(now.getTime() + 30 * 86_400_000),
      billingCycleAnchor: now,
      status: 'active',
      providerName: 'stripe',
      providerSubscriptionId: `test_sub_extra_${tenantId}`,
    })
    // Pausa somente a assinatura vinculada; a extra continua ativa.
    await adminPool.db
      .update(t.tenantSubscription)
      .set({ status: 'paused' })
      .where(eq(t.tenantSubscription.id, assignment.subscriptionId!))

    const result = await authorization.checkOperationalAccess(tenantId)
    expect(result).toMatchObject({
      authorized: false,
      blockedReason: 'SUBSCRIPTION_PAUSED',
      details: { subscriptionStatus: 'paused' },
    })
  })

  it('isola tenants: assinatura de um tenant não autoriza outro', async () => {
    const authorizedTenant = await operationalTenant('authz-isolation-ok')
    const blockedTenant = await operationalTenant('authz-isolation-blocked')
    await deleteSubscriptions(blockedTenant)

    const [authorizedResult, blockedResult] = await Promise.all([
      authorization.checkOperationalAccess(authorizedTenant),
      authorization.checkOperationalAccess(blockedTenant),
    ])

    expect(authorizedResult.authorized).toBe(true)
    expect(blockedResult).toMatchObject({
      authorized: false,
      blockedReason: 'SUBSCRIPTION_NOT_FOUND',
    })
  })
})

describe('rotas operacionais — sessão de usuário', () => {
  let operationalTenantId: string
  let pendingTenantId: string
  let outdatedTermsTenantId: string
  let pastDueTenantId: string
  let cookie: string

  beforeAll(async () => {
    operationalTenantId = await operationalTenant('authz-http-session-ok')
    pendingTenantId = await operationalTenant('authz-http-session-pending')
    await setOnboarding(pendingTenantId, 'pending')

    outdatedTermsTenantId = await operationalTenant('authz-http-session-terms')
    // Organização Verifier real (a policy de UPDATE em tenant exige
    // type = 'organization'; o fixture padrão cria tenants técnicos de API).
    await adminPool.db
      .update(t.tenant)
      .set({ type: 'organization', termsVersion: '0.9.0' })
      .where(eq(t.tenant.tenantId, outdatedTermsTenantId))

    pastDueTenantId = await operationalTenant('authz-http-session-past-due')
    await setSubscriptionStatus(pastDueTenantId, 'past_due')
    // Sem vínculo com o provider o refresh do billing não reescreve o status.
    await clearProviderSubscriptionId(pastDueTenantId)

    const { userId, cookie: sessionCookie } = await signUpAndLogin(
      'authz-session@exemplo.com',
      'Authz Session',
    )
    cookie = sessionCookie
    await addMember(operationalTenantId, userId)
    await addMember(pendingTenantId, userId)
    await addMember(outdatedTermsTenantId, userId)
    await addMember(pastDueTenantId, userId)
  })

  it('permite rota operacional para organização autorizada', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/validations?tenantId=${operationalTenantId}`,
      headers: { cookie, origin: 'http://verifier.localhost:5174' },
    })
    expect(res.statusCode).toBe(200)
  })

  it('bloqueia rota operacional com onboarding pendente', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/validations?tenantId=${pendingTenantId}`,
      headers: { cookie, origin: 'http://verifier.localhost:5174' },
    })
    expect(res.statusCode).toBe(403)
    expect(res.json()).toMatchObject({ code: 'ONBOARDING_INCOMPLETE' })
  })

  it('mantém onboarding e billing acessíveis durante o bloqueio', async () => {
    const onboarding = await app.inject({
      method: 'GET',
      url: `/v1/organizations/${pendingTenantId}/onboarding`,
      headers: { cookie, origin: 'http://verifier.localhost:5174' },
    })
    expect(onboarding.statusCode).toBe(200)

    const billing = await app.inject({
      method: 'GET',
      url: `/v1/organizations/${pendingTenantId}/billing`,
      headers: { cookie, origin: 'http://verifier.localhost:5174' },
    })
    expect(billing.statusCode).toBe(200)
  })

  it('aplica a versão vigente dos termos também na rota operacional', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/validations?tenantId=${outdatedTermsTenantId}`,
      headers: { cookie, origin: 'http://verifier.localhost:5174' },
    })
    expect(res.statusCode).toBe(403)
    expect(res.json()).toMatchObject({ code: 'TERMS_ACCEPTANCE_REQUIRED' })
  })

  it('renova o aceite de uma organização concluída e restaura o acesso operacional', async () => {
    const blocked = await app.inject({
      method: 'GET',
      url: `/v1/validations?tenantId=${outdatedTermsTenantId}`,
      headers: { cookie, origin: 'http://verifier.localhost:5174' },
    })
    expect(blocked.statusCode).toBe(403)
    expect(blocked.json()).toMatchObject({ code: 'TERMS_ACCEPTANCE_REQUIRED' })

    // O endpoint de aceite já existente também serve a renovação: a
    // organização continua concluída, apenas os termos são atualizados.
    const accepted = await app.inject({
      method: 'POST',
      url: `/v1/organizations/${outdatedTermsTenantId}/onboarding/complete`,
      headers: { cookie, origin: 'http://verifier.localhost:5174' },
      body: { termsVersion: '1.0.0' },
    })
    expect(accepted.statusCode).toBe(200)
    expect(accepted.json()).toMatchObject({
      onboardingStatus: 'completed',
      termsVersion: '1.0.0',
    })

    const authorized = await app.inject({
      method: 'GET',
      url: `/v1/validations?tenantId=${outdatedTermsTenantId}`,
      headers: { cookie, origin: 'http://verifier.localhost:5174' },
    })
    expect(authorized.statusCode).toBe(200)
  })

  it('billing state apresenta a mesma decisão do guard operacional', async () => {
    const billing = await app.inject({
      method: 'GET',
      url: `/v1/organizations/${pastDueTenantId}/billing`,
      headers: { cookie, origin: 'http://verifier.localhost:5174' },
    })
    expect(billing.statusCode).toBe(200)
    expect(billing.json()).toMatchObject({
      onboardingStatus: 'completed',
      accessAuthorized: false,
      blockedReason: 'SUBSCRIPTION_PAST_DUE',
    })

    const operational = await app.inject({
      method: 'GET',
      url: `/v1/validations?tenantId=${pastDueTenantId}`,
      headers: { cookie, origin: 'http://verifier.localhost:5174' },
    })
    expect(operational.statusCode).toBe(403)
    expect(operational.json()).toMatchObject({ code: 'SUBSCRIPTION_PAST_DUE' })
  })

  it('export de lote aceita tenantId na query da sessão', async () => {
    const withTenant = await app.inject({
      method: 'GET',
      url: `/v1/batches/${randomUUID()}/export?tenantId=${operationalTenantId}`,
      headers: { cookie, origin: 'http://verifier.localhost:5174' },
    })
    // 404 (lote inexistente) e não 400: o tenantId sobrevive à validação da
    // querystring e o guard resolve a organização da sessão.
    expect(withTenant.statusCode).toBe(404)

    const withoutTenant = await app.inject({
      method: 'GET',
      url: `/v1/batches/${randomUUID()}/export`,
      headers: { cookie, origin: 'http://verifier.localhost:5174' },
    })
    expect(withoutTenant.statusCode).toBe(400)
    expect(withoutTenant.json()).toMatchObject({ code: 'MISSING_TENANT_ID' })
  })
})

describe('rotas operacionais — credencial M2M', () => {
  let operationalTenantId: string
  let pendingTenantId: string
  let operationalKey: string
  let pendingKey: string

  beforeAll(async () => {
    operationalTenantId = await operationalTenant('authz-http-m2m-ok')
    pendingTenantId = await operationalTenant('authz-http-m2m-pending')
    await setOnboarding(pendingTenantId, 'pending')

    operationalKey = (await createApiKey(adminPool.db, operationalTenantId, PEPPER)).plaintext
    pendingKey = (await createApiKey(adminPool.db, pendingTenantId, PEPPER)).plaintext
  })

  it('aplica a mesma política para credencial M2M autorizada', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/validations?tenantId=${operationalTenantId}`,
      headers: { authorization: `Bearer ${operationalKey}` },
    })
    expect(res.statusCode).toBe(200)
  })

  it('aplica a mesma política para credencial M2M bloqueada', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/validations?tenantId=${pendingTenantId}`,
      headers: { authorization: `Bearer ${pendingKey}` },
    })
    expect(res.statusCode).toBe(403)
    expect(res.json()).toMatchObject({ code: 'ONBOARDING_INCOMPLETE' })
  })

  it('não permite que uma credencial consulte o tenant de outra', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/validations?tenantId=${operationalTenantId}`,
      headers: { authorization: `Bearer ${pendingKey}` },
    })
    expect(res.statusCode).toBe(403)
    expect(res.json()).toMatchObject({ code: 'FORBIDDEN' })
  })
})
