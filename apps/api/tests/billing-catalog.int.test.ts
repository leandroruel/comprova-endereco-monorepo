import { randomUUID } from 'node:crypto'
import { hashPassword } from 'better-auth/crypto'
import Redis from 'ioredis'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createLogger, createMetrics } from '@comprova/observability'
import { createDbPool, eq, runMigrations, sql } from '@comprova/db'
import * as t from '@comprova/db'
import type { BillingProvider } from '@comprova/billing-core'
import { ProviderRegistry } from '@comprova/billing-core'
import { startTestDb, startTestRedis, TEST_APP_DB_PASSWORD } from '@comprova/testing'
import { buildApp } from '../src/app.js'

// ---------------------------------------------------------------------------
// Provider falso ('stripe'): registra chamadas para provar comportamento de
// Product/Price sem rede. `failCreateProduct` simula indisponibilidade.
// ---------------------------------------------------------------------------

interface ProviderCalls {
  products: Array<{ name: string }>
  updatedProducts: string[]
  prices: Array<{ currency: string; unitAmountMicros: number; productId: string }>
  archivedPrices: string[]
  archivedProducts: string[]
  activatedPrices: string[]
}

const calls: ProviderCalls = {
  products: [],
  updatedProducts: [],
  prices: [],
  archivedPrices: [],
  archivedProducts: [],
  activatedPrices: [],
}

let failCreateProduct = false

