import { randomUUID } from 'node:crypto'
import { hashPassword } from 'better-auth/crypto'
import Redis from 'ioredis'
import { afterAll, describe, expect, it } from 'vitest'
import { createLogger, createMetrics } from '@comprova/observability'
import { and, createDbPool, eq, runMigrations, sql } from '@comprova/db'
import * as t from '@comprova/db'
import { createVerifierUser, startTestDb, startTestRedis, TEST_APP_DB_PASSWORD } from '@comprova/testing'
import { makeAssignmentService } from '@comprova/billing-core'
import { buildApp } from '../src/app.js'
import type { AdminPlanAssignment } from '../src/modules/admin-organizations/admin-organizations.schema.js'

const PLAN_PRO = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const PLAN_BASIC = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const PLAN_ARCHIVED = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
const SERVICE_ID = 'abababab-abab-4bab-8bab-abababababab'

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
    id: PLAN_PRO,
    name: 'Plano Pro',
    slug: 'plano-pro',
    billingModel: 'postpaid',
    monthlyPriceMicros: 149_900_000,
    includedValidations: 100,
    currency: 'BRL',
    features: { validationsIncluded: 100, debitMode: 'grace' },
    providerName: 'stripe',
    providerProductId: 'prod_pro',
    providerPriceId: 'price_pro',
    interval: 'month',
    intervalCount: 1,
    status: 'active',
    isActive: true,
  },
  {
    id: PLAN_BASIC,
    name: 'Plano Basic',
    slug: 'plano-basic',
    billingModel: 'postpaid',
    monthlyPriceMicros: 49_900_000,
    includedValidations: 10,
    currency: 'BRL',
    features: { validationsIncluded: 10, debitMode: 'strict' },
    providerName: 'stripe',
    providerProductId: 'prod_basic',
    providerPriceId: 'price_basic',
    interval: 'month',
    intervalCount: 1,
    status: 'active',
    isActive: true,
  },
  {
    id: PLAN_ARCHIVED,
    name: 'Plano Arquivado',
    slug: 'plano-arquivado',
    billingModel: 'postpaid',
    monthlyPriceMicros: 1_000_000,
    currency: 'BRL',
    features: {},
    providerName: 'stripe',
    providerProductId: 'prod_archived',
    providerPriceId: 'price_archived',
    status: 'archived',
    isActive: false,
  },
])
await adminPool.db.insert(t.catalogService).values({
  id: SERVICE_ID,
  name: 'Validação de endereço',
  slug: 'validacao-endereco',
})
await adminPool.db.insert(t.billingPlanService).values({
  planId: PLAN_PRO,
  serviceId: SERVICE_ID,
  includedQuantity: 100,
  maxUsage: 200,
  config: { tier: 'gold' },
})

const config = {
  DATABASE_URL: testDb.appUrl,
  REDIS_URL: testRedis.url,
  API_KEY_PEPPER: 'test-pepper-plan-assignment',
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
  await testDb.stop()
})

const cookieOf = (setCookie: string | string[] | undefined): string =>
  Array.isArray(setCookie) ? setCookie.join('; ') : (setCookie ?? '')

