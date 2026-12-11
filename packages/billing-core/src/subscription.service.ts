/**
 * Subscription Service — Gerencia assinaturas de billing.
 *
 * Orquestra: criação, atualização, cancelamento, sincronização via webhook.
 * Delega chamadas ao provider concreto via ProviderRegistry.
 */

import type { ProviderRegistry } from './provider-registry.js'
import type { NormalizedWebhookEvent, BillingContact, BillingProvider } from './provider.js'
import { withTenant, type Db, type DbTx } from '@comprova/db'
import * as t from '@comprova/db'
import { eq, and, desc, isNull, isNotNull, lt, or, sql } from '@comprova/db'
import { BillingPlanService } from './plan.service.js'
import { CustomerService } from './customer.service.js'
import { InvoiceService } from './invoice.service.js'
import {
  makeAssignmentService,
  AssignmentLockedError,
  PlanAssignmentError,
  PlanMismatchError,
} from './assignment.service.js'
import { createBillingPeriod } from './billing-period.service.js'
import { BillingError } from './errors.js'
import type { SubscriptionNotificationHooks } from './notification-hooks.js'
import { randomUUID } from 'node:crypto'

/**
 * Quanto tempo uma reserva de webhook pode ficar sem conclusão antes de ser
 * considerada órfã (processo caiu no meio). Entregas concorrentes dentro dessa
 * janela são tratadas como "em processamento".
 */
const WEBHOOK_CLAIM_STALE_MS = 5 * 60 * 1000

/** Payload de diagnóstico permitido no ledger; nunca inclui client secrets. */
const diagnosticPayload = (payload: unknown): unknown => {
  if (Array.isArray(payload)) return payload.map(diagnosticPayload)
  if (payload !== null && typeof payload === 'object') {
    return Object.fromEntries(
      Object.entries(payload as Record<string, unknown>)
        .filter(([key]) => key.toLowerCase() !== 'client_secret')
        .map(([key, value]) => [key, diagnosticPayload(value)]),
    )
  }
  return payload
}

export interface ActivateBillingInput {
  readonly tenantId: string
  /** Identificador legado; o plano real sempre vem da atribuição vigente. */
  readonly planId?: string
  /** Snapshot da atribuição que o usuário conferiu no wizard. */
  readonly expectedAssignmentId?: string
  readonly paymentMethodId?: string
  readonly billingContact: BillingContact
  /**
   * Identidade estável da tentativa lógica. Obrigatória: o consumidor precisa
   * reutilizá-la em retries e falhas de timeout. Nunca é gerada internamente,
   * pois isso tornaria a operação irrecuperável.
   */
  readonly idempotencyKey: string
}

/**
 * Formato aceito pelo ledger e pelos providers (inclui o limite de 255
 * caracteres do Stripe). Exige tamanho mínimo para evitar chaves triviais e
 * colisões acidentais.
 */
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{15,254}$/

/**
 * O Stripe pode descartar a chave de idempotência depois de 24h. Passado esse
 * prazo, um retry sem ID externo conhecido pode criar uma segunda assinatura;
 * nesse caso a operação exige reconciliação manual.
 */
const PROVIDER_IDEMPOTENCY_WINDOW_MS = 24 * 60 * 60 * 1000

const assertIdempotencyKey = (idempotencyKey: string): void => {
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    throw new BillingError(
      'validation',
      'idempotencyKey deve ter de 16 a 255 caracteres e usar apenas letras, números, ponto, dois-pontos, hífen ou sublinhado',
    )
  }
}

export interface SubscriptionWithPlan {
  readonly subscription: t.TenantSubscription
  readonly plan: t.BillingPlan
}

export class SubscriptionPlanChangeError extends BillingError {
  readonly code = 'SUBSCRIPTION_PLAN_CHANGE_UNSUPPORTED'

  constructor() {
    super('conflict', 'Alteração de plano após contratação exige o fluxo controlado de upgrade/downgrade')
    this.name = 'SubscriptionPlanChangeError'
  }
}

export class BillingRetryWindowExpiredError extends BillingError {
  readonly code = 'BILLING_RECONCILIATION_REQUIRED'

  constructor() {
    super(
      'conflict',
      'A janela de idempotência do provider expirou; reconcilie a operação antes de tentar novamente',
    )
    this.name = 'BillingRetryWindowExpiredError'
  }
}

export class PlanPriceChangedError extends BillingError {
  readonly code = 'PLAN_PRICE_CHANGED'

  constructor() {
    super(
      'conflict',
      'O preço do catálogo mudou desde a atribuição; revise a atribuição antes da contratação',
    )
    this.name = 'PlanPriceChangedError'
  }
}

export class SubscriptionService {
  constructor(
    private readonly db: Db,
    private readonly providerRegistry: ProviderRegistry,
    private readonly planService: BillingPlanService,
    private readonly customerService: CustomerService,
    private readonly invoiceService: InvoiceService,
    private readonly notifications?: SubscriptionNotificationHooks,
    private readonly rechargeEvents?: { handle(event: NormalizedWebhookEvent): Promise<boolean> },
  ) {}

  /**
   * Hooks são best-effort por contrato. A captura aqui é a última garantia de
   * que um problema de e-mail não interrompe contratação, cancelamento ou
   * processamento de webhook.
   */
  private async emitNotification(action: () => Promise<void>): Promise<void> {
    try {
      await action()
    } catch {
      // O dispatcher registra a falha com contexto; o fluxo comercial segue.
    }
  }

