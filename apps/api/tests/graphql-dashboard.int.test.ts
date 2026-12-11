import { afterAll, describe, expect, it } from 'vitest'
import {
  createApiKey,
  createSubject,
  createTenant,
  createValidation,
  createVerifierUser,
  startTestDb,
  startTestRedis,
  TEST_APP_DB_PASSWORD,
} from '@comprova/testing'
import { createDbPool, eq, runMigrations, sql } from '@comprova/db'
import * as t from '@comprova/db'
import { hashPassword } from 'better-auth/crypto'
import Redis from 'ioredis'
import { randomUUID } from 'node:crypto'
import { createLogger, createMetrics } from '@comprova/observability'
import { buildApp } from '../src/app.js'

/**
 * Módulos GraphQL de credenciais M2M e estatísticas do dashboard.
 *
 * Cobre a listagem de API keys por sessão, o isolamento por tenant e as
 * estatísticas agregadas restritas a administradores, comparando com o
 * comportamento do REST (`GET /v1/m2m/api-keys` e `GET /v1/stats`).
 */

const PEPPER = 'test-pepper-graphql-dashboard'

const db = await startTestDb()
await runMigrations({ adminUrl: db.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
const adminPool = createDbPool(db.adminUrl)
const testRedis = await startTestRedis()
const redis = new Redis(testRedis.url)

// Tabelas do Better Auth não são criadas pelas migrations do projeto.
await adminPool.db.execute(sql`
  CREATE TABLE IF NOT EXISTS verifier_user (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    email_verified BOOLEAN NOT NULL DEFAULT FALSE,
    image TEXT,
    role TEXT NOT NULL DEFAULT 'user',
    banned BOOLEAN NOT NULL DEFAULT FALSE,
    ban_reason TEXT,
    ban_expires TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
  )
`)
await adminPool.db.execute(sql`
  CREATE TABLE IF NOT EXISTS verifier_session (
    id TEXT PRIMARY KEY,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    token TEXT NOT NULL UNIQUE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    ip_address TEXT,
    user_agent TEXT,
    user_id TEXT NOT NULL REFERENCES verifier_user(id),
    impersonated_by TEXT
  )
`)
await adminPool.db.execute(sql`
  CREATE TABLE IF NOT EXISTS verifier_account (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES verifier_user(id),
    access_token TEXT,
    refresh_token TEXT,
    id_token TEXT,
    access_token_expires_at TIMESTAMP WITH TIME ZONE,
    refresh_token_expires_at TIMESTAMP WITH TIME ZONE,
    scope TEXT,
    password TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
  )
`)
await adminPool.db.execute(sql`
  CREATE TABLE IF NOT EXISTS verifier_verification (
    id TEXT PRIMARY KEY,
    identifier TEXT NOT NULL,
    value TEXT NOT NULL,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
  )
`)
await adminPool.db.execute(sql`GRANT USAGE ON SCHEMA public TO app_user`)
await adminPool.db.execute(sql`GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO app_user`)

const appPool = createDbPool(db.appUrl)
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
})

afterAll(async () => {
  await app.close()
  redis.disconnect()
  await adminPool.end()
  await appPool.end()
  await testRedis.stop()
  await db.stop()
})

const tenantA = await createTenant(adminPool.db, { name: 'gql-dashboard-a' })
const tenantB = await createTenant(adminPool.db, { name: 'gql-dashboard-b' })

// Administrador do dashboard admin (role global `admin`): `GET /v1/stats`
// exige role admin e a sessão do Verifier nunca tem esse papel.
const adminUserId = randomUUID()
const adminEmail = `gql-stats-admin-${Date.now()}@exemplo.com`
await adminPool.db.insert(t.adminAuthUser).values({
  id: adminUserId,
  name: 'Admin Stats GraphQL',
  email: adminEmail,
  emailVerified: true,
  role: 'admin',
})
// `organization_member.user_id` referencia `verifier_user`; o admin também
// precisa existir lá para ser membro da organização consultada.
await adminPool.db.insert(t.verifierAuthUser).values({
  id: adminUserId,
  name: 'Admin Stats GraphQL',
  email: adminEmail,
  emailVerified: true,
})
await adminPool.db.execute(sql`
  INSERT INTO admin_account (id, account_id, provider_id, user_id, password)
  VALUES (${randomUUID()}, ${adminUserId}, 'credential', ${adminUserId}, ${await hashPassword('SenhaForte123!')})
`)
await adminPool.db.insert(t.organizationMember).values({
  organizationMemberId: randomUUID(),
  tenantId: tenantA,
  userId: adminUserId,
  role: 'owner',
})

const password = 'SenhaForte123!'
const memberEmail = `gql-member-${Date.now()}@exemplo.com`
const memberId = await createVerifierUser(adminPool.db, {
  email: memberEmail,
  password,
  name: 'Member GraphQL',
})
await adminPool.db.insert(t.organizationMember).values({
  organizationMemberId: randomUUID(),
  tenantId: tenantA,
  userId: memberId,
  role: 'member',
})

const signIn = async (url: string, email: string, origin: string): Promise<string> => {
  const response = await app.inject({
    method: 'POST',
    url,
    headers: { origin },
    body: { email, password },
  })
  const setCookie = response.headers['set-cookie']
  return Array.isArray(setCookie) ? setCookie.join('; ') : (setCookie ?? '')
}

