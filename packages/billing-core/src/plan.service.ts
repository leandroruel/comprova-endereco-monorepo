/**
 * Billing Plan Service — Camada de domínio para gestão de planos.
 *
 * Encapsula regras de negócio: criação, atualização, precificação e
 * arquivamento. Usa ProviderRegistry para delegar chamadas ao provider
 * concreto (Stripe, etc.) e persiste a associação com serviços do catálogo.
 */

import type { ProviderRegistry } from './provider-registry.js'
import type { PlanFeatures, PlanPricing, Interval, Currency } from './provider.js'
import type { Db, DbTx } from '@comprova/db'
import * as t from '@comprova/db'
import { eq, desc, sql } from '@comprova/db'
import { randomUUID } from 'node:crypto'
import { BillingError, isUniqueViolation } from './errors.js'
import { normalizeSlug } from './slug.js'
import { CatalogService, type PlanServiceAssociationInput, type PlanServiceLink } from './catalog.service.js'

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
  /** Serviços associados ao plano; a persistência é atômica com o plano. */
  readonly services?: ReadonlyArray<PlanServiceAssociationInput>
}

export interface UpdatePlanInput {
  readonly name?: string
  /** `null` limpa a descrição (persistida como NULL). */
  readonly description?: string | null
  readonly monthlyPriceMicros?: number
  readonly interval?: 'month' | 'year'
  readonly intervalCount?: number
  readonly features?: Partial<PlanFeatures>
  readonly isActive?: boolean
  readonly idempotencyKey?: string
  /** Quando presente, substitui o conjunto de serviços do plano. */
  readonly services?: ReadonlyArray<PlanServiceAssociationInput>
  /**
   * Fingerprint das associações lido pelo editor. Obrigatório junto de
   * `services` para impedir lost update entre admins.
   */
  readonly expectedServicesVersion?: string
}

export interface PlanDetail {
  readonly plan: t.BillingPlan
  readonly services: ReadonlyArray<PlanServiceLink>
  readonly servicesVersion: string
}

/**
 * Micros por centavo: 1 centavo = 10_000 micros. Preços monetários do projeto
 * são inteiros de centavos; frações inferiores a um centavo não são cobráveis
 * pelo Stripe e criam divergência entre valor persistido e cobrado.
 */
const MICROS_PER_CENTAVO = 10_000

const CURRENCIES: ReadonlyArray<Currency> = ['BRL', 'USD', 'EUR']
const DEBIT_MODES: ReadonlyArray<PlanFeatures['debitMode']> = ['strict', 'grace']

/**
 * Normaliza e valida um preço em micros para centavos inteiros.
 *
 * Compartilhada entre createPlan e updatePlan: valida antes de qualquer
 * chamada ao provider e garante que o valor persistido é exatamente o valor
 * enviado ao provider (sem arredondamento implícito em uma das pontas).
 */
