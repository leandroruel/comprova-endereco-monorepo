import { z } from 'zod'

/**
 * Payload de atualização das configurações de uso excedente (PATCH).
 *
 * Nenhum campo é estritamente obrigatório (atualização parcial), mas a
 * combinação final deve ser consistente (validada no serviço de domínio).
 * `tenant_id` nunca é aceito no payload: o tenant é obtido da sessão.
 */
export const UpdateOverageSettingsBody = z
  .object({
    overageEnabled: z.boolean().optional(),
    overageLimitType: z.enum(['limited', 'unlimited']).optional(),
    overageLimitAdditional: z.number().int().nonnegative().max(2_147_483_647).nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Informe ao menos um campo para atualizar',
  })

export type UpdateOverageSettingsBodyPayload = z.infer<typeof UpdateOverageSettingsBody>

/** Seleção opcional da organização; sempre validada contra a membership da sessão. */
export const OverageSettingsQuery = z.object({
  tenantId: z.string().uuid().optional(),
})

/**
 * Resposta de consulta e atualização (GET/PATCH).
 *
 * Espelha os campos de `OverageSettingsOutput` do serviço de domínio,
 * incluindo a elegibilidade comercial derivada do snapshot (não do catálogo
 * atual) e o período de cobrança vigente (ou null quando inexistente).
 */
export const OverageSettingsResponse = z.object({
  tenantId: z.string().uuid(),
  overageEnabled: z.boolean(),
  overageLimitType: z.enum(['limited', 'unlimited']),
  overageLimitAdditional: z.number().int().nonnegative().nullable(),
  commercialEligibility: z.object({
    allowed: z.boolean(),
    maxOverageUnits: z.number().int().nonnegative().nullable(),
  }),
  includedValidations: z.number().int().nonnegative(),
  billingPeriod: z
    .object({
      start: z.string().datetime(),
      end: z.string().datetime(),
    })
    .nullable(),
  updatedAt: z.string().datetime().nullable(),
})

export type OverageSettingsResponseType = z.infer<typeof OverageSettingsResponse>
