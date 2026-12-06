import { randomUUID } from 'node:crypto'
import { createDbPool, runMigrations, sql } from '@comprova/db'
import { createLogger, createMetrics } from '@comprova/observability'
import { ProviderRegistry, type BillingProvider, type ProviderSubscription } from '@comprova/billing-core'
import { createVerifierUser, startTestDb, startTestRedis, TEST_APP_DB_PASSWORD } from '@comprova/testing'
import Redis from 'ioredis'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'

const db = await startTestDb()
await runMigrations({ adminUrl: db.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
const adminPool = createDbPool(db.adminUrl)
const testRedis = await startTestRedis()
const redis = new Redis(testRedis.url)
const appPool = createDbPool(db.appUrl)
const fakeSubscriptions = new Map<string, ProviderSubscription>()
const fakeProvider = {
  name: 'stripe',
  supportedCurrencies: ['BRL', 'USD', 'EUR'],
  supportedIntervals: ['month', 'year'],
  supportedPaymentMethods: ['card'],
  createCustomer: async () => ({ id: 'cus_wizard_billing' }),
  updateCustomer: async () => undefined,
  getPaymentMethod: async (id: string) => ({ id, type: 'card', customerId: null }),
  attachPaymentMethod: async () => undefined,
  createSubscription: async (input: { idempotencyKey?: string; customerId: string; priceId: string }) => {
    const subscription: ProviderSubscription = {
      id: `sub_${input.idempotencyKey}`,
      customerId: input.customerId,
      priceId: input.priceId,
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
    }
    fakeSubscriptions.set(subscription.id, subscription)
    return subscription
  },
  getSubscription: async (id: string) => fakeSubscriptions.get(id) ?? null,
} as unknown as BillingProvider
const providerRegistry = new ProviderRegistry()
providerRegistry.register(fakeProvider)
const app = await buildApp({
  config: {
    DATABASE_URL: db.appUrl,
    REDIS_URL: testRedis.url,
    API_KEY_PEPPER: 'test-pepper-onboarding-wizard',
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

const PLAN_ID = randomUUID()
const TENANT_ID = randomUUID()
const PASSWORD = 'SenhaForte123!'
let ownerId: string
let memberId: string
let outsiderCookie: string
let ownerCookie: string
let memberCookie: string

const cookieOf = (setCookie: string | string[] | undefined): string =>
  Array.isArray(setCookie) ? setCookie.join('; ') : (setCookie ?? '')

const signUp = async (email: string, name: string): Promise<string> =>
  createVerifierUser(adminPool.db, { email, password: PASSWORD, name })

const login = async (email: string): Promise<string> => {
  const res = await app.inject({
    method: 'POST',
    url: '/v1/auth/verifier/sign-in/email',
    body: { email, password: PASSWORD },
  })
  expect(res.statusCode).toBe(200)
  return cookieOf(res.headers['set-cookie'])
}

type Session = 'owner' | 'member' | 'outsider' | 'none'
const request = (method: string, url: string, session: Session = 'owner', body?: unknown) =>
  app.inject({
    method,
    url,
    body: body as Record<string, unknown> | undefined,
    headers:
      session === 'none'
        ? {}
        : {
            cookie: session === 'owner' ? ownerCookie : session === 'member' ? memberCookie : outsiderCookie,
            origin: 'http://verifier.localhost:5174',
          },
  })

const snapshot = {
  version: 1,
  planName: 'Plano Pro',
  planSlug: 'plano-pro',
  billingModel: 'postpaid',
  currency: 'BRL',
  planMonthlyPriceMicros: 149_900_000,
  agreedPriceMicros: 149_900_000,
  includedValidations: 100,
  includedCredentials: 0,
  pricePerValidationMicros: 20_000,
  pricePerCredentialMicros: 0,
  maxValidationsPerMonth: null,
  maxCredentialsPerMonth: null,
  maxApiKeys: null,
  maxWebhooks: null,
  features: { validations: true },
  interval: 'month',
  intervalCount: 1,
  trialPeriodDays: 14,
  services: [],
}

beforeAll(async () => {
  ownerId = await signUp('wizard-owner@exemplo.com', 'Owner')
  memberId = await signUp('wizard-member@exemplo.com', 'Member')
  await signUp('wizard-outsider@exemplo.com', 'Outsider')
  ownerCookie = await login('wizard-owner@exemplo.com')
  memberCookie = await login('wizard-member@exemplo.com')
  outsiderCookie = await login('wizard-outsider@exemplo.com')

  await adminPool.db.execute(sql`
    INSERT INTO billing_plan (
      plan_id, name, slug, description, billing_model, monthly_price_micros, currency, features,
      provider_name, provider_product_id, provider_price_id, interval, interval_count, trial_period_days,
      status, is_active
    ) VALUES (
      ${PLAN_ID}, 'Plano Pro', 'plano-pro', 'Plano para onboarding', 'postpaid', 149900000, 'BRL', '{}',
      'stripe', 'prod_pro', 'price_pro', 'month', 1, 14, 'active', true
    )
  `)
  await adminPool.db.execute(sql`
    INSERT INTO tenant (tenant_id, name, legal_name, document, type, status, onboarding_status, onboarding_step)
    VALUES
      (${TENANT_ID}, 'Empresa Wizard', 'Empresa Wizard Ltda', '12345678000199', 'organization', 'active', 'pending', 'company')
  `)
  await adminPool.db.execute(sql`
    INSERT INTO organization_member (organization_member_id, tenant_id, user_id, role)
    VALUES
      (${randomUUID()}, ${TENANT_ID}, ${ownerId}, 'owner'),
      (${randomUUID()}, ${TENANT_ID}, ${memberId}, 'member')
  `)
  await adminPool.db.execute(sql`
    INSERT INTO tenant_plan_assignment (
      tenant_id, plan_id, agreed_price_micros, currency, commercial_snapshot, source, provider_sync_status
    ) VALUES (${TENANT_ID}, ${PLAN_ID}, 149900000, 'BRL', ${JSON.stringify(snapshot)}, 'admin', 'pending')
  `)
})

const makeOrganization = async (options: {
  name?: string
  step?: 'company' | 'presence' | 'members' | 'review' | 'billing'
  websiteUrl?: string | null
  onboardingStatus?: 'pending' | 'completed'
  withAssignment?: boolean
}): Promise<string> => {
  const tenantId = randomUUID()
  await adminPool.db.execute(sql`
    INSERT INTO tenant (tenant_id, name, legal_name, document, type, status, onboarding_status, onboarding_step, website_url)
    VALUES (
      ${tenantId}, ${options.name ?? 'Empresa Wizard'}, 'Empresa Wizard Ltda', '12345678000199',
      'organization', 'active', ${options.onboardingStatus ?? 'pending'}, ${options.step ?? 'company'},
      ${options.websiteUrl ?? null}
    )
  `)
  await adminPool.db.execute(sql`
    INSERT INTO organization_member (organization_member_id, tenant_id, user_id, role)
    VALUES (${randomUUID()}, ${tenantId}, ${ownerId}, 'owner')
  `)
  if (options.withAssignment !== false) {
    await adminPool.db.execute(sql`
      INSERT INTO tenant_plan_assignment (
        tenant_id, plan_id, agreed_price_micros, currency, commercial_snapshot, source, provider_sync_status
      ) VALUES (${tenantId}, ${PLAN_ID}, 149900000, 'BRL', ${JSON.stringify(snapshot)}, 'admin', 'pending')
    `)
  }
  return tenantId
}

afterAll(async () => {
  await app.close()
  redis.disconnect()
  await adminPool.end()
  await appPool.end()
  await testRedis.stop()
  await db.stop()
})

describe('Verifier onboarding wizard', () => {
  it('carrega dados pré-preenchidos, membros e plano somente leitura', async () => {
    const res = await request('GET', `/v1/organizations/${TENANT_ID}/onboarding`)
    expect(res.statusCode).toBe(200)
    const body = res.json() as {
      organization: { name: string; onboardingStatus: string; onboardingStep: string; role: string }
      assignment: { name: string; agreedPriceMicros: number; createdByAdmin?: unknown }
      members: unknown[]
      invitations: unknown[]
      subscription: unknown
    }
    expect(body.organization).toMatchObject({
      name: 'Empresa Wizard',
      onboardingStatus: 'pending',
      onboardingStep: 'company',
      role: 'owner',
    })
    expect(body.assignment.name).toBe('Plano Pro')
    expect(body.assignment.agreedPriceMicros).toBe(149_900_000)
    expect(body.assignment.createdByAdmin).toBeUndefined()
    expect(body.members).toHaveLength(2)
    expect(body.invitations).toHaveLength(0)
    expect(body.subscription).toBeNull()
  })

  it('exige sessão e membership para consultar o onboarding', async () => {
    expect((await request('GET', `/v1/organizations/${TENANT_ID}/onboarding`, 'none')).statusCode).toBe(401)
    expect((await request('GET', `/v1/organizations/${TENANT_ID}/onboarding`, 'outsider')).statusCode).toBe(
      403,
    )
  })

  it('atualiza somente dados empresariais permitidos pelo owner', async () => {
    const tenantId = await makeOrganization({ name: 'Empresa Editável' })
    const res = await request('PATCH', `/v1/organizations/${tenantId}`, 'owner', {
      name: 'Empresa Wizard Atualizada',
      legalName: 'Empresa Wizard Atualizada Ltda',
      document: '98765432000188',
      status: 'inactive',
      onboardingStatus: 'completed',
      planId: randomUUID(),
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { name: string; status: string; onboardingStatus: string }
    expect(body.name).toBe('Empresa Wizard Atualizada')
    expect(body.status).toBe('active')
    expect(body.onboardingStatus).toBe('pending')
  })

  it('bloqueia edição de empresa, site e progresso por membro sem papel owner', async () => {
    expect(
      (await request('PATCH', `/v1/organizations/${TENANT_ID}`, 'member', { name: 'Inválido' })).statusCode,
    ).toBe(403)
    expect(
      (
        await request('PUT', `/v1/organizations/${TENANT_ID}/website`, 'member', {
          websiteUrl: 'https://empresa.test',
        })
      ).statusCode,
    ).toBe(403)
    expect(
      (
        await request('POST', `/v1/organizations/${TENANT_ID}/onboarding/step`, 'member', {
          step: 'presence',
        })
      ).statusCode,
    ).toBe(403)
  })

  it('salva a presença digital e recupera ao retomar; rejeita URL inválida', async () => {
    const tenantId = await makeOrganization({ name: 'Empresa Site' })
    const invalid = await request('PUT', `/v1/organizations/${tenantId}/website`, 'owner', {
      websiteUrl: 'ftp://empresa.test',
    })
    expect(invalid.statusCode).toBe(400)

    const saved = await request('PUT', `/v1/organizations/${tenantId}/website`, 'owner', {
      websiteUrl: 'https://empresa.test',
    })
    expect(saved.statusCode).toBe(200)

    const resumed = await request('GET', `/v1/organizations/${tenantId}/onboarding`)
    expect((resumed.json() as { organization: { websiteUrl: string } }).organization.websiteUrl).toBe(
      'https://empresa.test',
    )
  })

  it('lista convites pendentes sem expor token ou hash', async () => {
    const tenantId = await makeOrganization({ name: 'Empresa Convites' })
    await adminPool.db.execute(sql`
      INSERT INTO organization_member (organization_member_id, tenant_id, user_id, role)
      VALUES (${randomUUID()}, ${tenantId}, ${memberId}, 'member')
    `)
    const created = await request('POST', `/v1/organizations/${tenantId}/invitations`, 'owner', {
      email: 'convidado-wizard@exemplo.com',
      role: 'admin',
    })
    expect(created.statusCode).toBe(201)
    expect((created.json() as { token: string }).token).toBeDefined()

    const res = await request('GET', `/v1/organizations/${tenantId}/invitations`)
    expect(res.statusCode).toBe(200)
    const invitations = res.json() as Array<Record<string, unknown>>
    expect(invitations).toHaveLength(1)
    expect(invitations[0]).toMatchObject({ email: 'convidado-wizard@exemplo.com', role: 'admin' })
    expect(invitations[0]!.token).toBeUndefined()
    expect(invitations[0]!.tokenHash).toBeUndefined()

    expect((await request('GET', `/v1/organizations/${tenantId}/invitations`, 'member')).statusCode).toBe(403)
    const memberState = await request('GET', `/v1/organizations/${tenantId}/onboarding`, 'member')
    expect((memberState.json() as { invitations: unknown[] }).invitations).toHaveLength(0)
  })

  it('persiste progresso etapa a etapa sem concluir onboarding nem criar assinatura', async () => {
    const tenantId = await makeOrganization({ name: 'Empresa Progresso' })
    expect(
      (
        await request('POST', `/v1/organizations/${tenantId}/onboarding/step`, 'owner', {
          step: 'review',
        })
      ).statusCode,
    ).toBe(409)

    await request('PUT', `/v1/organizations/${tenantId}/website`, 'owner', {
      websiteUrl: 'https://progresso.test',
    })
    for (const step of ['presence', 'members', 'review', 'billing'] as const) {
      const res = await request('POST', `/v1/organizations/${tenantId}/onboarding/step`, 'owner', { step })
      expect(res.statusCode).toBe(200)
      expect((res.json() as { onboardingStep: string; onboardingStatus: string }).onboardingStep).toBe(step)
      expect((res.json() as { onboardingStatus: string }).onboardingStatus).toBe('pending')
    }

    const subscriptions = await adminPool.db.execute(sql`
      SELECT subscription_id FROM tenant_subscription WHERE tenant_id = ${tenantId}
    `)
    expect(subscriptions).toHaveLength(0)
    const provider = await adminPool.db.execute<{ provider_name: string | null }>(sql`
      SELECT provider_name FROM tenant WHERE tenant_id = ${tenantId}
    `)
    expect(provider[0]!.provider_name).toBeNull()

    const back = await request('POST', `/v1/organizations/${tenantId}/onboarding/step`, 'owner', {
      step: 'company',
    })
    expect(back.statusCode).toBe(200)
  })

  it('exige site antes de avançar da presença digital', async () => {
    const tenantId = randomUUID()
    await adminPool.db.execute(sql`
      INSERT INTO tenant (tenant_id, name, type, onboarding_status, onboarding_step)
      VALUES (${tenantId}, 'Empresa Sem Site', 'organization', 'pending', 'presence')
    `)
    await adminPool.db.execute(sql`
      INSERT INTO organization_member (organization_member_id, tenant_id, user_id, role)
      VALUES (${randomUUID()}, ${tenantId}, ${ownerId}, 'owner')
    `)
    const res = await request('POST', `/v1/organizations/${tenantId}/onboarding/step`, 'owner', {
      step: 'members',
    })
    expect(res.statusCode).toBe(409)
    expect(res.json()).toMatchObject({ code: 'WEBSITE_REQUIRED' })
  })

  it('permite chegar à contratação sem plano, mas mantém a contratação bloqueada', async () => {
    const tenantId = await makeOrganization({ name: 'Empresa Sem Plano', withAssignment: false })
    await request('PUT', `/v1/organizations/${tenantId}/website`, 'owner', {
      websiteUrl: 'https://semplano.test',
    })
    for (const step of ['presence', 'members', 'review'] as const) {
      expect(
        (
          await request('POST', `/v1/organizations/${tenantId}/onboarding/step`, 'owner', {
            step,
          })
        ).statusCode,
      ).toBe(200)
    }
    const res = await request('POST', `/v1/organizations/${tenantId}/onboarding/step`, 'owner', {
      step: 'billing',
    })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ onboardingStep: 'billing', onboardingStatus: 'pending' })

    const state = await request('GET', `/v1/organizations/${tenantId}/onboarding`)
    expect(state.statusCode).toBe(200)
    expect((state.json() as { assignment: unknown }).assignment).toBeNull()
  })

  it('permite ao owner aceitar termos sem plano e mantém o onboarding pendente', async () => {
    const tenantId = await makeOrganization({ name: 'Empresa Sem Plano e Termos', withAssignment: false })
    const accepted = await request('POST', `/v1/organizations/${tenantId}/onboarding/complete`, 'owner', {
      termsVersion: '1.0.0',
    })

    expect(accepted.statusCode).toBe(200)
    expect(accepted.json()).toMatchObject({
      onboardingStatus: 'pending',
      termsAcceptedBy: ownerId,
      termsVersion: '1.0.0',
      termsDocumentHash: 'sha256:abc123def456',
    })
    expect((accepted.json() as { termsAcceptedAt: string | null }).termsAcceptedAt).not.toBeNull()

    const resumed = await request('GET', `/v1/organizations/${tenantId}/onboarding`)
    expect(
      (resumed.json() as { organization: { termsAcceptedAt: string | null } }).organization.termsAcceptedAt,
    ).not.toBeNull()
  })

  it('bloqueia operações com onboarding pendente e exige termos + assinatura ativa após onboarding concluído', async () => {
    const tenantId = await makeOrganization({ name: 'Empresa Operacional' })
    const pending = await request('GET', `/v1/validations?tenantId=${tenantId}`)
    expect(pending.statusCode).toBe(403)
    expect(pending.json()).toMatchObject({ code: 'ONBOARDING_INCOMPLETE' })

    await adminPool.db.execute(sql`
      UPDATE tenant SET onboarding_status = 'completed' WHERE tenant_id = ${tenantId}
    `)
    // Onboarding concluído e plano atribuído, mas sem aceite de termos.
    const noTerms = await request('GET', `/v1/validations?tenantId=${tenantId}`)
    expect(noTerms.statusCode).toBe(403)
    expect(noTerms.json()).toMatchObject({ code: 'TERMS_ACCEPTANCE_REQUIRED' })

    await adminPool.db.execute(sql`
      UPDATE tenant
      SET terms_accepted_at = now(),
          terms_accepted_by = ${ownerId},
          terms_version = '1.0.0',
          terms_document_hash = 'sha256:abc123def456'
      WHERE tenant_id = ${tenantId}
    `)
    // Termos aceitos e plano atribuído, mas ainda sem assinatura contratada.
    const noSubscription = await request('GET', `/v1/validations?tenantId=${tenantId}`)
    expect(noSubscription.statusCode).toBe(403)
    expect(noSubscription.json()).toMatchObject({ code: 'SUBSCRIPTION_NOT_FOUND' })
  })

  it('owner contrata com a atribuição vigente, conclui o onboarding e não duplica no replay', async () => {
    const tenantId = await makeOrganization({ name: 'Empresa Billing', step: 'billing' })
    await adminPool.db.execute(sql`
      UPDATE tenant
      SET website_url = 'https://billing.test',
          terms_accepted_at = now(),
          terms_accepted_by = ${ownerId},
          terms_version = '1.0.0',
          terms_document_hash = 'sha256:abc123def456'
      WHERE tenant_id = ${tenantId}
    `)

    const onboarding = await request('GET', `/v1/organizations/${tenantId}/onboarding`)
    const assignmentId = (onboarding.json() as { assignment: { assignmentId: string } }).assignment
      .assignmentId
    const body = {
      expectedAssignmentId: assignmentId,
      paymentMethodId: 'pm_wizard_test',
      idempotencyKey: 'billing-wizard-replay-001',
      billingContact: {
        email: 'billing@empresa.test',
        companyName: 'Empresa Wizard Ltda',
        taxId: '12345678000199',
        address: { street: 'Rua Teste, 1', city: 'São Paulo', state: 'SP', zip: '01000000' },
      },
    }

    const activated = await request('POST', `/v1/organizations/${tenantId}/billing/activate`, 'owner', body)
    expect(activated.statusCode).toBe(200)
    expect(activated.json()).toMatchObject({
      accessAuthorized: true,
      onboardingStatus: 'completed',
      subscription: { status: 'active' },
    })

    const replay = await request('POST', `/v1/organizations/${tenantId}/billing/activate`, 'owner', body)
    expect(replay.statusCode).toBe(200)
    expect(fakeSubscriptions.size).toBe(1)

    const operational = await adminPool.db.execute<{ onboarding_status: string }>(sql`
      SELECT onboarding_status FROM tenant WHERE tenant_id = ${tenantId}
    `)
    expect(operational[0]!.onboarding_status).toBe('completed')
  })

  it('membro pode consultar a contratação, mas não pode iniciá-la', async () => {
    const tenantId = await makeOrganization({ name: 'Empresa Billing Membro', step: 'billing' })
    await adminPool.db.execute(sql`
      UPDATE tenant
      SET terms_accepted_at = now(), terms_accepted_by = ${ownerId}, terms_version = '1.0.0'
      WHERE tenant_id = ${tenantId}
    `)
    await adminPool.db.execute(sql`
      INSERT INTO organization_member (organization_member_id, tenant_id, user_id, role)
      VALUES (${randomUUID()}, ${tenantId}, ${memberId}, 'member')
    `)
    const onboarding = await request('GET', `/v1/organizations/${tenantId}/onboarding`, 'member')
    const assignmentId = (onboarding.json() as { assignment: { assignmentId: string } }).assignment
      .assignmentId
    const response = await request('POST', `/v1/organizations/${tenantId}/billing/activate`, 'member', {
      expectedAssignmentId: assignmentId,
      paymentMethodId: 'pm_wizard_member',
      idempotencyKey: 'billing-wizard-member-001',
      billingContact: {
        email: 'billing@empresa.test',
        companyName: 'Empresa',
        taxId: '12345678000199',
        address: { street: 'Rua Teste, 1', city: 'São Paulo', state: 'SP', zip: '01000000' },
      },
    })
    expect(response.statusCode).toBe(403)
  })

  it('não permite avançar progresso quando o onboarding já está concluído', async () => {
    const tenantId = await makeOrganization({ name: 'Empresa Concluída', onboardingStatus: 'completed' })
    const res = await request('POST', `/v1/organizations/${tenantId}/onboarding/step`, 'owner', {
      step: 'company',
    })
    expect(res.statusCode).toBe(409)
    expect(res.json()).toMatchObject({ code: 'ONBOARDING_COMPLETED' })
  })
})