export const normalizePlanPriceMicros = (micros: number): number => {
  if (!Number.isFinite(micros) || !Number.isInteger(micros)) {
    throw new BillingError(
      'validation',
      `Plan price must be an integer number of micros. Got ${String(micros)}`,
    )
  }
  if (micros < 0) {
    throw new BillingError('validation', `Plan price must not be negative. Got ${micros}`)
  }
  if (micros % MICROS_PER_CENTAVO !== 0) {
    const nearest = Math.round(micros / MICROS_PER_CENTAVO) * MICROS_PER_CENTAVO
    throw new BillingError(
      'validation',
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
    throw new BillingError('validation', 'Nome do plano é obrigatório')
  }
  return trimmed
}

/**
 * Valida as features em runtime. A API também valida com Zod, mas o serviço
 * é a fronteira de domínio: um chamador interno não deve conseguir levar um
 * valor inválido ao provider nem persistir um plano incompleto.
 *
 * Regras de excedente (overage):
 * - overageAllowed = false: maxOverageUnits deve ser 0 (não null, não positivo).
 * - overageAllowed = true: maxOverageUnits pode ser 0, positivo ou null
 *   (sem teto comercial quantitativo).
 * - Quando overageAllowed = true, overagePriceMicros deve ser válido
 *   (não negativo, precisão de centavos).
 */
export const normalizePlanFeatures = (features: PlanFeatures): PlanFeatures => {
  if (!CURRENCIES.includes(features.currency)) {
    throw new BillingError('validation', `Moeda inválida: ${String(features.currency)}`)
  }
  if (!Number.isInteger(features.validationsIncluded) || features.validationsIncluded < 0) {
    throw new BillingError('validation', 'validationsIncluded deve ser um inteiro não negativo')
  }
  const overagePriceMicros = normalizePlanPriceMicros(features.overagePriceMicros)
  if (!DEBIT_MODES.includes(features.debitMode)) {
    throw new BillingError('validation', `Modo de débito inválido: ${String(features.debitMode)}`)
  }
  if (features.trialDays !== undefined && (!Number.isInteger(features.trialDays) || features.trialDays < 0)) {
    throw new BillingError('validation', 'trialDays deve ser um inteiro não negativo')
  }
  if (
    !Array.isArray(features.features) ||
    features.features.some((feature) => typeof feature !== 'string' || feature.trim() === '')
  ) {
    throw new BillingError('validation', 'features deve ser uma lista de textos não vazios')
  }

  // Valida overageAllowed (booleano obrigatório).
  if (typeof features.overageAllowed !== 'boolean') {
    throw new BillingError('validation', 'overageAllowed deve ser um booleano')
  }

  // Valida maxOverageUnits: inteiro não negativo ou null.
  if (features.maxOverageUnits !== null && features.maxOverageUnits !== undefined) {
    if (!Number.isInteger(features.maxOverageUnits) || features.maxOverageUnits < 0) {
      throw new BillingError('validation', 'maxOverageUnits deve ser um inteiro não negativo ou null')
    }
  }

  // Regras cruzadas de excedente.
  if (!features.overageAllowed) {
    // Excedente desabilitado: maxOverageUnits deve ser exatamente 0.
    if (features.maxOverageUnits === null || features.maxOverageUnits === undefined) {
      throw new BillingError(
        'validation',
        'Quando overageAllowed é false, maxOverageUnits deve ser 0 (não pode ser null)',
      )
    }
    if (features.maxOverageUnits > 0) {
      throw new BillingError(
        'validation',
        'Quando overageAllowed é false, maxOverageUnits deve ser 0 (não pode ser positivo)',
      )
    }
  }

  // Quando excedente está habilitado, o preço unitário já foi validado
  // por normalizePlanPriceMicros (não negativo, precisão de centavos).

  return {
    currency: features.currency,
    validationsIncluded: features.validationsIncluded,
    overagePriceMicros,
    debitMode: features.debitMode,
    ...(features.trialDays !== undefined ? { trialDays: features.trialDays } : {}),
    features: features.features.map((feature) => feature.trim()),
    overageAllowed: features.overageAllowed,
    maxOverageUnits: features.maxOverageUnits ?? null,
  }
}

const normalizeIntervalCount = (intervalCount: number | undefined): number => {
  const value = intervalCount ?? 1
  if (!Number.isInteger(value) || value < 1) {
    throw new BillingError('validation', 'intervalCount deve ser um inteiro positivo')
  }
  return value
}

export class BillingPlanService {
  constructor(
    private readonly db: Db,
    private readonly providerRegistry: ProviderRegistry,
  ) {}

  private readonly catalog = (): CatalogService => new CatalogService(this.db)

  /**
   * Executa uma chamada ao provider convertendo a falha em erro de domínio.
   * O erro original não é engolido: a mensagem é preservada na causa HTTP.
   */
  private readonly callProvider = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn()
    } catch (error) {
      throw new BillingError('provider', error instanceof Error ? error.message : String(error))
    }
  }

  /**
   * Cria um novo plano e sincroniza com o provider (Product + Price).
   *
   * Validações (nome, features e precisão monetária) ocorrem antes de qualquer
   * chamada ao provider: um valor inválido não cria Product/Price no Stripe.
   * A persistência local (plano + serviços) é atômica; se o banco falhar, os
   * recursos recém-criados no provider são arquivados para não ficarem órfãos.
   */
  async createPlan(input: CreatePlanInput, tx?: DbTx): Promise<t.BillingPlan> {
    const provider = this.providerRegistry.get(input.providerName)

    const name = normalizePlanName(input.name)
    const monthlyPriceMicros = normalizePlanPriceMicros(input.monthlyPriceMicros)
    const description = input.description?.trim() || undefined
    // Slug calculado e validado ANTES de criar recursos no provider: um nome
    // sem caracteres de slug não deve deixar Product/Price órfãos no Stripe.
    const slug = normalizeSlug(undefined, name)
    const features = normalizePlanFeatures(input.features)
    const interval = input.interval ?? 'month'
    const intervalCount = normalizeIntervalCount(input.intervalCount)

    // 1. Cria Product no provider
    const productIdempotencyKey = `${input.idempotencyKey ?? `plan-product-${name}`}-product`
    const product = await this.callProvider(() =>
      provider.createProduct({
        name,
        description,
        metadata: { comprova_plan_name: name },
        idempotencyKey: productIdempotencyKey,
      }),
    )

    // 2. Cria Price no provider — mesmo valor validado acima.
    const priceIdempotencyKey = `${input.idempotencyKey ?? `plan-price-${name}`}-price`
    const price = await this.callProvider(() =>
      provider.createPrice(product.id, {
        currency: features.currency,
        unitAmountMicros: monthlyPriceMicros,
        interval,
        intervalCount,
        trialPeriodDays: features.trialDays,
        usageType: 'licensed',
        metadata: { comprova_plan_name: name },
        idempotencyKey: priceIdempotencyKey,
      }),
    )

    // 3. Salva plano local + associações na mesma transação.
    const planId = randomUUID()
    const persist = async (client: DbTx): Promise<t.BillingPlan> => {
      const [plan] = await client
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
          interval,
          intervalCount,
          trialPeriodDays: features.trialDays ?? 0,
          features,
          currency: features.currency,
          monthlyPriceMicros,
          includedValidations: features.validationsIncluded,
          pricePerValidationMicros: features.overagePriceMicros,
          overageAllowed: features.overageAllowed,
          maxOverageUnits: features.maxOverageUnits,
          status: 'active',
          isActive: true,
          createdByAdminId: input.createdByAdminId,
        })
        .returning()

      if (!plan) {
        throw new BillingError('validation', 'Failed to create billing plan')
      }

      if (input.services !== undefined && input.services.length > 0) {
        await this.catalog().replacePlanServices(planId, input.services, client)
      }

      return plan
    }

    try {
      return tx !== undefined ? await persist(tx) : await this.db.transaction(persist)
    } catch (error) {
      // Compensação: o banco não guardou o plano, então o Product/Price recém
      // criados seriam órfãos no provider. Arquivar é best-effort; o erro
      // original (inclusive de validação/unicidade) é sempre propagado.
      await Promise.allSettled([
        this.callProvider(() => provider.archivePrice(price.id)),
        this.callProvider(() => provider.archiveProduct(product.id)),
      ])
      if (isUniqueViolation(error)) {
        throw new BillingError('conflict', `Já existe um plano com o slug "${slug}"`)
      }
      throw error
    }
  }

  /**
   * Atualiza um plano. Se preço/intervalo/moeda mudam, cria novo Price e
   * arquiva o antigo. As associações com serviços são substituídas na mesma
   * transação do UPDATE do plano.
   */
  async updatePlan(planId: string, input: UpdatePlanInput, tx?: DbTx): Promise<t.BillingPlan> {
    const plan = await this.getPlan(planId, tx)
    const provider = this.providerRegistry.get(plan.providerName)

    if (input.services !== undefined) {
      if (input.expectedServicesVersion === undefined) {
        throw new BillingError(
          'validation',
          'expectedServicesVersion é obrigatório ao atualizar os serviços do plano',
        )
      }
      // Preflight: um snapshot já obsoleto falha antes de alterar Product/Price.
      // replacePlanServices repete a checagem na transação para fechar a corrida.
      await this.catalog().assertPlanServicesVersion(planId, input.expectedServicesVersion, tx)
    }

    // Valida o preço antes de tocar o provider (mesma regra do createPlan).
    const monthlyPriceMicros =
      input.monthlyPriceMicros !== undefined ? normalizePlanPriceMicros(input.monthlyPriceMicros) : undefined
    const name = input.name !== undefined ? normalizePlanName(input.name) : undefined
    // null ou string vazia limpam a descrição (persistida como NULL); o provider
    // recebe string vazia, que o Stripe trata como limpeza do campo.
    const description =
      input.description === undefined
        ? undefined
        : input.description === null || input.description.trim() === ''
          ? null
          : input.description.trim()
    const intervalCount =
      input.intervalCount !== undefined ? normalizeIntervalCount(input.intervalCount) : undefined

    const currentFeatures = plan.features as PlanFeatures
    const features =
      input.features !== undefined
        ? normalizePlanFeatures({ ...currentFeatures, ...input.features })
        : undefined

    const productChange =
      (name !== undefined || description !== undefined) && plan.providerProductId
        ? {
            productId: plan.providerProductId,
            next: {
              ...(name !== undefined ? { name } : {}),
              ...(description !== undefined ? { description: description ?? '' } : {}),
              idempotencyKey: `${input.idempotencyKey ?? `plan-product-${planId}-update`}-product`,
            },
            previous: {
              name: plan.name,
              description: plan.description ?? '',
              idempotencyKey: `${input.idempotencyKey ?? `plan-product-${planId}-update`}-rollback`,
            },
          }
        : null

    const priceChanged = monthlyPriceMicros !== undefined && monthlyPriceMicros !== plan.monthlyPriceMicros
    const intervalChanged = input.interval !== undefined && input.interval !== plan.interval
    const intervalCountChanged = intervalCount !== undefined && intervalCount !== plan.intervalCount
    const currencyChanged = features !== undefined && features.currency !== currentFeatures.currency
    const newPriceMicros = monthlyPriceMicros ?? plan.monthlyPriceMicros
    const newInterval = (input.interval ?? plan.interval) as Interval
    const newIntervalCount = intervalCount ?? plan.intervalCount
    const newCurrency = features?.currency ?? currentFeatures.currency

    if (
      (priceChanged || intervalChanged || intervalCountChanged || currencyChanged) &&
      !plan.providerProductId
    ) {
      throw new BillingError('validation', 'Plan has no providerProductId')
    }

    const priceChange =
      priceChanged || intervalChanged || intervalCountChanged || currencyChanged
        ? {
            productId: plan.providerProductId as string,
            oldPriceId: plan.providerPriceId ?? '',
            input: {
              currency: newCurrency,
              unitAmountMicros: newPriceMicros,
              interval: newInterval,
              intervalCount: newIntervalCount,
              trialPeriodDays: plan.trialPeriodDays ?? undefined,
              usageType: 'licensed' as const,
              metadata: { comprova_plan_id: planId, comprova_plan_name: plan.name },
              idempotencyKey: `${input.idempotencyKey ?? `plan-price-${planId}`}-${newPriceMicros}-${newInterval}-${newIntervalCount}-${newCurrency}`,
            },
            updateData: {
              ...(monthlyPriceMicros !== undefined ? { monthlyPriceMicros } : {}),
              ...(input.interval !== undefined ? { interval: input.interval } : {}),
              ...(intervalCount !== undefined ? { intervalCount } : {}),
            },
          }
        : null

    const baseUpdateData: Partial<t.NewBillingPlan> = {
      ...(name !== undefined ? { name } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(features !== undefined
        ? {
            features,
            currency: features.currency,
            includedValidations: features.validationsIncluded,
            pricePerValidationMicros: features.overagePriceMicros,
            overageAllowed: features.overageAllowed,
            maxOverageUnits: features.maxOverageUnits,
            trialPeriodDays: features.trialDays ?? 0,
          }
        : {}),
      ...(input.isActive !== undefined
        ? { isActive: input.isActive, status: input.isActive ? 'active' : 'archived' }
        : {}),
    }

    const persistPlan = async (newPriceId?: string): Promise<t.BillingPlan> => {
      const updateData: Partial<t.NewBillingPlan> = {
        ...baseUpdateData,
        ...(priceChange !== null && newPriceId !== undefined
          ? { ...priceChange.updateData, providerPriceId: newPriceId }
          : {}),
      }
      const persist = async (client: DbTx): Promise<t.BillingPlan> => {
        const [updated] = await client
          .update(t.billingPlan)
          .set({ ...updateData, updatedAt: sql`clock_timestamp()` })
          .where(eq(t.billingPlan.id, planId))
          .returning()

        if (!updated) {
          throw new BillingError('not_found', `Billing plan not found: ${planId}`)
        }

        if (input.services !== undefined) {
          await this.catalog().replacePlanServices(
            planId,
            input.services,
            client,
            input.expectedServicesVersion,
          )
        }

        return updated
      }

      return tx !== undefined ? persist(tx) : this.db.transaction(persist)
    }

    const persistWithPrice = async (): Promise<t.BillingPlan> => {
      if (priceChange === null) return persistPlan()

      const newPrice = await this.callProvider(() =>
        provider.createPrice(priceChange.productId, priceChange.input),
      )
      try {
        if (priceChange.oldPriceId) {
          await this.callProvider(() => provider.archivePrice(priceChange.oldPriceId))
        }
        return await persistPlan(newPrice.id)
      } catch (error) {
        // A segunda checagem de versão pode falhar depois do provider. Desfaz
        // Price/Product criados ou alterados para não divergir do banco.
        await Promise.allSettled([
          this.callProvider(() => provider.archivePrice(newPrice.id)),
          ...(priceChange.oldPriceId
            ? [this.callProvider(() => provider.activatePrice(priceChange.oldPriceId))]
            : []),
        ])
        throw error
      }
    }

    try {
      if (productChange !== null) {
        await this.callProvider(() => provider.updateProduct(productChange.productId, productChange.next))
      }
      if (priceChange === null && input.isActive === false && plan.providerPriceId) {
        await this.callProvider(() => provider.archivePrice(plan.providerPriceId as string))
      }
      return await persistWithPrice()
    } catch (error) {
      if (productChange !== null) {
        await Promise.allSettled([
          this.callProvider(() => provider.updateProduct(productChange.productId, productChange.previous)),
        ])
      }
      throw error
    }
  }

  /**
   * Arquiva (soft delete) um plano. Idempotente: um plano já arquivado não
   * volta a chamar o provider.
   */
  async archivePlan(planId: string, tx?: DbTx): Promise<void> {
    const db = tx ?? this.db
    const plan = await this.getPlan(planId, db)

    if (plan.isActive || plan.status !== 'archived') {
      const provider = this.providerRegistry.get(plan.providerName)
      const priceId = plan.providerPriceId ?? ''
      if (priceId && plan.isActive) {
        await this.callProvider(() => provider.archivePrice(priceId))
      }

      await db
        .update(t.billingPlan)
        .set({ isActive: false, status: 'archived', updatedAt: sql`clock_timestamp()` })
        .where(eq(t.billingPlan.id, planId))
    }
  }

  /**
   * Reativa um plano arquivado. O Price arquivado no provider volta a ficar
   * ativo para que novas assinaturas possam usá-lo.
   */
  async reactivatePlan(planId: string, tx?: DbTx): Promise<t.BillingPlan> {
    const db = tx ?? this.db
    const plan = await this.getPlan(planId, db)
    const provider = this.providerRegistry.get(plan.providerName)

    const priceId = plan.providerPriceId ?? ''
    if (priceId && !plan.isActive) {
      await this.callProvider(() => provider.activatePrice(priceId))
    }

    const [updated] = await db
      .update(t.billingPlan)
      .set({ isActive: true, status: 'active', updatedAt: sql`clock_timestamp()` })
      .where(eq(t.billingPlan.id, planId))
      .returning()

    if (!updated) {
      throw new BillingError('not_found', `Billing plan not found: ${planId}`)
    }
    return updated
  }

  /**
   * Busca plano por ID.
   */
  async getPlan(planId: string, db?: Db | DbTx): Promise<t.BillingPlan> {
    const client = db ?? this.db
    const [plan] = await client.select().from(t.billingPlan).where(eq(t.billingPlan.id, planId)).limit(1)

    if (!plan) {
      throw new BillingError('not_found', `Billing plan not found: ${planId}`)
    }

    return plan
  }

  /**
   * Busca plano por ID com os serviços associados.
   */
  async getPlanDetail(planId: string, db?: Db | DbTx): Promise<PlanDetail> {
    const plan = await this.getPlan(planId, db)
    const catalog = new CatalogService(db ?? this.db)
    const [services, servicesVersion] = await Promise.all([
      catalog.listPlanServices(planId),
      catalog.getPlanServicesVersion(planId),
    ])
    return { plan, services, servicesVersion }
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
      throw new BillingError('not_found', `Billing plan not found for provider price: ${providerPriceId}`)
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
      throw new BillingError(
        'validation',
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
