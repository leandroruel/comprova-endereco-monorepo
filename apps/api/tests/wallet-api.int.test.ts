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
  getWalletBalance,
  listWalletLedger,
  runMigrations,
  sql,
  validationBillingKey,
  withTenant,
} from '@comprova/db'
import * as t from '@comprova/db'
import {
  createApiKey,
  createTenant,
  createVerifierUser,
  startTestDb,
  startTestRedis,
  TEST_APP_DB_PASSWORD,
} from '@comprova/testing'
import { buildApp } from '../src/app.js'
import { makeConsumptionService } from '@comprova/billing-core'

const PEPPER = 'test-pepper-wallet-api'
const testDb = await startTestDb()
await runMigrations({ adminUrl: testDb.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
const adminPool = createDbPool(testDb.adminUrl)
const appPool = createDbPool(testDb.appUrl)
const testRedis = await startTestRedis()
const redis = new Redis(testRedis.url)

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
  redis,
  logger: createLogger({ level: 'silent' }),
  metrics: createMetrics(),
})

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

const adminUserId = randomUUID()
const adminEmail = `admin-wallet-${randomUUID()}@exemplo.com`
await adminPool.db.insert(t.adminAuthUser).values({
  id: adminUserId,
  name: 'Admin Wallet',
  email: adminEmail,
  emailVerified: true,
  role: 'superadmin',
})
await adminPool.db.execute(sql`
  INSERT INTO admin_account (id, account_id, provider_id, user_id, password)
  VALUES (${randomUUID()}, ${adminUserId}, 'credential', ${adminUserId}, ${await hashPassword('SenhaForte123!')})
`)
const adminSignIn = await app.inject({
  method: 'POST',
  url: '/v1/auth/admin/sign-in/email',
  body: { email: adminEmail, password: 'SenhaForte123!' },
})
const adminSession = {
  cookie: cookieOf(adminSignIn.headers['set-cookie']),
  origin: 'http://admin.localhost:5173',
}

const createOwner = async (tenantId: string) => {
  const userId = await createVerifierUser(adminPool.db, {
    email: `owner-${randomUUID()}@exemplo.com`,
    name: 'Owner Wallet',
  })
  const [user] = await adminPool.db.select().from(t.verifierAuthUser).where(eq(t.verifierAuthUser.id, userId))
  await adminPool.db.insert(t.organizationMember).values({
    organizationMemberId: randomUUID(),
    tenantId,
    userId,
    role: 'owner',
  })
  const signIn = await app.inject({
    method: 'POST',
    url: '/v1/auth/verifier/sign-in/email',
    body: { email: user!.email, password: 'SenhaForte123!' },
  })
  return { cookie: cookieOf(signIn.headers['set-cookie']), origin: 'http://verifier.localhost:5174' }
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

const makeOverageTenant = async (priceMicros = 20_000) => {
  const tenantId = await createTenant(adminPool.db, { name: `wallet-api-${randomUUID()}` })
  const [assignment] = await adminPool.db
    .select()
    .from(t.tenantPlanAssignment)
    .where(and(eq(t.tenantPlanAssignment.tenantId, tenantId), sql`${t.tenantPlanAssignment.endedAt} IS NULL`))
  await adminPool.db
    .update(t.tenantPlanAssignment)
    .set({
      commercialSnapshot: {
        ...assignment!.commercialSnapshot,
        includedValidations: 0,
        pricePerValidationMicros: priceMicros,
        overageAllowed: true,
        maxOverageUnits: 100,
      },
    })
    .where(eq(t.tenantPlanAssignment.assignmentId, assignment!.assignmentId))
  await adminPool.db
    .update(t.tenantBillingSettings)
    .set({ overageEnabled: true, overageLimitType: 'limited', overageLimitAdditional: 100 })
    .where(eq(t.tenantBillingSettings.tenantId, tenantId))
  return tenantId
}

const credit = async (tenantId: string, amountMicros: number) =>
  withTenant(appPool.db, tenantId, (tx) =>
    creditWallet(tx, amountMicros, 'payment', randomUUID(), 'test', 'test credit', `credit:${randomUUID()}`),
  )

const postValidation = (apiKey: string, idempotencyKey: string) =>
  app.inject({
    method: 'POST',
    url: '/v1/validations',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
      'idempotency-key': idempotencyKey,
    },
    payload: {
      document: { type: 'CNPJ', value: '04.252.011/0001-10' },
      address: null,
      legal_basis: 'FRAUD_PREVENTION',
    },
  })

