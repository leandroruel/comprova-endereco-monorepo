import { and, eq, type Db, type DbTx } from '@comprova/db'
import * as t from '@comprova/db'
import { withTenant } from '@comprova/db'
import type { Logger } from '@comprova/observability'
import type { EmailService } from './email.service'

export interface NotificationDispatcherOptions {
  readonly db: Db
  readonly emailService: EmailService
  /** Base pública do Verifier, usada nos links dos e-mails. */
  readonly appBaseUrl: string
  readonly supportEmail?: string
  readonly logger: Logger
}

export interface OrganizationInvitationNotification {
  readonly tenantId: string
  readonly invitationId: string
  readonly email: string
  readonly role: 'owner' | 'admin' | 'member'
  readonly token: string
  readonly expiresAt: Date
  readonly organizationName: string
  readonly inviterName?: string | null
  readonly recipientName?: string | null
}

export interface AccountActivationNotification {
  readonly userId: string
  readonly email: string
  readonly recipientName?: string | null
  readonly token: string
  readonly expiresAt?: Date | null
  /** Identificador do pedido de verificação (evita reenvio duplicado). */
  readonly requestId: string
}

export interface PlanChangedNotification {
  readonly tenantId: string
  readonly idempotencyKey: string
  readonly previousPlanName?: string | null
  readonly newPlanName: string
  readonly effectiveAt?: Date | null
}

interface OwnerContact {
  readonly email: string
  readonly name: string | null
}

interface TenantContext {
  readonly organizationName: string
  readonly owner: OwnerContact
}

interface SubscriptionContext extends TenantContext {
  readonly planName: string
  readonly amountLabel: string | null
  readonly intervalLabel: string | null
  readonly trialEndLabel: string | null
  readonly effectiveAtLabel: string | null
}

const dateFormatter = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeZone: 'America/Sao_Paulo',
})

const dateLabel = (value: Date | string | null | undefined): string | null => {
  if (value === null || value === undefined) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : dateFormatter.format(date)
}

const moneyLabel = (micros: number, currency: string): string =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(micros / 1_000_000)

const INTERVAL_LABELS: Record<string, readonly [string, string, string]> = {
  day: ['por dia', 'dia', 'dias'],
  week: ['por semana', 'semana', 'semanas'],
  month: ['por mês', 'mês', 'meses'],
  year: ['por ano', 'ano', 'anos'],
}

const intervalLabel = (interval: string, count: number): string => {
  const labels = INTERVAL_LABELS[interval]
  if (!labels) return `a cada ${count} ${interval}`
  if (count === 1) return labels[0]
  return `a cada ${count} ${labels[2]}`
}

const trimBaseUrl = (value: string): string => value.replace(/\/+$/, '')

/**
 * Traduz eventos de domínio em e-mails transacionais.
 *
 * O dispatcher concentra a leitura de contatos/planos e a montagem dos links.
 * Ele nunca lança: uma falha de e-mail é registrada e engolida para que o
 * fluxo de domínio (contratação, convite, onboarding) siga normalmente.
 */
export class NotificationDispatcher {
  private readonly baseUrl: string

  constructor(private readonly options: NotificationDispatcherOptions) {
    this.baseUrl = trimBaseUrl(options.appBaseUrl)
  }

  async organizationInvitation(input: OrganizationInvitationNotification, tx?: Db | DbTx): Promise<boolean> {
    return this.safe('organization-invitation', input.tenantId, tx, (db) =>
      this.options.emailService.enqueue(
        {
          templateKey: 'organization-invitation',
          recipient: { email: input.email, name: input.recipientName ?? null },
          idempotencyKey: `organization-invitation:${input.invitationId}`,
          tenantId: input.tenantId,
          data: {
            organizationName: input.organizationName,
            recipientName: input.recipientName ?? null,
            inviterName: input.inviterName ?? null,
            role: input.role,
            expiresAtLabel: dateLabel(input.expiresAt),
            ...(this.options.supportEmail !== undefined ? { supportEmail: this.options.supportEmail } : {}),
          },
          sensitive: {
            actionUrl: `${this.baseUrl}/?invitation=${encodeURIComponent(input.token)}`,
          },
        },
        db,
      ),
    )
  }