const makeFakeProvider = (): BillingProvider => {
  let productSeq = 0
  let priceSeq = 0
  const instance = {
    name: 'stripe',
    supportedCurrencies: ['BRL', 'USD', 'EUR'],
    supportedIntervals: ['month', 'year'],
    supportedPaymentMethods: [],
    async createProduct(input: { name: string }) {
      if (failCreateProduct) throw new Error('Stripe is down')
      calls.products.push({ name: input.name })
      productSeq += 1
      return { id: `prod_${productSeq}`, name: input.name, metadata: {}, active: true, createdAt: new Date() }
    },
    async updateProduct(id: string): Promise<void> {
      calls.updatedProducts.push(id)
    },
    async archiveProduct(id: string): Promise<void> {
      calls.archivedProducts.push(id)
    },
    async archivePrice(id: string): Promise<void> {
      calls.archivedPrices.push(id)
    },
    async activatePrice(id: string): Promise<void> {
      calls.activatedPrices.push(id)
    },
    async createPrice(productId: string, input: { currency: string; unitAmountMicros: number }) {
      calls.prices.push({ currency: input.currency, unitAmountMicros: input.unitAmountMicros, productId })
      priceSeq += 1
      return {
        id: `price_${priceSeq}`,
        productId,
        currency: input.currency,
        unitAmountMicros: input.unitAmountMicros,
        interval: 'month' as const,
        intervalCount: 1,
        active: true,
        createdAt: new Date(),
        metadata: {},
        type: 'recurring' as const,
      }
    },
  }
  return instance as unknown as BillingProvider
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

const db = await startTestDb()
await runMigrations({ adminUrl: db.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
const adminPool = createDbPool(db.adminUrl)
const testRedis = await startTestRedis()
const redis = new Redis(testRedis.url)

// Garante que o app_user enxerga as tabelas de auth criadas pelas migrations
// (mesma preparação dos demais testes de sessão).
await adminPool.db.execute(sql`GRANT USAGE ON SCHEMA public TO app_user`)
await adminPool.db.execute(sql`GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO app_user`)

const registry = new ProviderRegistry()
registry.register(makeFakeProvider())

const appPool = createDbPool(db.appUrl)
const app = await buildApp({
  config: {
    DATABASE_URL: db.appUrl,
    REDIS_URL: testRedis.url,
    API_KEY_PEPPER: 'test-pepper-billing-catalog',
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
  providerRegistry: registry,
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

// Admin (sign-up fechado: provisionado direto no banco, como em produção).
const ADMIN_EMAIL = `admin-catalog-${Date.now()}@exemplo.com`
const ADMIN_PASSWORD = 'SenhaForte123!'
const adminUserId = randomUUID()
await adminPool.db.execute(sql`
  INSERT INTO admin_user (id, name, email, email_verified, role)
  VALUES (${adminUserId}, 'Admin Catalog', ${ADMIN_EMAIL}, true, 'superadmin')
`)
await adminPool.db.execute(sql`
  INSERT INTO admin_account (id, account_id, provider_id, user_id, password)
  VALUES (${randomUUID()}, ${adminUserId}, 'credential', ${adminUserId}, ${await hashPassword(ADMIN_PASSWORD)})
`)

const adminSignIn = await app.inject({
  method: 'POST',
  url: '/v1/auth/admin/sign-in/email',
  body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
})
expect(adminSignIn.statusCode).toBe(200)
const adminCookie = cookieOf(adminSignIn.headers['set-cookie'])

// Sessão verifier (role padrão, não admin) para os testes de autorização.
const VERIFIER_EMAIL = `verifier-catalog-${Date.now()}@exemplo.com`
const VERIFIER_PASSWORD = 'SenhaForte123!'
const verifierSignUp = await app.inject({
  method: 'POST',
  url: '/v1/auth/verifier/sign-up/email',
  body: { email: VERIFIER_EMAIL, password: VERIFIER_PASSWORD, name: 'Verifier Catalog' },
})
expect(verifierSignUp.statusCode).toBe(200)
const verifierCookie = cookieOf(verifierSignUp.headers['set-cookie'])

const ADMIN = { cookie: adminCookie, origin: 'http://admin.localhost:5173' }
const VERIFIER = { cookie: verifierCookie, origin: 'http://verifier.localhost:5174' }
const JSON_ADMIN = { ...ADMIN, 'content-type': 'application/json' }
const JSON_VERIFIER = { ...VERIFIER, 'content-type': 'application/json' }

const inject = (
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  headers: Record<string, string>,
  payload?: Record<string, unknown>,
) =>
  app.inject({
    method,
    url,
    headers,
    ...(payload === undefined ? {} : { payload }),
  })

beforeAll(() => {
  // isolamento: nenhum dado pré-existente esperado
})

// ---------------------------------------------------------------------------
// Autorização
// ---------------------------------------------------------------------------

describe('autorização do catálogo', () => {
  it('usuário não autenticado recebe 401', async () => {
    const res = await inject('GET', '/v1/services', {})
    expect(res.statusCode).toBe(401)
    expect(res.headers['content-type']).toContain('application/problem+json')
  })

  it('usuário autenticado sem role administrativa recebe 403', async () => {
    // Payloads válidos de propósito: a validação Zod do body roda antes do
    // preHandler, então um body inválido retornaria 400 antes do guard. Com
    // body válido, o guard administrativo é quem barra (403).
    const cases = [
      { method: 'GET', url: '/v1/services' },
      { method: 'GET', url: '/v1/plans' },
      { method: 'POST', url: '/v1/services', payload: { name: 'X' } },
      {
        method: 'POST',
        url: '/v1/plans',
        payload: { name: 'X', providerName: 'stripe', monthlyPriceMicros: 100_000_000 },
      },
    ] as const

    for (const route of cases) {
      const res = await inject(
        route.method,
        route.url,
        route.method === 'GET' ? VERIFIER : JSON_VERIFIER,
        'payload' in route ? route.payload : undefined,
      )
      expect(res.statusCode, `${route.method} ${route.url}`).toBe(403)
      expect(res.headers['content-type']).toContain('application/problem+json')
    }
  })

  it('administrador autorizado acessa o catálogo', async () => {
    const services = await inject('GET', '/v1/services', ADMIN)
    expect(services.statusCode).toBe(200)

    const plans = await inject('GET', '/v1/plans', ADMIN)
    expect(plans.statusCode).toBe(200)
  })
})

// ---------------------------------------------------------------------------
// Serviços
// ---------------------------------------------------------------------------

describe('serviços — CRUD via API', () => {
  it('cadastra serviço válido (201)', async () => {
    const res = await inject('POST', '/v1/services', JSON_ADMIN, {
      name: 'Validação de Endereço',
      description: 'Confere existência do endereço informado.',
    })
    expect(res.statusCode).toBe(201)
    const body = res.json() as { service: t.CatalogService }
    expect(body.service.name).toBe('Validação de Endereço')
    expect(body.service.slug).toBe('validacao-de-endereco')
    expect(body.service.status).toBe('active')
  })

  it('rejeita slug duplicado com 409', async () => {
    const res = await inject('POST', '/v1/services', JSON_ADMIN, {
      name: 'Outra coisa',
      slug: 'validacao-de-endereco',
    })
    expect(res.statusCode).toBe(409)
    expect(res.headers['content-type']).toContain('application/problem+json')
  })

  it('rejeita nome vazio com 400', async () => {
    for (const name of ['', '   ']) {
      const res = await inject('POST', '/v1/services', JSON_ADMIN, { name })
      expect(res.statusCode, `nome=${JSON.stringify(name)}`).toBe(400)
    }
  })

  it('atualiza serviço (PATCH)', async () => {
    const created = (
      await inject('POST', '/v1/services', JSON_ADMIN, { name: 'Serviço Atualizável' })
    ).json() as { service: t.CatalogService }

    const res = await inject('PATCH', `/v1/services/${created.service.id}`, JSON_ADMIN, {
      description: 'Descrição nova',
      metadata: { versao: 3 },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { service: t.CatalogService }
    expect(body.service.description).toBe('Descrição nova')
    expect(body.service.metadata).toEqual({ versao: 3 })
  })

  it('PATCH sem metadata preserva a configuração interna existente', async () => {
    const created = (
      await inject('POST', '/v1/services', JSON_ADMIN, {
        name: 'Serviço com Metadata',
        metadata: { owner: 'billing', rules: { retry: 3 } },
      })
    ).json() as { service: t.CatalogService }

    const res = await inject('PATCH', `/v1/services/${created.service.id}`, JSON_ADMIN, {
      name: 'Serviço com Metadata Renomeado',
      description: 'Somente os campos visíveis foram editados',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { service: t.CatalogService }
    expect(body.service.name).toBe('Serviço com Metadata Renomeado')
    expect(body.service.metadata).toEqual({ owner: 'billing', rules: { retry: 3 } })
  })

  it('arquiva e reativa serviço', async () => {
    const created = (
      await inject('POST', '/v1/services', JSON_ADMIN, { name: 'Serviço de Ciclo' })
    ).json() as { service: t.CatalogService }

    const archived = await inject('POST', `/v1/services/${created.service.id}/archive`, ADMIN)
    expect(archived.statusCode).toBe(200)
    expect((archived.json() as { service: t.CatalogService }).service.status).toBe('archived')

    // Ainda visível por ID (histórico preservado, sem exclusão física).
    const fetched = await inject('GET', `/v1/services/${created.service.id}`, ADMIN)
    expect(fetched.statusCode).toBe(200)

    const listArchived = await inject('GET', '/v1/services?status=archived', ADMIN)
    const archivedSlugs = (listArchived.json() as { services: t.CatalogService[] }).services.map(
      (s) => s.slug,
    )
    expect(archivedSlugs).toContain('servico-de-ciclo')

    const reactivated = await inject('POST', `/v1/services/${created.service.id}/reactivate`, ADMIN)
    expect(reactivated.statusCode).toBe(200)
    expect((reactivated.json() as { service: t.CatalogService }).service.status).toBe('active')
  })

  it('busca por nome (?search=) e 404 para id inexistente', async () => {
    const searched = await inject('GET', '/v1/services?search=Atualiz%C3%A1vel', ADMIN)
    const found = (searched.json() as { services: t.CatalogService[] }).services
    expect(found).toHaveLength(1)
    expect(found[0]?.slug).toBe('servico-atualizavel')

    const missing = await inject('GET', `/v1/services/${randomUUID()}`, ADMIN)
    expect(missing.statusCode).toBe(404)
  })
})

// ---------------------------------------------------------------------------
// Planos + Stripe
// ---------------------------------------------------------------------------

describe('planos — criação e sincronização com o provider', () => {
  it('cria plano com serviços: um Product e um Price no provider, plano + associações no banco', async () => {
    const serviceA = (
      await inject('POST', '/v1/services', JSON_ADMIN, { name: 'Endereço Plano' })
    ).json() as { service: t.CatalogService }
    const serviceB = (
      await inject('POST', '/v1/services', JSON_ADMIN, { name: 'Cadastral Plano' })
    ).json() as { service: t.CatalogService }

    const productsBefore = calls.products.length
    const pricesBefore = calls.prices.length

    const res = await inject('POST', '/v1/plans', JSON_ADMIN, {
      name: 'Plano Business',
      providerName: 'stripe',
      monthlyPriceMicros: 199_900_000,
      interval: 'month',
      // O formulário envia o trial no topo; o controller precisa repassá-lo às
      // features do domínio (que alimentam o Price e o trialPeriodDays local).
      trialPeriodDays: 14,
      features: {
        currency: 'BRL',
        validationsIncluded: 2000,
        // 2 centavos por excedente (múltiplo de 10.000 micros).
        overagePriceMicros: 20_000,
        debitMode: 'grace',
        features: ['advanced_reports'],
      },
      services: [
        { serviceId: serviceA.service.id, includedQuantity: 1500, maxUsage: 3000 },
        { serviceId: serviceB.service.id, includedQuantity: 500 },
      ],
    })

    expect(res.statusCode).toBe(201)
    const { plan } = res.json() as { plan: t.BillingPlan }
    expect(plan.monthlyPriceMicros).toBe(199_900_000)
    expect(plan.trialPeriodDays).toBe(14)
    expect((plan.features as { trialDays?: number }).trialDays).toBe(14)

    // Stripe: exatamente 1 Product e 1 Price criados (sem duplicação).
    expect(calls.products.length - productsBefore).toBe(1)
    expect(calls.prices.length - pricesBefore).toBe(1)
    expect(calls.prices[calls.prices.length - 1]?.unitAmountMicros).toBe(199_900_000)

    // Banco: plano + 2 associações, com os limites por serviço persistidos.
    const links = await adminPool.db
      .select()
      .from(t.billingPlanService)
      .where(eq(t.billingPlanService.planId, plan.id))
    expect(links).toHaveLength(2)
  })

  it('rejeita preço com fração de centavo ANTES de tocar o provider', async () => {
    const productsBefore = calls.products.length
    const pricesBefore = calls.prices.length

    const res = await inject('POST', '/v1/plans', JSON_ADMIN, {
      name: 'Plano Preço Quebrado',
      providerName: 'stripe',
      monthlyPriceMicros: 99_999_000, // 9999,9 centavos
    })

    expect(res.statusCode).toBe(400)
    expect(calls.products.length - productsBefore).toBe(0)
    expect(calls.prices.length - pricesBefore).toBe(0)

    const persisted = await adminPool.db
      .select()
      .from(t.billingPlan)
      .where(eq(t.billingPlan.name, 'Plano Preço Quebrado'))
    expect(persisted).toHaveLength(0)
  })

  it('rejeita nome vazio com 400 sem tocar o provider', async () => {
    const productsBefore = calls.products.length

    const res = await inject('POST', '/v1/plans', JSON_ADMIN, {
      name: '   ',
      providerName: 'stripe',
      monthlyPriceMicros: 100_000_000,
    })

    expect(res.statusCode).toBe(400)
    expect(calls.products.length - productsBefore).toBe(0)
  })

  it('rejeita franquia negativa na associação (400)', async () => {
    const created = (
      await inject('POST', '/v1/services', JSON_ADMIN, { name: 'Serviço Franquia' })
    ).json() as { service: t.CatalogService }

    const res = await inject('POST', '/v1/plans', JSON_ADMIN, {
      name: 'Plano Franquia Negativa',
      providerName: 'stripe',
      monthlyPriceMicros: 100_000_000,
      services: [{ serviceId: created.service.id, includedQuantity: -5 }],
    })
    expect(res.statusCode).toBe(400)
  })

  it('rejeita intervalo inválido (400, validação Zod)', async () => {
    const res = await inject('POST', '/v1/plans', JSON_ADMIN, {
      name: 'Plano Intervalo Ruim',
      providerName: 'stripe',
      monthlyPriceMicros: 100_000_000,
      interval: 'semana',
    })
    expect(res.statusCode).toBe(400)
  })

  it('permite plano sem serviços (201, zero associações)', async () => {
    const res = await inject('POST', '/v1/plans', JSON_ADMIN, {
      name: 'Plano Solo',
      providerName: 'stripe',
      monthlyPriceMicros: 50_000_000,
    })
    expect(res.statusCode).toBe(201)
    const { plan } = res.json() as { plan: t.BillingPlan }
    const links = await adminPool.db
      .select()
      .from(t.billingPlanService)
      .where(eq(t.billingPlanService.planId, plan.id))
    expect(links).toHaveLength(0)
  })

  it('falha do provider → 502 e banco consistente (sem plano persistido)', async () => {
    failCreateProduct = true
    try {
      const res = await inject('POST', '/v1/plans', JSON_ADMIN, {
        name: 'Plano Falha Stripe',
        providerName: 'stripe',
        monthlyPriceMicros: 100_000_000,
      })
      expect(res.statusCode).toBe(502)
      expect(res.headers['content-type']).toContain('application/problem+json')
    } finally {
      failCreateProduct = false
    }

    const persisted = await adminPool.db
      .select()
      .from(t.billingPlan)
      .where(eq(t.billingPlan.name, 'Plano Falha Stripe'))
    expect(persisted).toHaveLength(0)
  })
})

describe('planos — atualização preservando associações', () => {
  it('PATCH de nome/descrição atualiza o Product sem criar Price novo', async () => {
    const { plan } = (
      await inject('POST', '/v1/plans', JSON_ADMIN, {
        name: 'Plano Edição Simples',
        providerName: 'stripe',
        monthlyPriceMicros: 120_000_000,
      })
    ).json() as { plan: t.BillingPlan }

    const pricesBefore = calls.prices.length

    const res = await inject('PATCH', `/v1/plans/${plan.id}`, JSON_ADMIN, {
      name: 'Plano Edição Renomeado',
      description: 'Nova proposta comercial',
    })
    expect(res.statusCode).toBe(200)
    expect((res.json() as { plan: t.BillingPlan }).plan.name).toBe('Plano Edição Renomeado')

    // Sem troca de preço: nenhum Price novo criado (sem duplicação no Stripe).
    expect(calls.prices.length - pricesBefore).toBe(0)
  })

  it('PATCH de preço cria NOVO Price e arquiva o antigo, preservando o Product', async () => {
    const { plan } = (
      await inject('POST', '/v1/plans', JSON_ADMIN, {
        name: 'Plano Reajuste API',
        providerName: 'stripe',
        monthlyPriceMicros: 100_000_000,
      })
    ).json() as { plan: t.BillingPlan }
    const oldPriceId = plan.providerPriceId
    const productsBefore = calls.products.length
    const pricesBefore = calls.prices.length

    const res = await inject('PATCH', `/v1/plans/${plan.id}`, JSON_ADMIN, {
      monthlyPriceMicros: 150_000_000,
    })
    expect(res.statusCode).toBe(200)
    const updated = (res.json() as { plan: t.BillingPlan }).plan

    expect(updated.monthlyPriceMicros).toBe(150_000_000)
    expect(updated.providerPriceId).not.toBe(oldPriceId)
    // Mesmo Product reutilizado; novo Price criado e antigo arquivado.
    expect(calls.products.length - productsBefore).toBe(0)
    expect(calls.prices.length - pricesBefore).toBe(1)
    expect(calls.archivedPrices).toContain(oldPriceId)
  })

  it('PATCH com services preserva associações não modificadas e substitui o conjunto', async () => {
    const serviceA = (await inject('POST', '/v1/services', JSON_ADMIN, { name: 'Preserva A' })).json() as {
      service: t.CatalogService
    }
    const serviceB = (await inject('POST', '/v1/services', JSON_ADMIN, { name: 'Preserva B' })).json() as {
      service: t.CatalogService
    }

    const { plan } = (
      await inject('POST', '/v1/plans', JSON_ADMIN, {
        name: 'Plano Preserva API',
        providerName: 'stripe',
        monthlyPriceMicros: 80_000_000,
        services: [
          {
            serviceId: serviceA.service.id,
            includedQuantity: 100,
            maxUsage: 400,
            config: { tier: 'gold', retries: 3 },
          },
          { serviceId: serviceB.service.id, includedQuantity: 50 },
        ],
      })
    ).json() as { plan: t.BillingPlan }

    // Envia apenas A sem maxUsage: A atualiza a franquia preservando o limite;
    // B sai do plano.
    const res = await inject('PUT', `/v1/plans/${plan.id}/services`, JSON_ADMIN, {
      services: [{ serviceId: serviceA.service.id, includedQuantity: 120 }],
    })
    expect(res.statusCode).toBe(200)
    const links = (
      res.json() as {
        services: Array<{
          service: { id: string }
          includedQuantity: number | null
          maxUsage: number | null
          config: Record<string, unknown>
        }>
      }
    ).services
    expect(links).toHaveLength(1)
    expect(links[0]?.service.id).toBe(serviceA.service.id)
    expect(links[0]?.includedQuantity).toBe(120)
    expect(links[0]?.maxUsage).toBe(400)
    // O formulário não edita config; omiti-la não pode apagá-la.
    expect(links[0]?.config).toEqual({ tier: 'gold', retries: 3 })
  })

  it('PATCH com snapshot antigo retorna 409 antes do provider e preserva o vínculo concorrente', async () => {
    const serviceA = (
      await inject('POST', '/v1/services', JSON_ADMIN, { name: 'Concorrência A' })
    ).json() as {
      service: t.CatalogService
    }
    const serviceB = (
      await inject('POST', '/v1/services', JSON_ADMIN, { name: 'Concorrência B' })
    ).json() as {
      service: t.CatalogService
    }
    const { plan } = (
      await inject('POST', '/v1/plans', JSON_ADMIN, {
        name: 'Plano Concorrência API',
        providerName: 'stripe',
        monthlyPriceMicros: 75_000_000,
        services: [{ serviceId: serviceA.service.id }],
      })
    ).json() as { plan: t.BillingPlan }

    const initialDetail = await inject('GET', `/v1/plans/${plan.id}`, ADMIN)
    const initialLinks = (
      initialDetail.json() as { services: Array<{ service: { id: string }; updatedAt: string }> }
    ).services
    const expectedServicesUpdatedAt = initialLinks[0]?.updatedAt
    expect(expectedServicesUpdatedAt).toBeDefined()

    // Outro admin adiciona B depois que o editor carregou apenas A.
    const added = await inject('POST', `/v1/plans/${plan.id}/services`, JSON_ADMIN, {
      serviceId: serviceB.service.id,
    })
    expect(added.statusCode).toBe(201)

    const productsBefore = calls.products.length
    const updatedProductsBefore = calls.updatedProducts.length
    const pricesBefore = calls.prices.length
    const stale = await inject('PATCH', `/v1/plans/${plan.id}`, JSON_ADMIN, {
      name: 'Plano Concorrência API v2',
      services: [{ serviceId: serviceA.service.id }],
      expectedServicesUpdatedAt,
    })
    expect(stale.statusCode).toBe(409)
    expect(calls.products.length).toBe(productsBefore)
    expect(calls.updatedProducts.length).toBe(updatedProductsBefore)
    expect(calls.prices.length).toBe(pricesBefore)

    const preserved = await inject('GET', `/v1/plans/${plan.id}`, ADMIN)
    const preservedBody = preserved.json() as {
      plan: t.BillingPlan
      services: Array<{ service: { id: string }; updatedAt: string }>
    }
    expect(preservedBody.plan.name).toBe('Plano Concorrência API')
    expect(preservedBody.services.map((link) => link.service.id).sort()).toEqual(
      [serviceA.service.id, serviceB.service.id].sort(),
    )

    // Com a versão atual, o mesmo editor pode revisar e salvar o conjunto completo.
    const currentVersion = preservedBody.services.reduce<string | null>(
      (latest, link) => (latest === null || link.updatedAt > latest ? link.updatedAt : latest),
      null,
    )
    const retry = await inject('PATCH', `/v1/plans/${plan.id}`, JSON_ADMIN, {
      name: 'Plano Concorrência API v2',
      services: [{ serviceId: serviceA.service.id }, { serviceId: serviceB.service.id }],
      expectedServicesUpdatedAt: currentVersion,
    })
    expect(retry.statusCode).toBe(200)
    expect((retry.json() as { plan: t.BillingPlan }).plan.name).toBe('Plano Concorrência API v2')
  })
})

describe('planos — arquivamento e reativação', () => {
  it('archive → ok, status archived, Price arquivado no provider; reactivate → ativo', async () => {
    const { plan } = (
      await inject('POST', '/v1/plans', JSON_ADMIN, {
        name: 'Plano Ciclo API',
        providerName: 'stripe',
        monthlyPriceMicros: 70_000_000,
      })
    ).json() as { plan: t.BillingPlan }
    const priceId = plan.providerPriceId ?? ''

    const archived = await inject('POST', `/v1/plans/${plan.id}/archive`, ADMIN)
    expect(archived.statusCode).toBe(200)
    expect((archived.json() as { ok: boolean }).ok).toBe(true)
    expect(calls.archivedPrices).toContain(priceId)

    const detail = await inject('GET', `/v1/plans/${plan.id}`, ADMIN)
    expect((detail.json() as { plan: t.BillingPlan }).plan.status).toBe('archived')

    const reactivated = await inject('POST', `/v1/plans/${plan.id}/reactivate`, ADMIN)
    expect(reactivated.statusCode).toBe(200)
    expect((reactivated.json() as { plan: t.BillingPlan }).plan.status).toBe('active')
    expect(calls.activatedPrices).toContain(priceId)
  })
})

// ---------------------------------------------------------------------------
// Associação via endpoints dedicados
// ---------------------------------------------------------------------------

describe('associação plano ↔ serviço via API', () => {
  it('GET /plans/available-services lista apenas serviços ativos', async () => {
    const archiveMe = (await inject('POST', '/v1/services', JSON_ADMIN, { name: 'Indisponível' })).json() as {
      service: t.CatalogService
    }
    await inject('POST', `/v1/services/${archiveMe.service.id}/archive`, ADMIN)

    const res = await inject('GET', '/v1/plans/available-services', ADMIN)
    expect(res.statusCode).toBe(200)
    const slugs = (res.json() as { services: t.CatalogService[] }).services.map((s) => s.slug)
    expect(slugs).not.toContain('indisponivel')
    expect(slugs).toContain('endereco-plano')
  })

  it('POST associa serviço; duplicado → 409; PATCH atualiza limites; DELETE remove', async () => {
    const service = (
      await inject('POST', '/v1/services', JSON_ADMIN, { name: 'Associação Direta' })
    ).json() as { service: t.CatalogService }
    const { plan } = (
      await inject('POST', '/v1/plans', JSON_ADMIN, {
        name: 'Plano Associação Direta',
        providerName: 'stripe',
        monthlyPriceMicros: 60_000_000,
      })
    ).json() as { plan: t.BillingPlan }

    const added = await inject('POST', `/v1/plans/${plan.id}/services`, JSON_ADMIN, {
      serviceId: service.service.id,
      includedQuantity: 30,
    })
    expect(added.statusCode).toBe(201)
    expect((added.json() as { link: { includedQuantity: number } }).link.includedQuantity).toBe(30)

    const duplicate = await inject('POST', `/v1/plans/${plan.id}/services`, JSON_ADMIN, {
      serviceId: service.service.id,
    })
    expect(duplicate.statusCode).toBe(409)

    const updated = await inject('PATCH', `/v1/plans/${plan.id}/services/${service.service.id}`, JSON_ADMIN, {
      maxUsage: 250,
    })
    expect(updated.statusCode).toBe(200)
    const link = (updated.json() as { link: { includedQuantity: number | null; maxUsage: number | null } })
      .link
    expect(link.includedQuantity).toBe(30)
    expect(link.maxUsage).toBe(250)

    const removed = await inject('DELETE', `/v1/plans/${plan.id}/services/${service.service.id}`, ADMIN)
    expect(removed.statusCode).toBe(200)
    const again = await inject('DELETE', `/v1/plans/${plan.id}/services/${service.service.id}`, ADMIN)
    expect(again.statusCode).toBe(404)
  })

  it('PUT com o mesmo serviço duas vezes → 409', async () => {
    const service = (await inject('POST', '/v1/services', JSON_ADMIN, { name: 'Duplo PUT' })).json() as {
      service: t.CatalogService
    }
    const { plan } = (
      await inject('POST', '/v1/plans', JSON_ADMIN, {
        name: 'Plano Duplo PUT',
        providerName: 'stripe',
        monthlyPriceMicros: 40_000_000,
      })
    ).json() as { plan: t.BillingPlan }

    const res = await inject('PUT', `/v1/plans/${plan.id}/services`, JSON_ADMIN, {
      services: [
        { serviceId: service.service.id, includedQuantity: 1 },
        { serviceId: service.service.id, includedQuantity: 2 },
      ],
    })
    expect(res.statusCode).toBe(409)
  })

  it('PUT associando serviço arquivado em plano novo → 400', async () => {
    const service = (await inject('POST', '/v1/services', JSON_ADMIN, { name: 'Arquivado PUT' })).json() as {
      service: t.CatalogService
    }
    await inject('POST', `/v1/services/${service.service.id}/archive`, ADMIN)

    const { plan } = (
      await inject('POST', '/v1/plans', JSON_ADMIN, {
        name: 'Plano Arquivado PUT',
        providerName: 'stripe',
        monthlyPriceMicros: 30_000_000,
      })
    ).json() as { plan: t.BillingPlan }

    const res = await inject('PUT', `/v1/plans/${plan.id}/services`, JSON_ADMIN, {
      services: [{ serviceId: service.service.id }],
    })
    expect(res.statusCode).toBe(400)
  })

  it('GET /plans/:id retorna plano com serviços (detalhe)', async () => {
    const service = (
      await inject('POST', '/v1/services', JSON_ADMIN, { name: 'Detalhe Serviço' })
    ).json() as { service: t.CatalogService }
    const { plan } = (
      await inject('POST', '/v1/plans', JSON_ADMIN, {
        name: 'Plano Detalhe',
        providerName: 'stripe',
        monthlyPriceMicros: 20_000_000,
        services: [{ serviceId: service.service.id, includedQuantity: 10 }],
      })
    ).json() as { plan: t.BillingPlan }

    const res = await inject('GET', `/v1/plans/${plan.id}`, ADMIN)
    expect(res.statusCode).toBe(200)
    const detail = res.json() as { plan: t.BillingPlan; services: unknown[] }
    expect(detail.plan.id).toBe(plan.id)
    expect(detail.services).toHaveLength(1)
  })
})
