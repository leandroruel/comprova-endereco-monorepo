import { and, desc, eq, isNotNull, or, type Db, type DbTx } from '@comprova/db'
import * as t from '@comprova/db'
import { makeAssignmentService, type AssignmentBlock } from '@comprova/billing-core'

/**
 * Resultado da verificação de autorização operacional.
 */
export interface OperationalAuthorizationResult {
  /** Se o acesso operacional é permitido. */
  readonly authorized: boolean
  /** Código do motivo de bloqueio (quando não autorizado). */
  readonly blockedReason: OperationalBlockedReason | null
  /** Detalhes adicionais para diagnóstico/frontend. */
  readonly details?: {
    readonly onboardingStatus?: string
    readonly hasAssignment?: boolean
    readonly hasSubscription?: boolean
    readonly subscriptionStatus?: string
    readonly operationStatus?: string
    readonly operationFailureClass?: string
  }
}

/**
 * Códigos de bloqueio reutilizados do domínio de billing/organizations.
 */
export type OperationalBlockedReason =
  | 'ONBOARDING_INCOMPLETE'
  | 'PLAN_ASSIGNMENT_REQUIRED'
  | 'TERMS_ACCEPTANCE_REQUIRED'
  | 'CONTRACTING_IN_PROGRESS'
  | 'SUBSCRIPTION_NOT_FOUND'
  | 'SUBSCRIPTION_INCOMPLETE'
  | 'SUBSCRIPTION_PAST_DUE'
  | 'SUBSCRIPTION_PAUSED'
  | 'SUBSCRIPTION_UNPAID'
  | 'SUBSCRIPTION_CANCELED'
  | 'SUBSCRIPTION_INCOMPLETE_EXPIRED'

/**
 * Estados de assinatura que NÃO permitem acesso operacional.
 */
const BLOCKED_SUBSCRIPTION_STATUSES: readonly OperationalBlockedReason[] = [
  'SUBSCRIPTION_INCOMPLETE',
  'SUBSCRIPTION_PAST_DUE',
  'SUBSCRIPTION_PAUSED',
  'SUBSCRIPTION_UNPAID',
  'SUBSCRIPTION_CANCELED',
  'SUBSCRIPTION_INCOMPLETE_EXPIRED',
] as const

const EFFECTIVE_SUBSCRIPTION_STATUSES = ['active', 'trialing'] as const
type EffectiveSubscriptionStatus = (typeof EFFECTIVE_SUBSCRIPTION_STATUSES)[number]

export interface AuthorizationServiceDeps {
  readonly db: Db
}

/**
 * Serviço centralizado de autorização operacional.
 *
 * Reutiliza os mecanismos existentes de billing-core (AssignmentService, SubscriptionService)
 * e organiza a decisão em um único ponto para ser usado por rotas da API, M2M e frontend.
 */
export class AuthorizationService {
  constructor(private readonly deps: AuthorizationServiceDeps) {}

