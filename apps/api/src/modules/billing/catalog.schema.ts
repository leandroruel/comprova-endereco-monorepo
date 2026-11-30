import { z } from 'zod'

/**
 * Serviços do catálogo comercial.
 *
 * `slug` é opcional na entrada: quando ausente é derivado do nome. O domínio
 * normaliza e valida (slug vazio, duplicidade) antes de persistir.
 */
export const CreateServiceBody = z.object({
  name: z.string().trim().min(1, 'Nome do serviço é obrigatório').max(120),
  slug: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(1000).nullish(),
  metadata: z.record(z.string(), z.unknown()).optional(),
})

export type CreateServiceBodyPayload = z.infer<typeof CreateServiceBody>

export const UpdateServiceBody = z
  .object({
    name: z.string().trim().min(1, 'Nome do serviço é obrigatório').max(120).optional(),
    slug: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(1000).nullish(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Informe ao menos um campo para atualizar',
  })

export type UpdateServiceBodyPayload = z.infer<typeof UpdateServiceBody>

export const ListServicesQuery = z.object({
  status: z.enum(['active', 'archived']).optional(),
  search: z.string().trim().max(120).optional(),
})

export type ListServicesQueryPayload = z.infer<typeof ListServicesQuery>

export const ServiceIdParams = z.object({
  serviceId: z.uuid(),
})

export const ServiceResponse = z.object({
  service: z.unknown(),
})

export const ServicesResponse = z.object({
  services: z.array(z.unknown()),
})

export const ServiceLinkResponse = z.object({
  link: z.unknown(),
})

export const ServiceLinksResponse = z.object({
  services: z.array(z.unknown()),
})
