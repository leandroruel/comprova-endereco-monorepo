import { and, desc, eq, isNotNull, or, withTenant, type Db, type DbTx } from '@comprova/db'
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

export interface AuthorizationServiceDeps {
  readonly db: Db
}

/**
 * Serviço centralizado de autorização operacional.
 *
 * Reutiliza os mecanismos existentes de billing-core (AssignmentService) e
 * organiza a decisão em um único ponto para ser usado por rotas da API e M2M.
 *
 * Todas as consultas rodam dentro de `withTenant` porque `tenant`,
 * `tenant_plan_assignment` e `tenant_subscription` têm RLS por
 * `app.tenant_id`. Sem esse contexto, o app_user não enxerga as linhas e a
 * política bloquearia indevidamente organizações válidas.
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
    return withTenant(this.deps.db, tenantId, (tx) => this.evaluate(tx, tenantId))
  }

  /**
   * Verifica autorização dentro de uma transação já aberta com contexto de tenant.
   */
  async checkOperationalAccessInTx(tenantId: string, tx: DbTx): Promise<OperationalAuthorizationResult> {
    return this.evaluate(tx, tenantId)
  }

  private async evaluate(client: Db | DbTx, tenantId: string): Promise<OperationalAuthorizationResult> {
    // 1. Onboarding deve estar completed
    const [tenant] = await client
      .select({
        onboardingStatus: t.tenant.onboardingStatus,
        termsAcceptedAt: t.tenant.termsAcceptedAt,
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

    if (tenant.onboardingStatus !== 'completed') {
      return {
        authorized: false,
        blockedReason: 'ONBOARDING_INCOMPLETE',
        details: { onboardingStatus: tenant.onboardingStatus },
      }
    }

    // 2. Deve ter atribuição comercial vigente
    const assignments = makeAssignmentService({ db: this.deps.db })
    const activeAssignment = await assignments.getActiveAssignment(tenantId, client)
    if (!activeAssignment) {
      return {
        authorized: false,
        blockedReason: 'PLAN_ASSIGNMENT_REQUIRED',
        details: { hasAssignment: false },
      }
    }

    // 3. Termos devem ter sido aceitos
    if (!tenant.termsAcceptedAt) {
      return {
        authorized: false,
        blockedReason: 'TERMS_ACCEPTANCE_REQUIRED',
        details: { onboardingStatus: tenant.onboardingStatus, hasAssignment: true },
      }
    }

    // 4. Não pode haver operação de contratação em andamento ou incerta.
    // Os demais códigos do AssignmentService (SUBSCRIPTION_*) servem para
    // impedir troca de plano e não são usados aqui: a assinatura é avaliada
    // adiante, sempre filtrada pelo plano da atribuição vigente.
    const block = await assignments.getAssignmentBlock(tenantId, client)
    if (block?.code === 'CONTRACTING_IN_PROGRESS' || block?.code === 'CONTRACTING_RECONCILIATION') {
      return this.mapContractingBlockToResult(block)
    }

    // 5. Deve ter assinatura efetiva (active ou trialing) com provider_subscription_id
    const [subscription] = await client
      .select({
        status: t.tenantSubscription.status,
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

    if (subscription) {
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

    // 6. Sem assinatura efetiva: classifica o motivo pelo estado persistido da
    // assinatura correspondente à atribuição vigente (incomplete, past_due,
    // paused, unpaid, canceled, incomplete_expired) ou ausência total.
    const [latestSubscription] = await client
      .select({ status: t.tenantSubscription.status })
      .from(t.tenantSubscription)
      .where(
        and(
          eq(t.tenantSubscription.tenantId, tenantId),
          eq(t.tenantSubscription.planId, activeAssignment.assignment.planId),
        ),
      )
      .orderBy(desc(t.tenantSubscription.createdAt))
      .limit(1)

    if (!latestSubscription) {
      return {
        authorized: false,
        blockedReason: 'SUBSCRIPTION_NOT_FOUND',
        details: { hasAssignment: true },
      }
    }

    return {
      authorized: false,
      blockedReason: this.mapSubscriptionStatusToBlockedReason(latestSubscription.status),
      details: {
        hasAssignment: true,
        hasSubscription: true,
        subscriptionStatus: latestSubscription.status,
      },
    }
  }

  /**
   * Converte um bloqueio do AssignmentService em resultado de autorização.
   * Retorna `null` quando o bloqueio é apenas de troca de plano e a assinatura
   * vigente continua operacional (active/trialing).
   */
  private mapContractingBlockToResult(block: AssignmentBlock): OperationalAuthorizationResult {
    if (block.code === 'CONTRACTING_RECONCILIATION') {
      return {
        authorized: false,
        blockedReason: 'CONTRACTING_IN_PROGRESS',
        details: {
          hasAssignment: true,
          operationStatus: 'failed',
          operationFailureClass: block.failureClass ?? 'uncertain',
        },
      }
    }
    return {
      authorized: false,
      blockedReason: 'CONTRACTING_IN_PROGRESS',
      details: { hasAssignment: true, operationStatus: 'in_progress' },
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