  async onboardingCompleted(tenantId: string, tx?: Db | DbTx): Promise<boolean> {
    return this.safe('onboarding-completed', tenantId, tx, async (db) => {
      const context = await this.loadTenantContext(tenantId, db)
      if (context === null) return false
      return this.options.emailService.enqueue(
        {
          templateKey: 'onboarding-completed',
          recipient: context.owner,
          idempotencyKey: `onboarding-completed:${tenantId}`,
          tenantId,
          data: {
            organizationName: context.organizationName,
            recipientName: context.owner.name,
            ...(this.options.supportEmail !== undefined ? { supportEmail: this.options.supportEmail } : {}),
          },
          sensitive: { actionUrl: `${this.baseUrl}/` },
        },
        db,
      )
    })
  }

  async subscriptionActivated(
    input: { readonly tenantId: string; readonly subscriptionId: string },
    tx?: Db | DbTx,
  ): Promise<boolean> {
    return this.safe('subscription-activated', input.tenantId, tx, async (db) => {
      const context = await this.loadSubscriptionContext(input.tenantId, input.subscriptionId, db)
      if (context === null) return false
      return this.options.emailService.enqueue(
        {
          templateKey: 'subscription-activated',
          recipient: context.owner,
          idempotencyKey: `subscription-activated:${input.subscriptionId}`,
          tenantId: input.tenantId,
          data: {
            organizationName: context.organizationName,
            recipientName: context.owner.name,
            planName: context.planName,
            amountLabel: context.amountLabel,
            intervalLabel: context.intervalLabel,
            trialEndLabel: context.trialEndLabel,
            ...(this.options.supportEmail !== undefined ? { supportEmail: this.options.supportEmail } : {}),
          },
          sensitive: { actionUrl: `${this.baseUrl}/` },
        },
        db,
      )
    })
  }

  async paymentActionRequired(
    input: { readonly tenantId: string; readonly idempotencyKey: string },
    tx?: Db | DbTx,
  ): Promise<boolean> {
    return this.safe('payment-action-required', input.tenantId, tx, async (db) => {
      const context = await this.loadTenantContext(input.tenantId, db)
      if (context === null) return false
      return this.options.emailService.enqueue(
        {
          templateKey: 'payment-action-required',
          recipient: context.owner,
          idempotencyKey: `payment-action-required:${input.idempotencyKey}`,
          tenantId: input.tenantId,
          data: {
            organizationName: context.organizationName,
            recipientName: context.owner.name,
            ...(this.options.supportEmail !== undefined ? { supportEmail: this.options.supportEmail } : {}),
          },
          sensitive: { actionUrl: `${this.baseUrl}/` },
        },
        db,
      )
    })
  }

  async paymentFailed(
    input: { readonly tenantId: string; readonly idempotencyKey: string },
    tx?: Db | DbTx,
  ): Promise<boolean> {
    return this.safe('payment-failed', input.tenantId, tx, async (db) => {
      const context = await this.loadTenantContext(input.tenantId, db)
      if (context === null) return false
      return this.options.emailService.enqueue(
        {
          templateKey: 'payment-failed',
          recipient: context.owner,
          idempotencyKey: `payment-failed:${input.idempotencyKey}`,
          tenantId: input.tenantId,
          data: {
            organizationName: context.organizationName,
            recipientName: context.owner.name,
            ...(this.options.supportEmail !== undefined ? { supportEmail: this.options.supportEmail } : {}),
          },
          sensitive: { actionUrl: `${this.baseUrl}/` },
        },
        db,
      )
    })
  }

