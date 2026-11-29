/**
 * Billing Plan Service — Camada de domínio para gestão de planos.
 *
 * Encapsula regras de negócio: criação, atualização, precificação.
 * Usa ProviderRegistry para delegar chamadas ao provider concreto (Stripe, etc.).
 */

import type { ProviderRegistry } from './provider-registry.js'
import type { PlanFeatures, PlanPricing, Interval } from './provider.js'
import type { Db, DbTx } from '@comprova/db'
import * as t from '@comprova/db'
import { eq, desc } from '@comprova/db'
import { randomUUID } from 'node:crypto'

export interface CreatePlanInput {
  readonly name: string
  readonly description?: string
  readonly providerName: string
  readonly monthlyPriceMicros: number
  readonly interval?: 'month' | 'year'
  readonly intervalCount?: number
  readonly features: PlanFeatures
  readonly createdByAdminId: string
  readonly idempotencyKey?: string
}

export interface UpdatePlanInput {
  readonly name?: string
  readonly description?: string
  readonly monthlyPriceMicros?: number
  readonly interval?: 'month' | 'year'
  readonly intervalCount?: number
  readonly features?: Partial<PlanFeatures>
  readonly isActive?: boolean
  readonly idempotencyKey?: string
}

export class BillingPlanService {
  constructor(
    private readonly db: Db,
    private readonly providerRegistry: ProviderRegistry,
  ) {}

  /**
   * Cria um novo plano e sincroniza com o provider (Product + Price).
   */
  async createPlan(input: CreatePlanInput, tx?: DbTx): Promise<t.BillingPlan> {
    const db = tx ?? this.db
    const provider = this.providerRegistry.get(input.providerName)

    if (!input.name) {
      throw new Error('Nome do plano é obrigatório')
    }

    // 1. Cria Product no provider
    const productIdempotencyKey = `${input.idempotencyKey ?? `plan-product-${input.name}`}-product`
    const product = await provider.createProduct({
      name: input.name,
      description: input.description,
      metadata: { comprova_plan_name: input.name },
      idempotencyKey: productIdempotencyKey,
    })

    // 2. Cria Price no provider
    const priceIdempotencyKey = `${input.idempotencyKey ?? `plan-price-${input.name}`}-price`
    const price = await provider.createPrice(product.id, {
      currency: input.features.currency,
      unitAmountMicros: input.monthlyPriceMicros,
      interval: input.interval ?? 'month',
      intervalCount: input.intervalCount ?? 1,
      trialPeriodDays: input.features.trialDays,
      usageType: 'licensed',
      metadata: { comprova_plan_name: input.name },
      idempotencyKey: priceIdempotencyKey,
    })

    // 3. Salva plano local com IDs do provider
    const planId = randomUUID()
    const slug = input.name
      .toLowerCase()
      .replace(/\s+/g, '-')
      .replace(/[^a-z0-9-]/g, '')
    const [plan] = await db
      .insert(t.billingPlan)
      .values({
        id: planId,
        name: input.name,
        slug,
        description: input.description,
        billingModel: 'postpaid',
        providerName: input.providerName,
        providerProductId: product.id,
        providerPriceId: price.id,
        interval: input.interval ?? 'month',
        intervalCount: input.intervalCount ?? 1,
        trialPeriodDays: input.features.trialDays ?? 0,
        features: input.features,
        monthlyPriceMicros: input.monthlyPriceMicros,
        isActive: true,
        createdByAdminId: input.createdByAdminId,
      })
      .returning()

    if (!plan) {
      throw new Error('Failed to create billing plan')
    }

    return plan
  }