describe('API da wallet e isolamento', () => {
  it('consulta saldos por membership e rejeita tenant de outra organização', async () => {
    const ownTenant = await createTenant(adminPool.db)
    const otherTenant = await createTenant(adminPool.db)
    const owner = await createOwner(ownTenant)

    const own = await inject('GET', `/v1/organizations/${ownTenant}/wallet`, owner)
    expect(own.statusCode).toBe(200)
    expect(own.json()).toMatchObject({
      balance: { availableBalanceMicros: '0', reservedBalanceMicros: '0', totalBalanceMicros: '0' },
    })
    const other = await inject('GET', `/v1/organizations/${otherTenant}/wallet`, owner)
    expect(other.statusCode).toBe(403)
    expect((await inject('GET', `/v1/organizations/${ownTenant}/wallet`, null)).statusCode).toBe(401)
  })

  it('RLS impede leitura e função financeira cross-tenant', async () => {
    const first = await createTenant(adminPool.db)
    const second = await createTenant(adminPool.db)
    await credit(second, 50_000)
    const leaked = await withTenant(appPool.db, first, (tx) => getWalletBalance(tx))
    expect(leaked).toBeNull()
    try {
      await withTenant(appPool.db, first, (tx) =>
        tx.execute(sql`
          SELECT * FROM wallet_credit(
            ${second}::uuid, 100::bigint, 'payment', ${randomUUID()}::uuid,
            'test', 'cross tenant', ${`cross:${randomUUID()}`}, '{}'::jsonb
          )
        `),
      )
      throw new Error('cross-tenant wallet_credit should fail')
    } catch (error) {
      const cause = (error as { cause?: Error }).cause ?? error
      expect((cause as Error).message).toContain('tenant mismatch')
    }
  })

  it('crédito administrativo exige admin, justificativa e auditoria; replay não duplica', async () => {
    const tenantId = await createTenant(adminPool.db)
    const owner = await createOwner(tenantId)
    const body = {
      amountMicros: 50_000,
      reason: 'Recarga administrativa de teste',
      idempotencyKey: randomUUID(),
    }

    expect(
      (await inject('POST', `/v1/admin/organizations/${tenantId}/wallet/credit`, owner, body)).statusCode,
    ).toBe(403)
    expect(
      (
        await inject('POST', `/v1/admin/organizations/${tenantId}/wallet/credit`, adminSession, {
          ...body,
          reason: 'curto',
        })
      ).statusCode,
    ).toBe(400)

    const first = await inject(
      'POST',
      `/v1/admin/organizations/${tenantId}/wallet/credit`,
      adminSession,
      body,
    )
    expect(first.statusCode).toBe(200)
    expect(first.json().status).toBe('adjusted')
    const replay = await inject(
      'POST',
      `/v1/admin/organizations/${tenantId}/wallet/credit`,
      adminSession,
      body,
    )
    expect(replay.statusCode).toBe(200)
    expect(replay.json().status).toBe('replayed')

    const entries = await withTenant(appPool.db, tenantId, (tx) =>
      listWalletLedger(tx, { limit: 100, offset: 0 }),
    )
    expect(entries.filter((entry) => entry.entryType === 'credit')).toHaveLength(1)
    const audits = await adminPool.db
      .select()
      .from(t.auditLog)
      .where(and(eq(t.auditLog.tenantId, tenantId), eq(t.auditLog.action, 'wallet.credit')))
    expect(audits).toHaveLength(2)
    expect(audits.every((audit) => audit.actor === `admin:${adminUserId}`)).toBe(true)

    const mismatch = await inject('POST', `/v1/admin/organizations/${tenantId}/wallet/credit`, adminSession, {
      ...body,
      amountMicros: body.amountMicros + 1,
    })
    expect(mismatch.statusCode).toBe(409)
    expect(mismatch.json().code).toBe('IDEMPOTENCY_MISMATCH')
    expect(
      (
        await withTenant(appPool.db, tenantId, (tx) => listWalletLedger(tx, { limit: 100, offset: 0 }))
      ).filter((entry) => entry.entryType === 'credit'),
    ).toHaveLength(1)
  })

  it('ajuste negativo não permite saldo negativo', async () => {
    const tenantId = await createTenant(adminPool.db)
    const response = await inject('POST', `/v1/admin/organizations/${tenantId}/wallet/adjust`, adminSession, {
      amountMicros: -1,
      reason: 'Ajuste negativo sem saldo',
      idempotencyKey: randomUUID(),
    })
    expect(response.statusCode).toBe(404)
    expect(response.json().code).toBe('WALLET_NOT_FOUND')
  })
})

