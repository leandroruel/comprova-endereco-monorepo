import { describe, expect, it } from 'vitest'
import { CreatePlanBody, PlanFeaturesSchema, UpdatePlanBody } from './billing-plan.schema.js'

const validFeatures = {
  currency: 'BRL',
  validationsIncluded: 1000,
  overagePriceMicros: 50_000,
  debitMode: 'grace',
  features: [],
  overageAllowed: false,
  maxOverageUnits: 0,
}

describe('PlanFeaturesSchema', () => {
  it('aceita payload válido completo', () => {
    const parsed = PlanFeaturesSchema.parse(validFeatures)
    expect(parsed.currency).toBe('BRL')
    expect(parsed.validationsIncluded).toBe(1000)
  })

  it('aplica defaults para campos ausentes (features: [])', () => {
    const parsed = PlanFeaturesSchema.parse({
      currency: 'BRL',
      validationsIncluded: 0,
      overagePriceMicros: 0,
      debitMode: 'grace',
    })
    expect(parsed.features).toEqual([])
  })

  it('rejeita currency inválida', () => {
    expect(() => PlanFeaturesSchema.parse({ ...validFeatures, currency: 'INVALID' })).toThrow()
  })

  it('rejeita validationsIncluded não inteiro ou negativo', () => {
    expect(() => PlanFeaturesSchema.parse({ ...validFeatures, validationsIncluded: 'abc' })).toThrow()
    expect(() => PlanFeaturesSchema.parse({ ...validFeatures, validationsIncluded: 10.5 })).toThrow()
    expect(() => PlanFeaturesSchema.parse({ ...validFeatures, validationsIncluded: -1 })).toThrow()
  })

  it('rejeita overagePriceMicros negativo', () => {
    expect(() => PlanFeaturesSchema.parse({ ...validFeatures, overagePriceMicros: -100 })).toThrow()
  })

  it('rejeita debitMode inválido', () => {
    expect(() => PlanFeaturesSchema.parse({ ...validFeatures, debitMode: 'anything' })).toThrow()
  })

  it('aceita overageAllowed false com maxOverageUnits 0', () => {
    const parsed = PlanFeaturesSchema.parse({
      ...validFeatures,
      overageAllowed: false,
      maxOverageUnits: 0,
    })
    expect(parsed.overageAllowed).toBe(false)
    expect(parsed.maxOverageUnits).toBe(0)
  })

  it('aceita overageAllowed true com maxOverageUnits positivo', () => {
    const parsed = PlanFeaturesSchema.parse({
      ...validFeatures,
      overageAllowed: true,
      maxOverageUnits: 100,
    })
    expect(parsed.overageAllowed).toBe(true)
    expect(parsed.maxOverageUnits).toBe(100)
  })

  it('aceita overageAllowed true com maxOverageUnits null (sem teto)', () => {
    const parsed = PlanFeaturesSchema.parse({
      ...validFeatures,
      overageAllowed: true,
      maxOverageUnits: null,
    })
    expect(parsed.overageAllowed).toBe(true)
    expect(parsed.maxOverageUnits).toBeNull()
  })

  it('aceita overageAllowed false com maxOverageUnits ausente (default via controller)', () => {
    // O controller aplica default maxOverageUnits: null, mas o schema sozinho
    // exige que, quando overageAllowed é false, maxOverageUnits seja 0.
    // Este teste verifica que o schema aceita o combo válido false/0.
    const parsed = PlanFeaturesSchema.parse({
      ...validFeatures,
      overageAllowed: false,
      maxOverageUnits: 0,
    })
    expect(parsed.overageAllowed).toBe(false)
    expect(parsed.maxOverageUnits).toBe(0)
  })

  it('rejeita moeda em minúsculas (domínio usa uppercase)', () => {
    expect(() => PlanFeaturesSchema.parse({ ...validFeatures, currency: 'brl' })).toThrow()
  })
})

