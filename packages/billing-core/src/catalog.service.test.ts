import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createDbPool, runMigrations, sql } from '@comprova/db'
import * as t from '@comprova/db'
import { startTestDb, TEST_APP_DB_PASSWORD } from '@comprova/testing'
import { BillingError } from './errors.js'
import { CatalogService } from './catalog.service.js'
import { BillingPlanService } from './plan.service.js'
import { ProviderRegistry } from './provider-registry.js'
import type { BillingProvider } from './provider.js'

const db = await startTestDb()
await runMigrations({ adminUrl: db.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
const adminPool = createDbPool(db.adminUrl)

const ADMIN_ID = 'admin-catalog-test'

beforeEach(async () => {
  // slug é UNIQUE: limpa dados de testes anteriores (associação primeiro, FK).
  await adminPool.db.delete(t.billingPlanService)
  await adminPool.db.delete(t.billingPlan)
  await adminPool.db.delete(t.catalogService)
  await adminPool.db
    .insert(t.adminAuthUser)
    .values({ id: ADMIN_ID, name: 'Admin', email: 'admin-catalog@test.local' })
    .onConflictDoNothing()
})

afterAll(async () => {
  await adminPool.end()
  await db.stop()
})

const makeCatalog = (): CatalogService => new CatalogService(adminPool.db)

// ---------------------------------------------------------------------------
// Provider falso (planos criados nos testes de associação sincronizam com ele)
// ---------------------------------------------------------------------------

const makeProvider = (): BillingProvider => {
  let productSeq = 0
  let priceSeq = 0
  const instance = {
    name: 'stripe',
    supportedCurrencies: ['BRL', 'USD', 'EUR'],
    supportedIntervals: ['month', 'year'],
    supportedPaymentMethods: [],
    async createProduct(input: { name: string }) {
      productSeq += 1
      return { id: `prod_${productSeq}`, name: input.name, metadata: {}, active: true, createdAt: new Date() }
    },
    async updateProduct(): Promise<void> {},
    async archiveProduct(): Promise<void> {},
    async archivePrice(): Promise<void> {},
    async activatePrice(): Promise<void> {},
    async createPrice(productId: string, input: { currency: string; unitAmountMicros: number }) {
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

const makePlanService = (): BillingPlanService => {
  const registry = new ProviderRegistry()
  registry.register(makeProvider())
  return new BillingPlanService(adminPool.db, registry)
}

const basePlanInput = {
  providerName: 'stripe',
  monthlyPriceMicros: 99_900_000,
  createdByAdminId: ADMIN_ID,
  features: {
    currency: 'BRL' as const,
    validationsIncluded: 500,
    overagePriceMicros: 20_000,
    debitMode: 'grace' as const,
    features: [],
    overageAllowed: false,
    maxOverageUnits: 0,
  },
}

/** Cria dois serviços ativos e devolve os ids, prontos para associar. */
const seedTwoServices = async (): Promise<readonly [string, string]> => {
  const catalog = makeCatalog()
  const a = await catalog.createService({ name: 'Validação de Endereço' })
  const b = await catalog.createService({ name: 'Consulta Cadastral' })
  return [a.id, b.id]
}

const isBillingErrorWith = async (promise: Promise<unknown>, kind: string, pattern: RegExp) => {
  const error = await promise.catch((e: unknown) => e)
  expect(error).toBeInstanceOf(BillingError)
  expect((error as BillingError).kind).toBe(kind)
  expect((error as BillingError).message).toMatch(pattern)
}

// ---------------------------------------------------------------------------
// Serviços
// ---------------------------------------------------------------------------

describe('CatalogService.createService', () => {
  it('cadastra serviço válido com slug derivado do nome', async () => {
    const catalog = makeCatalog()
    const service = await catalog.createService({
      name: '  Validação de Endereço  ',
      description: 'Confere existência e correspondência do endereço.',
      metadata: { unit: 'validation' },
    })

    expect(service.name).toBe('Validação de Endereço')
    expect(service.slug).toBe('validacao-de-endereco')
    expect(service.status).toBe('active')
    expect(service.description).toBe('Confere existência e correspondência do endereço.')
    expect(service.metadata).toEqual({ unit: 'validation' })
  })

  it('usa slug explícito quando informado', async () => {
    const service = await makeCatalog().createService({ name: 'Consulta Geográfica', slug: 'geo-lookup' })
    expect(service.slug).toBe('geo-lookup')
  })

  it('rejeita slug duplicado (conflict)', async () => {
    const catalog = makeCatalog()
    await catalog.createService({ name: 'Validação de Endereço' })
    await isBillingErrorWith(
      catalog.createService({ name: 'Outro nome', slug: 'validacao-de-endereco' }),
      'conflict',
      /slug/i,
    )
  })

  it('rejeita nome derivando slug já existente', async () => {
    const catalog = makeCatalog()
    await catalog.createService({ name: 'Consulta Cadastral' })
    await isBillingErrorWith(catalog.createService({ name: 'Consulta Cadastral' }), 'conflict', /slug/i)
  })

  it('rejeita nome vazio ou composto só por espaços', async () => {
    const catalog = makeCatalog()
    await isBillingErrorWith(catalog.createService({ name: '' }), 'validation', /obrigatório/i)
    await isBillingErrorWith(catalog.createService({ name: '    ' }), 'validation', /obrigatório/i)
  })
})

describe('CatalogService.updateService', () => {
  it('atualiza nome, descrição e metadata preservando identidade', async () => {
    const catalog = makeCatalog()
    const created = await catalog.createService({ name: 'Validação de Endereço' })

    const updated = await catalog.updateService(created.id, {
      name: 'Validação de Endereço v2',
      description: 'Nova descrição',
      metadata: { version: 2 },
    })

    expect(updated.id).toBe(created.id)
    expect(updated.name).toBe('Validação de Endereço v2')
    // O slug é identificador estável: não muda implicitamente com o nome.
    expect(updated.slug).toBe('validacao-de-endereco')
    expect(updated.description).toBe('Nova descrição')
    expect(updated.metadata).toEqual({ version: 2 })
  })

  it('altera o slug apenas quando enviado explicitamente', async () => {
    const catalog = makeCatalog()
    const created = await catalog.createService({ name: 'Serviço Renomeável' })

    const updated = await catalog.updateService(created.id, { slug: 'servico-renomeado' })
    expect(updated.slug).toBe('servico-renomeado')
  })

  it('limpa descrição com string vazia ou null', async () => {
    const catalog = makeCatalog()
    const created = await catalog.createService({ name: 'Serviço', description: 'Antes' })

    const cleared = await catalog.updateService(created.id, { description: null })
    expect(cleared.description).toBeNull()
  })

  it('rejeita slug explícito já usado por outro serviço', async () => {
    const catalog = makeCatalog()
    const a = await catalog.createService({ name: 'Serviço A' })
    await catalog.createService({ name: 'Serviço B' })

    await isBillingErrorWith(catalog.updateService(a.id, { slug: 'servico-b' }), 'conflict', /slug/i)
  })

  it('rejeita nome vazio na atualização', async () => {
    const catalog = makeCatalog()
    const created = await catalog.createService({ name: 'Serviço' })
    await isBillingErrorWith(catalog.updateService(created.id, { name: '  ' }), 'validation', /obrigatório/i)
  })

  it('404 para serviço inexistente', async () => {
    await isBillingErrorWith(
      makeCatalog().updateService('00000000-0000-0000-0000-000000000001', { name: 'X' }),
      'not_found',
      /não encontrado/i,
    )
  })
})

describe('CatalogService arquivamento', () => {
  it('arquiva sem apagar e reativa em seguida', async () => {
    const catalog = makeCatalog()
    const created = await catalog.createService({ name: 'Serviço Transiente' })

    const archived = await catalog.archiveService(created.id)
    expect(archived.status).toBe('archived')

    // O registro continua legível (histórico preservado).
    const fetched = await catalog.getService(created.id)
    expect(fetched.status).toBe('archived')

    const reactivated = await catalog.reactivateService(created.id)
    expect(reactivated.status).toBe('active')
  })

  it('lista por status e busca por nome', async () => {
    const catalog = makeCatalog()
    const a = await catalog.createService({ name: 'Validação de Endereço' })
    await catalog.createService({ name: 'Consulta Cadastral' })
    await catalog.archiveService(a.id)

    const active = await catalog.listServices({ status: 'active' })
    expect(active.map((s) => s.slug)).toEqual(['consulta-cadastral'])

    const archived = await catalog.listServices({ status: 'archived' })
    expect(archived).toHaveLength(1)
    expect(archived[0]?.slug).toBe('validacao-de-endereco')

    const searched = await catalog.listServices({ search: 'cadastral' })
    expect(searched).toHaveLength(1)
    expect(searched[0]?.slug).toBe('consulta-cadastral')
  })
})

// ---------------------------------------------------------------------------
// Associação plano ↔ serviço
// ---------------------------------------------------------------------------

describe('CatalogService.replacePlanServices', () => {
  it('associa múltiplos serviços com franquia e limite por vínculo', async () => {
    const [a, b] = await seedTwoServices()
    const plan = await makePlanService().createPlan({ ...basePlanInput, name: 'Plano Multi' })

    const links = await makeCatalog().replacePlanServices(plan.id, [
      { serviceId: a, includedQuantity: 200, maxUsage: 500 },
      { serviceId: b, includedQuantity: 100 },
    ])

    expect(links).toHaveLength(2)
    const linkA = links.find((l) => l.service.id === a)
    const linkB = links.find((l) => l.service.id === b)
    expect(linkA?.includedQuantity).toBe(200)
    expect(linkA?.maxUsage).toBe(500)
    expect(linkB?.includedQuantity).toBe(100)
    expect(linkB?.maxUsage).toBeNull()
  })

  it('rejeita o mesmo serviço informado duas vezes', async () => {
    const [a] = await seedTwoServices()
    const plan = await makePlanService().createPlan({ ...basePlanInput, name: 'Plano Dup' })

    await isBillingErrorWith(
      makeCatalog().replacePlanServices(plan.id, [
        { serviceId: a, includedQuantity: 10 },
        { serviceId: a, includedQuantity: 20 },
      ]),
      'conflict',
      /mais de uma vez/i,
    )
  })

  it('rejeita serviço arquivado em nova associação e mantém o plano sem alterações', async () => {
    const [a, b] = await seedTwoServices()
    const catalog = makeCatalog()
    const plan = await makePlanService().createPlan({ ...basePlanInput, name: 'Plano Arq' })
    await catalog.replacePlanServices(plan.id, [{ serviceId: b }])

    await catalog.archiveService(a)

    await isBillingErrorWith(
      catalog.replacePlanServices(plan.id, [{ serviceId: b, includedQuantity: 1 }, { serviceId: a }]),
      'validation',
      /arquivado/i,
    )

    // Transacional: a falha não derrubou a associação pré-existente nem alterou limites.
    const links = await catalog.listPlanServices(plan.id)
    expect(links).toHaveLength(1)
    expect(links[0]?.service.id).toBe(b)
    expect(links[0]?.includedQuantity).toBeNull()
  })

  it('permite manter serviço que foi arquivado já associado (histórico)', async () => {
    const [a] = await seedTwoServices()
    const catalog = makeCatalog()
    const plan = await makePlanService().createPlan({ ...basePlanInput, name: 'Plano Hist' })
    await catalog.replacePlanServices(plan.id, [{ serviceId: a, includedQuantity: 50 }])

    await catalog.archiveService(a)

    // Atualiza outro campo do vínculo: o serviço arquivado permanece associado.
    const links = await catalog.replacePlanServices(plan.id, [{ serviceId: a, includedQuantity: 80 }])
    expect(links).toHaveLength(1)
    expect(links[0]?.service.status).toBe('archived')
    expect(links[0]?.includedQuantity).toBe(80)
  })

  it('preserva configuração não modificada ao substituir o conjunto', async () => {
    const [a, b] = await seedTwoServices()
    const catalog = makeCatalog()
    const plan = await makePlanService().createPlan({ ...basePlanInput, name: 'Plano Preserva' })
    await catalog.replacePlanServices(plan.id, [
      { serviceId: a, includedQuantity: 100, maxUsage: 300, config: { priority: 'high' } },
      { serviceId: b, includedQuantity: 40 },
    ])

    // Envia apenas o serviço `b` com config parcial: `a` é removido e `b`
    // preserva o que não foi reenviado.
    const links = await catalog.replacePlanServices(plan.id, [{ serviceId: b, maxUsage: 900 }])
    expect(links).toHaveLength(1)
    expect(links[0]?.service.id).toBe(b)
    expect(links[0]?.maxUsage).toBe(900)
    expect(links[0]?.includedQuantity).toBe(40)
  })

  it('remove associações ausentes do payload', async () => {
    const [a, b] = await seedTwoServices()
    const catalog = makeCatalog()
    const plan = await makePlanService().createPlan({ ...basePlanInput, name: 'Plano Remove' })
    await catalog.replacePlanServices(plan.id, [{ serviceId: a }, { serviceId: b }])

    const links = await catalog.replacePlanServices(plan.id, [{ serviceId: a }])
    expect(links.map((l) => l.service.id)).toEqual([a])

    const empty = await catalog.replacePlanServices(plan.id, [])
    expect(empty).toHaveLength(0)
  })

  it('rejeita franquia maior que o limite do serviço', async () => {
    const [a] = await seedTwoServices()
    const plan = await makePlanService().createPlan({ ...basePlanInput, name: 'Plano Inconsistente' })

    await isBillingErrorWith(
      makeCatalog().replacePlanServices(plan.id, [{ serviceId: a, includedQuantity: 500, maxUsage: 100 }]),
      'validation',
      /limite/i,
    )
  })

  it('rejeita valores negativos', async () => {
    const [a] = await seedTwoServices()
    const plan = await makePlanService().createPlan({ ...basePlanInput, name: 'Plano Negativo' })

    await isBillingErrorWith(
      makeCatalog().replacePlanServices(plan.id, [{ serviceId: a, includedQuantity: -1 }]),
      'validation',
      /inteiro não negativo/i,
    )
  })

  it('404 para serviço inexistente no payload', async () => {
    const plan = await makePlanService().createPlan({ ...basePlanInput, name: 'Plano Fantasma' })
    await isBillingErrorWith(
      makeCatalog().replacePlanServices(plan.id, [{ serviceId: '00000000-0000-0000-0000-000000000009' }]),
      'not_found',
      /não encontrado/i,
    )
  })
})

describe('CatalogService.addPlanService / updatePlanService / removePlanService', () => {
  it('associa um serviço e rejeita duplicidade', async () => {
    const [a] = await seedTwoServices()
    const catalog = makeCatalog()
    const plan = await makePlanService().createPlan({ ...basePlanInput, name: 'Plano Add' })

    const link = await catalog.addPlanService(plan.id, { serviceId: a, includedQuantity: 25 })
    expect(link.service.id).toBe(a)
    expect(link.includedQuantity).toBe(25)
    expect(link.enabled).toBe(true)

    await isBillingErrorWith(catalog.addPlanService(plan.id, { serviceId: a }), 'conflict', /já associado/i)
  })

  it('rejeita associar serviço arquivado', async () => {
    const [a] = await seedTwoServices()
    const catalog = makeCatalog()
    await catalog.archiveService(a)
    const plan = await makePlanService().createPlan({ ...basePlanInput, name: 'Plano Arq Add' })

    await isBillingErrorWith(catalog.addPlanService(plan.id, { serviceId: a }), 'validation', /arquivado/i)
  })

  it('atualiza limites preservando os demais campos', async () => {
    const [a] = await seedTwoServices()
    const catalog = makeCatalog()
    const plan = await makePlanService().createPlan({ ...basePlanInput, name: 'Plano Update' })
    await catalog.addPlanService(plan.id, {
      serviceId: a,
      includedQuantity: 10,
      maxUsage: 50,
      config: { tier: 1 },
    })

    const updated = await catalog.updatePlanService(plan.id, a, { includedQuantity: 20 })
    expect(updated.includedQuantity).toBe(20)
    expect(updated.maxUsage).toBe(50)
    expect(updated.config).toEqual({ tier: 1 })

    // Desabilita sem tocar nos limites.
    const disabled = await catalog.updatePlanService(plan.id, a, { enabled: false })
    expect(disabled.enabled).toBe(false)
    expect(disabled.includedQuantity).toBe(20)
  })

  it('404 ao atualizar associação inexistente', async () => {
    const [a] = await seedTwoServices()
    const plan = await makePlanService().createPlan({ ...basePlanInput, name: 'Plano Orfão' })

    await isBillingErrorWith(
      makeCatalog().updatePlanService(plan.id, a, { maxUsage: 10 }),
      'not_found',
      /não encontrada/i,
    )
  })

  it('remove associação e 404 na segunda remoção', async () => {
    const [a] = await seedTwoServices()
    const catalog = makeCatalog()
    const plan = await makePlanService().createPlan({ ...basePlanInput, name: 'Plano Del' })
    await catalog.addPlanService(plan.id, { serviceId: a })

    await catalog.removePlanService(plan.id, a)
    expect(await catalog.listPlanServices(plan.id)).toHaveLength(0)

    await isBillingErrorWith(catalog.removePlanService(plan.id, a), 'not_found', /não encontrada/i)
  })
})

// ---------------------------------------------------------------------------
// Integração plano + serviços (transação atômica)
// ---------------------------------------------------------------------------

describe('planos com serviços — atomicidade', () => {
  it('createPlan persiste plano e serviços na mesma transação', async () => {
    const [a, b] = await seedTwoServices()
    const planService = makePlanService()

    const plan = await planService.createPlan({
      ...basePlanInput,
      name: 'Plano Completo',
      services: [
        { serviceId: a, includedQuantity: 300 },
        { serviceId: b, maxUsage: 1000 },
      ],
    })

    const detail = await planService.getPlanDetail(plan.id)
    expect(detail.services).toHaveLength(2)
    expect(detail.services.find((l) => l.service.id === a)?.includedQuantity).toBe(300)
  })

  it('createPlan com serviço inválido falha sem persistir plano nem associações', async () => {
    const [a] = await seedTwoServices()
    const catalog = makeCatalog()
    const planService = makePlanService()

    // Serviço válido + serviço inexistente: a transação inteira reverte.
    await isBillingErrorWith(
      planService.createPlan({
        ...basePlanInput,
        name: 'Plano Rollback',
        services: [{ serviceId: a }, { serviceId: '00000000-0000-0000-0000-000000000008' }],
      }),
      'not_found',
      /não encontrado/i,
    )

    const plans = await adminPool.db.select().from(t.billingPlan)
    expect(plans).toHaveLength(0)
    const links = await adminPool.db.select().from(t.billingPlanService)
    expect(links).toHaveLength(0)
  })

  it('updatePlan sem `services` preserva associações existentes', async () => {
    const [a] = await seedTwoServices()
    const planService = makePlanService()
    const plan = await planService.createPlan({
      ...basePlanInput,
      name: 'Plano Preservado',
      services: [{ serviceId: a, includedQuantity: 42 }],
    })

    await planService.updatePlan(plan.id, { name: 'Plano Preservado v2' })

    const detail = await planService.getPlanDetail(plan.id)
    expect(detail.plan.name).toBe('Plano Preservado v2')
    expect(detail.services).toHaveLength(1)
    expect(detail.services[0]?.includedQuantity).toBe(42)
  })

  it('updatePlan com `services` substitui o conjunto preservando não enviados', async () => {
    const [a, b] = await seedTwoServices()
    const planService = makePlanService()
    const catalog = makeCatalog()
    const plan = await planService.createPlan({
      ...basePlanInput,
      name: 'Plano Substitui',
      services: [
        { serviceId: a, includedQuantity: 10, maxUsage: 100 },
        { serviceId: b, includedQuantity: 5 },
      ],
    })

    // Envia `a` sem maxUsage (preserva o 100 existente) e remove `b`.
    const detail = await planService.getPlanDetail(plan.id)
    expect(detail.services).toHaveLength(2)
    const expectedServicesVersion = await catalog.getPlanServicesVersion(plan.id)

    await planService.updatePlan(plan.id, {
      services: [{ serviceId: a, includedQuantity: 15 }],
      expectedServicesVersion,
    })

    const after = await catalog.listPlanServices(plan.id)
    expect(after).toHaveLength(1)
    expect(after[0]?.service.id).toBe(a)
    expect(after[0]?.includedQuantity).toBe(15)
    expect(after[0]?.maxUsage).toBe(100)
  })

  it('updatePlan rejeita snapshot antigo e preserva vínculo criado por outra operação', async () => {
    const [a, b] = await seedTwoServices()
    const planService = makePlanService()
    const catalog = makeCatalog()
    const plan = await planService.createPlan({
      ...basePlanInput,
      name: 'Plano Concorrente',
      services: [{ serviceId: a }],
    })
    const expectedServicesVersion = await catalog.getPlanServicesVersion(plan.id)

    // Outra operação adiciona B depois que o editor leu apenas A.
    await catalog.addPlanService(plan.id, { serviceId: b })

    await isBillingErrorWith(
      planService.updatePlan(plan.id, {
        name: 'Plano Concorrente v2',
        services: [{ serviceId: a }],
        expectedServicesVersion,
      }),
      'conflict',
      /alterados por outra operação/i,
    )

    const detail = await planService.getPlanDetail(plan.id)
    expect(detail.plan.name).toBe('Plano Concorrente')
    expect(detail.services.map((link) => link.service.id).toSorted()).toEqual([a, b].toSorted())
  })

  it('updatePlan rejeita snapshot anterior a uma remoção sem restaurar a associação', async () => {
    const [a, b] = await seedTwoServices()
    const planService = makePlanService()
    const catalog = makeCatalog()
    const plan = await planService.createPlan({
      ...basePlanInput,
      name: 'Plano Remoção Concorrente',
      services: [{ serviceId: a }, { serviceId: b }],
    })
    const expectedServicesVersion = await catalog.getPlanServicesVersion(plan.id)

    // A remoção de A não altera o updatedAt de B; o fingerprint ainda muda.
    await catalog.removePlanService(plan.id, a)

    await isBillingErrorWith(
      planService.updatePlan(plan.id, {
        services: [{ serviceId: a }, { serviceId: b }],
        expectedServicesVersion,
      }),
      'conflict',
      /alterados por outra operação/i,
    )

    const detail = await planService.getPlanDetail(plan.id)
    expect(detail.services.map((link) => link.service.id)).toEqual([b])
    expect(detail.servicesVersion).not.toBe(expectedServicesVersion)
  })

  it('addPlanService aguarda o lock compartilhado do plano antes de escrever', async () => {
    const [a] = await seedTwoServices()
    const plan = await makePlanService().createPlan({ ...basePlanInput, name: 'Plano Lock' })
    const lockPool = createDbPool(db.adminUrl, { max: 1 })

    try {
      await lockPool.db.execute(sql`BEGIN`)
      await lockPool.db.execute(sql`SELECT plan_id FROM billing_plan WHERE plan_id = ${plan.id} FOR UPDATE`)

      const pending = makeCatalog().addPlanService(plan.id, { serviceId: a })
      const outcome = await Promise.race([
        pending.then(() => 'completed' as const),
        new Promise<'blocked'>((resolve) => setTimeout(() => resolve('blocked'), 200)),
      ])
      expect(outcome).toBe('blocked')

      await lockPool.db.execute(sql`COMMIT`)
      await expect(pending).resolves.toMatchObject({ service: { id: a } })
    } finally {
      await lockPool.db.execute(sql`ROLLBACK`).catch(() => undefined)
      await lockPool.end()
    }
  })

  it('archivePlan e reactivatePlan afetam apenas o ciclo de vida do plano', async () => {
    const [a] = await seedTwoServices()
    const planService = makePlanService()
    const plan = await planService.createPlan({
      ...basePlanInput,
      name: 'Plano Ciclo',
      services: [{ serviceId: a }],
    })

    await planService.archivePlan(plan.id)
    const archived = await planService.getPlan(plan.id)
    expect(archived.status).toBe('archived')
    expect(archived.isActive).toBe(false)

    // Arquivar é idempotente.
    await planService.archivePlan(plan.id)

    const reactivated = await planService.reactivatePlan(plan.id)
    expect(reactivated.status).toBe('active')
    expect(reactivated.isActive).toBe(true)

    // Associações preservadas no ciclo.
    const detail = await planService.getPlanDetail(plan.id)
    expect(detail.services).toHaveLength(1)
  })
})
