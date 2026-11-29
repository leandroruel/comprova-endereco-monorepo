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

/**
 * Micros por centavo: 1 centavo = 10_000 micros. Preços monetários do projeto
 * são inteiros de centavos; frações inferiores a um centavo não são cobráveis
 * pelo Stripe e criam divergência entre valor persistido e cobrado.
 */
const MICROS_PER_CENTAVO = 10_000

/**
 * Normaliza e valida um preço em micros para centavos inteiros.
 *
 * Compartilhada entre createPlan e updatePlan: valida antes de qualquer
 * chamada ao provider e garante que o valor persistido é exatamente o valor
 * enviado ao provider (sem arredondamento implícito em uma das pontas).
 *
 * Lança erro quando o valor não é um número finito não negativo ou não
 * corresponde a um número inteiro de centavos.
 */
export const normalizePlanPriceMicros = (micros: number): number => {
  if (!Number.isFinite(micros) || !Number.isInteger(micros)) {
    throw new Error(`Plan price must be an integer number of micros. Got ${String(micros)}`)
  }
  if (micros < 0) {
    throw new Error(`Plan price must not be negative. Got ${micros}`)
  }
  if (micros % MICROS_PER_CENTAVO !== 0) {
    const nearest = Math.round(micros / MICROS_PER_CENTAVO) * MICROS_PER_CENTAVO
    throw new Error(
      `Plan price must be in centavos precision (multiple of ${MICROS_PER_CENTAVO} micros). Got ${micros}, nearest is ${nearest}`,
    )
  }
  return micros
}

/**
 * Normaliza o nome do plano: trim e rejeição de vazio após normalização.
 * Strings compostas apenas por espaços gerariam slugs vazios.
 */
const normalizePlanName = (name: string | undefined): string => {
  const trimmed = name?.trim() ?? ''
  if (trimmed === '') {
    throw new Error('Nome do plano é obrigatório')
  }
  return trimmed
}

export class BillingPlanService {
  constructor(
    private readonly db: Db,
    private readonly providerRegistry: ProviderRegistry,
  ) {}