  /**
   * Verifica se o tenant tem autorização operacional completa.
   *
   * Esta é a função principal usada pelas rotas operacionais.
   * Não lança: retorna resultado estruturado para que o caller decida o HTTP status.
   */
  async checkOperationalAccess(tenantId: string): Promise<OperationalAuthorizationResult> {
    // O tenant já deve existir (verificado por requireOrganizationAccess / requireSessionOrM2MVerify)
    const [tenant] = await this.deps.db
      .select({
        onboardingStatus: t.tenant.onboardingStatus,
        onboardingStep: t.tenant.onboardingStep,
        termsAcceptedAt: t.tenant.termsAcceptedAt,
        termsVersion: t.tenant.termsVersion,
      })
      .from(t.tenant)
      .where(eq(t.tenant.tenantId, tenantId))
      .limit(1)

    if (!tenant) {
      return {
        authorized: false,
        blockedReason: 'ONBOARDING_INCOMPLETE',
        details: { onboardingStatus: 'not_found' },
      }
    }

    // 1. Onboarding deve estar completed
    if (tenant.onboardingStatus !== 'completed') {
      return {
        authorized: false,
        blockedReason: 'ONBOARDING_INCOMPLETE',
        details: { onboardingStatus: tenant.onboardingStatus },
      }
    }

    // 2. Deve ter atribuição comercial vigente
    const assignments = makeAssignmentService({ db: this.deps.db })
    const activeAssignment = await assignments.getActiveAssignment(tenantId)
    if (!activeAssignment) {
      return {
        authorized: false,
        blockedReason: 'PLAN_ASSIGNMENT_REQUIRED',
        details: { hasAssignment: false },
      }
    }

    // 3. Termos devem ter sido aceitos na versão vigente
    // (o billing-core já verifica isso em completeOnboardingIfEligible, mas mantemos aqui para diagnóstico)
    if (!tenant.termsAcceptedAt) {
      return {
        authorized: false,
        blockedReason: 'TERMS_ACCEPTANCE_REQUIRED',
        details: { onboardingStatus: tenant.onboardingStatus, hasAssignment: true },
      }
    }

    // 4. Não pode haver operação de contratação em andamento ou incerta
    const block = await assignments.getAssignmentBlock(tenantId)
    if (block) {
      return this.mapAssignmentBlockToResult(block, activeAssignment)
    }

    // 5. Deve ter assinatura efetiva (active ou trialing) com provider_subscription_id
    const [subscription] = await this.deps.db
      .select({
        id: t.tenantSubscription.id,
        status: t.tenantSubscription.status,
        providerSubscriptionId: t.tenantSubscription.providerSubscriptionId,
      })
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

    if (!subscription) {
      // Verifica se há subscription incomplete (já bloqueada no assignment block, mas para diagnóstico)
      const [incomplete] = await this.deps.db
        .select({ status: t.tenantSubscription.status })
        .from(t.tenantSubscription)
        .where(
          and(eq(t.tenantSubscription.tenantId, tenantId), eq(t.tenantSubscription.status, 'incomplete')),
        )
        .orderBy(desc(t.tenantSubscription.createdAt))
        .limit(1)

      if (incomplete) {
        return {
          authorized: false,
          blockedReason: 'SUBSCRIPTION_INCOMPLETE',
          details: {
            hasAssignment: true,
            subscriptionStatus: 'incomplete',
          },
        }
      }

      return {
        authorized: false,
        blockedReason: 'SUBSCRIPTION_NOT_FOUND',
        details: {
          hasAssignment: true,
        },
      }
    }

    // 6. Status da assinatura deve ser active ou trialing
    if (!EFFECTIVE_SUBSCRIPTION_STATUSES.includes(subscription.status as EffectiveSubscriptionStatus)) {
      const reason = this.mapSubscriptionStatusToBlockedReason(subscription.status)
      return {
        authorized: false,
        blockedReason: reason,
        details: {
          hasAssignment: true,
          hasSubscription: true,
          subscriptionStatus: subscription.status,
        },
      }
    }

    // Tudo ok - acesso autorizado
    return {
      authorized: true,
      blockedReason: null,
      details: {
        onboardingStatus: tenant.onboardingStatus,
        hasAssignment: true,
        hasSubscription: true,
        subscriptionStatus: subscription.status,
      },
    }
  }

  /**
   * Verifica autorização dentro de uma transação existente (ex.: rota que já tem tx).
   */
  async checkOperationalAccessInTx(tenantId: string, tx: DbTx): Promise<OperationalAuthorizationResult> {
    // Reutiliza a mesma lógica mas com o tx fornecido
    const [tenant] = await tx
      .select({
        onboardingStatus: t.tenant.onboardingStatus,
        onboardingStep: t.tenant.onboardingStep,
        termsAcceptedAt: t.tenant.termsAcceptedAt,
        termsVersion: t.tenant.termsVersion,
      })
      .from(t.tenant)
      .where(eq(t.tenant.tenantId, tenantId))
      .limit(1)

    if (!tenant || tenant.onboardingStatus !== 'completed') {
      return {
        authorized: false,
        blockedReason:
          tenant?.onboardingStatus === 'completed' ? 'PLAN_ASSIGNMENT_REQUIRED' : 'ONBOARDING_INCOMPLETE',
        details: { onboardingStatus: tenant?.onboardingStatus ?? 'not_found' },
      }
    }

    const assignments = makeAssignmentService({ db: this.deps.db })
    const activeAssignment = await assignments.getActiveAssignment(tenantId, tx)
    if (!activeAssignment) {
      return {
        authorized: false,
        blockedReason: 'PLAN_ASSIGNMENT_REQUIRED',
        details: { hasAssignment: false },
      }
    }

    if (!tenant.termsAcceptedAt) {
      return {
        authorized: false,
        blockedReason: 'TERMS_ACCEPTANCE_REQUIRED',
        details: { onboardingStatus: tenant.onboardingStatus, hasAssignment: true },
      }
    }

    const block = await assignments.getAssignmentBlock(tenantId, tx)
    if (block) {
      return this.mapAssignmentBlockToResult(block, activeAssignment)
    }

    const [subscription] = await tx
      .select({
        id: t.tenantSubscription.id,
        status: t.tenantSubscription.status,
        providerSubscriptionId: t.tenantSubscription.providerSubscriptionId,
      })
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

    if (!subscription) {
      const [incomplete] = await tx
        .select({ status: t.tenantSubscription.status })
        .from(t.tenantSubscription)
        .where(
          and(eq(t.tenantSubscription.tenantId, tenantId), eq(t.tenantSubscription.status, 'incomplete')),
        )
        .orderBy(desc(t.tenantSubscription.createdAt))
        .limit(1)

      if (incomplete) {
        return {
          authorized: false,
          blockedReason: 'SUBSCRIPTION_INCOMPLETE',
          details: { hasAssignment: true, subscriptionStatus: 'incomplete' },
        }
      }

      return {
        authorized: false,
        blockedReason: 'SUBSCRIPTION_NOT_FOUND',
        details: { hasAssignment: true },
      }
    }

    if (!EFFECTIVE_SUBSCRIPTION_STATUSES.includes(subscription.status as EffectiveSubscriptionStatus)) {
      return {
        authorized: false,
        blockedReason: this.mapSubscriptionStatusToBlockedReason(subscription.status),
        details: { hasAssignment: true, hasSubscription: true, subscriptionStatus: subscription.status },
      }
    }

    return {
      authorized: true,
      blockedReason: null,
      details: {
        onboardingStatus: tenant.onboardingStatus,
        hasAssignment: true,
        hasSubscription: true,
        subscriptionStatus: subscription.status,
      },
    }
  }

