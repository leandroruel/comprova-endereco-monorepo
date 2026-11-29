import { z } from 'zod'

/**
 * PlanFeaturesSchema — validação estrutural das features de um plano.
 *
 * Espelha `PlanFeatures` de @comprova/billing-core (provider.ts):
 *   - currency:     'BRL' | 'USD' | 'EUR' (Currency)
 *   - debitMode:    'strict' | 'grace'
 *   - features:     lista de flags de domínio (ex.: 'advanced_reports')
 *
 * Valores monetários em micros (1 centavo = 10_000 micros), não negativos.
 * Campos com default mantêm o comportamento do controller (preenche o que o
 * formulário não envia) sem aceitar valores inválidos em runtime.
 */
export const PlanFeaturesSchema = z.object({
  currency: z.enum(['BRL', 'USD', 'EUR']),
  validationsIncluded: z.number().int().nonnegative(),
  overagePriceMicros: z.number().int().nonnegative(),
  debitMode: z.enum(['strict', 'grace']),
  trialDays: z.number().int().nonnegative().optional(),
  features: z.array(z.string()).default([]),
})

export type PlanFeaturesPayload = z.infer<typeof PlanFeaturesSchema>

export const CreatePlanBody = z.object({
  name: z.string().trim().min(1, 'Nome do plano é obrigatório').max(100),
  description: z.string().trim().max(500).optional(),
  providerName: z.enum(['stripe']),
  monthlyPriceMicros: z.number().int().nonnegative(),
  interval: z.enum(['month', 'year']).default('month'),
  intervalCount: z.number().int().positive().default(1),
  trialPeriodDays: z.number().int().nonnegative().default(0),
  features: PlanFeaturesSchema.optional(),
  idempotencyKey: z.string().min(1).optional(),
})

export type CreatePlanBodyPayload = z.infer<typeof CreatePlanBody>

export const PlanResponse = z.object({
  plan: z.unknown(),
})

export const PlansResponse = z.object({
  plans: z.array(z.unknown()),
})
