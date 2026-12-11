import {
  createApiKey,
  createSubject,
  createTenant,
  createValidation,
  startTestDb,
  startTestRedis,
  TEST_APP_DB_PASSWORD,
} from '@comprova/testing'
import { createLogger, createMetrics } from '@comprova/observability'
import { createDbPool, runMigrations } from '@comprova/db'
import Redis from 'ioredis'
import { afterAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'

/**
 * Módulo GraphQL de validações: listagem Relay e detalhe.
 *
 * Cobre paginação por cursor, isolamento entre tenants, autenticação e a
 * paridade com o REST na autorização operacional (`requireOperationalAccess`).
 * As escritas continuam no REST; aqui só leitura.
 */

const PEPPER = 'test-pepper-graphql'

const db = await startTestDb()
await runMigrations({ adminUrl: db.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
const adminPool = createDbPool(db.adminUrl)
const testRedis = await startTestRedis()
const redis = new Redis(testRedis.url)

const tenantMain = await createTenant(adminPool.db, { name: 'gql-main' })
const tenantOther = await createTenant(adminPool.db, { name: 'gql-other' })
const tenantBlocked = await createTenant(adminPool.db, { name: 'gql-blocked', operational: false })
const keyMain = (await createApiKey(adminPool.db, tenantMain, PEPPER)).plaintext
const keyBlocked = (await createApiKey(adminPool.db, tenantBlocked, PEPPER)).plaintext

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

const subjectMain = await createSubject(adminPool.db, tenantMain)
const subjectOther = await createSubject(adminPool.db, tenantOther)

const mainValidationIds = [
  await createValidation(adminPool.db, tenantMain, subjectMain, {
    status: 'completed',
    verdict: 'RESIDENTIAL',
  }),
  await createValidation(adminPool.db, tenantMain, subjectMain, {
    status: 'completed',
    verdict: 'INSUFFICIENT_EVIDENCE',
  }),
  await createValidation(adminPool.db, tenantMain, subjectMain, { status: 'running' }),
]
const otherValidationId = await createValidation(adminPool.db, tenantOther, subjectOther, {
  status: 'completed',
  verdict: 'RESIDENTIAL',
})

afterAll(async () => {
  await app.close()
  redis.disconnect()
  await adminPool.end()
  await appPool.end()
  await testRedis.stop()
  await db.stop()
})

interface GraphQLResponse<T> {
  readonly data?: T
  readonly errors?: readonly { readonly message: string; readonly extensions?: { readonly code?: string } }[]
}

const graphql = async <T>(
  query: string,
  opts: { readonly apiKey?: string; readonly variables?: Record<string, unknown> } = {},
): Promise<GraphQLResponse<T>> => {
  const response = await app.inject({
    method: 'POST',
    url: '/graphql',
    headers: {
      'content-type': 'application/json',
      ...(opts.apiKey !== undefined ? { authorization: `Bearer ${opts.apiKey}` } : {}),
    },
    payload: { query, variables: opts.variables },
  })
  return response.json() as GraphQLResponse<T>
}

const LIST_QUERY = `
  query List($tenantId: ID!, $first: Int, $after: String) {
    validations(tenantId: $tenantId, first: $first, after: $after) {
      totalCount
      pageInfo { hasNextPage hasPreviousPage startCursor endCursor }
      edges {
        cursor
        node { id status verdict }
      }
    }
  }
`

describe('GraphQL validations', () => {
  it('lista com totalCount e cursor, restrito ao tenant autenticado', async () => {
    const body = await graphql<{
      validations: {
        totalCount: number
        edges: { cursor: string; node: { id: string; status: string; verdict: string | null } }[]
        pageInfo: { hasNextPage: boolean; hasPreviousPage: boolean }
      }
    }>(LIST_QUERY, { apiKey: keyMain, variables: { tenantId: tenantMain, first: 10 } })

    expect(body.errors).toBeUndefined()
    expect(body.data?.validations.totalCount).toBe(mainValidationIds.length)
    const ids = body.data?.validations.edges.map((edge) => edge.node.id)
    expect(ids?.sort()).toEqual([...mainValidationIds].sort())
    expect(body.data?.validations.pageInfo.hasNextPage).toBe(false)
    expect(body.data?.validations.pageInfo.hasPreviousPage).toBe(false)
    expect(body.data?.validations.edges.every((edge) => edge.cursor.length > 0)).toBe(true)
  })

  it('pagina por cursor (first/after) sem sobrepor páginas', async () => {
    const first = await graphql<{
      validations: { edges: { cursor: string; node: { id: string } }[]; pageInfo: { hasNextPage: boolean } }
    }>(LIST_QUERY, { apiKey: keyMain, variables: { tenantId: tenantMain, first: 2 } })

    expect(first.errors).toBeUndefined()
    expect(first.data?.validations.edges).toHaveLength(2)
    expect(first.data?.validations.pageInfo.hasNextPage).toBe(true)

    const after = first.data?.validations.edges[1]?.cursor
    const second = await graphql<{
      validations: { edges: { node: { id: string } }[]; pageInfo: { hasNextPage: boolean } }
    }>(LIST_QUERY, { apiKey: keyMain, variables: { tenantId: tenantMain, first: 2, after } })

    expect(second.errors).toBeUndefined()
    const firstPageIds = first.data?.validations.edges.map((edge) => edge.node.id) ?? []
    const secondPageIds = second.data?.validations.edges.map((edge) => edge.node.id) ?? []
    expect(secondPageIds).toHaveLength(1)
    expect(secondPageIds.some((id) => firstPageIds.includes(id))).toBe(false)
    expect(second.data?.validations.pageInfo.hasNextPage).toBe(false)
  })

  it('não vaza validações de outro tenant no detalhe', async () => {
    const own = await graphql<{ validation: { id: string } | null }>(
      'query($tenantId: ID!, $validationId: ID!) { validation(tenantId: $tenantId, validationId: $validationId) { id } }',
      { apiKey: keyMain, variables: { tenantId: tenantMain, validationId: mainValidationIds[0] } },
    )
    expect(own.errors).toBeUndefined()
    expect(own.data?.validation?.id).toBe(mainValidationIds[0])

    const foreign = await graphql<{ validation: { id: string } | null }>(
      'query($tenantId: ID!, $validationId: ID!) { validation(tenantId: $tenantId, validationId: $validationId) { id } }',
      { apiKey: keyMain, variables: { tenantId: tenantMain, validationId: otherValidationId } },
    )
    expect(foreign.errors).toBeUndefined()
    expect(foreign.data?.validation).toBeNull()
  })

  it('rejeita tenantId diferente da credencial', async () => {
    const body = await graphql(LIST_QUERY, {
      apiKey: keyMain,
      variables: { tenantId: tenantOther, first: 1 },
    })
    expect(body.data).toBeNull()
    expect(body.errors?.[0]?.extensions?.code).toBe('FORBIDDEN')
  })

  it('exige autenticação', async () => {
    const body = await graphql(LIST_QUERY, { variables: { tenantId: tenantMain, first: 1 } })
    expect(body.data).toBeNull()
    expect(body.errors?.[0]?.extensions?.code).toBe('UNAUTHENTICATED')
  })

  it('aplica a mesma autorização operacional do REST', async () => {
    const body = await graphql(LIST_QUERY, {
      apiKey: keyBlocked,
      variables: { tenantId: tenantBlocked, first: 1 },
    })
    expect(body.data).toBeNull()
    expect(body.errors?.[0]?.extensions?.code).toBe('PLAN_ASSIGNMENT_REQUIRED')
  })
})

describe('GraphQL meta', () => {
  it('responde meta e health', async () => {
    const body = await graphql<{ meta: { name: string }; health: { status: string } }>(
      '{ meta { name } health { status } }',
    )
    expect(body.errors).toBeUndefined()
    expect(body.data?.meta.name).toBe('comprova-endereco')
    expect(['ok', 'degraded']).toContain(body.data?.health.status)
  })
})