  private mapAssignmentBlockToResult(
    block: AssignmentBlock,
    _activeAssignment: { assignment: t.TenantPlanAssignment },
  ): OperationalAuthorizationResult {
    switch (block.code) {
      case 'CONTRACTING_IN_PROGRESS':
        return {
          authorized: false,
          blockedReason: 'CONTRACTING_IN_PROGRESS',
          details: {
            hasAssignment: true,
            operationStatus: 'in_progress',
          },
        }
      case 'CONTRACTING_RECONCILIATION':
        return {
          authorized: false,
          blockedReason: 'CONTRACTING_IN_PROGRESS',
          details: {
            hasAssignment: true,
            operationStatus: 'failed',
            operationFailureClass: block.subscriptionStatus ? 'uncertain' : 'persistence',
          },
        }
      case 'SUBSCRIPTION_INCOMPLETE':
        return {
          authorized: false,
          blockedReason: 'SUBSCRIPTION_INCOMPLETE',
          details: {
            hasAssignment: true,
            subscriptionStatus: 'incomplete',
          },
        }
      case 'SUBSCRIPTION_EFFECTIVE': {
        // Tem assinatura efetiva, mas o status pode ser blocked
        const status = block.subscriptionStatus
        if (status && BLOCKED_SUBSCRIPTION_STATUSES.includes(status as OperationalBlockedReason)) {
          return {
            authorized: false,
            blockedReason: status as OperationalBlockedReason,
            details: {
              hasAssignment: true,
              subscriptionStatus: status,
            },
          }
        }
        // active/trialing não deveria estar aqui (já seria autorizado), mas por segurança:
        return {
          authorized: false,
          blockedReason: status
            ? this.mapSubscriptionStatusToBlockedReason(status)
            : 'SUBSCRIPTION_NOT_FOUND',
          details: { hasAssignment: true, subscriptionStatus: status },
        }
      }
      default:
        return {
          authorized: false,
          blockedReason: 'CONTRACTING_IN_PROGRESS',
          details: { hasAssignment: true, operationStatus: block.code },
        }
    }
  }

  private mapSubscriptionStatusToBlockedReason(status: string): OperationalBlockedReason {
    switch (status) {
      case 'incomplete':
        return 'SUBSCRIPTION_INCOMPLETE'
      case 'past_due':
        return 'SUBSCRIPTION_PAST_DUE'
      case 'paused':
        return 'SUBSCRIPTION_PAUSED'
      case 'unpaid':
        return 'SUBSCRIPTION_UNPAID'
      case 'canceled':
        return 'SUBSCRIPTION_CANCELED'
      case 'incomplete_expired':
        return 'SUBSCRIPTION_INCOMPLETE_EXPIRED'
      default:
        return 'SUBSCRIPTION_NOT_FOUND'
    }
  }
}

export const makeAuthorizationService = (deps: AuthorizationServiceDeps) => new AuthorizationService(deps)