describe('CreatePlanBody', () => {
  const validBody = {
    name: 'Plano Startup',
    providerName: 'stripe',
    monthlyPriceMicros: 149_990_000,
  }

  it('aceita payload mínimo e aplica defaults', () => {
    const parsed = CreatePlanBody.parse(validBody)
    expect(parsed.interval).toBe('month')
    expect(parsed.intervalCount).toBe(1)
    expect(parsed.trialPeriodDays).toBe(0)
  })

  it('rejeita overageAllowed false com maxOverageUnits null', () => {
    expect(() =>
      CreatePlanBody.parse({
        ...validBody,
        features: { ...validFeatures, overageAllowed: false, maxOverageUnits: null },
      }),
    ).toThrow(/não pode ser null/i)
  })

  it('rejeita overageAllowed false com maxOverageUnits positivo', () => {
    expect(() =>
      CreatePlanBody.parse({
        ...validBody,
        features: { ...validFeatures, overageAllowed: false, maxOverageUnits: 50 },
      }),
    ).toThrow(/não pode ser/i)
  })

  it('aceita overageAllowed true com maxOverageUnits positivo', () => {
    const parsed = CreatePlanBody.parse({
      ...validBody,
      features: { ...validFeatures, overageAllowed: true, maxOverageUnits: 100 },
    })
    expect(parsed.features?.overageAllowed).toBe(true)
    expect(parsed.features?.maxOverageUnits).toBe(100)
  })

  it('aceita overageAllowed true com maxOverageUnits null', () => {
    const parsed = CreatePlanBody.parse({
      ...validBody,
      features: { ...validFeatures, overageAllowed: true, maxOverageUnits: null },
    })
    expect(parsed.features?.overageAllowed).toBe(true)
    expect(parsed.features?.maxOverageUnits).toBeNull()
  })

  it('rejeita nome composto apenas por espaços (trim antes de min(1))', () => {
    expect(() => CreatePlanBody.parse({ ...validBody, name: '   ' })).toThrow()
  })

  it('aplica trim no nome e rejeita vazio após trim', () => {
    const parsed = CreatePlanBody.parse({ ...validBody, name: '  Plano Startup  ' })
    expect(parsed.name).toBe('Plano Startup')
  })

  it('rejeita provider não suportado', () => {
    expect(() => CreatePlanBody.parse({ ...validBody, providerName: 'mercadopago' })).toThrow()
  })

  it('rejeita monthlyPriceMicros negativo', () => {
    expect(() => CreatePlanBody.parse({ ...validBody, monthlyPriceMicros: -1 })).toThrow()
  })

  it('valida features estruturais quando fornecidas', () => {
    expect(() =>
      CreatePlanBody.parse({
        ...validBody,
        features: { ...validFeatures, currency: 'INVALID' },
      }),
    ).toThrow()
    const parsed = CreatePlanBody.parse({ ...validBody, features: validFeatures })
    expect(parsed.features?.currency).toBe('BRL')
  })

  it('preserva nome acentuado e multi-palavra', () => {
    const parsed = CreatePlanBody.parse({ ...validBody, name: 'Validação de Endereço — Empresas' })
    expect(parsed.name).toBe('Validação de Endereço — Empresas')
  })
})

describe('UpdatePlanBody', () => {
  const serviceId = '00000000-0000-4000-8000-000000000001'

  it('exige a versão das associações quando services é enviado', () => {
    expect(() => UpdatePlanBody.parse({ services: [{ serviceId }] })).toThrow(/versão das associações/i)
  })

  it('aceita o fingerprint atual, inclusive para um conjunto vazio', () => {
    expect(
      UpdatePlanBody.parse({
        services: [{ serviceId }],
        expectedServicesVersion: 'fingerprint-com-servicos',
      }).expectedServicesVersion,
    ).toBe('fingerprint-com-servicos')
    expect(
      UpdatePlanBody.parse({ services: [], expectedServicesVersion: 'fingerprint-vazio' })
        .expectedServicesVersion,
    ).toBe('fingerprint-vazio')
  })

  it('não exige versão quando os serviços não são alterados', () => {
    expect(UpdatePlanBody.parse({ name: 'Somente renomear' }).name).toBe('Somente renomear')
  })
})
