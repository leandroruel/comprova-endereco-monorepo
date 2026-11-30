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

/**
 * Associação plano ↔ serviço.
 *
 * `includedQuantity` é a franquia daquele serviço dentro do plano (NULL herda
 * a franquia global do plano) e `maxUsage` é o teto do serviço (NULL =
 * ilimitado). `config` guarda apenas o que é específico do vínculo.
 */
export const PlanServiceAssociationSchema = z.object({
  serviceId: z.uuid(),
  enabled: z.boolean().optional(),
  includedQuantity: z.number().int().nonnegative().nullable().optional(),
  maxUsage: z.number().int().nonnegative().nullable().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
})

export type PlanServiceAssociationPayload = z.infer<typeof PlanServiceAssociationSchema>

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
  /** Serviços do plano; persistidos na mesma transação do plano. */
  services: z.array(PlanServiceAssociationSchema).optional(),
})

export type CreatePlanBodyPayload = z.infer<typeof CreatePlanBody>

export const UpdatePlanBody = z
  .object({
    name: z.string().trim().min(1, 'Nome do plano é obrigatório').max(100).optional(),
    description: z.string().trim().max(500).nullish(),
    monthlyPriceMicros: z.number().int().nonnegative().optional(),
    interval: z.enum(['month', 'year']).optional(),
    intervalCount: z.number().int().positive().optional(),
    trialPeriodDays: z.number().int().nonnegative().optional(),
    features: PlanFeaturesSchema.partial().optional(),
    idempotencyKey: z.string().min(1).optional(),
    /**
     * Quando presente, substitui o conjunto de serviços do plano. Serviços
     * omitidos são removidos; os enviados são criados/atualizados.
     */
    services: z.array(PlanServiceAssociationSchema).optional(),
    /** Versão das associações lida pelo editor; `null` representa conjunto vazio. */
    expectedServicesUpdatedAt: z.string().datetime().nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Informe ao menos um campo para atualizar',
  })
  .superRefine((value, context) => {
    if (value.services !== undefined && value.expectedServicesUpdatedAt === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['expectedServicesUpdatedAt'],
        message: 'Informe a versão das associações lida antes da edição',
      })
    }
  })

export type UpdatePlanBodyPayload = z.infer<typeof UpdatePlanBody>

export const PlanIdParams = z.object({
  planId: z.uuid(),
})

export const PlanServiceParams = z.object({
  planId: z.uuid(),
  serviceId: z.uuid(),
})

export const ReplacePlanServicesBody = z.object({
  services: z.array(PlanServiceAssociationSchema),
})

export type ReplacePlanServicesBodyPayload = z.infer<typeof ReplacePlanServicesBody>

export const AddPlanServiceBody = PlanServiceAssociationSchema

export type AddPlanServiceBodyPayload = z.infer<typeof AddPlanServiceBody>

export const UpdatePlanServiceBody = z
  .object({
    enabled: z.boolean().optional(),
    includedQuantity: z.number().int().nonnegative().nullable().optional(),
    maxUsage: z.number().int().nonnegative().nullable().optional(),
    config: z.record(z.string(), z.unknown()).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Informe ao menos um campo para atualizar',
  })

export type UpdatePlanServiceBodyPayload = z.infer<typeof UpdatePlanServiceBody>

export const PlanResponse = z.object({
  plan: z.unknown(),
})

export const PlanDetailResponse = z.object({
  plan: z.unknown(),
  services: z.array(z.unknown()),
})

export const PlansResponse = z.object({
  plans: z.array(z.unknown()),
})

export const PlanServicesResponse = z.object({
  services: z.array(z.unknown()),
})

export const PlanServiceLinkResponse = z.object({
  link: z.unknown(),
})

export const OkResponse = z.object({
  ok: z.boolean(),
})