const adminUserId = randomUUID()
const adminEmail = `admin-assignment-${Date.now()}@exemplo.com`
const adminPassword = 'SenhaForte123!'
await adminPool.db.execute(sql`
  INSERT INTO admin_user (id, name, email, email_verified, role)
  VALUES (${adminUserId}, 'Admin Assignment', ${adminEmail}, true, 'superadmin')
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

const verifierEmail = `verifier-assignment-${Date.now()}@exemplo.com`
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

type Session = 'admin' | 'verifier' | 'none'
type Method = 'GET' | 'POST' | 'PUT'

const inject = async (
  method: Method,
  url: string,
  session: Session = 'admin',
  body?: Record<string, unknown>,
) =>
  app.inject({
    method,
    url,
    ...(body === undefined ? {} : { body }),
    headers:
      session === 'admin'
        ? { cookie: adminCookie, origin: 'http://admin.localhost:5173' }
        : session === 'verifier'
          ? { cookie: verifierCookie, origin: 'http://verifier.localhost:5174' }
          : {},
  })

const assignmentPath = (tenantId: string) => `/v1/admin/organizations/${tenantId}/plan-assignment`

const createTenant = async (name = 'Tenant Assignment'): Promise<string> => {
  const tenantId = randomUUID()
  await adminPool.db.insert(t.tenant).values({ tenantId, name })
  return tenantId
}

const assign = async (tenantId: string, planId = PLAN_PRO) => {
  const response = await inject('POST', assignmentPath(tenantId), 'admin', {
    planId,
    reason: 'Atribuição de teste',
  })
  expect(response.statusCode).toBe(201)
  return (response.json() as { assignment: AdminPlanAssignment }).assignment
}

const replace = (tenantId: string, expectedAssignmentId: string, planId = PLAN_BASIC) =>
  inject('PUT', assignmentPath(tenantId), 'admin', {
    planId,
    expectedAssignmentId,
    reason: 'Substituição de teste',
  })

const insertSubscription = async (
  tenantId: string,
  status: t.TenantSubscription['status'],
  planId = PLAN_PRO,
): Promise<string> => {
  const id = randomUUID()
  await adminPool.db.insert(t.tenantSubscription).values({
    id,
    tenantId,
    planId,
    status,
    periodStart: new Date('2026-01-01T00:00:00Z'),
    periodEnd: new Date('2026-02-01T00:00:00Z'),
    billingCycleAnchor: new Date('2026-01-01T00:00:00Z'),
    agreedPriceMicros: 123_000_000,
    currency: 'BRL',
  })
  return id
}

const activeAssignments = async (tenantId: string) =>
  adminPool.db
    .select()
    .from(t.tenantPlanAssignment)
    .where(and(eq(t.tenantPlanAssignment.tenantId, tenantId), sql`${t.tenantPlanAssignment.endedAt} IS NULL`))

describe('Tenant plan assignment API e domínio', () => {
  it('exige sessão administrativa e payload válido', async () => {
    const tenantId = await createTenant()
    expect((await inject('GET', assignmentPath(tenantId), 'none')).statusCode).toBe(401)
    expect((await inject('GET', assignmentPath(tenantId), 'verifier')).statusCode).toBe(403)
    expect((await inject('POST', assignmentPath(tenantId), 'admin', { planId: 'invalid' })).statusCode).toBe(
      400,
    )
    const empty = await inject('GET', assignmentPath(tenantId))
    expect(empty.statusCode).toBe(200)
    expect(empty.json()).toEqual({ assignment: null })
  })

  it('cria a primeira atribuição sem subscription e registra snapshot, autor e auditoria', async () => {
    const tenantId = await createTenant()
    const assignment = await assign(tenantId)
    expect(assignment.plan.id).toBe(PLAN_PRO)
    expect(assignment.createdByAdmin).toMatchObject({ id: adminUserId, name: 'Admin Assignment' })
    expect(assignment.commercialSnapshot).toMatchObject({
      version: 2,
      planName: 'Plano Pro',
      planMonthlyPriceMicros: 149_900_000,
      agreedPriceMicros: 149_900_000,
    })
    expect(assignment.commercialSnapshot.services).toEqual([
      expect.objectContaining({ serviceId: SERVICE_ID, includedQuantity: 100, maxUsage: 200 }),
    ])

    const current = await inject('GET', assignmentPath(tenantId))
    expect(current.statusCode).toBe(200)
    expect(current.json().assignment.assignmentId).toBe(assignment.assignmentId)
    const history = await inject('GET', `${assignmentPath(tenantId)}/history`)
    expect(history.json().history).toHaveLength(1)
    const subscriptions = await adminPool.db
      .select()
      .from(t.tenantSubscription)
      .where(eq(t.tenantSubscription.tenantId, tenantId))
    expect(subscriptions).toHaveLength(0)
    const audits = await adminPool.db
      .select()
      .from(t.auditLog)
      .where(eq(t.auditLog.targetId, assignment.assignmentId))
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({ actor: adminUserId, action: 'tenant_plan_assignment.created' })
  })

  it('substitui atomicamente, preserva histórico e mantém o snapshot antigo após edição do catálogo', async () => {
    const tenantId = await createTenant()
    const first = await assign(tenantId)
    const replacedResponse = await replace(tenantId, first.assignmentId)
    expect(replacedResponse.statusCode).toBe(200)
    const second = replacedResponse.json().assignment as AdminPlanAssignment
    expect(second.plan.id).toBe(PLAN_BASIC)

    await adminPool.db
      .update(t.billingPlan)
      .set({ name: 'Plano Pro alterado' })
      .where(eq(t.billingPlan.id, PLAN_PRO))
    const history = (await inject('GET', `${assignmentPath(tenantId)}/history`)).json()
      .history as AdminPlanAssignment[]
    expect(history).toHaveLength(2)
    expect(history.find((item) => item.assignmentId === first.assignmentId)).toMatchObject({
      status: 'superseded',
      endReason: 'admin_override',
      commercialSnapshot: { planName: 'Plano Pro' },
    })
    expect(history.find((item) => item.assignmentId === second.assignmentId)?.status).toBe('active')
    await adminPool.db.update(t.billingPlan).set({ name: 'Plano Pro' }).where(eq(t.billingPlan.id, PLAN_PRO))
  })

  it('rejeita tenant inexistente, plano inexistente e plano indisponível', async () => {
    const tenantId = await createTenant()
    const missingTenant = await inject('POST', assignmentPath(randomUUID()), 'admin', { planId: PLAN_PRO })
    expect(missingTenant.statusCode).toBe(404)
    expect(missingTenant.json().code).toBe('ORGANIZATION_NOT_FOUND')
    expect(
      (await inject('POST', assignmentPath(tenantId), 'admin', { planId: randomUUID() })).statusCode,
    ).toBe(404)
    const archived = await inject('POST', assignmentPath(tenantId), 'admin', { planId: PLAN_ARCHIVED })
    expect(archived.statusCode).toBe(409)
    expect(archived.json().code).toBe('PLAN_UNAVAILABLE')
    expect(await activeAssignments(tenantId)).toHaveLength(0)
  })

  it('retorna conflito para leitura obsoleta e preserva a atribuição quando a nova criação falha', async () => {
    const tenantId = await createTenant()
    const first = await assign(tenantId)
    const stale = await replace(tenantId, randomUUID())
    expect(stale.statusCode).toBe(409)
    expect(stale.json().code).toBe('ASSIGNMENT_CONFLICT')
    const failed = await replace(tenantId, first.assignmentId, randomUUID())
    expect(failed.statusCode).toBe(404)
    const current = await activeAssignments(tenantId)
    expect(current).toHaveLength(1)
    expect(current[0]).toMatchObject({ assignmentId: first.assignmentId, planId: PLAN_PRO, endedAt: null })
  })

  it.each(['active', 'trialing', 'past_due', 'paused', 'unpaid'] as const)(
    'bloqueia alteração isolada com assinatura efetiva %s',
    async (status) => {
      const tenantId = await createTenant()
      const assignment = await assign(tenantId)
      await insertSubscription(tenantId, status)
      const response = await replace(tenantId, assignment.assignmentId)
      expect(response.statusCode).toBe(409)
      expect(response.json().code).toBe('ASSIGNMENT_LOCKED')
      expect((await activeAssignments(tenantId))[0]!.assignmentId).toBe(assignment.assignmentId)
    },
  )

  it('bloqueia subscription incomplete e operação em andamento; libera somente após conclusão consistente', async () => {
    const incompleteTenant = await createTenant()
    const incompleteAssignment = await assign(incompleteTenant)
    await insertSubscription(incompleteTenant, 'incomplete')
    expect((await replace(incompleteTenant, incompleteAssignment.assignmentId)).statusCode).toBe(409)

    const operationTenant = await createTenant()
    const operationAssignment = await assign(operationTenant)
    const [operation] = await adminPool.db
      .insert(t.tenantBillingOperation)
      .values({
        tenantId: operationTenant,
        planId: PLAN_BASIC,
        assignmentId: operationAssignment.assignmentId,
        idempotencyKey: randomUUID(),
      })
      .returning()
    const locked = await replace(operationTenant, operationAssignment.assignmentId)
    expect(locked.statusCode).toBe(409)
    expect(locked.json().code).toBe('ASSIGNMENT_LOCKED')
    await adminPool.db
      .update(t.tenantBillingOperation)
      .set({ status: 'failed', failureClass: 'uncertain', completedAt: new Date() })
      .where(eq(t.tenantBillingOperation.operationId, operation!.operationId))
    expect((await replace(operationTenant, operationAssignment.assignmentId)).statusCode).toBe(409)
    await adminPool.db
      .update(t.tenantBillingOperation)
      .set({ reconciledAt: new Date() })
      .where(eq(t.tenantBillingOperation.operationId, operation!.operationId))
    expect((await replace(operationTenant, operationAssignment.assignmentId)).statusCode).toBe(200)
  })

  it.each(['canceled', 'incomplete_expired'] as const)(
    'permite nova substituição quando a subscription histórica está %s',
    async (status) => {
      const tenantId = await createTenant()
      const assignment = await assign(tenantId)
      await insertSubscription(tenantId, status)
      expect((await replace(tenantId, assignment.assignmentId)).statusCode).toBe(200)
    },
  )

  it('cancela pelo serviço com controle otimista e bloqueia cancelamento incompatível', async () => {
    const service = makeAssignmentService({ db: adminPool.db })
    const tenantId = await createTenant()
    const assignment = await assign(tenantId)
    const canceled = await service.cancelAssignment({
      tenantId,
      adminUserId,
      expectedAssignmentId: assignment.assignmentId,
      reason: 'Oferta cancelada antes da contratação',
    })
    expect(canceled.assignment.endReason).toBe('cancellation')
    expect(await service.getActiveAssignment(tenantId)).toBeNull()
    expect((await service.getAssignmentHistory(tenantId))[0]!.assignment.endReason).toBe('cancellation')

    const blockedTenant = await createTenant()
    const blockedAssignment = await assign(blockedTenant)
    await insertSubscription(blockedTenant, 'active')
    await expect(
      service.cancelAssignment({
        tenantId: blockedTenant,
        adminUserId,
        expectedAssignmentId: blockedAssignment.assignmentId,
      }),
    ).rejects.toMatchObject({ code: 'ASSIGNMENT_LOCKED' })
    expect((await activeAssignments(blockedTenant))[0]!.assignmentId).toBe(blockedAssignment.assignmentId)
  })

  it('serializa duas primeiras atribuições simultâneas sem criar duas vigentes', async () => {
    const tenantId = await createTenant()
    const responses = await Promise.all([
      inject('POST', assignmentPath(tenantId), 'admin', { planId: PLAN_PRO }),
      inject('POST', assignmentPath(tenantId), 'admin', { planId: PLAN_BASIC }),
    ])
    expect(responses.map((response) => response.statusCode).sort()).toEqual([201, 409])
    expect(await activeAssignments(tenantId)).toHaveLength(1)
    const history = await inject('GET', `${assignmentPath(tenantId)}/history`)
    expect(history.json().history).toHaveLength(1)
  })

  it('serializa substituições simultâneas e retry sem perder histórico', async () => {
    const tenantId = await createTenant()
    const first = await assign(tenantId)
    const responses = await Promise.all([
      replace(tenantId, first.assignmentId, PLAN_BASIC),
      replace(tenantId, first.assignmentId, PLAN_PRO),
    ])
    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 409])
    expect(await activeAssignments(tenantId)).toHaveLength(1)

    const winner = responses.find((response) => response.statusCode === 200)!.json()
      .assignment as AdminPlanAssignment
    const replay = await replace(tenantId, first.assignmentId, PLAN_BASIC)
    expect(replay.statusCode).toBe(409)
    expect((await activeAssignments(tenantId))[0]!.assignmentId).toBe(winner.assignmentId)
    const history = (await inject('GET', `${assignmentPath(tenantId)}/history`)).json()
      .history as AdminPlanAssignment[]
    expect(history).toHaveLength(2)
    expect(history.filter((item) => item.status === 'superseded')).toHaveLength(1)
  })

  it('mantém a garantia estrutural de unicidade e as FKs no banco', async () => {
    const tenantId = await createTenant()
    await assign(tenantId)
    await expect(
      adminPool.db.insert(t.tenantPlanAssignment).values({
        tenantId,
        planId: PLAN_BASIC,
        agreedPriceMicros: 1,
        commercialSnapshot: { version: 1 } as unknown as t.CommercialPlanSnapshot,
      }),
    ).rejects.toThrow()
    await expect(
      adminPool.db.insert(t.tenantPlanAssignment).values({
        tenantId: randomUUID(),
        planId: PLAN_PRO,
        agreedPriceMicros: 1,
        commercialSnapshot: { version: 1 } as unknown as t.CommercialPlanSnapshot,
      }),
    ).rejects.toThrow()
    await expect(
      adminPool.db.insert(t.tenantPlanAssignment).values({
        tenantId,
        planId: randomUUID(),
        agreedPriceMicros: 1,
        commercialSnapshot: { version: 1 } as unknown as t.CommercialPlanSnapshot,
      }),
    ).rejects.toThrow()
    await expect(
      adminPool.db.insert(t.tenantPlanAssignment).values({
        tenantId: await createTenant(),
        planId: PLAN_PRO,
        agreedPriceMicros: 1,
        createdByAdminId: randomUUID(),
        commercialSnapshot: { version: 1 } as unknown as t.CommercialPlanSnapshot,
      }),
    ).rejects.toThrow()
  })

  it('executa backfill conservador e disponibiliza revisão dos casos ambíguos', async () => {
    const single = await createTenant('Backfill único')
    const singleSubscription = await insertSubscription(single, 'active')
    await insertSubscription(single, 'canceled', PLAN_BASIC)
    const multiple = await createTenant('Backfill múltiplo')
    await insertSubscription(multiple, 'active')
    await insertSubscription(multiple, 'trialing')
    const incomplete = await createTenant('Backfill incompleto')
    await insertSubscription(incomplete, 'incomplete')
    const effectiveAndIncomplete = await createTenant('Backfill efetivo e incompleto')
    await insertSubscription(effectiveAndIncomplete, 'active')
    await insertSubscription(effectiveAndIncomplete, 'incomplete')
    const canceled = await createTenant('Backfill cancelado')
    await insertSubscription(canceled, 'canceled')
    const expired = await createTenant('Backfill expirado')
    await insertSubscription(expired, 'incomplete_expired')
    const historical = await createTenant('Backfill com histórico encerrado')
    await adminPool.db.insert(t.tenantPlanAssignment).values({
      tenantId: historical,
      planId: PLAN_PRO,
      startedAt: new Date('2026-01-01T00:00:00Z'),
      endedAt: new Date('2026-02-01T00:00:00Z'),
      endReason: 'admin_override',
      agreedPriceMicros: 123_000_000,
      commercialSnapshot: { version: 1 } as unknown as t.CommercialPlanSnapshot,
    })
    await insertSubscription(historical, 'active')
    const historicalCanceled = await createTenant('Backfill histórico somente cancelado')
    await adminPool.db.insert(t.tenantPlanAssignment).values({
      tenantId: historicalCanceled,
      planId: PLAN_PRO,
      startedAt: new Date('2026-01-01T00:00:00Z'),
      endedAt: new Date('2026-02-01T00:00:00Z'),
      endReason: 'admin_override',
      agreedPriceMicros: 123_000_000,
      commercialSnapshot: { version: 1 } as unknown as t.CommercialPlanSnapshot,
    })
    await insertSubscription(historicalCanceled, 'canceled')

    await adminPool.db.execute(sql`SELECT backfill_tenant_plan_assignment_0099()`)

    const migrated = await activeAssignments(single)
    expect(migrated).toHaveLength(1)
    expect(migrated[0]).toMatchObject({
      subscriptionId: singleSubscription,
      source: 'migration',
      createdByAdminId: null,
      providerSyncStatus: 'synced',
      agreedPriceMicros: 123_000_000,
    })
    expect(migrated[0]!.commercialSnapshot).toMatchObject({ version: 2, planName: 'Plano Pro' })
    for (const tenantId of [multiple, incomplete, effectiveAndIncomplete, canceled, expired, historical]) {
      expect(await activeAssignments(tenantId)).toHaveLength(0)
    }
    const reviewReason = async (tenantId: string) => {
      const [row] = await adminPool.db.execute<{ reviewReason: string }>(sql`
        SELECT review_reason AS "reviewReason"
        FROM tenant_plan_assignment_backfill_review
        WHERE tenant_id = ${tenantId}
      `)
      return row?.reviewReason
    }
    expect(await reviewReason(multiple)).toBe('MULTIPLE_EFFECTIVE_SUBSCRIPTIONS')
    expect(await reviewReason(incomplete)).toBe('CONTRACTING_INCOMPLETE')
    expect(await reviewReason(effectiveAndIncomplete)).toBe('CONTRACTING_INCOMPLETE')
    expect(await reviewReason(canceled)).toBe('NO_EFFECTIVE_SUBSCRIPTION')
    expect(await reviewReason(expired)).toBe('NO_EFFECTIVE_SUBSCRIPTION')
    expect(await reviewReason(historical)).toBe('HISTORICAL_ASSIGNMENT_REQUIRES_REVIEW')
    expect(await reviewReason(historicalCanceled)).toBe('NO_EFFECTIVE_SUBSCRIPTION')
  })

  it('exibe atribuição sem assinatura na listagem e no detalhe administrativo', async () => {
    const tenantId = await createTenant('Organização somente atribuída')
    const assignment = await assign(tenantId)
    const list = await inject(
      'GET',
      `/v1/admin/organizations?planId=${PLAN_PRO}&subscriptionStatus=none&page=1&pageSize=100`,
    )
    const item = list.json().organizations.find((row: { tenantId: string }) => row.tenantId === tenantId)
    expect(item).toMatchObject({
      tenantId,
      assignedPlan: { id: PLAN_PRO, name: 'Plano Pro' },
      plan: null,
      subscriptionStatus: null,
    })
    const detail = await inject('GET', `/v1/admin/organizations/${tenantId}`)
    expect(detail.statusCode).toBe(200)
    expect(detail.json()).toMatchObject({
      assignment: { assignmentId: assignment.assignmentId, plan: { id: PLAN_PRO } },
      subscription: null,
    })
  })

  it('retorna 503 nas rotas novas quando o banco administrativo não está configurado', async () => {
    const noAdminApp = await buildApp({
      config,
      db: appPool.db,
      redis,
      logger: createLogger({ level: 'silent' }),
      metrics: createMetrics(),
    })
    try {
      const response = await noAdminApp.inject({
        method: 'GET',
        url: assignmentPath(randomUUID()),
        headers: { cookie: adminCookie, origin: 'http://admin.localhost:5173' },
      })
      expect(response.statusCode).toBe(503)
      expect(response.json().code).toBe('ADMIN_DATABASE_UNAVAILABLE')
    } finally {
      await noAdminApp.close()
    }
  })
})
