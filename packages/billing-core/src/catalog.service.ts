/**
 * Catálogo comercial — serviços e associação com planos.
 *
 * O catálogo é global (sem tenant): `billing_plan` é a unidade comercial e
 * `catalog_service` descreve as capacidades oferecidas. As regras de negócio
 * ficam aqui, não nas rotas.
 */

import type { Db, DbTx } from '@comprova/db'
import * as t from '@comprova/db'
import { and, asc, eq, ilike, inArray, notInArray, sql } from '@comprova/db'
import { BillingError, isUniqueViolation } from './errors.js'
import { normalizeSlug } from './slug.js'

export interface CreateCatalogServiceInput {
  readonly name: string
  readonly slug?: string
  readonly description?: string | null
  readonly metadata?: Readonly<Record<string, unknown>>
}

export interface UpdateCatalogServiceInput {
  readonly name?: string
  readonly slug?: string
  readonly description?: string | null
  readonly metadata?: Readonly<Record<string, unknown>>
}

export interface ListCatalogServicesFilter {
  readonly status?: t.CatalogServiceStatus
  readonly search?: string
}

/** Campos configuráveis de uma associação plano ↔ serviço. */
export interface PlanServiceAssociationInput {
  readonly serviceId: string
  readonly enabled?: boolean
  readonly includedQuantity?: number | null
  readonly maxUsage?: number | null
  readonly config?: Readonly<Record<string, unknown>>
}

export interface UpdatePlanServiceInput {
  readonly enabled?: boolean
  readonly includedQuantity?: number | null
  readonly maxUsage?: number | null
  readonly config?: Readonly<Record<string, unknown>>
}

export interface PlanServiceLink {
  readonly service: t.CatalogService
  readonly enabled: boolean
  readonly includedQuantity: number | null
  readonly maxUsage: number | null
  readonly config: Readonly<Record<string, unknown>>
  readonly createdAt: Date
  readonly updatedAt: Date
}

const normalizeServiceName = (name: string | undefined): string => {
  const trimmed = name?.trim() ?? ''
  if (trimmed === '') {
    throw new BillingError('validation', 'Nome do serviço é obrigatório')
  }
  return trimmed
}

const normalizeDescription = (description: string | null | undefined): string | null => {
  if (description === null || description === undefined) return null
  const trimmed = description.trim()
  return trimmed === '' ? null : trimmed
}

const assertNonNegativeInteger = (value: number | null | undefined, field: string): number | null => {
  if (value === null || value === undefined) return null
  if (!Number.isInteger(value) || value < 0) {
    throw new BillingError('validation', `${field} deve ser um inteiro não negativo`)
  }
  return value
}

const assertLimitsConsistent = (includedQuantity: number | null, maxUsage: number | null): void => {
  if (includedQuantity !== null && maxUsage !== null && includedQuantity > maxUsage) {
    throw new BillingError('validation', 'Franquia do serviço não pode exceder o limite de uso')
  }
}

interface AssociationFields {
  readonly enabled: boolean
  readonly includedQuantity: number | null
  readonly maxUsage: number | null
  readonly config: Readonly<Record<string, unknown>>
}

const resolveAssociationFields = (
  input: UpdatePlanServiceInput,
  existing?: AssociationFields,
): AssociationFields => {
  const enabled = input.enabled ?? existing?.enabled ?? true
  const includedQuantity =
    input.includedQuantity !== undefined
      ? assertNonNegativeInteger(input.includedQuantity, 'includedQuantity')
      : (existing?.includedQuantity ?? null)
  const maxUsage =
    input.maxUsage !== undefined
      ? assertNonNegativeInteger(input.maxUsage, 'maxUsage')
      : (existing?.maxUsage ?? null)
  const config = input.config ?? existing?.config ?? {}

  assertLimitsConsistent(includedQuantity, maxUsage)
  return { enabled, includedQuantity, maxUsage, config }
}

interface AssociationVersionRow {
  readonly updatedAt: Date
}