  /**
   * Cria um novo plano e sincroniza com o provider (Product + Price).
   *
   * Validações (nome e precisão monetária) ocorrem antes de qualquer chamada
   * ao provider: um valor inválido não cria Product/Price no Stripe.
   */
  async createPlan(input: CreatePlanInput, tx?: DbTx): Promise<t.BillingPlan> {
    const db = tx ?? this.db
    const provider = this.providerRegistry.get(input.providerName)

    const name = normalizePlanName(input.name)
    const monthlyPriceMicros = normalizePlanPriceMicros(input.monthlyPriceMicros)
    const description = input.description?.trim() || undefined
    // Slug calculado e validado ANTES de criar recursos no provider: um nome
    // sem caracteres de slug não deve deixar Product/Price órfãos no Stripe.
    const slug = name
      .toLowerCase()
      .replace(/\s+/g, '-')
      .replace(/[^a-z0-9-]/g, '')
    if (slug === '') {
      throw new Error('Plan name does not produce a valid slug')
    }

    // 1. Cria Product no provider
    const productIdempotencyKey = `${input.idempotencyKey ?? `plan-product-${name}`}-product`
    const product = await provider.createProduct({
      name,
      description,
      metadata: { comprova_plan_name: name },
      idempotencyKey: productIdempotencyKey,
    })

    // 2. Cria Price no provider — mesmo valor validado acima.
    const priceIdempotencyKey = `${input.idempotencyKey ?? `plan-price-${name}`}-price`
    const price = await provider.createPrice(product.id, {
      currency: input.features.currency,
      unitAmountMicros: monthlyPriceMicros,
      interval: input.interval ?? 'month',
      intervalCount: input.intervalCount ?? 1,
      trialPeriodDays: input.features.trialDays,
      usageType: 'licensed',
      metadata: { comprova_plan_name: name },
      idempotencyKey: priceIdempotencyKey,
    })

    // 3. Salva plano local com IDs do provider
    const planId = randomUUID()
    const [plan] = await db
      .insert(t.billingPlan)
      .values({
        id: planId,
        name,
        slug,
        description,
        billingModel: 'postpaid',
        providerName: input.providerName,
        providerProductId: product.id,
        providerPriceId: price.id,
        interval: input.interval ?? 'month',
        intervalCount: input.intervalCount ?? 1,
        trialPeriodDays: input.features.trialDays ?? 0,
        features: input.features,
        monthlyPriceMicros,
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
   *
   * A validação de precisão monetária usa a mesma função compartilhada do
   * createPlan e ocorre antes de qualquer chamada ao provider.
   */
  async updatePlan(planId: string, input: UpdatePlanInput, tx?: DbTx): Promise<t.BillingPlan> {
    const db = tx ?? this.db

    const plan = await this.getPlan(planId, db)
    const provider = this.providerRegistry.get(plan.providerName)

    // Valida o preço antes de tocar o provider (mesma regra do createPlan).
    const monthlyPriceMicros =
      input.monthlyPriceMicros !== undefined ? normalizePlanPriceMicros(input.monthlyPriceMicros) : undefined
    const name = input.name !== undefined ? normalizePlanName(input.name) : undefined
    const description = input.description?.trim()

    const updateData: Partial<t.NewBillingPlan> = {}

    // Atualiza Product se nome/descrição mudaram
    if (name !== undefined || description !== undefined) {
      const productId = plan.providerProductId ?? ''
      if (productId) {
        const productUpdateIdempotencyKey = `${input.idempotencyKey ?? `plan-product-${planId}-update`}-product`
        await provider.updateProduct(productId, {
          ...(name !== undefined ? { name } : {}),
          ...(description !== undefined ? { description } : {}),
          idempotencyKey: productUpdateIdempotencyKey,
        })
      }
      if (name !== undefined) updateData.name = name
      if (description !== undefined) updateData.description = description
    }

    // Se preço ou intervalo mudaram, cria NOVO price (Stripe não permite alterar price existente)
    const priceChanged = monthlyPriceMicros !== undefined && monthlyPriceMicros !== plan.monthlyPriceMicros
    const intervalChanged = input.interval !== undefined && input.interval !== plan.interval
    const intervalCountChanged =
      input.intervalCount !== undefined && input.intervalCount !== plan.intervalCount

    if (priceChanged || intervalChanged || intervalCountChanged) {
      const productId = plan.providerProductId ?? ''
      if (!productId) {
        throw new Error('Plan has no providerProductId')
      }

      const newPriceMicros = monthlyPriceMicros ?? plan.monthlyPriceMicros

      const priceIdempotencyKey = `${input.idempotencyKey ?? `plan-price-${planId}`}-${newPriceMicros}-${input.interval ?? plan.interval}-${input.intervalCount ?? plan.intervalCount}`
      const newPrice = await provider.createPrice(plan.providerProductId ?? '', {
        currency: (plan.features as PlanFeatures).currency,
        unitAmountMicros: newPriceMicros,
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
      if (monthlyPriceMicros !== undefined) updateData.monthlyPriceMicros = monthlyPriceMicros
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
    const features = plan.features as PlanFeatures
    // Sem validações incluídas não há preço unitário derivável da mensalidade
    // (0/0 = NaN; n/0 = Infinity). Plano pay-as-you-go (0 incluídas) é
    // legítimo, mas o fastpath exige um plano com inclusões; falha com erro
    // acionável em vez de propagar NaN/Infinity.
    if (!Number.isInteger(features.validationsIncluded) || features.validationsIncluded <= 0) {
      throw new Error(
        `Plan ${planId} has no included validations; unit price cannot be derived (validationsIncluded = ${features.validationsIncluded})`,
      )
    }
    return {
      amountMicros: plan.monthlyPriceMicros / features.validationsIncluded,
      debitMode: features.debitMode ?? 'grace',
      validationsIncluded: features.validationsIncluded,
      overagePriceMicros: features.overagePriceMicros,
      currency: features.currency,
      providerPriceId: plan.providerPriceId ?? '',
      usageType: 'metered',
    }
  }
}