  async subscriptionCancelled(
    input: {
      readonly tenantId: string
      readonly providerSubscriptionId: string
      readonly idempotencyKey: string
    },
    tx?: Db | DbTx,
  ): Promise<boolean> {
    return this.safe('subscription-cancelled', input.tenantId, tx, async (db) => {
      const subscription = await this.loadCancelledSubscription(
        input.tenantId,
        input.providerSubscriptionId,
        db,
      )
      const context = await this.loadTenantContext(input.tenantId, db)
      if (context === null) return false
      return this.options.emailService.enqueue(
        {
          templateKey: 'subscription-cancelled',
          recipient: context.owner,
          idempotencyKey: `subscription-cancelled:${input.idempotencyKey}`,
          tenantId: input.tenantId,
          data: {
            organizationName: context.organizationName,
            recipientName: context.owner.name,
            planName: subscription?.planName ?? null,
            effectiveAtLabel: subscription?.effectiveAtLabel ?? null,
            ...(this.options.supportEmail !== undefined ? { supportEmail: this.options.supportEmail } : {}),
          },
          sensitive: { actionUrl: `${this.baseUrl}/` },
        },
        db,
      )
    })
  }

  /**
   * Reservado ao fluxo controlado de upgrade/downgrade. O produto ainda não
   * permite troca de plano após a contratação, então nenhum evento de domínio
   * chama este método hoje; o template e o contrato já estão prontos.
   */
  async planChanged(input: PlanChangedNotification, tx?: Db | DbTx): Promise<boolean> {
    return this.safe('plan-changed', input.tenantId, tx, async (db) => {
      const context = await this.loadTenantContext(input.tenantId, db)
      if (context === null) return false
      return this.options.emailService.enqueue(
        {
          templateKey: 'plan-changed',
          recipient: context.owner,
          idempotencyKey: `plan-changed:${input.idempotencyKey}`,
          tenantId: input.tenantId,
          data: {
            organizationName: context.organizationName,
            recipientName: context.owner.name,
            previousPlanName: input.previousPlanName ?? null,
            newPlanName: input.newPlanName,
            effectiveAtLabel: dateLabel(input.effectiveAt),
            ...(this.options.supportEmail !== undefined ? { supportEmail: this.options.supportEmail } : {}),
          },
          sensitive: { actionUrl: `${this.baseUrl}/` },
        },
        db,
      )
    })
  }

  /**
   * Pronto para o fluxo de verificação de e-mail do Better Auth. O signup do
   * Verifier está desabilitado por decisão de produto, então nenhum hook
   * dispara este layout hoje.
   */
  async accountActivation(input: AccountActivationNotification): Promise<boolean> {
    return this.safe('account-activation', null, undefined, () =>
      this.options.emailService.enqueue({
        templateKey: 'account-activation',
        recipient: { email: input.email, name: input.recipientName ?? null },
        idempotencyKey: `account-activation:${input.userId}:${input.requestId}`,
        tenantId: null,
        data: {
          recipientName: input.recipientName ?? null,
          expiresAtLabel: dateLabel(input.expiresAt),
          ...(this.options.supportEmail !== undefined ? { supportEmail: this.options.supportEmail } : {}),
        },
        sensitive: {
          actionUrl: `${this.baseUrl}/?activation=${encodeURIComponent(input.token)}`,
        },
      }),
    )
  }

  private async safe(
    template: string,
    tenantId: string | null,
    tx: Db | DbTx | undefined,
    action: (db?: Db | DbTx) => Promise<boolean>,
  ): Promise<boolean> {
    try {
      if (tx !== undefined) {
        // Em um DbTx o Drizzle usa SAVEPOINT: o rollback fica restrito à
        // notificação e a transação comercial externa continua utilizável.
        return await tx.transaction((savepoint) => action(savepoint))
      }
      return await action()
    } catch (error) {
      this.options.logger.warn(
        {
          event: 'email.dispatch_failed',
          template_key: template,
          tenant_id: tenantId,
          error_message: error instanceof Error ? error.message : String(error),
        },
        'notification dispatch failed; domain flow is unaffected',
      )
      return false
    }
  }

