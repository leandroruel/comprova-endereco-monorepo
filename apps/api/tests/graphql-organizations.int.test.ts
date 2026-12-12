import { afterAll, describe, expect, it } from 'vitest'
import {
  createTenant,
  createVerifierUser,
  startTestDb,
  startTestRedis,
  TEST_APP_DB_PASSWORD,
} from '@comprova/testing'
import { createDbPool, eq, runMigrations, sql } from '@comprova/db'
import * as t from '@comprova/db'
import Redis from 'ioredis'
import { randomUUID, randomBytes } from 'node:crypto'
import { createLogger, createMetrics } from '@comprova/observability'
import { buildApp } from '../src/app.js'

/**
 * Módulo GraphQL de organizações: leituras do dashboard autenticado por
 * sessão. Cobre usuário atual, lista de organizações, detalhe, membros,
 * convites, plano, onboarding e isolamento entre tenants.
 */

const PEPPER = 'test-pepper-graphql-orgs'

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

const tenantA = await createTenant(adminPool.db, { name: 'gql-org-a' })
const tenantB = await createTenant(adminPool.db, { name: 'gql-org-b' })

const password = 'SenhaForte123!'
const email = `org-graphql-${Date.now()}@exemplo.com`
await createVerifierUser(adminPool.db, { email, password, name: 'Owner GraphQL' })

const signIn = await app.inject({
  method: 'POST',
  url: '/v1/auth/verifier/sign-in/email',
  body: { email, password },
})
const setCookie = signIn.headers['set-cookie']
const cookie = Array.isArray(setCookie) ? setCookie.join('; ') : (setCookie ?? '')

const [userRow] = await adminPool.db
  .select({ id: t.verifierAuthUser.id })
  .from(t.verifierAuthUser)
  .where(eq(t.verifierAuthUser.email, email))
  .limit(1)
const userId = userRow?.id
if (!userId) throw new Error('não foi possível resolver o id do usuário verifier')

await adminPool.db.insert(t.organizationMember).values({
  organizationMemberId: randomUUID(),
  tenantId: tenantA,
  userId,
  role: 'owner',
})

const invitedEmail = `invited-${Date.now()}@exemplo.com`
await adminPool.db.insert(t.organizationInvitation).values({
  organizationInvitationId: randomUUID(),
  tenantId: tenantA,
  email: invitedEmail,
  tokenHash: randomBytes(16).toString('hex'),
  role: 'member',
  expiresAt: new Date(Date.now() + 7 * 86_400_000),
})

interface GraphQLResponse<T> {
  readonly data?: T
  readonly errors?: readonly { readonly message: string; readonly extensions?: { readonly code?: string } }[]
}

const graphql = async <T>(
  query: string,
  variables?: Record<string, unknown>,
  opts: { readonly withSession?: boolean } = { withSession: true },
): Promise<GraphQLResponse<T>> => {
  const response = await app.inject({
    method: 'POST',
    url: '/graphql',
    headers: {
      'content-type': 'application/json',
      ...(opts.withSession !== false ? { cookie, origin: 'http://verifier.localhost:5174' } : {}),
    },
    payload: { query, variables },
  })
  return response.json() as GraphQLResponse<T>
}

describe('GraphQL organizations', () => {
  it('expõe o usuário da sessão em me', async () => {
    const body = await graphql<{ me: { email: string; name: string; role: string } }>(
      '{ me { email name role } }',
    )
    expect(body.errors).toBeUndefined()
    expect(body.data?.me.email).toBe(email)
    expect(body.data?.me.name).toBe('Owner GraphQL')
  })

  it('lista apenas organizações das quais o usuário é membro', async () => {
    const body = await graphql<{ organizations: { id: string; name: string; role: string }[] }>(
      '{ organizations { id name role } }',
    )
    expect(body.errors).toBeUndefined()
    expect(body.data?.organizations).toHaveLength(1)
    expect(body.data?.organizations[0]?.id).toBe(tenantA)
    expect(body.data?.organizations[0]?.role).toBe('owner')
  })

  it('isola o detalhe por membership', async () => {
    const own = await graphql<{ organization: { id: string; name: string; role: string } | null }>(
      'query($t: ID!) { organization(tenantId: $t) { id name role } }',
      { t: tenantA },
    )
    expect(own.errors).toBeUndefined()
    expect(own.data?.organization?.id).toBe(tenantA)
    expect(own.data?.organization?.role).toBe('owner')

    const foreign = await graphql<{ organization: { id: string } | null }>(
      'query($t: ID!) { organization(tenantId: $t) { id } }',
      { t: tenantB },
    )
    expect(foreign.data?.organization).toBeNull()
    expect(foreign.errors?.[0]?.extensions?.code).toBe('FORBIDDEN')
  })

  it('lista membros e convites pendentes', async () => {
    const members = await graphql<{ organizationMembers: { id: string; userEmail: string; role: string }[] }>(
      'query($t: ID!) { organizationMembers(tenantId: $t) { id userEmail role } }',
      { t: tenantA },
    )
    expect(members.errors).toBeUndefined()
    expect(members.data?.organizationMembers).toHaveLength(1)
    expect(members.data?.organizationMembers[0]?.role).toBe('owner')

    const invitations = await graphql<{
      organizationInvitations: { email: string; role: string; acceptedAt: string | null }[]
    }>('query($t: ID!) { organizationInvitations(tenantId: $t) { email role acceptedAt } }', {
      t: tenantA,
    })
    expect(invitations.errors).toBeUndefined()
    expect(invitations.data?.organizationInvitations).toHaveLength(1)
    expect(invitations.data?.organizationInvitations[0]?.email).toBe(invitedEmail)
  })

  it('agrega o estado do onboarding e o plano atribuído', async () => {
    const body = await graphql<{
      organizationOnboarding: {
        organization: { id: string; role: string }
        assignment: { slug: string; includedValidations: number; services: unknown[] } | null
        members: unknown[]
        invitations: unknown[]
        subscription: { status: string } | null
      }
    }>(
      `
        query ($t: ID!) {
          organizationOnboarding(tenantId: $t) {
            organization {
              id
              role
            }
            assignment {
              slug
              includedValidations
              services {
                slug
              }
            }
            members {
              id
            }
            invitations {
              email
            }
            subscription {
              status
            }
          }
        }
      `,
      { t: tenantA },
    )
    expect(body.errors).toBeUndefined()
    expect(body.data?.organizationOnboarding.organization.id).toBe(tenantA)
    expect(body.data?.organizationOnboarding.assignment).not.toBeNull()
    expect(body.data?.organizationOnboarding.members).toHaveLength(1)
    expect(body.data?.organizationOnboarding.invitations).toHaveLength(1)
    expect(body.data?.organizationOnboarding.subscription?.status).toBe('active')
  })

  it('expõe a versão vigente dos termos definida pelo servidor', async () => {
    const body = await graphql<{
      termsVersion: { version: string; approved: boolean; documentHash: string }
    }>('{ termsVersion { version approved documentHash } }')
    expect(body.errors).toBeUndefined()
    expect(body.data?.termsVersion).toEqual({
      version: '1.0.0',
      approved: true,
      documentHash: 'sha256:abc123def456',
    })
  })

  it('exige sessão de dashboard', async () => {
    const body = await graphql('{ me { id } }', undefined, { withSession: false })
    expect(body.data).toBeNull()
    expect(body.errors?.[0]?.extensions?.code).toBe('UNAUTHENTICATED')
  })
})