  /**
   * Ativa billing sem manter transação PostgreSQL aberta no provider.
   *
   * Uma operação persistida reserva a contratação. Início e conclusão usam o
   * mesmo lock do tenant que o AssignmentService, impedindo substituição do
   * plano entre a validação e a chamada externa.
   */
  async activateBilling(input: ActivateBillingInput): Promise<t.TenantSubscription> {
    assertIdempotencyKey(input.idempotencyKey)
    const assignments = makeAssignmentService({ db: this.db })
    const prepared = await this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.tenant_id', ${input.tenantId}, true)`)
      const tenant = await tx.execute(
        sql`SELECT tenant_id FROM tenant WHERE tenant_id = ${input.tenantId} FOR UPDATE`,
      )
      if (tenant.length === 0) throw new BillingError('not_found', 'Tenant not found')

      const idempotencyKey = input.idempotencyKey
      const [existingOperation] = await tx
        .select()
        .from(t.tenantBillingOperation)
        .where(eq(t.tenantBillingOperation.idempotencyKey, idempotencyKey))
        .limit(1)
      let previousFailureClass: t.BillingFailureClass | null = null
      if (existingOperation) {
        if (
          existingOperation.tenantId !== input.tenantId ||
          (input.planId !== undefined && existingOperation.planId !== input.planId)
        ) {
          throw new BillingError('validation', 'Idempotency key already belongs to another operation')
        }
        if (existingOperation.status === 'in_progress') {
          throw new BillingError('conflict', 'Billing activation is already in progress')
        }
        // Sem ID externo conhecido, a chave só protege enquanto o provider
        // ainda pode retê-la. Depois da janela, repetir a criação é inseguro.
        if (
          !existingOperation.providerSubscriptionId &&
          Date.now() - existingOperation.createdAt.getTime() >= PROVIDER_IDEMPOTENCY_WINDOW_MS
        ) {
          throw new BillingRetryWindowExpiredError()
        }
        // Carrega a classificação anterior: o reset para in_progress não pode
        // apagar a incerteza de um resultado externo não confirmado.
        previousFailureClass = existingOperation.failureClass ?? 'uncertain'
        // Sob a mesma chave, o provider precisa receber os mesmos parâmetros.
        // Trocar o cartão só é seguro quando a falha é comprovadamente anterior
        // ao provider; nesse caso a operação pode ser reservada novamente.
        if (
          existingOperation.status === 'failed' &&
          previousFailureClass !== 'pre_provider' &&
          existingOperation.providerPaymentMethodId &&
          input.paymentMethodId &&
          existingOperation.providerPaymentMethodId !== input.paymentMethodId
        ) {
          throw new BillingError(
            'validation',
            'O meio de pagamento mudou; use uma nova idempotency key ou reconcilie a operação',
          )
        }
      }

      const activeAssignment = await assignments.getActiveAssignmentForUpdate(input.tenantId, tx)
      if (!activeAssignment) {
        throw new PlanAssignmentError(
          'PLAN_ASSIGNMENT_REQUIRED',
          'A organização precisa de uma atribuição vigente antes da contratação',
        )
      }
      if (
        input.expectedAssignmentId !== undefined &&
        activeAssignment.assignment.assignmentId !== input.expectedAssignmentId
      ) {
        throw new BillingError('conflict', 'A atribuição comercial mudou; atualize a tela antes de contratar')
      }
      if (input.planId !== undefined && activeAssignment.assignment.planId !== input.planId) {
        throw new PlanMismatchError(activeAssignment.assignment.planId, input.planId)
      }
      // Uma atribuição substituída é outra decisão comercial. Reutilizar a
      // chave congelaria preço/trial e o vínculo da operação anterior.
      if (existingOperation && existingOperation.assignmentId !== activeAssignment.assignment.assignmentId) {
        throw new BillingError('validation', 'A atribuição foi substituída; use uma nova idempotency key')
      }
      if (existingOperation?.status === 'succeeded') {
        const [existingSubscription] = await tx
          .select()
          .from(t.tenantSubscription)
          .where(
            eq(t.tenantSubscription.providerSubscriptionId, existingOperation.providerSubscriptionId ?? ''),
          )
          .limit(1)
        if (!existingSubscription) {
          throw new BillingError('provider', 'Completed billing operation requires reconciliation')
        }
        return { existingSubscription }
      }
      const block = await assignments.getAssignmentBlock(input.tenantId, tx)
      const isRetryOfSameFailedOperation =
        existingOperation?.status === 'failed' &&
        block?.code === 'CONTRACTING_RECONCILIATION' &&
        block.operationId === existingOperation.operationId
      if (block && !isRetryOfSameFailedOperation) {
        throw new AssignmentLockedError(input.tenantId, 'Já existe contratação efetiva ou em andamento')
      }

      const plan = await this.planService.getPlan(activeAssignment.assignment.planId, tx)
      if (!plan.isActive || plan.status !== 'active')
        throw new BillingError('validation', 'Plan is not active')
      if (!plan.providerPriceId) throw new BillingError('validation', 'Plan has no providerPriceId')
      // A contratação precisa preservar integralmente a oferta aceita: preço,
      // moeda, periodicidade, trial e o Price congelado na atribuição. Se o
      // catálogo mudou, exige-se uma nova atribuição administrativa.
      const snapshot = activeAssignment.assignment.commercialSnapshot
      const trialChanged = (snapshot.trialPeriodDays ?? null) !== (plan.trialPeriodDays ?? null)
      const providerPriceChanged =
        snapshot.providerPriceId !== undefined && snapshot.providerPriceId !== plan.providerPriceId
      if (
        !existingOperation &&
        (activeAssignment.assignment.agreedPriceMicros !== plan.monthlyPriceMicros ||
          snapshot.planMonthlyPriceMicros !== plan.monthlyPriceMicros ||
          snapshot.currency !== plan.currency ||
          snapshot.interval !== plan.interval ||
          snapshot.intervalCount !== plan.intervalCount ||
          trialChanged ||
          providerPriceChanged)
      ) {
        throw new PlanPriceChangedError()
      }

      const operation = existingOperation
        ? (
            await tx
              .update(t.tenantBillingOperation)
              .set({
                assignmentId: activeAssignment.assignment.assignmentId,
                status: 'in_progress',
                failureClass: null,
                lastError: null,
                completedAt: null,
                reconciledAt: null,
                updatedAt: sql`now()`,
                ...(previousFailureClass === 'pre_provider' && input.paymentMethodId !== undefined
                  ? { providerPaymentMethodId: input.paymentMethodId }
                  : {}),
              })
              .where(eq(t.tenantBillingOperation.operationId, existingOperation.operationId))
              .returning()
          )[0]
        : (
            await tx
              .insert(t.tenantBillingOperation)
              .values({
                tenantId: input.tenantId,
                planId: activeAssignment.assignment.planId,
                assignmentId: activeAssignment.assignment.assignmentId,
                idempotencyKey,
                // Congela os termos enviados ao provider. Retries reutilizam
                // estes valores mesmo se o catálogo mudar.
                providerPriceId: plan.providerPriceId,
                providerTrialDays: activeAssignment.assignment.commercialSnapshot.trialPeriodDays ?? null,
                providerPaymentMethodId: input.paymentMethodId ?? null,
              })
              .returning()
          )[0]
      if (!operation) throw new Error('Failed to reserve billing operation')
      return { operation, plan, isRetry: Boolean(existingOperation), previousFailureClass }
    })

    if ('existingSubscription' in prepared && prepared.existingSubscription) {
      const existing = prepared.existingSubscription
      if (existing.status === 'active' || existing.status === 'trialing' || !input.paymentMethodId) {
        return existing
      }
      // Assinatura criada, mas pagamento recusado/incompleto: a nova tentativa
      // aplica o novo Payment Method à assinatura existente e tenta cobrar de
      // novo, sem criar outra subscription.
      return this.retrySubscriptionPayment(existing, input.paymentMethodId)
    }
    const { operation, plan, isRetry, previousFailureClass } = prepared
    // Um ID já confirmado em tentativa anterior é reutilizado via lookup no
    // provider, sem criar uma segunda assinatura.
    let providerSubscriptionId: string | undefined = operation.providerSubscriptionId ?? undefined
    // Sem ID externo, uma falha antes da criação só é comprovadamente anterior
    // ao provider na primeira tentativa. Em retry, a incerteza anterior precisa
    // sobreviver a falhas de Customer/Payment Method até sucesso ou reconciliação.
    let failureClass: t.BillingFailureClass = providerSubscriptionId
      ? 'persistence'
      : isRetry && previousFailureClass !== 'pre_provider'
        ? 'uncertain'
        : 'pre_provider'
    const isRetryWindowExpired = () =>
      Date.now() - operation.createdAt.getTime() >= PROVIDER_IDEMPOTENCY_WINDOW_MS

    try {
      // A resolução do provider também precisa estar sob o tratamento de erro:
      // um provider não registrado não pode deixar a reserva em in_progress.
      const provider = this.providerRegistry.get(plan.providerName)
      let subscription = providerSubscriptionId
        ? await provider.getSubscription(providerSubscriptionId)
        : null
      if (!subscription && isRetryWindowExpired()) throw new BillingRetryWindowExpiredError()

      let providerCustomerId: string
      if (subscription) {
        providerCustomerId = subscription.customerId
      } else {
        const customer = await this.customerService.ensureCustomer(input.tenantId, input.billingContact)
        providerCustomerId = customer.providerCustomerId
        const paymentMethodId = operation.providerPaymentMethodId ?? input.paymentMethodId
        if (paymentMethodId) {
          await this.customerService.attachPaymentMethod(input.tenantId, paymentMethodId)
        }
        // Rechecado aqui porque Customer/Payment Method podem atrasar o retry
        // até depois da janela em que o provider retém a idempotency key.
        if (isRetryWindowExpired()) throw new BillingRetryWindowExpiredError()
        // A partir daqui a chamada pode ter sido processada mesmo em caso de
        // erro/timeout; o resultado é incerto até retry/reconciliação.
        failureClass = 'uncertain'
        subscription = await provider.createSubscription({
          customerId: providerCustomerId,
          // Termos congelados na reserva: o retry não pode enviar preço/trial
          // diferentes sob a mesma chave se o catálogo mudar.
          priceId: operation.providerPriceId ?? plan.providerPriceId!,
          trialDays: operation.providerTrialDays ?? undefined,
          defaultPaymentMethodId: operation.providerPaymentMethodId ?? input.paymentMethodId,
          paymentBehavior: 'allow_incomplete',
          metadata: {
            comprova_tenant_id: input.tenantId,
            comprova_plan_id: operation.planId,
            comprova_operation_id: operation.operationId,
          },
          idempotencyKey: operation.idempotencyKey,
        })
      }
      providerSubscriptionId = subscription.id
      // Provider confirmou a assinatura: falhas restantes são de persistência
      // local e precisam preservar o ID externo para reconciliação.
      failureClass = 'persistence'

      return await this.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT set_config('app.tenant_id', ${input.tenantId}, true)`)
        await tx.execute(sql`SELECT tenant_id FROM tenant WHERE tenant_id = ${input.tenantId} FOR UPDATE`)
        const [existing] = await tx
          .select()
          .from(t.tenantSubscription)
          .where(eq(t.tenantSubscription.providerSubscriptionId, subscription.id))
          .limit(1)
        if (existing) {
          await tx
            .update(t.tenantBillingOperation)
            .set({
              status: 'succeeded',
              providerSubscriptionId: subscription.id,
              completedAt: sql`now()`,
              updatedAt: sql`now()`,
            })
            .where(eq(t.tenantBillingOperation.operationId, operation.operationId))
          return existing
        }

        const now = new Date()
        const periodEnd = subscription.currentPeriodEnd ?? new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)
        const [created] = await tx
          .insert(t.tenantSubscription)
          .values({
            id: randomUUID(),
            tenantId: input.tenantId,
            planId: operation.planId,
            providerName: plan.providerName,
            providerCustomerId,
            providerSubscriptionId: subscription.id,
            status: subscription.status,
            currentPeriodStart: subscription.currentPeriodStart ?? now,
            currentPeriodEnd: periodEnd,
            trialStart: subscription.trialStart,
            trialEnd: subscription.trialEnd,
            cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
            canceledAt: subscription.canceledAt,
            pausedAt: subscription.pausedAt,
            paymentMethodId: subscription.defaultPaymentMethodId ?? input.paymentMethodId,
            billingContactEmail: input.billingContact.email,
            billingCompanyName: input.billingContact.companyName,
            billingCnpj: input.billingContact.taxId,
            billingAddress: input.billingContact.address,
            billingCycleAnchor: subscription.currentPeriodStart ?? now,
            periodStart: subscription.currentPeriodStart ?? now,
            periodEnd,
            metadata: {
              comprova_tenant_id: input.tenantId,
              comprova_plan_id: operation.planId,
              comprova_operation_id: operation.operationId,
            },
          })
          .returning()
        if (!created) throw new Error('Failed to create tenant subscription')

        await tx
          .update(t.tenantPlanAssignment)
          .set({
            subscriptionId: created.id,
            providerSyncStatus: 'synced',
            lastSyncedAt: sql`now()`,
            updatedAt: sql`now()`,
          })
          .where(eq(t.tenantPlanAssignment.assignmentId, operation.assignmentId))
        await tx
          .update(t.tenant)
          .set({
            providerName: plan.providerName,
            stripeCustomerId: providerCustomerId,
            stripePaymentMethodId: input.paymentMethodId,
          })
          .where(eq(t.tenant.tenantId, input.tenantId))
        await tx
          .update(t.tenantBillingOperation)
          .set({
            status: 'succeeded',
            providerSubscriptionId: subscription.id,
            completedAt: sql`now()`,
            updatedAt: sql`now()`,
          })
          .where(eq(t.tenantBillingOperation.operationId, operation.operationId))
        await createBillingPeriod(tx, {
          tenantId: input.tenantId,
          subscriptionId: created.id,
          periodStart: subscription.currentPeriodStart ?? now,
          periodEnd,
        })
        if (created.status === 'active' || created.status === 'trialing') {
          await this.emitNotification(async () => {
            await this.notifications?.onSubscriptionActivated?.({
              tenantId: input.tenantId,
              subscriptionId: created.id,
              db: tx,
            })
          })
        }
        return created
      })
    } catch (error) {
      await withTenant(this.db, input.tenantId, async (tx) => {
        await tx
          .update(t.tenantBillingOperation)
          .set({
            status: 'failed',
            failureClass,
            providerSubscriptionId,
            lastError: (error instanceof Error ? error.message : String(error)).slice(0, 2000),
            completedAt: sql`now()`,
            updatedAt: sql`now()`,
          })
          .where(eq(t.tenantBillingOperation.operationId, operation.operationId))
      }).catch(() => undefined)
      throw error
    }
  }

  private async retrySubscriptionPayment(
    existing: t.TenantSubscription,
    paymentMethodId: string,
  ): Promise<t.TenantSubscription> {
    if (!existing.providerSubscriptionId) {
      throw new BillingError('provider', 'Completed billing operation requires reconciliation')
    }
    const provider = this.providerRegistry.get(existing.providerName)
    await this.customerService.attachPaymentMethod(existing.tenantId, paymentMethodId)
    await provider.updateSubscription(existing.providerSubscriptionId, {
      defaultPaymentMethodId: paymentMethodId,
    })

    const providerSubscription = await provider.getSubscription(existing.providerSubscriptionId)
    let invoiceId = providerSubscription?.latestInvoiceId ?? null
    if (!invoiceId) {
      const [openInvoice] = await this.invoiceService.listInvoicesByTenant(existing.tenantId, {
        status: 'open',
        limit: 1,
      })
      invoiceId = openInvoice?.providerInvoiceId ?? null
    }
    if (invoiceId) {
      await provider.payInvoice(invoiceId, paymentMethodId)
    }

    const refreshed = await this.refreshSubscription(existing.tenantId)
    return refreshed ?? existing
  }

  /**
   * Atualiza subscription (upgrade/downgrade, cancelamento, etc.)
   */
  async updateSubscription(
    subscriptionId: string,
    input: {
      readonly planId?: string
      readonly cancelAtPeriodEnd?: boolean
      readonly trialEnd?: Date
      readonly paymentMethodId?: string
    },
    tx?: DbTx,
  ): Promise<t.TenantSubscription> {
    const db = tx ?? this.db
    const sub = await this.getSubscriptionOrThrow(subscriptionId, db)
    if (input.planId !== undefined && input.planId !== sub.planId) {
      throw new SubscriptionPlanChangeError()
    }
    const provider = this.providerRegistry.get(sub.providerName)

    const cancelChange =
      input.cancelAtPeriodEnd === undefined
        ? {}
        : await this.applyCancelAtPeriodEnd(
            sub.providerSubscriptionId ?? '',
            input.cancelAtPeriodEnd,
            provider,
          )
    const trialChange =
      input.trialEnd === undefined
        ? {}
        : await this.applyTrialEnd(sub.providerSubscriptionId ?? '', input.trialEnd, provider)
    const paymentMethodChange =
      input.paymentMethodId === undefined
        ? {}
        : await this.applyPaymentMethod(sub, input.paymentMethodId, provider)

    const updateData: Partial<t.NewTenantSubscription> = {
      ...cancelChange,
      ...trialChange,
      ...paymentMethodChange,
    }

    const [updated] = await db
      .update(t.tenantSubscription)
      .set(updateData)
      .where(eq(t.tenantSubscription.id, subscriptionId))
      .returning()

    if (!updated) {
      throw new Error('Failed to update subscription')
    }

    return updated
  }

  /**
   * Agenda/desfaz cancelamento no fim do período no provider e devolve o patch local.
   */
  private async applyCancelAtPeriodEnd(
    providerSubscriptionId: string,
    cancelAtPeriodEnd: boolean,
    provider: BillingProvider,
  ): Promise<Partial<t.NewTenantSubscription>> {
    if (providerSubscriptionId) {
      if (cancelAtPeriodEnd) {
        await provider.cancelSubscription(providerSubscriptionId, true)
      } else {
        await provider.updateSubscription(providerSubscriptionId, { cancelAtPeriodEnd: false })
      }
    }
    return { cancelAtPeriodEnd }
  }

  /**
   * Ajusta o fim de trial no provider e devolve o patch local.
   */
  private async applyTrialEnd(
    providerSubscriptionId: string,
    trialEnd: Date,
    provider: BillingProvider,
  ): Promise<Partial<t.NewTenantSubscription>> {
    if (providerSubscriptionId) {
      await provider.updateSubscription(providerSubscriptionId, { trialEnd })
    }
    return { trialEnd }
  }

  /**
   * Troca/remove o payment method no provider e devolve o patch local.
   */
  private async applyPaymentMethod(
    sub: t.TenantSubscription,
    paymentMethodId: string | null,
    provider: BillingProvider,
  ): Promise<Partial<t.NewTenantSubscription>> {
    const providerSubscriptionId = sub.providerSubscriptionId ?? ''
    const customerId = sub.providerCustomerId ?? ''

    if (paymentMethodId && providerSubscriptionId && customerId) {
      await provider.attachPaymentMethod(customerId, paymentMethodId)
      await provider.updateSubscription(providerSubscriptionId, {
        defaultPaymentMethodId: paymentMethodId,
      })
    } else if (!paymentMethodId && sub.paymentMethodId && providerSubscriptionId && customerId) {
      await provider.detachPaymentMethod(customerId, sub.paymentMethodId)
    }

    return { paymentMethodId }
  }

  /**
   * Cancela subscription imediatamente (não no fim do período).
   */
  async cancelSubscriptionNow(subscriptionId: string, tx?: DbTx): Promise<void> {
    const db = tx ?? this.db
    const sub = await this.getSubscriptionOrThrow(subscriptionId, db)

    // Chamada externa ao provider fora da transação de escrita local.
    const subId = sub.providerSubscriptionId ?? ''
    if (subId) {
      await this.providerRegistry.get(sub.providerName).cancelSubscription(subId, false)
    }

    // Atualiza a assinatura e encerra o período ativo na mesma transação:
    // não deixa uma assinatura cancelada com período vigente enquanto o
    // webhook de cancelamento não chega.
    const applyCancellation = async (dbx: Db | DbTx) => {
      await dbx
        .update(t.tenantSubscription)
        .set({
          status: 'canceled',
          canceledAt: new Date(),
          cancelAtPeriodEnd: false,
        })
        .where(eq(t.tenantSubscription.id, subscriptionId))
      await this.completeActiveBillingPeriods(dbx, sub.tenantId, subscriptionId)
    }

    if (tx) {
      await applyCancellation(tx)
    } else {
      await withTenant(this.db, sub.tenantId, applyCancellation)
    }
  }

  /**
   * Pausa subscription.
   */
  async pauseSubscription(subscriptionId: string, tx?: DbTx): Promise<void> {
    const db = tx ?? this.db
    const sub = await this.getSubscriptionOrThrow(subscriptionId, db)

    const subId = sub.providerSubscriptionId ?? ''
    if (subId) {
      await this.providerRegistry.get(sub.providerName).pauseSubscription(subId)
    }

    await db
      .update(t.tenantSubscription)
      .set({
        status: 'paused',
        pausedAt: new Date(),
      })
      .where(eq(t.tenantSubscription.id, subscriptionId))
  }

  /**
   * Retoma subscription pausada.
   */
  async resumeSubscription(subscriptionId: string, tx?: DbTx): Promise<void> {
    const db = tx ?? this.db
    const sub = await this.getSubscriptionOrThrow(subscriptionId, db)

    const subId = sub.providerSubscriptionId ?? ''
    if (subId) {
      await this.providerRegistry.get(sub.providerName).resumeSubscription(subId)
    }

    await db
      .update(t.tenantSubscription)
      .set({
        status: 'active',
        pausedAt: null,
      })
      .where(eq(t.tenantSubscription.id, subscriptionId))
  }

  /**
   * Busca subscription ativa do tenant.
   */
  async getActiveSubscription(tenantId: string, tx?: DbTx): Promise<SubscriptionWithPlan | null> {
    const db = tx ?? this.db

    const [sub] = await db
      .select({
        subscription: t.tenantSubscription,
        plan: t.billingPlan,
      })
      .from(t.tenantSubscription)
      .innerJoin(t.billingPlan, eq(t.tenantSubscription.planId, t.billingPlan.id))
      .where(
        and(
          eq(t.tenantSubscription.tenantId, tenantId),
          or(eq(t.tenantSubscription.status, 'active'), eq(t.tenantSubscription.status, 'trialing')),
        ),
      )
      .orderBy(desc(t.tenantSubscription.createdAt))
      .limit(1)

    return sub ?? null
  }

  /**
   * Busca subscription por ID.
   */
  async getSubscription(subscriptionId: string, tx?: DbTx): Promise<t.TenantSubscription | null> {
    const db = tx ?? this.db

    return this.findSubscriptionById(subscriptionId, db)
  }

  /**
   * Busca subscription por ID local.
   */
  private async findSubscriptionById(
    subscriptionId: string,
    db: Db | DbTx,
  ): Promise<t.TenantSubscription | null> {
    const [sub] = await db
      .select()
      .from(t.tenantSubscription)
      .where(eq(t.tenantSubscription.id, subscriptionId))
      .limit(1)

    return sub ?? null
  }

  /**
   * Busca subscription por ID ou lança erro se inexistente.
   */
  private async getSubscriptionOrThrow(subscriptionId: string, db: Db | DbTx): Promise<t.TenantSubscription> {
    const sub = await this.findSubscriptionById(subscriptionId, db)

    if (!sub) {
      throw new Error(`Subscription not found: ${subscriptionId}`)
    }
    return sub
  }

  /**
   * Busca subscription por provider_subscription_id.
   */
  async getSubscriptionByProviderId(
    providerSubscriptionId: string,
    tx?: DbTx,
  ): Promise<t.TenantSubscription | null> {
    const db = tx ?? this.db

    const [sub] = await db
      .select()
      .from(t.tenantSubscription)
      .where(eq(t.tenantSubscription.providerSubscriptionId, providerSubscriptionId))
      .limit(1)

    return sub ?? null
  }

  /**
   * Lista subscriptions do tenant.
   */
  async listSubscriptions(tenantId: string, tx?: DbTx): Promise<ReadonlyArray<t.TenantSubscription>> {
    const db = tx ?? this.db

    return db
      .select()
      .from(t.tenantSubscription)
      .where(eq(t.tenantSubscription.tenantId, tenantId))
      .orderBy(desc(t.tenantSubscription.createdAt))
  }

  /**
   * Reconsulta o provider fora de uma transação e persiste o snapshot local.
   * É usado pelo wizard para recuperar uma contratação após timeout/reload.
   */
  async refreshSubscription(tenantId: string): Promise<t.TenantSubscription | null> {
    const current = await withTenant(this.db, tenantId, async (tx) => {
      const [subscription] = await tx
        .select()
        .from(t.tenantSubscription)
        .where(eq(t.tenantSubscription.tenantId, tenantId))
        .orderBy(desc(t.tenantSubscription.createdAt))
        .limit(1)
      return subscription ?? null
    })
    if (!current?.providerSubscriptionId) return current

    const providerSubscription = await this.providerRegistry
      .get(current.providerName)
      .getSubscription(current.providerSubscriptionId)

    await withTenant(this.db, tenantId, async (tx) => {
      // Se outro writer (ex.: cancelamento) alterou a linha durante a chamada
      // ao provider, o snapshot antigo é descartado em vez de revertê-la.
      await this.persistProviderSubscription(
        current.providerSubscriptionId!,
        providerSubscription,
        tx,
        current.updatedAt,
      )
    })

    const refreshed = await withTenant(this.db, tenantId, async (tx) => {
      const [subscription] = await tx
        .select()
        .from(t.tenantSubscription)
        .where(eq(t.tenantSubscription.tenantId, tenantId))
        .orderBy(desc(t.tenantSubscription.createdAt))
        .limit(1)
      return subscription ?? null
    })

    // Cobre a retentativa de pagamento: a assinatura existente só vira
    // active/trialing depois da cobrança e do refresh no provedor.
    if (
      refreshed &&
      (refreshed.status === 'active' || refreshed.status === 'trialing') &&
      current.status !== refreshed.status
    ) {
      await this.emitNotification(async () => {
        // O dispatcher lê organization_member sob RLS: o handle base não
        // carrega escopo de tenant, então o hook recebe uma transação escopada.
        await withTenant(this.db, tenantId, async (db) => {
          await this.notifications?.onSubscriptionActivated?.({
            tenantId,
            subscriptionId: refreshed.id,
            db,
          })
        })
      })
    }
    return refreshed
  }

  /**
   * Conclui o onboarding somente quando termos, atribuição, operação e
   * assinatura local já confirmam uma contratação operacionalmente válida.
   */
  async completeOnboardingIfEligible(tenantId: string, termsVersion: string): Promise<boolean> {
    return withTenant(this.db, tenantId, (tx) =>
      this.completeOnboardingIfEligibleInTx(tenantId, termsVersion, tx),
    )
  }

  private async completeOnboardingIfEligibleInTx(
    tenantId: string,
    termsVersion: string,
    db: Db | DbTx,
  ): Promise<boolean> {
    const [tenant] = await db.select().from(t.tenant).where(eq(t.tenant.tenantId, tenantId)).limit(1)
    if (!tenant) return false
    if (tenant.onboardingStatus === 'completed') return true
    if (tenant.onboardingStep !== 'billing') return false
    if (!tenant.termsAcceptedAt || tenant.termsVersion !== termsVersion) return false

    const assignments = makeAssignmentService({ db: this.db })
    const activeAssignment = await assignments.getActiveAssignment(tenantId, db)
    if (!activeAssignment) return false

    const [subscription] = await db
      .select()
      .from(t.tenantSubscription)
      .where(
        and(
          eq(t.tenantSubscription.tenantId, tenantId),
          eq(t.tenantSubscription.planId, activeAssignment.assignment.planId),
          or(eq(t.tenantSubscription.status, 'active'), eq(t.tenantSubscription.status, 'trialing')),
          isNotNull(t.tenantSubscription.providerSubscriptionId),
        ),
      )
      .orderBy(desc(t.tenantSubscription.createdAt))
      .limit(1)
      .for('share')
    if (!subscription?.providerSubscriptionId) return false

    const [operation] = await db
      .select({ operationId: t.tenantBillingOperation.operationId })
      .from(t.tenantBillingOperation)
      .where(
        and(
          eq(t.tenantBillingOperation.tenantId, tenantId),
          eq(t.tenantBillingOperation.assignmentId, activeAssignment.assignment.assignmentId),
          eq(t.tenantBillingOperation.providerSubscriptionId, subscription.providerSubscriptionId),
          eq(t.tenantBillingOperation.status, 'succeeded'),
        ),
      )
      .limit(1)
    if (!operation) return false

    const completed = await db
      .update(t.tenant)
      .set({ onboardingStatus: 'completed', onboardingUpdatedAt: sql`now()` })
      .where(and(eq(t.tenant.tenantId, tenantId), eq(t.tenant.onboardingStatus, 'pending')))
      .returning({ tenantId: t.tenant.tenantId })
    if (completed.length > 0) {
      // O evento é emitido apenas na transição real. Leituras repetidas do
      // estado de billing não reenviam a mensagem.
      await this.emitNotification(async () => {
        await this.notifications?.onOnboardingCompleted?.({ tenantId, db })
      })
    }
    return true
  }

  /**
   * Processa evento de webhook normalizado de forma persistente e idempotente.
   *
   * O evento é identificado por (provider, providerEventId). A reserva (claim)
   * usa INSERT ... ON CONFLICT DO NOTHING sobre a unique
   * (provider_name, provider_event_id) — é o gate de concorrência — e acontece
   * DENTRO da transação: se o processamento falhar, o rollback remove o claim,
   * então nunca fica um evento "claimed" mas não aplicado.
   *
   * A falha é registrada via upsert em `provider_webhook_event` (na conexão
   * base, fora da transação revertida) para diagnóstico; a entrega seguinte
   * encontra `processing_error` e retoma o processamento com retry_count+1.
   *
   * O claim e a confirmação do ledger usam transações curtas. Chamadas ao
   * provider acontecem entre essas transações para evitar manter locks durante
   * a rede; falhas são registradas pela conexão base para permitir retry.
   */
  async handleWebhookEvent(
    event: NormalizedWebhookEvent,
    options?: { readonly onboardingTermsVersion?: string | null },
  ): Promise<void> {
    let claimToken: Date | null = null
    try {
      claimToken = await this.db.transaction((db) => this.claimWebhookEvent(db, event))
      if (!claimToken) return

      // Provider calls happen outside database transactions. Only the claim
      // and the final local persistence use short transactions.
      const tenantId = await this.resolveTenantContext(event, this.db)
      await this.dispatchWebhookEvent(event, tenantId)
      await this.db.transaction(async (db) => {
        if (tenantId) {
          await db.execute(sql`SELECT set_config('app.tenant_id', ${tenantId}, true)`)
          if (options?.onboardingTermsVersion) {
            await this.completeOnboardingIfEligibleInTx(tenantId, options.onboardingTermsVersion, db)
          }
        }
        await this.markWebhookProcessed(db, event, claimToken)
      })
    } catch (error) {
      // Persist the failure on the base connection: the transaction rollback
      // removed the claim, so the upsert re-creates the diagnostic record.
      await this.markWebhookFailed(this.db, event, error, claimToken)
      throw error
    }
  }

  /**
   * Reserva o evento para processamento.
   *
   * Retorna `false` quando outra entrega já processou o evento ou está
   * processando agora. Eventos que falharam (ou cuja reserva ficou órfã por
   * muito tempo) podem ser reivindicados novamente.
   */
  private async claimWebhookEvent(db: Db | DbTx, event: NormalizedWebhookEvent): Promise<Date | null> {
    const now = new Date()

    const [inserted] = await db
      .insert(t.providerWebhookEvent)
      .values({
        providerName: event.providerName,
        providerEventId: event.providerEventId,
        eventType: event.type,
        payload: diagnosticPayload(event.payload ?? {}),
        claimedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: t.providerWebhookEvent.id })

    if (inserted) {
      return now
    }

    const [existing] = await db
      .select()
      .from(t.providerWebhookEvent)
      .where(this.webhookEventWhere(event))
      .limit(1)

    if (!existing || existing.processedAt) {
      return null
    }

    // A previous delivery failed: atomically clear the error and claim it.
    if (existing.processingError) {
      const [retried] = await db
        .update(t.providerWebhookEvent)
        .set({
          processingError: null,
          claimedAt: now,
          retryCount: sql`${t.providerWebhookEvent.retryCount} + 1`,
        })
        .where(
          and(
            this.webhookEventWhere(event),
            isNull(t.providerWebhookEvent.processedAt),
            isNotNull(t.providerWebhookEvent.processingError),
          ),
        )
        .returning({ id: t.providerWebhookEvent.id })

      return retried ? now : null
    }

    // No error and not completed: assume another delivery is processing it.
    // Only reclaim if the claim is stale (e.g. the process crashed).
    const staleBefore = new Date(now.getTime() - WEBHOOK_CLAIM_STALE_MS)
    const [reclaimed] = await db
      .update(t.providerWebhookEvent)
      .set({
        claimedAt: now,
        retryCount: sql`${t.providerWebhookEvent.retryCount} + 1`,
      })
      .where(
        and(
          this.webhookEventWhere(event),
          isNull(t.providerWebhookEvent.processedAt),
          isNull(t.providerWebhookEvent.processingError),
          or(isNull(t.providerWebhookEvent.claimedAt), lt(t.providerWebhookEvent.claimedAt, staleBefore)),
        ),
      )
      .returning({ id: t.providerWebhookEvent.id })

    return reclaimed ? now : null
  }

  private webhookEventWhere(event: NormalizedWebhookEvent) {
    return and(
      eq(t.providerWebhookEvent.providerName, event.providerName),
      eq(t.providerWebhookEvent.providerEventId, event.providerEventId),
    )
  }

  private async markWebhookProcessed(
    db: Db | DbTx,
    event: NormalizedWebhookEvent,
    claimToken: Date | null,
  ): Promise<void> {
    await db
      .update(t.providerWebhookEvent)
      .set({ processedAt: new Date(), processingError: null, claimedAt: null })
      .where(
        and(
          this.webhookEventWhere(event),
          isNull(t.providerWebhookEvent.processedAt),
          claimToken
            ? eq(t.providerWebhookEvent.claimedAt, claimToken)
            : isNull(t.providerWebhookEvent.claimedAt),
        ),
      )
  }

  private async markWebhookFailed(
    db: Db | DbTx,
    event: NormalizedWebhookEvent,
    error: unknown,
    claimToken: Date | null,
  ): Promise<void> {
    const message = error instanceof Error ? error.message : String(error)
    // Upsert de diagnóstico: o processo pode cair depois do claim e antes da
    // persistência final. Nunca sobrescreve um evento já concluído.
    await db
      .insert(t.providerWebhookEvent)
      .values({
        providerName: event.providerName,
        providerEventId: event.providerEventId,
        eventType: event.type,
        payload: diagnosticPayload(event.payload ?? {}),
        processingError: message.slice(0, 4_000),
        claimedAt: null,
      })
      .onConflictDoUpdate({
        target: [t.providerWebhookEvent.providerName, t.providerWebhookEvent.providerEventId],
        set: {
          processingError: message.slice(0, 4_000),
          claimedAt: null,
        },
        where: and(
          isNull(t.providerWebhookEvent.processedAt),
          claimToken
            ? eq(t.providerWebhookEvent.claimedAt, claimToken)
            : isNull(t.providerWebhookEvent.claimedAt),
        ),
      })
  }

  /**
   * Resolve o tenant a partir do customer do provider (não de dados enviados
   * pelo cliente) e define o contexto usado pelas policies de RLS.
   */
  private async resolveTenantContext(event: NormalizedWebhookEvent, db: Db | DbTx): Promise<string | null> {
    if (!event.providerCustomerId) {
      return null
    }

    const tenant = await this.customerService.getTenantByProviderCustomerId(event.providerCustomerId, db)

    if (!tenant) {
      throw new Error(
        `Tenant not found for provider customer ${event.providerCustomerId} (${event.providerName})`,
      )
    }

    return tenant.tenantId
  }

  private async dispatchWebhookEvent(event: NormalizedWebhookEvent, tenantId: string | null): Promise<void> {
    // Recargas da wallet têm pipeline próprio (crédito/compensação) e não
    // devem ser interpretadas como pagamento de assinatura.
    if (this.rechargeEvents && (await this.rechargeEvents.handle(event))) return

    switch (event.type) {
      case 'subscription.created':
      case 'subscription.updated':
        if (event.providerSubscriptionId && event.providerName && tenantId) {
          await this.syncSubscription(event.providerSubscriptionId, event.providerName, tenantId)
        }
        break

      case 'subscription.canceled':
        if (event.providerSubscriptionId && tenantId) {
          await withTenant(this.db, tenantId, (db) =>
            this.handleSubscriptionCanceled(event.providerSubscriptionId!, db),
          )
          await this.emitNotification(async () => {
            await this.notifications?.onSubscriptionCancelled?.({
              tenantId,
              providerSubscriptionId: event.providerSubscriptionId!,
              idempotencyKey: event.providerSubscriptionId!,
            })
          })
        }
        break

      case 'subscription.trial_will_end':
        if (event.providerSubscriptionId && event.providerName && tenantId) {
          await this.syncSubscription(event.providerSubscriptionId, event.providerName, tenantId)
        }
        break

      case 'invoice.created':
      case 'invoice.finalized':
        if (event.providerInvoiceId && event.providerName) {
          await this.invoiceService.syncInvoice(event.providerInvoiceId, event.providerName)
        }
        break

      case 'invoice.paid':
        if (event.providerInvoiceId && event.providerName) {
          await this.invoiceService.syncInvoice(event.providerInvoiceId, event.providerName)
        }
        break

      case 'invoice.payment_failed':
        if (event.providerInvoiceId && event.providerName) {
          await this.invoiceService.syncInvoice(event.providerInvoiceId, event.providerName)
          if (tenantId) {
            await this.emitNotification(async () => {
              await this.notifications?.onPaymentFailed?.({
                tenantId,
                idempotencyKey: `invoice:${event.providerInvoiceId}`,
              })
            })
          }
        }
        break

      case 'payment_intent.succeeded':
        if (event.providerPaymentId && event.providerName) {
          await this.invoiceService.syncPayment(event.providerPaymentId, event.providerName)
        }
        break

      case 'payment_intent.payment_failed':
      case 'payment_intent.processing':
      case 'payment_intent.requires_action':
      case 'payment_intent.requires_confirmation':
        if (event.providerPaymentId && event.providerName) {
          await this.invoiceService.syncPayment(event.providerPaymentId, event.providerName)
          if (event.type === 'payment_intent.payment_failed' && tenantId) {
            await this.emitNotification(async () => {
              await this.notifications?.onPaymentFailed?.({
                tenantId,
                idempotencyKey: `payment:${event.providerPaymentId}`,
              })
            })
          }
          if (event.type === 'payment_intent.requires_action' && tenantId) {
            await this.emitNotification(async () => {
              await this.notifications?.onPaymentActionRequired?.({
                tenantId,
                idempotencyKey: `payment:${event.providerPaymentId}`,
              })
            })
          }
        }
        break

      case 'payment_method.attached':
        if (event.providerCustomerId && tenantId) {
          await withTenant(this.db, tenantId, (db) =>
            this.handlePaymentMethodAttached(event.providerCustomerId!, event.providerPaymentMethodId, db),
          )
        }
        break
    }
  }

  // ---------------------------------------------------------------------------
  // Handlers Privados
  // ---------------------------------------------------------------------------

  /**
   * Re-sincroniza uma assinatura com o provedor (reconciliação agendada ou
   * manual). Usa exatamente o mesmo caminho dos webhooks: a leitura é feita no
   * provedor no momento da chamada, nunca a partir de um evento antigo.
   */
  async reconcileSubscription(
    providerSubscriptionId: string,
    providerName: string,
    tenantId: string,
  ): Promise<void> {
    return this.syncSubscription(providerSubscriptionId, providerName, tenantId)
  }

  private async syncSubscription(
    providerSubscriptionId: string,
    providerName: string,
    tenantId: string,
  ): Promise<void> {
    const provider = this.providerRegistry.get(providerName)
    const [previous] = await withTenant(this.db, tenantId, (db) =>
      db
        .select({
          status: t.tenantSubscription.status,
          updatedAt: t.tenantSubscription.updatedAt,
          currentPeriodStart: t.tenantSubscription.currentPeriodStart,
        })
        .from(t.tenantSubscription)
        .where(eq(t.tenantSubscription.providerSubscriptionId, providerSubscriptionId))
        .limit(1),
    )
    const providerSub = await provider.getSubscription(providerSubscriptionId)
    const [updated] = await withTenant(this.db, tenantId, async (db) => {
      await this.persistProviderSubscription(providerSubscriptionId, providerSub, db, previous?.updatedAt)
      return db
        .select({ id: t.tenantSubscription.id, status: t.tenantSubscription.status })
        .from(t.tenantSubscription)
        .where(eq(t.tenantSubscription.providerSubscriptionId, providerSubscriptionId))
        .limit(1)
    })
    if (
      updated &&
      (updated.status === 'active' || updated.status === 'trialing') &&
      previous?.status !== updated.status
    ) {
      await this.emitNotification(async () => {
        await withTenant(this.db, tenantId, async (db) => {
          await this.notifications?.onSubscriptionActivated?.({
            tenantId,
            subscriptionId: updated.id,
            db,
          })
        })
      })
    }
  }

  private async persistProviderSubscription(
    providerSubscriptionId: string,
    providerSub: Awaited<ReturnType<BillingProvider['getSubscription']>>,
    db: DbTx,
    expectedUpdatedAt?: Date,
  ): Promise<boolean> {
    // Compara o ciclo de entrada com a linha NO MOMENTO DA ESCRITA (sob lock):
    // outro sync pode ter gravado um ciclo mais novo (ou uma pausa) enquanto o
    // provedor era lido. Um ciclo estritamente mais novo sempre avança; um
    // ciclo igual exige a mesma versão lida no início do sync.
    const [current] = await db
      .select({
        currentPeriodStart: t.tenantSubscription.currentPeriodStart,
        updatedAt: t.tenantSubscription.updatedAt,
      })
      .from(t.tenantSubscription)
      .where(eq(t.tenantSubscription.providerSubscriptionId, providerSubscriptionId))
      .limit(1)
      .for('update')
    // Um ciclo ESTRITAMENTE mais novo nunca usa o fence de versão no UPDATE:
    // senão uma renovação concorrente seria descartada mesmo sendo legítima.
    const advancingCycle =
      providerSub !== null &&
      providerSub.currentPeriodStart !== null &&
      providerSub.currentPeriodStart !== undefined &&
      current?.currentPeriodStart !== null &&
      current?.currentPeriodStart !== undefined &&
      providerSub.currentPeriodStart.getTime() > current.currentPeriodStart.getTime()
    const fenceForWrite = advancingCycle ? undefined : expectedUpdatedAt

    if (!providerSub) {
      // A assinatura não existe mais no provider: é um snapshot terminal.
      // Encerra o ciclo ativo na mesma escrita para não deixar uma assinatura
      // cancelada com período vigente.
      const canceledResult = await db
        .update(t.tenantSubscription)
        .set({ status: 'canceled', canceledAt: new Date() })
        .where(
          and(
            eq(t.tenantSubscription.providerSubscriptionId, providerSubscriptionId),
            fenceForWrite
              ? sql`date_trunc('milliseconds', ${t.tenantSubscription.updatedAt}) = ${fenceForWrite.toISOString()}`
              : undefined,
          ),
        )
        .returning({ id: t.tenantSubscription.id, tenantId: t.tenantSubscription.tenantId })
      const canceled = canceledResult[0]
      if (canceled) {
        await this.completeActiveBillingPeriods(db, canceled.tenantId, canceled.id)
      }
      return canceledResult.length > 0
    }

    if (providerSub) {
      const providerNonTerminal =
        providerSub.status !== 'canceled' && providerSub.status !== 'incomplete_expired'
      const incomingStart = providerSub.currentPeriodStart?.getTime()
      const currentStart = current?.currentPeriodStart?.getTime()
      if (
        providerNonTerminal &&
        incomingStart !== undefined &&
        currentStart !== undefined &&
        incomingStart === currentStart &&
        expectedUpdatedAt !== undefined &&
        current !== undefined &&
        current.updatedAt.getTime() !== expectedUpdatedAt.getTime()
      ) {
        return false
      }
    }

    // A pausa de cobrança só colapsa o status local quando o ciclo de vida
    // está ativo (Stripe só permite pausar subscription ativa). Demais status
    // (past_due, canceled...) preservam a semântica de ciclo de vida.
    const syncStatus =
      providerSub.status === 'active' && providerSub.pauseCollection !== null ? 'paused' : providerSub.status

    // Convenção tri-state nos campos opcionais: presente sincroniza, `null`
    // limpa o valor local, `undefined` preserva (provider não informou).
    const updateData: Partial<typeof t.tenantSubscription.$inferInsert> = {
      status: syncStatus,
      currentPeriodStart: providerSub.currentPeriodStart,
      currentPeriodEnd: providerSub.currentPeriodEnd,
      cancelAtPeriodEnd: providerSub.cancelAtPeriodEnd,
      // Avança o cursor da reconciliação agendada: sem isso, o lote mais antigo
      // seria sempre o mesmo e assinaturas depois do limite nunca seriam lidas.
      updatedAt: new Date(),
      metadata: {
        ...providerSub.metadata,
        lastSyncedAt: new Date().toISOString(),
      },
      ...(providerSub.trialStart !== undefined && { trialStart: providerSub.trialStart }),
      ...(providerSub.trialEnd !== undefined && { trialEnd: providerSub.trialEnd }),
      ...(providerSub.canceledAt !== undefined && { canceledAt: providerSub.canceledAt }),
      ...(providerSub.pausedAt !== undefined && { pausedAt: providerSub.pausedAt }),
      ...(providerSub.defaultPaymentMethodId !== undefined && {
        paymentMethodId: providerSub.defaultPaymentMethodId,
      }),
    }

    const updated = await db
      .update(t.tenantSubscription)
      .set(updateData)
      .where(
        and(
          eq(t.tenantSubscription.providerSubscriptionId, providerSubscriptionId),
          fenceForWrite
            ? sql`date_trunc('milliseconds', ${t.tenantSubscription.updatedAt}) = ${fenceForWrite.toISOString()}`
            : undefined,
          // O ciclo do provider só avança. Um snapshot capturado antes de uma
          // renovação e gravado depois (webhook fora de ordem) não pode
          // retroceder current_period_*. A comparação usa o início do ciclo,
          // que é estritamente crescente entre renovações.
          sql`(
            ${t.tenantSubscription.currentPeriodStart} IS NULL
            OR ${t.tenantSubscription.currentPeriodStart} <= ${providerSub.currentPeriodStart.toISOString()}::timestamptz
          )`,
        ),
      )
      .returning({ id: t.tenantSubscription.id, tenantId: t.tenantSubscription.tenantId })

    // Sincroniza o período de cobrança quando o Stripe renova o ciclo.
    // A FK de tenant_billing_period aponta para a PK local (UUID) da
    // assinatura, não para o identificador do provider.
    if (updated.length > 0) {
      const [updatedRow] = updated
      const tenantId = updatedRow!.tenantId
      const localSubscriptionId = updatedRow!.id
      if (syncStatus === 'canceled' || syncStatus === 'incomplete_expired') {
        // Snapshot terminal: encerra o ciclo vigente e NÃO cria um novo
        // período, mesmo que o provider informe datas de ciclo.
        await this.completeActiveBillingPeriods(db, tenantId, localSubscriptionId)
      } else {
        const newStart = providerSub.currentPeriodStart
        const newEnd = providerSub.currentPeriodEnd
        if (newStart && newEnd) {
          await this.syncBillingPeriodOnRenewal(db, tenantId, localSubscriptionId, newStart, newEnd)
        }
      }
    }
    return updated.length > 0
  }

  /**
   * Quando o Stripe renova o ciclo de cobrança (novo current_period_start /
   * current_period_end), encerra o período anterior e cria um novo.
   * Não cria períodos duplicados nem retrocede para períodos anteriores.
   */
  private async syncBillingPeriodOnRenewal(
    tx: DbTx,
    tenantId: string,
    subscriptionId: string,
    newPeriodStart: Date | null | undefined,
    newPeriodEnd: Date | null | undefined,
  ): Promise<void> {
    if (!newPeriodStart || !newPeriodEnd) return

    // Serializa renovações concorrentes da mesma assinatura. O caminho de
    // webhook já atualiza esta linha na mesma transação (e portanto já detém
    // o lock), mas o SELECT FOR UPDATE torna a função correta por si só: sem
    // ele, duas renovações concorrentes poderiam completar o mesmo ciclo
    // antigo e abrir dois ciclos vigentes.
    await tx.execute(sql`
      SELECT 1
      FROM tenant_subscription
      WHERE subscription_id = ${subscriptionId}
        AND tenant_id = ${tenantId}
      FOR UPDATE
    `)

    // Busca o período mais recente desta assinatura (qualquer status). Comparar
    // com ele — e não apenas com o período ativo — protege contra webhooks fora
    // de ordem: uma renovação antiga que chega depois não pode retroceder o
    // ciclo já persistido.
    const [latestPeriod] = await tx
      .select()
      .from(t.tenantBillingPeriod)
      .where(
        and(
          eq(t.tenantBillingPeriod.tenantId, tenantId),
          eq(t.tenantBillingPeriod.subscriptionId, subscriptionId),
        ),
      )
      .orderBy(desc(t.tenantBillingPeriod.periodStart))
      .limit(1)

    if (latestPeriod) {
      // Mesmo intervalo já persistido: nada a fazer (idempotência).
      if (
        latestPeriod.periodStart.getTime() === newPeriodStart.getTime() &&
        latestPeriod.periodEnd.getTime() === newPeriodEnd.getTime()
      ) {
        return
      }
      // Renovação anterior à já registrada: evento fora de ordem, ignorado.
      if (newPeriodStart.getTime() <= latestPeriod.periodStart.getTime()) {
        return
      }
    }

    // Encerra TODOS os períodos vigentes antes de abrir o novo ciclo. O
    // índice parcial da 0107 permite um único `active` por assinatura; se
    // houver mais de um (estado legado), todos são encerrados para que a
    // inserção não falhe.
    await this.completeActiveBillingPeriods(tx, tenantId, subscriptionId)

    // Cria o novo período
    await createBillingPeriod(tx, {
      tenantId,
      subscriptionId,
      periodStart: newPeriodStart,
      periodEnd: newPeriodEnd,
    })
  }

  /**
   * Encerra os períodos ativos de uma assinatura. Idempotente: o filtro
   * `status = 'active'` faz chamadas repetidas não alterarem nada.
   */
  private async completeActiveBillingPeriods(
    db: Db | DbTx,
    tenantId: string,
    subscriptionId: string,
  ): Promise<void> {
    await db
      .update(t.tenantBillingPeriod)
      .set({ status: 'completed', updatedAt: sql`now()` })
      .where(
        and(
          eq(t.tenantBillingPeriod.tenantId, tenantId),
          eq(t.tenantBillingPeriod.subscriptionId, subscriptionId),
          eq(t.tenantBillingPeriod.status, 'active'),
        ),
      )
  }

  private async handleSubscriptionCanceled(providerSubscriptionId: string, db: Db | DbTx): Promise<void> {
    // Busca o tenantId e subscriptionId para encerrar o período ativo
    const [sub] = await db
      .select({
        id: t.tenantSubscription.id,
        tenantId: t.tenantSubscription.tenantId,
      })
      .from(t.tenantSubscription)
      .where(eq(t.tenantSubscription.providerSubscriptionId, providerSubscriptionId))
      .limit(1)

    await db
      .update(t.tenantSubscription)
      .set({
        status: 'canceled',
        canceledAt: new Date(),
        cancelAtPeriodEnd: false,
        pausedAt: null,
      })
      .where(eq(t.tenantSubscription.providerSubscriptionId, providerSubscriptionId))

    if (sub) {
      await this.completeActiveBillingPeriods(db, sub.tenantId, sub.id)
    }
  }

  /**
   * Payment method anexado ao customer no provider: persiste localmente para
   * que o dashboard exiba o método padrão correto.
   */
  private async handlePaymentMethodAttached(
    providerCustomerId: string,
    providerPaymentMethodId: string | undefined,
    db: Db | DbTx,
  ): Promise<void> {
    if (!providerPaymentMethodId) {
      return
    }

    const tenant = await this.customerService.getTenantByProviderCustomerId(providerCustomerId, db)

    if (!tenant) {
      throw new Error(`Tenant not found for provider customer ${providerCustomerId}`)
    }

    await db
      .update(t.tenant)
      .set({ stripePaymentMethodId: providerPaymentMethodId })
      .where(eq(t.tenant.tenantId, tenant.tenantId))
  }
}
