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
  /** Se o plano permite comercialmente uso excedente de validações. */
  overageAllowed: z.boolean().default(false),
  /**
   * Teto máximo de unidades excedentes adicionais por ciclo.
   * Null = ausência de teto comercial quantitativo.
   * Default: 0 (sem excedente).
   */
  maxOverageUnits: z.number().int().nonnegative().nullable().default(0),
})

export type PlanFeaturesPayload = z.infer<typeof PlanFeaturesSchema>
export type CreatePlanBodyPayload = z.infer<typeof CreatePlanBody>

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

/**
 * Regras cruzadas de excedente para criação de plano.
 * Quando overageAllowed é false, maxOverageUnits deve ser exatamente 0.
 */
const createOverageRefinement = (value: { readonly features?: PlanFeaturesPayload | undefined }): boolean => {
  const features = value.features
  if (!features) return true
  if (!features.overageAllowed) {
    if (features.maxOverageUnits === null || features.maxOverageUnits === undefined) return false
    if (features.maxOverageUnits > 0) return false
  }
  return true
}

/**
 * Regras cruzadas de excedente para atualização parcial de plano.
 *
 * Só rejeita quando ambos os campos estão presentes na requisição e são
 * inconsistentes entre si. Campos ausentes são tratados pelo serviço de
 * domínio (normalizePlanFeatures) após o merge com os valores atuais do
 * plano, que aplica a validação completa de consistência.
 */
const updateOverageRefinement = (value: {
  readonly features?: Partial<PlanFeaturesPayload> | undefined
}): boolean => {
  const features = value.features
  if (!features) return true
  const { overageAllowed, maxOverageUnits } = features
  // Quando overageAllowed está explicitamente presente e é false,
  // maxOverageUnits (se também estiver presente) deve ser exatamente 0.
  if (overageAllowed === false) {
    if (maxOverageUnits !== undefined && maxOverageUnits !== null && maxOverageUnits > 0) {
      return false
    }
    if (maxOverageUnits === null) {
      return false
    }
  }
  return true
}

export const CreatePlanBody = z
  .object({
    name: z.string().trim().min(1, 'Nome do plano é obrigatório').max(100),
    description: z.string().trim().max(500).optional(),
    providerName: z.enum(['stripe']),
    monthlyPriceMicros: z.number().int().nonnegative(),
    interval: z.enum(['month', 'year']).default('month'),
    intervalCount: z.number().int().positive().default(1),
    trialPeriodDays: z.number().int().nonnegative().default(0),
    features: PlanFeaturesSchema.optional(),
    idempotencyKey: z.string().min(1).optional(),
    /** Serviços incluídos no plano (persistidos na mesma transação do plano). */
    services: z.array(PlanServiceAssociationSchema).optional(),
  })
  .refine(createOverageRefinement, {
    message: 'Quando overageAllowed é false, maxOverageUnits deve ser 0 (não pode ser null nem positivo)',
    path: ['features', 'maxOverageUnits'],
  })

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
    /** Fingerprint das associações lido pelo editor. */
    expectedServicesVersion: z.string().min(1).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Informe ao menos um campo para atualizar',
  })
  .refine(
    (value) => {
      if (value.services !== undefined && value.expectedServicesVersion === undefined) return false
      return true
    },
    {
      message: 'Informe a versão das associações lida antes da edição',
      path: ['expectedServicesVersion'],
    },
  )
  .refine(updateOverageRefinement, {
    message: 'Quando overageAllowed é false, maxOverageUnits deve ser 0 (não pode ser null nem positivo)',
    path: ['features', 'maxOverageUnits'],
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
  servicesVersion: z.string(),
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
