import { describe, expect, it } from 'vitest'
import type { TenantBillingSettings } from '@comprova/db'
import {
  OverageSettingsError,
  readCommercialConditions,
  resolveEffectiveSettings,
} from './overage-settings.service.js'

const settings = (overrides: Partial<TenantBillingSettings> = {}): TenantBillingSettings => ({
  tenantId: '11111111-1111-4111-8111-111111111111',
  overageEnabled: false,
  overageLimitType: 'limited',
  overageLimitAdditional: 0,
  updatedBy: null,
  createdAt: new Date('2027-01-01T00:00:00Z'),
  updatedAt: new Date('2027-01-01T00:00:00Z'),
  ...overrides,
})

const snapshotV2 = (overrides: Record<string, unknown> = {}) => ({
  version: 2 as const,
  planName: 'Plano',
  planSlug: 'plano',
  billingModel: 'postpaid',
  currency: 'BRL',
  planMonthlyPriceMicros: 100,
  agreedPriceMicros: 100,
  includedValidations: 100,
  includedCredentials: 0,
  pricePerValidationMicros: 0,
  pricePerCredentialMicros: 0,
  maxValidationsPerMonth: null,
  maxCredentialsPerMonth: null,
  maxApiKeys: null,
  maxWebhooks: null,
  overageAllowed: true,
  maxOverageUnits: 500,
  features: {},
  interval: 'month',
  intervalCount: 1,
  trialPeriodDays: null,
  services: [],
  ...overrides,
})

describe('resolveEffectiveSettings', () => {
  it('normaliza desabilitação para limited/zero', () => {
    expect(
      resolveEffectiveSettings(
        { overageEnabled: false },
        settings({ overageEnabled: true, overageLimitType: 'unlimited', overageLimitAdditional: null }),
      ),
    ).toEqual({ overageEnabled: false, overageLimitType: 'limited', overageLimitAdditional: 0 })
  })

  it('preserva enabled e tipo em atualização parcial do adicional', () => {
    expect(
      resolveEffectiveSettings(
        { overageLimitAdditional: 120 },
        settings({ overageEnabled: true, overageLimitAdditional: 100 }),
      ),
    ).toEqual({ overageEnabled: true, overageLimitType: 'limited', overageLimitAdditional: 120 })
  })

  it.each([null, 0, -1, 1.5, 2_147_483_648])('rejeita adicional limitado inválido: %s', (additional) => {
    expect(() =>
      resolveEffectiveSettings(
        { overageEnabled: true, overageLimitType: 'limited', overageLimitAdditional: additional },
        settings(),
      ),
    ).toThrow(OverageSettingsError)
  })

  it('exige adicional nulo na modalidade ilimitada', () => {
    expect(
      resolveEffectiveSettings(
        { overageEnabled: true, overageLimitType: 'unlimited', overageLimitAdditional: null },
        settings(),
      ),
    ).toEqual({ overageEnabled: true, overageLimitType: 'unlimited', overageLimitAdditional: null })
    expect(() =>
      resolveEffectiveSettings(
        { overageEnabled: true, overageLimitType: 'unlimited', overageLimitAdditional: 100 },
        settings(),
      ),
    ).toThrow(OverageSettingsError)
  })
})

describe('readCommercialConditions', () => {
  it('lê elegibilidade com teto e sem teto do snapshot V2', () => {
    expect(readCommercialConditions(snapshotV2())).toEqual({
      eligibility: { allowed: true, maxOverageUnits: 500 },
      includedValidations: 100,
    })
    expect(readCommercialConditions(snapshotV2({ maxOverageUnits: null }))).toEqual({
      eligibility: { allowed: true, maxOverageUnits: null },
      includedValidations: 100,
    })
  })

  it('normaliza snapshot V1 sem campos de excedente como não elegível', () => {
    const v1 = snapshotV2()
    delete (v1 as Record<string, unknown>).overageAllowed
    delete (v1 as Record<string, unknown>).maxOverageUnits
    expect(readCommercialConditions({ ...v1, version: 1 })).toEqual({
      eligibility: { allowed: false, maxOverageUnits: 0 },
      includedValidations: 100,
    })
  })

  it.each([
    {},
    null,
    { version: 2 },
    { includedValidations: 100 },
    snapshotV2({ version: 3 }),
    snapshotV2({ overageAllowed: undefined }),
  ])('falha fechado para snapshot inválido: %j', (snapshot) => {
    expect(readCommercialConditions(snapshot)).toBeNull()
  })
})
