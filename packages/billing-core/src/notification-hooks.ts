import type { Db, DbTx } from '@comprova/db'

/**
 * Fronteira de notificações do domínio de billing.
 *
 * O core não conhece React, Resend nem a fila de e-mails. A aplicação injeta
 * os hooks e decide como registrar o evento. As implementações devem ser
 * tolerantes a falhas; o `SubscriptionService` também captura exceções para
 * garantir que uma notificação nunca reverta uma operação comercial.
 */
export interface SubscriptionNotificationHooks {
  /** Onboarding mudou efetivamente de `pending` para `completed`. */
  readonly onOnboardingCompleted?: (input: {
    readonly tenantId: string
    readonly db: Db | DbTx
  }) => Promise<void>
  /** Assinatura local confirmada como `active`/`trialing`. */
  readonly onSubscriptionActivated?: (input: {
    readonly tenantId: string
    readonly subscriptionId: string
    readonly db: Db | DbTx
  }) => Promise<void>
  /** O provedor exigiu autenticação adicional para concluir a cobrança. */
  readonly onPaymentActionRequired?: (input: {
    readonly tenantId: string
    readonly idempotencyKey: string
  }) => Promise<void>
  /** Falha de cobrança já processada pelo ledger de webhooks. */
  readonly onPaymentFailed?: (input: {
    readonly tenantId: string
    /** Chave estável da falha, sem dados sensíveis do cartão. */
    readonly idempotencyKey: string
  }) => Promise<void>
  /** Cancelamento definitivo sincronizado do provedor. */
  readonly onSubscriptionCancelled?: (input: {
    readonly tenantId: string
    readonly providerSubscriptionId: string
    readonly idempotencyKey: string
  }) => Promise<void>
  /**
   * Reservado para upgrade/downgrade efetivado. Hoje não há fluxo de troca de
   * plano pós-contratação, portanto o serviço não dispara este hook.
   */
  readonly onPlanChanged?: (input: {
    readonly tenantId: string
    readonly idempotencyKey: string
    readonly previousPlanName?: string | null
    readonly newPlanName: string
  }) => Promise<void>
}
