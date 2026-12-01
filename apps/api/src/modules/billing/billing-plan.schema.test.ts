import { describe, expect, it } from 'vitest'
import { CreatePlanBody, PlanFeaturesSchema, UpdatePlanBody } from './billing-plan.schema.js'

const validFeatures = {
  currency: 'BRL',
  validationsIncluded: 1000,
  overagePriceMicros: 50_000,
  debitMode: 'grace',
  features: [],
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