  private async loadTenantContext(tenantId: string, tx?: Db | DbTx): Promise<TenantContext | null> {
    const read = async (db: Db | DbTx): Promise<TenantContext | null> => {
      const [tenant] = await db
        .select({ name: t.tenant.name })
        .from(t.tenant)
        .where(eq(t.tenant.tenantId, tenantId))
        .limit(1)
      if (!tenant) return null

      const [owner] = await db
        .select({ email: t.verifierAuthUser.email, name: t.verifierAuthUser.name })
        .from(t.organizationMember)
        .innerJoin(t.verifierAuthUser, eq(t.organizationMember.userId, t.verifierAuthUser.id))
        .where(and(eq(t.organizationMember.tenantId, tenantId), eq(t.organizationMember.role, 'owner')))
        .limit(1)
      if (!owner) {
        this.options.logger.warn(
          { event: 'email.owner_missing', tenant_id: tenantId },
          'notification skipped: organization has no owner with an email',
        )
        return null
      }
      return { organizationName: tenant.name, owner: { email: owner.email, name: owner.name } }
    }

    return tx !== undefined ? read(tx) : withTenant(this.options.db, tenantId, read)
  }

  private async loadCancelledSubscription(
    tenantId: string,
    providerSubscriptionId: string,
    tx?: Db | DbTx,
  ): Promise<{ planName: string | null; effectiveAtLabel: string | null } | null> {
    const read = async (
      db: Db | DbTx,
    ): Promise<{ planName: string | null; effectiveAtLabel: string | null } | null> => {
      const [row] = await db
        .select({
          planName: t.billingPlan.name,
          cancelAtPeriodEnd: t.tenantSubscription.cancelAtPeriodEnd,
          currentPeriodEnd: t.tenantSubscription.currentPeriodEnd,
          canceledAt: t.tenantSubscription.canceledAt,
        })
        .from(t.tenantSubscription)
        .leftJoin(t.billingPlan, eq(t.tenantSubscription.planId, t.billingPlan.id))
        .where(
          and(
            eq(t.tenantSubscription.tenantId, tenantId),
            eq(t.tenantSubscription.providerSubscriptionId, providerSubscriptionId),
          ),
        )
        .limit(1)
      if (!row) return null
      return {
        planName: row.planName ?? null,
        effectiveAtLabel: dateLabel(row.cancelAtPeriodEnd ? row.currentPeriodEnd : row.canceledAt),
      }
    }

    return tx !== undefined ? read(tx) : withTenant(this.options.db, tenantId, read)
  }

  private async loadSubscriptionContext(
    tenantId: string,
    subscriptionId: string,
    tx?: Db | DbTx,
  ): Promise<SubscriptionContext | null> {
    const read = async (db: Db | DbTx): Promise<SubscriptionContext | null> => {
      const context = await this.loadTenantContext(tenantId, db)
      if (context === null) return null

      const [subscription] = await db
        .select({
          planName: t.billingPlan.name,
          monthlyPriceMicros: t.billingPlan.monthlyPriceMicros,
          currency: t.billingPlan.currency,
          interval: t.billingPlan.interval,
          intervalCount: t.billingPlan.intervalCount,
          trialEnd: t.tenantSubscription.trialEnd,
          commercialSnapshot: t.tenantPlanAssignment.commercialSnapshot,
        })
        .from(t.tenantSubscription)
        .innerJoin(t.billingPlan, eq(t.tenantSubscription.planId, t.billingPlan.id))
        .leftJoin(t.tenantPlanAssignment, eq(t.tenantPlanAssignment.subscriptionId, t.tenantSubscription.id))
        .where(and(eq(t.tenantSubscription.tenantId, tenantId), eq(t.tenantSubscription.id, subscriptionId)))
        .limit(1)
      if (!subscription) return null

      // O e-mail apresenta a oferta aceita, não uma alteração posterior do
      // catálogo. O fallback cobre assinaturas anteriores ao vínculo com a
      // atribuição.
      const snapshot = subscription.commercialSnapshot
      const amountMicros = snapshot?.agreedPriceMicros ?? subscription.monthlyPriceMicros
      const currency = snapshot?.currency ?? subscription.currency
      const interval = snapshot?.interval ?? subscription.interval
      const intervalCount = snapshot?.intervalCount ?? subscription.intervalCount

      return {
        ...context,
        planName: snapshot?.planName ?? subscription.planName,
        amountLabel: moneyLabel(amountMicros, currency),
        intervalLabel: intervalLabel(interval, intervalCount),
        trialEndLabel: dateLabel(subscription.trialEnd),
        effectiveAtLabel: null,
      }
    }

    return tx !== undefined ? read(tx) : withTenant(this.options.db, tenantId, read)
  }
}
