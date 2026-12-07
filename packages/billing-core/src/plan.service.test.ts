import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createDbPool, eq, runMigrations } from '@comprova/db'
import * as t from '@comprova/db'
import { startTestDb, TEST_APP_DB_PASSWORD } from '@comprova/testing'
import type { BillingProvider } from './provider.js'
import type {
  CreateProductInput,
  CreatePriceInput,
  ProviderPrice,
  ProviderProduct,
  UpdateProductInput,
} from './provider.js'
import { BillingPlanService, normalizePlanFeatures, normalizePlanPriceMicros } from './plan.service.js'
import { CatalogService } from './catalog.service.js'
import { ProviderRegistry } from './provider-registry.js'

const db = await startTestDb()
await runMigrations({ adminUrl: db.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
// `billing_plan` é admin-only para escrita (0077: WITH CHECK (false); grant
// apenas SELECT para app_user). O serviço opera no pool de manutenção, mesma
// role usada pelo fluxo real (DATABASE_URL/DATABASE_ADMIN_URL do worker/API
// local e Render apontam para a role de administração do banco).
const adminPool = createDbPool(db.adminUrl)

const ADMIN_ID = 'admin-test-user'
const ADMIN_EMAIL = 'admin@test.local'

beforeEach(async () => {
  await adminPool.db
    .insert(t.adminAuthUser)
    .values({ id: ADMIN_ID, name: 'Admin', email: ADMIN_EMAIL })
    .onConflictDoNothing()
  // slug é UNIQUE: limpa planos e catálogo de testes anteriores (FK primeiro).
  await adminPool.db.delete(t.billingPlanService)
  await adminPool.db.delete(t.catalogService)
  await adminPool.db.delete(t.billingPlan)
})

afterAll(async () => {
  await adminPool.end()

  await db.stop()
})

interface ProviderCalls {
  products: CreateProductInput[]
  prices: Array<CreatePriceInput & { productId: string }>
  updatedProducts: UpdateProductInput[]
  archivedPrices: string[]
  archivedProducts: string[]
  activatedPrices: string[]
}

const makeProvider = (calls: ProviderCalls, onUpdateProduct?: () => Promise<void>): BillingProvider => {
  let productSeq = 0
  const instance = {
    name: 'stripe',
    supportedCurrencies: ['BRL', 'USD', 'EUR'],
    supportedIntervals: ['month', 'year'],
    supportedPaymentMethods: [],

    async createProduct(input: CreateProductInput): Promise<ProviderProduct> {
      calls.products.push(input)
      productSeq += 1
      return {
        id: `prod_${productSeq}`,
        name: input.name,
        metadata: Object.fromEntries(Object.entries(input.metadata ?? {})),
        active: true,
        createdAt: new Date(),
      }
    },
    async updateProduct(_id: string, input: UpdateProductInput): Promise<void> {
      calls.updatedProducts.push(input)
      await onUpdateProduct?.()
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
    async createPrice(productId: string, input: CreatePriceInput): Promise<ProviderPrice> {
      calls.prices.push({ ...input, productId })
      return {
        id: `price_${calls.prices.length}`,
        productId,
        currency: input.currency,
        unitAmountMicros: input.unitAmountMicros,
        interval: input.interval,
        intervalCount: input.intervalCount ?? 1,
        trialPeriodDays: input.trialPeriodDays,
        active: true,
        createdAt: new Date(),
        metadata: Object.fromEntries(Object.entries(input.metadata ?? {})),
        type: 'recurring',
      }
    },
  }
  return instance as unknown as BillingProvider
}

const makeService = (calls: ProviderCalls, onUpdateProduct?: () => Promise<void>) => {
  const registry = new ProviderRegistry()
  registry.register(makeProvider(calls, onUpdateProduct))
  return new BillingPlanService(adminPool.db, registry)
}

const baseInput = {
  providerName: 'stripe',
  monthlyPriceMicros: 149_990_000,
  createdByAdminId: ADMIN_ID,
  features: {
    currency: 'BRL' as const,
    validationsIncluded: 1000,
    overagePriceMicros: 50_000,
    debitMode: 'grace' as const,
    features: [],
    overageAllowed: false,
    maxOverageUnits: 0,
  },
}

describe('normalizePlanPriceMicros (precisão monetária compartilhada)', () => {
  it('aceita valor exato em centavos inteiros', () => {
    expect(normalizePlanPriceMicros(149_990_000)).toBe(149_990_000)
    expect(normalizePlanPriceMicros(0)).toBe(0)
  })

  it('rejeita fração inferior a um centavo', () => {
    // R$ 149,999 = 149_999_000 micros → 14999,9 centavos (fração inválida)
    expect(() => normalizePlanPriceMicros(149_999_000)).toThrow(/centavos precision/i)
  })

  it('rejeita valor negativo', () => {
    expect(() => normalizePlanPriceMicros(-10_000)).toThrow(/must not be negative/i)
  })

  it('rejeita valores não inteiros e não finitos', () => {
    expect(() => normalizePlanPriceMicros(10_000.5)).toThrow(/integer/i)
    expect(() => normalizePlanPriceMicros(Number.NaN)).toThrow(/integer/i)
    expect(() => normalizePlanPriceMicros(Number.POSITIVE_INFINITY)).toThrow(/integer/i)
  })

  it('aceita valores extremos dentro do bigint do banco', () => {
    // bigint assinado: 2^63-1 micros; um valor realista grande passa.
    expect(normalizePlanPriceMicros(9_223_372_000_000_000)).toBe(9_223_372_000_000_000)
  })
})

describe('normalizePlanFeatures (regras de excedente)', () => {
  const baseFeatures = {
    currency: 'BRL' as const,
    validationsIncluded: 1000,
    overagePriceMicros: 50_000,
    debitMode: 'grace' as const,
    features: [],
  }

  it('aceita overageAllowed false com maxOverageUnits 0', () => {
    const result = normalizePlanFeatures({
      ...baseFeatures,
      overageAllowed: false,
      maxOverageUnits: 0,
    })
    expect(result.overageAllowed).toBe(false)
    expect(result.maxOverageUnits).toBe(0)
  })

  it('aceita overageAllowed true com maxOverageUnits positivo', () => {
    const result = normalizePlanFeatures({
      ...baseFeatures,
      overageAllowed: true,
      maxOverageUnits: 100,
    })
    expect(result.overageAllowed).toBe(true)
    expect(result.maxOverageUnits).toBe(100)
  })

  it('aceita overageAllowed true com maxOverageUnits null (sem teto)', () => {
    const result = normalizePlanFeatures({
      ...baseFeatures,
      overageAllowed: true,
      maxOverageUnits: null,
    })
    expect(result.overageAllowed).toBe(true)
    expect(result.maxOverageUnits).toBeNull()
  })

  it('aceita overageAllowed true com maxOverageUnits 0', () => {
    const result = normalizePlanFeatures({
      ...baseFeatures,
      overageAllowed: true,
      maxOverageUnits: 0,
    })
    expect(result.overageAllowed).toBe(true)
    expect(result.maxOverageUnits).toBe(0)
  })

  it('rejeita overageAllowed false com maxOverageUnits null', () => {
    expect(() =>
      normalizePlanFeatures({
        ...baseFeatures,
        overageAllowed: false,
        maxOverageUnits: null,
      }),
    ).toThrow(/não pode ser null/i)
  })

  it('rejeita overageAllowed false com maxOverageUnits positivo', () => {
    expect(() =>
      normalizePlanFeatures({
        ...baseFeatures,
        overageAllowed: false,
        maxOverageUnits: 50,
      }),
    ).toThrow(/não pode ser positivo/i)
  })

  it('rejeita maxOverageUnits negativo', () => {
    expect(() =>
      normalizePlanFeatures({
        ...baseFeatures,
        overageAllowed: true,
        maxOverageUnits: -1,
      }),
    ).toThrow(/não negativo/i)
  })

  it('rejeita overageAllowed não booleano', () => {
    expect(() =>
      normalizePlanFeatures({
        ...baseFeatures,
        overageAllowed: 'sim' as unknown as boolean,
        maxOverageUnits: 0,
      }),
    ).toThrow(/deve ser um booleano/i)
  })

  it('aplica default null para maxOverageUnits quando ausente e overageAllowed true', () => {
    const result = normalizePlanFeatures({
      ...baseFeatures,
      overageAllowed: true,
    })
    expect(result.maxOverageUnits).toBeNull()
  })
})

describe('createPlan — validação antes do provider', () => {
  it('cria plano com valor exato enviado ao provider e persistido', async () => {
    const calls: ProviderCalls = {
      products: [],
      prices: [],
      updatedProducts: [],
      archivedPrices: [],
      archivedProducts: [],
      activatedPrices: [],
    }
    const service = makeService(calls)

    const plan = await service.createPlan({
      ...baseInput,
      name: 'Plano Startup',
    })

    expect(plan.monthlyPriceMicros).toBe(149_990_000)
    expect(plan.name).toBe('Plano Startup')
    expect(plan.slug).toBe('plano-startup')
    expect(calls.prices).toHaveLength(1)
    expect(calls.prices[0]?.unitAmountMicros).toBe(149_990_000)
    // Persistido exatamente o mesmo valor enviado ao provider
    const [row] = await adminPool.db
      .select({ monthlyPriceMicros: t.billingPlan.monthlyPriceMicros })
      .from(t.billingPlan)
      .where(eq(t.billingPlan.id, plan.id))
    expect(row?.monthlyPriceMicros).toBe(149_990_000)
  })

  it('não chama o provider com valor de fração de centavo', async () => {
    const calls: ProviderCalls = {
      products: [],
      prices: [],
      updatedProducts: [],
      archivedPrices: [],
      archivedProducts: [],
      activatedPrices: [],
    }
    const service = makeService(calls)

    await expect(
      service.createPlan({
        ...baseInput,
        name: 'Fração',
        monthlyPriceMicros: 149_999_000,
      }),
    ).rejects.toThrow(/centavos precision/i)

    expect(calls.products).toHaveLength(0)
    expect(calls.prices).toHaveLength(0)
  })

  it('não chama o provider com valor negativo', async () => {
    const calls: ProviderCalls = {
      products: [],
      prices: [],
      updatedProducts: [],
      archivedPrices: [],
      archivedProducts: [],
      activatedPrices: [],
    }
    const service = makeService(calls)

    await expect(
      service.createPlan({
        ...baseInput,
        name: 'Negativo',
        monthlyPriceMicros: -10_000,
      }),
    ).rejects.toThrow(/must not be negative/i)

    expect(calls.products).toHaveLength(0)
    expect(calls.prices).toHaveLength(0)
  })
})

describe('createPlan/updatePlan — normalização de nome (trim) e slug', () => {
  it('rejeita string vazia', async () => {
    const service = makeService({
      products: [],
      prices: [],
      updatedProducts: [],
      archivedPrices: [],
    })
    await expect(service.createPlan({ ...baseInput, name: '' })).rejects.toThrow(/obrigatório/i)
  })

  it('rejeita string composta apenas por espaços', async () => {
    const service = makeService({
      products: [],
      prices: [],
      updatedProducts: [],
      archivedPrices: [],
    })
    await expect(service.createPlan({ ...baseInput, name: '   ' })).rejects.toThrow(/obrigatório/i)
  })

  it('aplica trim e gera slug do nome normalizado', async () => {
    const calls: ProviderCalls = {
      products: [],
      prices: [],
      updatedProducts: [],
      archivedPrices: [],
      archivedProducts: [],
      activatedPrices: [],
    }
    const service = makeService(calls)

    const plan = await service.createPlan({
      ...baseInput,
      name: '  Plano  Startup  ',
    })

    expect(plan.name).toBe('Plano  Startup')
    expect(plan.slug).toBe('plano-startup')
    expect(calls.products[0]?.name).toBe('Plano  Startup')
  })

  it('nome sem caracteres de slug resulta em erro claro (slug vazio)', async () => {
    const calls: ProviderCalls = {
      products: [],
      prices: [],
      updatedProducts: [],
      archivedPrices: [],
      archivedProducts: [],
      activatedPrices: [],
    }
    const service = makeService(calls)

    // Nome de símbolos removidos pela slugification: vazio.
    await expect(
      service.createPlan({
        ...baseInput,
        name: '🎉🚀',
      }),
    ).rejects.toThrow(/valid slug/i)
  })

  it('updatePlan valida nome após trim (string de espaços falha antes do provider)', async () => {
    const calls: ProviderCalls = {
      products: [],
      prices: [],
      updatedProducts: [],
      archivedPrices: [],
      archivedProducts: [],
      activatedPrices: [],
    }
    const service = makeService(calls)

    const plan = await service.createPlan({ ...baseInput, name: 'Original' })
    calls.updatedProducts.length = 0

    await expect(service.updatePlan(plan.id, { name: '   ' })).rejects.toThrow(/obrigatório/i)
    expect(calls.updatedProducts).toHaveLength(0)
  })
})

describe('updatePlan — compensação após conflito transacional de associações', () => {
  it('restaura Product e Price quando a segunda checagem de versão falha', async () => {
    const calls: ProviderCalls = {
      products: [],
      prices: [],
      updatedProducts: [],
      archivedPrices: [],
      archivedProducts: [],
      activatedPrices: [],
    }
    const catalog = new CatalogService(adminPool.db)
    const serviceA = await catalog.createService({ name: 'Serviço Provider A' })
    const serviceB = await catalog.createService({ name: 'Serviço Provider B' })
    const service = makeService(calls)
    const plan = await service.createPlan({
      ...baseInput,
      name: 'Original Provider',
      services: [{ serviceId: serviceA.id }],
    })
    const expectedServicesVersion = await catalog.getPlanServicesVersion(plan.id)

    // O hook roda depois do preflight: a versão muda antes do UPDATE transacional.
    const concurrentService = makeService(calls, async () => {
      await catalog.addPlanService(plan.id, { serviceId: serviceB.id })
    })

    await expect(
      concurrentService.updatePlan(plan.id, {
        name: 'Nome Novo Provider',
        monthlyPriceMicros: 199_990_000,
        services: [{ serviceId: serviceA.id }],
        expectedServicesVersion,
      }),
    ).rejects.toThrow(/alterados por outra operação/i)

    expect(calls.archivedPrices).toEqual(expect.arrayContaining([plan.providerPriceId, 'price_2']))
    expect(calls.activatedPrices).toContain(plan.providerPriceId)
    expect(calls.updatedProducts.at(-1)).toMatchObject({
      name: 'Original Provider',
      description: '',
    })

    const persisted = await service.getPlanDetail(plan.id)
    expect(persisted.plan.name).toBe('Original Provider')
    expect(persisted.plan.providerPriceId).toBe(plan.providerPriceId)
    expect(persisted.services.map((link) => link.service.id).toSorted()).toEqual(
      [serviceA.id, serviceB.id].toSorted(),
    )
  })
})

describe('updatePlan — precisão monetária compartilhada', () => {
  it('rejeita valor com fração de centavo antes do provider', async () => {
    const calls: ProviderCalls = {
      products: [],
      prices: [],
      updatedProducts: [],
      archivedPrices: [],
      archivedProducts: [],
      activatedPrices: [],
    }
    const service = makeService(calls)

    const plan = await service.createPlan({ ...baseInput, name: 'Original' })
    calls.prices.length = 0
    calls.archivedPrices.length = 0

    await expect(service.updatePlan(plan.id, { monthlyPriceMicros: 200_000_500 })).rejects.toThrow(
      /centavos precision/i,
    )

    // Nenhum novo price criado e o antigo não foi arquivado.
    expect(calls.prices).toHaveLength(0)
    expect(calls.archivedPrices).toHaveLength(0)
  })

  it('aceita valor válido em centavos inteiros e persiste exatamente', async () => {
    const calls: ProviderCalls = {
      products: [],
      prices: [],
      updatedProducts: [],
      archivedPrices: [],
      archivedProducts: [],
      activatedPrices: [],
    }
    const service = makeService(calls)

    const plan = await service.createPlan({ ...baseInput, name: 'Original' })

    const updated = await service.updatePlan(plan.id, { monthlyPriceMicros: 200_000_000 })
    expect(updated.monthlyPriceMicros).toBe(200_000_000)
    expect(updated.providerPriceId).not.toBe(plan.providerPriceId)
  })
})

describe('getPlanPricing — divisão por validações incluídas', () => {
  it('deriva preço unitário de plano pago com validações incluídas', async () => {
    const calls: ProviderCalls = {
      products: [],
      prices: [],
      updatedProducts: [],
      archivedPrices: [],
      archivedProducts: [],
      activatedPrices: [],
    }
    const service = makeService(calls)

    // R$ 150,00 / 1000 validações = 150.000 micros por validação
    const plan = await service.createPlan({
      ...baseInput,
      name: 'Com inclusões',
      monthlyPriceMicros: 150_000_000,
      features: { ...baseInput.features, validationsIncluded: 1000 },
    })

    const pricing = await service.getPlanPricing(plan.id)
    expect(pricing.amountMicros).toBe(150_000)
    expect(pricing.validationsIncluded).toBe(1000)
  })

  it('falha com erro acionável para plano com zero validações incluídas', async () => {
    const calls: ProviderCalls = {
      products: [],
      prices: [],
      updatedProducts: [],
      archivedPrices: [],
      archivedProducts: [],
      activatedPrices: [],
    }
    const service = makeService(calls)

    const plan = await service.createPlan({
      ...baseInput,
      name: 'Zero inclusões',
      monthlyPriceMicros: 0,
      features: { ...baseInput.features, validationsIncluded: 0 },
    })

    await expect(service.getPlanPricing(plan.id)).rejects.toThrow(/validationsIncluded = 0/)
  })

  it('falha para plano gratuito sem validações (não retorna NaN)', async () => {
    const calls: ProviderCalls = {
      products: [],
      prices: [],
      updatedProducts: [],
      archivedPrices: [],
      archivedProducts: [],
      activatedPrices: [],
    }
    const service = makeService(calls)

    const plan = await service.createPlan({
      ...baseInput,
      name: 'Gratuito',
      monthlyPriceMicros: 0,
      features: { ...baseInput.features, validationsIncluded: 0, overagePriceMicros: 0 },
    })

    await expect(service.getPlanPricing(plan.id)).rejects.toThrow(/unit price cannot be derived/i)
  })
})

describe('archivePlan/reactivatePlan — ciclo de vida com o provider', () => {
  it('archivePlan arquiva o Price no provider e persiste status local', async () => {
    const calls: ProviderCalls = {
      products: [],
      prices: [],
      updatedProducts: [],
      archivedPrices: [],
      archivedProducts: [],
      activatedPrices: [],
    }
    const service = makeService(calls)
    const plan = await service.createPlan({ ...baseInput, name: 'Plano Para Arquivar' })
    const priceId = plan.providerPriceId ?? ''

    await service.archivePlan(plan.id)

    const archived = await service.getPlan(plan.id)
    expect(archived.status).toBe('archived')
    expect(archived.isActive).toBe(false)
    expect(calls.archivedPrices).toEqual([priceId])
  })

  it('archivePlan é idempotente: plano já arquivado não chama o provider de novo', async () => {
    const calls: ProviderCalls = {
      products: [],
      prices: [],
      updatedProducts: [],
      archivedPrices: [],
      archivedProducts: [],
      activatedPrices: [],
    }
    const service = makeService(calls)
    const plan = await service.createPlan({ ...baseInput, name: 'Plano Idempotente' })

    await service.archivePlan(plan.id)
    await service.archivePlan(plan.id)

    expect(calls.archivedPrices).toHaveLength(1)
  })

  it('reactivatePlan reativa o Price arquivado no provider', async () => {
    const calls: ProviderCalls = {
      products: [],
      prices: [],
      updatedProducts: [],
      archivedPrices: [],
      archivedProducts: [],
      activatedPrices: [],
    }
    const service = makeService(calls)
    const plan = await service.createPlan({ ...baseInput, name: 'Plano Reativável' })
    const priceId = plan.providerPriceId ?? ''

    await service.archivePlan(plan.id)
    const reactivated = await service.reactivatePlan(plan.id)

    expect(reactivated.status).toBe('active')
    expect(reactivated.isActive).toBe(true)
    expect(calls.activatedPrices).toEqual([priceId])
    // Nenhum novo Price criado na reativação (sem duplicação).
    expect(calls.prices).toHaveLength(1)
  })
})

describe('updatePlan — troca de Price sem duplicação', () => {
  it('mudança de preço cria NOVO Price e arquiva o antigo, preservando o Product', async () => {
    const calls: ProviderCalls = {
      products: [],
      prices: [],
      updatedProducts: [],
      archivedPrices: [],
      archivedProducts: [],
      activatedPrices: [],
    }
    const service = makeService(calls)
    const plan = await service.createPlan({ ...baseInput, name: 'Plano Reajuste' })
    const productId = plan.providerProductId ?? ''
    const oldPriceId = plan.providerPriceId ?? ''

    const updated = await service.updatePlan(plan.id, { monthlyPriceMicros: 199_990_000 })

    expect(updated.monthlyPriceMicros).toBe(199_990_000)
    // Um só Product; dois Prices (novo + antigo arquivado).
    expect(calls.products).toHaveLength(1)
    expect(calls.prices).toHaveLength(2)
    expect(updated.providerPriceId).not.toBe(oldPriceId)
    // O fake devolve ids sequenciais: o novo Price é o segundo criado.
    expect(updated.providerPriceId).toBe('price_2')
    expect(calls.archivedPrices).toEqual([oldPriceId])
  })

  it('update sem mudança de preço não cria Price nem arquiva nada', async () => {
    const calls: ProviderCalls = {
      products: [],
      prices: [],
      updatedProducts: [],
      archivedPrices: [],
      archivedProducts: [],
      activatedPrices: [],
    }
    const service = makeService(calls)
    const plan = await service.createPlan({ ...baseInput, name: 'Plano Estável' })

    await service.updatePlan(plan.id, { description: 'Nova descrição' })

    expect(calls.prices).toHaveLength(1)
    expect(calls.archivedPrices).toHaveLength(0)
    const after = await service.getPlan(plan.id)
    expect(after.description).toBe('Nova descrição')
  })
})

describe('createPlan — compensação do provider em falha de persistência', () => {
  it('falha na associação de serviços arquiva Product e Price recém-criados', async () => {
    const calls: ProviderCalls = {
      products: [],
      prices: [],
      updatedProducts: [],
      archivedPrices: [],
      archivedProducts: [],
      activatedPrices: [],
    }
    const service = makeService(calls)

    // Catálogo limpo: o serviço informado não existe → persist falha depois
    // de Product/Price criados no provider.
    await expect(
      service.createPlan({
        ...baseInput,
        name: 'Plano Órfão',
        services: [{ serviceId: '00000000-0000-0000-0000-000000000007' }],
      }),
    ).rejects.toThrow(/não encontrado/i)

    expect(calls.products).toHaveLength(1)
    expect(calls.prices).toHaveLength(1)
    // Compensação: ambos os recursos órfãos são arquivados no provider.
    expect(calls.archivedProducts).toEqual(['prod_1'])
    expect(calls.archivedPrices).toEqual(['price_1'])

    // Nada persistido localmente.
    const plans = await adminPool.db.select().from(t.billingPlan)
    expect(plans).toHaveLength(0)
  })
})