  /**
   * Atualiza um plano. Se preço/intervalo mudam, cria novo Price e arquiva o antigo.
   */
  async updatePlan(planId: string, input: UpdatePlanInput, tx?: DbTx): Promise<t.BillingPlan> {
    const db = tx ?? this.db

    const plan = await this.getPlan(planId, db)
    const provider = this.providerRegistry.get(plan.providerName)

    const updateData: Partial<t.NewBillingPlan> = {}

    // Atualiza Product se nome/descrição mudaram
    if (input.name || input.description) {
      const productId = plan.providerProductId ?? ''
      if (productId) {
        const productUpdateIdempotencyKey = `${input.idempotencyKey ?? `plan-product-${planId}-update`}-product`
        await provider.updateProduct(productId, {
          name: input.name,
          description: input.description,
          idempotencyKey: productUpdateIdempotencyKey,
        })
      }
      if (input.name) updateData.name = input.name
      if (input.description !== undefined) updateData.description = input.description
    }

    // Se preço ou intervalo mudaram, cria NOVO price (Stripe não permite alterar price existente)
    const priceChanged =
      input.monthlyPriceMicros !== undefined && input.monthlyPriceMicros !== plan.monthlyPriceMicros
    const intervalChanged = input.interval !== undefined && input.interval !== plan.interval
    const intervalCountChanged =
      input.intervalCount !== undefined && input.intervalCount !== plan.intervalCount

    if (priceChanged || intervalChanged || intervalCountChanged) {
      const productId = plan.providerProductId ?? ''
      if (!productId) {
        throw new Error('Plan has no providerProductId')
      }

      // Verifica precisão do preço (Stripe suporta apenas centavos)
      const newPriceMicros = input.monthlyPriceMicros ?? plan.monthlyPriceMicros
      const priceCentavos = Math.round(newPriceMicros / 10_000)
      const normalizedPriceMicros = priceCentavos * 10_000
      if (normalizedPriceMicros !== newPriceMicros) {
        throw new Error(
          `Price must be in centavos precision (multiple of 10,000 micros). Got ${newPriceMicros}, nearest is ${normalizedPriceMicros}`,
        )
      }

      const priceIdempotencyKey = `${input.idempotencyKey ?? `plan-price-${planId}`}-${normalizedPriceMicros}-${input.interval ?? plan.interval}-${input.intervalCount ?? plan.intervalCount}`
      const newPrice = await provider.createPrice(plan.providerProductId ?? '', {
        currency: (plan.features as PlanFeatures).currency,
        unitAmountMicros: normalizedPriceMicros,
        interval: (input.interval ?? plan.interval) as Interval,
        intervalCount: input.intervalCount ?? plan.intervalCount,
        trialPeriodDays: plan.trialPeriodDays ?? undefined,
        usageType: 'licensed',
        metadata: { comprova_plan_id: planId, comprova_plan_name: plan.name },
        idempotencyKey: priceIdempotencyKey,
      })

      // Arquiva o price antigo no provider
      const oldPriceId = plan.providerPriceId ?? ''
      if (oldPriceId) {
        await provider.archivePrice(oldPriceId)
      }

      updateData.providerPriceId = newPrice.id
      if (input.monthlyPriceMicros !== undefined) updateData.monthlyPriceMicros = normalizedPriceMicros
      if (input.interval !== undefined) updateData.interval = input.interval
      if (input.intervalCount !== undefined) updateData.intervalCount = input.intervalCount
    }

    // Atualiza features se fornecido
    if (input.features) {
      updateData.features = { ...(plan.features as PlanFeatures), ...input.features }
    }

    // Sincroniza trialPeriodDays com features.trialDays
    if (input.features?.trialDays !== undefined) {
      updateData.trialPeriodDays = input.features.trialDays ?? 0
    }

    if (input.isActive !== undefined) {
      updateData.isActive = input.isActive
      // Se desativando, arquiva price no provider
      if (!input.isActive) {
        const priceId = plan.providerPriceId ?? ''
        if (priceId) {
          await provider.archivePrice(priceId)
        }
      }
    }

    const [updated] = await db
      .update(t.billingPlan)
      .set(updateData)
      .where(eq(t.billingPlan.id, planId))
      .returning()

    if (!updated) {
      throw new Error('Failed to update billing plan')
    }

    return updated
  }

  /**
   * Arquiva (soft delete) um plano.
   */
  async archivePlan(planId: string, tx?: DbTx): Promise<void> {
    const db = tx ?? this.db
    const plan = await this.getPlan(planId, db)
    const provider = this.providerRegistry.get(plan.providerName)

    const priceId = plan.providerPriceId ?? ''
    if (priceId) {
      await provider.archivePrice(priceId)
    }

    await db.update(t.billingPlan).set({ isActive: false }).where(eq(t.billingPlan.id, planId))
  }

  /**
   * Busca plano por ID.
   */
  async getPlan(planId: string, db?: Db | DbTx): Promise<t.BillingPlan> {
    const client = db ?? this.db
    const [plan] = await client.select().from(t.billingPlan).where(eq(t.billingPlan.id, planId)).limit(1)

    if (!plan) {
      throw new Error(`Billing plan not found: ${planId}`)
    }

    return plan
  }

  /**
   * Busca plano por provider_price_id.
   */
  async getPlanByProviderPriceId(providerPriceId: string, db?: Db | DbTx): Promise<t.BillingPlan> {
    const client = db ?? this.db
    const [plan] = await client
      .select()
      .from(t.billingPlan)
      .where(eq(t.billingPlan.providerPriceId, providerPriceId))
      .limit(1)

    if (!plan) {
      throw new Error(`Billing plan not found for provider price: ${providerPriceId}`)
    }

    return plan
  }

  /**
   * Lista planos ativos (público para verifiers verem opções).
   */
  async listActivePlans(db?: Db | DbTx): Promise<ReadonlyArray<t.BillingPlan>> {
    const client = db ?? this.db
    return client
      .select()
      .from(t.billingPlan)
      .where(eq(t.billingPlan.isActive, true))
      .orderBy(desc(t.billingPlan.createdAt))
  }

  /**
   * Lista todos os planos (admin).
   */
  async listAllPlans(db?: Db | DbTx): Promise<ReadonlyArray<t.BillingPlan>> {
    const client = db ?? this.db
    return client.select().from(t.billingPlan).orderBy(desc(t.billingPlan.createdAt))
  }

  /**
   * Obtém precificação derivada do plano para uso no fastpath.
   */
  async getPlanPricing(planId: string, db?: Db | DbTx): Promise<PlanPricing> {
    const plan = await this.getPlan(planId, db)
    return {
      amountMicros: plan.monthlyPriceMicros / (plan.features as PlanFeatures).validationsIncluded,
      debitMode: (plan.features as PlanFeatures).debitMode ?? 'grace',
      validationsIncluded: (plan.features as PlanFeatures).validationsIncluded,
      overagePriceMicros: (plan.features as PlanFeatures).overagePriceMicros,
      currency: (plan.features as PlanFeatures).currency,
      providerPriceId: plan.providerPriceId ?? '',
      usageType: 'metered',
    }
  }
}