const latestAssociationUpdatedAt = (rows: ReadonlyArray<AssociationVersionRow>): string | null => {
  let latest: Date | null = null
  for (const row of rows) {
    if (latest === null || row.updatedAt.getTime() > latest.getTime()) latest = row.updatedAt
  }
  return latest?.toISOString() ?? null
}

const normalizeExpectedUpdatedAt = (expected: string | null): string | null => {
  if (expected === null) return null
  const date = new Date(expected)
  if (Number.isNaN(date.getTime())) {
    throw new BillingError('validation', 'expectedServicesUpdatedAt deve ser uma data ISO válida ou null')
  }
  return date.toISOString()
}

const assertAssociationVersion = (
  rows: ReadonlyArray<AssociationVersionRow>,
  expectedUpdatedAt: string | null,
): void => {
  const current = latestAssociationUpdatedAt(rows)
  const expected = normalizeExpectedUpdatedAt(expectedUpdatedAt)
  if (current !== expected) {
    throw new BillingError(
      'conflict',
      'Os serviços do plano foram alterados por outra operação. Recarregue o plano antes de salvar.',
    )
  }
}

const toLink = (row: {
  readonly service: t.CatalogService
  readonly enabled: boolean
  readonly includedQuantity: number | null
  readonly maxUsage: number | null
  readonly config: Record<string, unknown>
  readonly createdAt: Date
  readonly updatedAt: Date
}): PlanServiceLink => ({
  service: row.service,
  enabled: row.enabled,
  includedQuantity: row.includedQuantity,
  maxUsage: row.maxUsage,
  config: row.config,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
})

export class CatalogService {
  constructor(private readonly db: Db) {}

  /** Lista serviços; `search` filtra por nome (case-insensitive). */
  async listServices(filter: ListCatalogServicesFilter = {}): Promise<ReadonlyArray<t.CatalogService>> {
    const conditions = [
      filter.status !== undefined ? eq(t.catalogService.status, filter.status) : undefined,
      filter.search !== undefined && filter.search.trim() !== ''
        ? ilike(t.catalogService.name, `%${filter.search.trim()}%`)
        : undefined,
    ].filter((condition): condition is NonNullable<typeof condition> => condition !== undefined)

    return this.db
      .select()
      .from(t.catalogService)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(asc(t.catalogService.name))
  }

  async getService(serviceId: string): Promise<t.CatalogService> {
    const [service] = await this.db
      .select()
      .from(t.catalogService)
      .where(eq(t.catalogService.id, serviceId))
      .limit(1)

    if (!service) {
      throw new BillingError('not_found', `Serviço não encontrado: ${serviceId}`)
    }
    return service
  }

  async createService(input: CreateCatalogServiceInput): Promise<t.CatalogService> {
    const name = normalizeServiceName(input.name)
    const slug = normalizeSlug(input.slug, name)
    const description = normalizeDescription(input.description)

    const [existing] = await this.db
      .select({ id: t.catalogService.id })
      .from(t.catalogService)
      .where(eq(t.catalogService.slug, slug))
      .limit(1)

    if (existing) {
      throw new BillingError('conflict', `Já existe um serviço com o slug "${slug}"`)
    }

    try {
      const [service] = await this.db
        .insert(t.catalogService)
        .values({
          name,
          slug,
          description,
          metadata: { ...(input.metadata ?? {}) },
        })
        .returning()

      if (!service) {
        throw new BillingError('validation', 'Falha ao criar serviço')
      }
      return service
    } catch (error) {
      // Corrida entre a checagem acima e o INSERT: a unique constraint é a
      // fonte da verdade e vira o mesmo erro de conflito.
      if (isUniqueViolation(error)) {
        throw new BillingError('conflict', `Já existe um serviço com o slug "${slug}"`)
      }
      throw error
    }
  }