describe('Contratos de precisão e paginação da wallet', () => {
  it('retorna saldo acumulado exato acima de MAX_SAFE_INTEGER', async () => {
    const tenantId = await createTenant(adminPool.db)
    const amount = '9000000000000000'
    const body = { amountMicros: amount, reason: 'Crédito de precisão extrema', idempotencyKey: randomUUID() }
    const first = await inject(
      'POST',
      `/v1/admin/organizations/${tenantId}/wallet/credit`,
      adminSession,
      body,
    )
    expect(first.statusCode).toBe(200)
    expect(first.json()).toMatchObject({
      balance: {
        availableBalanceMicros: amount,
        reservedBalanceMicros: '0',
        totalBalanceMicros: amount,
      },
      currency: 'BRL',
    })
    const second = await inject('POST', `/v1/admin/organizations/${tenantId}/wallet/credit`, adminSession, {
      ...body,
      idempotencyKey: randomUUID(),
    })
    expect(second.statusCode).toBe(200)
    expect(second.json().balance.totalBalanceMicros).toBe('18000000000000000')
  })

  it('filtra pendências antes do limit e pagina o histórico completo', async () => {
    const tenantId = await makeOverageTenant()
    const owner = await createOwner(tenantId)
    const apiKey = (await createApiKey(adminPool.db, tenantId, PEPPER)).plaintext
    await credit(tenantId, 40_000)
    expect((await postValidation(apiKey, `captured:${randomUUID()}`)).statusCode).toBe(200)

    const pendingValidation = randomUUID()
    await withTenant(appPool.db, tenantId, (tx) =>
      makeConsumptionService({ db: appPool.db }).reserveConsumption(
        {
          tenantId,
          validationId: pendingValidation,
          idempotencyKey: validationBillingKey(pendingValidation),
          units: 1,
          attemptId: randomUUID(),
        },
        tx,
      ),
    )

    const first = await inject(
      'GET',
      `/v1/organizations/${tenantId}/wallet/operations?pending=true&limit=1&offset=0`,
      owner,
    )
    expect(first.statusCode).toBe(200)
    expect(first.json().operations).toHaveLength(1)
    expect(first.json().operations[0]).toMatchObject({ validationId: pendingValidation, status: 'reserved' })
    const second = await inject(
      'GET',
      `/v1/organizations/${tenantId}/wallet/operations?pending=true&limit=1&offset=1`,
      owner,
    )
    expect(second.json().operations).toHaveLength(0)
  })
})

describe('OpenAPI do bloqueio financeiro', () => {
  it('declara 402 INSUFFICIENT_WALLET_BALANCE em POST /v1/validations', async () => {
    const response = await app.inject({ method: 'GET', url: '/openapi.json' })
    expect(response.statusCode).toBe(200)
    const document = response.json() as {
      paths: Record<string, { post?: { responses?: Record<string, unknown> } }>
    }
    expect(document.paths['/v1/validations']?.post?.responses?.['402']).toBeDefined()
  })
})

describe('Fast Path com cobrança de excedente', () => {
  it('bloqueia antes de persistir validação quando não há saldo e cobra após recarga', async () => {
    const tenantId = await makeOverageTenant()
    const apiKey = (await createApiKey(adminPool.db, tenantId, PEPPER)).plaintext
    const key = `wallet-${randomUUID()}`

    const insufficient = await postValidation(apiKey, key)
    expect(insufficient.statusCode).toBe(402)
    expect(insufficient.json().code).toBe('INSUFFICIENT_WALLET_BALANCE')
    expect(
      await adminPool.db.select().from(t.validation).where(eq(t.validation.tenantId, tenantId)),
    ).toHaveLength(0)

    await credit(tenantId, 20_000)
    const completed = await postValidation(apiKey, key)
    expect(completed.statusCode).toBe(200)
    const replay = await postValidation(apiKey, key)
    expect(replay.statusCode).toBe(200)
    expect(replay.json().validation_id).toBe(completed.json().validation_id)

    const entries = await withTenant(appPool.db, tenantId, (tx) =>
      listWalletLedger(tx, { limit: 100, offset: 0 }),
    )
    expect(entries.filter((entry) => entry.entryType === 'debit')).toHaveLength(1)
    expect(entries.find((entry) => entry.entryType === 'debit')?.amountMicros).toBe(20_000n)
    expect(await withTenant(appPool.db, tenantId, (tx) => getWalletBalance(tx))).toMatchObject({
      availableBalanceMicros: 0n,
      reservedBalanceMicros: 0n,
    })
  })
})