const adminCookie = await signIn('/v1/auth/admin/sign-in/email', adminEmail, 'http://admin.localhost:5173')
const memberCookie = await signIn(
  '/v1/auth/verifier/sign-in/email',
  memberEmail,
  'http://verifier.localhost:5174',
)

const ADMIN_ORIGIN = 'http://admin.localhost:5173'
const VERIFIER_ORIGIN = 'http://verifier.localhost:5174'

// Credencial ativa no tenant A; o tenant B não deve aparecer na listagem.
await createApiKey(adminPool.db, tenantA, PEPPER, { scopes: ['validate:read'], keyType: 'user' })
await createApiKey(adminPool.db, tenantB, PEPPER, { scopes: ['validate:read'], keyType: 'user' })

// Validação do tenant A: a sessão admin (source 'admin') consulta o tenant
// inteiro, então o total é 1.
const subjectA = await createSubject(adminPool.db, tenantA)
const validationA = await createValidation(adminPool.db, tenantA, subjectA, {
  status: 'completed',
  verdict: 'RESIDENTIAL',
})
await adminPool.db
  .update(t.validation)
  .set({ userId: adminUserId })
  .where(eq(t.validation.validationId, validationA))

interface GraphQLResponse<T> {
  readonly data?: T
  readonly errors?: readonly { readonly message: string; readonly extensions?: { readonly code?: string } }[]
}

const graphql = async <T>(
  query: string,
  variables?: Record<string, unknown>,
  session?: { readonly cookie: string; readonly origin: string },
): Promise<GraphQLResponse<T>> => {
  const response = await app.inject({
    method: 'POST',
    url: '/graphql',
    headers: {
      'content-type': 'application/json',
      ...(session !== undefined ? { cookie: session.cookie, origin: session.origin } : {}),
    },
    payload: { query, variables },
  })
  return response.json() as GraphQLResponse<T>
}

const ADMIN_SESSION = { cookie: adminCookie, origin: ADMIN_ORIGIN }
const MEMBER_SESSION = { cookie: memberCookie, origin: VERIFIER_ORIGIN }

describe('GraphQL apiKeys', () => {
  it('lista apenas credenciais ativas do tenant autenticado', async () => {
    const body = await graphql<{
      apiKeys: { apiKeyId: string; tenantId: string; keyType: string; scopes: string[] }[]
    }>(
      'query($t: ID!) { apiKeys(tenantId: $t) { apiKeyId tenantId keyType scopes } }',
      {
        t: tenantA,
      },
      ADMIN_SESSION,
    )

    expect(body.errors).toBeUndefined()
    expect(body.data?.apiKeys).toHaveLength(1)
    expect(body.data?.apiKeys[0]?.tenantId).toBe(tenantA)
    expect(body.data?.apiKeys[0]?.scopes).toEqual(['validate:read'])
  })

  it('rejeita tenant do qual o usuário não é membro', async () => {
    const body = await graphql<{ apiKeys: unknown[] | null }>(
      'query($t: ID!) { apiKeys(tenantId: $t) { apiKeyId } }',
      { t: tenantB },
      ADMIN_SESSION,
    )
    expect(body.data).toBeNull()
    expect(body.errors?.[0]?.extensions?.code).toBe('FORBIDDEN')
  })

  it('exige sessão de dashboard', async () => {
    const body = await graphql<{ apiKeys: unknown[] | null }>(
      'query($t: ID!) { apiKeys(tenantId: $t) { apiKeyId } }',
      { t: tenantA },
    )
    expect(body.data).toBeNull()
    expect(body.errors?.[0]?.extensions?.code).toBe('UNAUTHENTICATED')
  })
})

describe('GraphQL stats', () => {
  it('retorna estatísticas agregadas para admin', async () => {
    const body = await graphql<{
      stats: {
        total: number
        uniqueDocuments: number
        byVerdict: { key: string; count: number }[]
        completed: number
        failed: number
      }
    }>(
      `
        query ($t: ID!) {
          stats(tenantId: $t) {
            total
            uniqueDocuments
            byVerdict {
              key
              count
            }
            completed
            failed
          }
        }
      `,
      { t: tenantA },
      ADMIN_SESSION,
    )

    expect(body.errors).toBeUndefined()
    expect(body.data?.stats.total).toBe(1)
    expect(body.data?.stats.completed).toBe(1)
    expect(body.data?.stats.byVerdict).toEqual([{ key: 'RESIDENTIAL', count: 1 }])
  })

  it('bloqueia usuário sem role admin', async () => {
    const body = await graphql<{ stats: unknown }>(
      'query($t: ID!) { stats(tenantId: $t) { total } }',
      { t: tenantA },
      MEMBER_SESSION,
    )
    expect(body.data).toBeNull()
    expect(body.errors?.[0]?.extensions?.code).toBe('FORBIDDEN')
  })

  it('rejeita tenant do qual o admin não é membro', async () => {
    const body = await graphql<{ stats: unknown }>(
      'query($t: ID!) { stats(tenantId: $t) { total } }',
      { t: tenantB },
      ADMIN_SESSION,
    )
    expect(body.data).toBeNull()
    expect(body.errors?.[0]?.extensions?.code).toBe('FORBIDDEN')
  })
})