  async updateService(serviceId: string, input: UpdateCatalogServiceInput): Promise<t.CatalogService> {
    const current = await this.getService(serviceId)
    const name = input.name !== undefined ? normalizeServiceName(input.name) : current.name
    const slug = input.slug !== undefined ? normalizeSlug(input.slug, name) : current.slug
    const description =
      input.description !== undefined ? normalizeDescription(input.description) : current.description

    if (slug !== current.slug) {
      const [existing] = await this.db
        .select({ id: t.catalogService.id })
        .from(t.catalogService)
        .where(eq(t.catalogService.slug, slug))
        .limit(1)

      if (existing && existing.id !== serviceId) {
        throw new BillingError('conflict', `Já existe um serviço com o slug "${slug}"`)
      }
    }

    try {
      const [updated] = await this.db
        .update(t.catalogService)
        .set({
          name,
          slug,
          description,
          ...(input.metadata !== undefined ? { metadata: { ...input.metadata } } : {}),
          updatedAt: sql`clock_timestamp()`,
        })
        .where(eq(t.catalogService.id, serviceId))
        .returning()

      if (!updated) {
        throw new BillingError('not_found', `Serviço não encontrado: ${serviceId}`)
      }
      return updated
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new BillingError('conflict', `Já existe um serviço com o slug "${slug}"`)
      }
      throw error
    }
  }

  /** Arquiva o serviço sem apagar o histórico de associações. */
  async archiveService(serviceId: string): Promise<t.CatalogService> {
    await this.getService(serviceId)
    return this.setServiceStatus(serviceId, 'archived')
  }

  async reactivateService(serviceId: string): Promise<t.CatalogService> {
    await this.getService(serviceId)
    return this.setServiceStatus(serviceId, 'active')
  }

  private async setServiceStatus(
    serviceId: string,
    status: t.CatalogServiceStatus,
  ): Promise<t.CatalogService> {
    const [updated] = await this.db
      .update(t.catalogService)
      .set({ status, updatedAt: sql`clock_timestamp()` })
      .where(eq(t.catalogService.id, serviceId))
      .returning()

    if (!updated) {
      throw new BillingError('not_found', `Serviço não encontrado: ${serviceId}`)
    }
    return updated
  }

  /** Serviços associados a um plano, com a configuração da associação. */
  async listPlanServices(planId: string): Promise<ReadonlyArray<PlanServiceLink>> {
    const rows = await this.db
      .select({
        service: t.catalogService,
        enabled: t.billingPlanService.enabled,
        includedQuantity: t.billingPlanService.includedQuantity,
        maxUsage: t.billingPlanService.maxUsage,
        config: t.billingPlanService.config,
        createdAt: t.billingPlanService.createdAt,
        updatedAt: t.billingPlanService.updatedAt,
      })
      .from(t.billingPlanService)
      .innerJoin(t.catalogService, eq(t.billingPlanService.serviceId, t.catalogService.id))
      .where(eq(t.billingPlanService.planId, planId))
      .orderBy(asc(t.catalogService.name))

    return rows.map(toLink)
  }

  /** Versão atual do conjunto de associações; `null` representa conjunto vazio. */
  async getPlanServicesUpdatedAt(planId: string, db?: Db | DbTx): Promise<string | null> {
    const rows = await (db ?? this.db)
      .select({ updatedAt: t.billingPlanService.updatedAt })
      .from(t.billingPlanService)
      .where(eq(t.billingPlanService.planId, planId))
    return latestAssociationUpdatedAt(rows)
  }

  /** Rejeita uma escrita baseada em um snapshot antigo das associações. */
  async assertPlanServicesUpdatedAt(
    planId: string,
    expectedUpdatedAt: string | null,
    db?: Db | DbTx,
  ): Promise<void> {
    const rows = await (db ?? this.db)
      .select({ updatedAt: t.billingPlanService.updatedAt })
      .from(t.billingPlanService)
      .where(eq(t.billingPlanService.planId, planId))
    assertAssociationVersion(rows, expectedUpdatedAt)
  }

  /**
   * Substitui o conjunto de serviços do plano de forma transacional.
   *
   * Serviços ausentes do payload são removidos; os presentes têm a
   * configuração atualizada preservando o que não foi enviado. Serviços
   * arquivados só podem permanecer se já estavam associados (histórico).
   * Quando `expectedUpdatedAt` é informado, a substituição só ocorre se o
   * conjunto ainda estiver na versão lida pelo editor.
   */
  async replacePlanServices(
    planId: string,
    associations: ReadonlyArray<PlanServiceAssociationInput>,
    tx?: DbTx,
    expectedUpdatedAt?: string | null,
  ): Promise<ReadonlyArray<PlanServiceLink>> {
    const serviceIds = associations.map((association) => association.serviceId)
    if (new Set(serviceIds).size !== serviceIds.length) {
      throw new BillingError('conflict', 'O mesmo serviço foi informado mais de uma vez no plano')
    }

    const run = <T>(fn: (client: Db | DbTx) => Promise<T>): Promise<T> =>
      tx !== undefined ? fn(tx) : this.db.transaction(fn)

    return run(async (client) => {
      await assertPlanExists(client, planId)

      const existing = await client
        .select({
          serviceId: t.billingPlanService.serviceId,
          enabled: t.billingPlanService.enabled,
          includedQuantity: t.billingPlanService.includedQuantity,
          maxUsage: t.billingPlanService.maxUsage,
          config: t.billingPlanService.config,
          updatedAt: t.billingPlanService.updatedAt,
        })
        .from(t.billingPlanService)
        .where(eq(t.billingPlanService.planId, planId))

      if (expectedUpdatedAt !== undefined) {
        assertAssociationVersion(existing, expectedUpdatedAt)
      }

      const existingByService = new Map(existing.map((row) => [row.serviceId, row]))

      const services =
        serviceIds.length > 0
          ? await client.select().from(t.catalogService).where(inArray(t.catalogService.id, serviceIds))
          : []
      const serviceById = new Map(services.map((service) => [service.id, service]))

      for (const serviceId of serviceIds) {
        if (!serviceById.has(serviceId)) {
          throw new BillingError('not_found', `Serviço não encontrado: ${serviceId}`)
        }
      }

      const rows = associations.map((association) => {
        const service = serviceById.get(association.serviceId)
        if (service === undefined) {
          throw new BillingError('not_found', `Serviço não encontrado: ${association.serviceId}`)
        }
        if (service.status === 'archived' && !existingByService.has(association.serviceId)) {
          throw new BillingError(
            'validation',
            `Serviço arquivado não pode ser associado a um plano: ${service.slug}`,
          )
        }

        const fields = resolveAssociationFields(association, existingByService.get(association.serviceId))
        return {
          planId,
          serviceId: association.serviceId,
          ...fields,
          config: { ...fields.config },
        }
      })

      if (serviceIds.length === 0) {
        await client.delete(t.billingPlanService).where(eq(t.billingPlanService.planId, planId))
      } else {
        await client
          .delete(t.billingPlanService)
          .where(
            and(
              eq(t.billingPlanService.planId, planId),
              notInArray(t.billingPlanService.serviceId, serviceIds),
            ),
          )
      }

      for (const row of rows) {
        await client
          .insert(t.billingPlanService)
          .values(row)
          .onConflictDoUpdate({
            target: [t.billingPlanService.planId, t.billingPlanService.serviceId],
            set: {
              enabled: row.enabled,
              includedQuantity: row.includedQuantity,
              maxUsage: row.maxUsage,
              config: row.config,
              updatedAt: sql`clock_timestamp()`,
            },
          })
      }

      const updated = await client
        .select({
          service: t.catalogService,
          enabled: t.billingPlanService.enabled,
          includedQuantity: t.billingPlanService.includedQuantity,
          maxUsage: t.billingPlanService.maxUsage,
          config: t.billingPlanService.config,
          createdAt: t.billingPlanService.createdAt,
          updatedAt: t.billingPlanService.updatedAt,
        })
        .from(t.billingPlanService)
        .innerJoin(t.catalogService, eq(t.billingPlanService.serviceId, t.catalogService.id))
        .where(eq(t.billingPlanService.planId, planId))
        .orderBy(asc(t.catalogService.name))

      return updated.map(toLink)
    })
  }

  /** Associa um único serviço ao plano (409 se já associado). */
  async addPlanService(planId: string, association: PlanServiceAssociationInput): Promise<PlanServiceLink> {
    const service = await this.getService(association.serviceId)
    if (service.status === 'archived') {
      throw new BillingError(
        'validation',
        `Serviço arquivado não pode ser associado a um plano: ${service.slug}`,
      )
    }

    await assertPlanExists(this.db, planId)

    const fields = resolveAssociationFields(association)

    try {
      const [inserted] = await this.db
        .insert(t.billingPlanService)
        .values({
          planId,
          serviceId: association.serviceId,
          ...fields,
          config: { ...fields.config },
        })
        .returning()

      if (!inserted) {
        throw new BillingError('validation', 'Falha ao associar serviço ao plano')
      }

      return {
        service,
        enabled: inserted.enabled,
        includedQuantity: inserted.includedQuantity,
        maxUsage: inserted.maxUsage,
        config: inserted.config,
        createdAt: inserted.createdAt,
        updatedAt: inserted.updatedAt,
      }
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new BillingError('conflict', 'Serviço já associado a este plano')
      }
      throw error
    }
  }

  /** Atualiza apenas a configuração da associação, preservando as demais. */
  async updatePlanService(
    planId: string,
    serviceId: string,
    input: UpdatePlanServiceInput,
  ): Promise<PlanServiceLink> {
    const [current] = await this.db
      .select({
        enabled: t.billingPlanService.enabled,
        includedQuantity: t.billingPlanService.includedQuantity,
        maxUsage: t.billingPlanService.maxUsage,
        config: t.billingPlanService.config,
      })
      .from(t.billingPlanService)
      .where(and(eq(t.billingPlanService.planId, planId), eq(t.billingPlanService.serviceId, serviceId)))
      .limit(1)

    if (!current) {
      throw new BillingError('not_found', 'Associação plano/serviço não encontrada')
    }

    const fields = resolveAssociationFields(input, current)

    const [updated] = await this.db
      .update(t.billingPlanService)
      .set({
        enabled: fields.enabled,
        includedQuantity: fields.includedQuantity,
        maxUsage: fields.maxUsage,
        config: { ...fields.config },
        updatedAt: sql`clock_timestamp()`,
      })
      .where(and(eq(t.billingPlanService.planId, planId), eq(t.billingPlanService.serviceId, serviceId)))
      .returning()

    if (!updated) {
      throw new BillingError('not_found', 'Associação plano/serviço não encontrada')
    }

    const service = await this.getService(serviceId)
    return {
      service,
      enabled: updated.enabled,
      includedQuantity: updated.includedQuantity,
      maxUsage: updated.maxUsage,
      config: updated.config,
      createdAt: updated.createdAt,
      updatedAt: updated.updatedAt,
    }
  }

  async removePlanService(planId: string, serviceId: string): Promise<void> {
    const removed = await this.db
      .delete(t.billingPlanService)
      .where(and(eq(t.billingPlanService.planId, planId), eq(t.billingPlanService.serviceId, serviceId)))
      .returning({ id: t.billingPlanService.id })

    if (removed.length === 0) {
      throw new BillingError('not_found', 'Associação plano/serviço não encontrada')
    }
  }
}

const assertPlanExists = async (client: Db | DbTx, planId: string): Promise<void> => {
  const [plan] = await client
    .select({ id: t.billingPlan.id })
    .from(t.billingPlan)
    .where(eq(t.billingPlan.id, planId))
    .limit(1)

  if (!plan) {
    throw new BillingError('not_found', `Plano não encontrado: ${planId}`)
  }
}
