import type { SubscriptionNotificationHooks } from '@comprova/billing-core'
import type { NotificationDispatcher } from '@comprova/notifications'

/**
 * Adapta os hooks do billing-core ao dispatcher de e-mails. O core continua
 * sem dependência de React/Resend; toda falha é absorvida pelo dispatcher.
 */
export const makeBillingNotificationHooks = (
  notifications?: NotificationDispatcher,
): SubscriptionNotificationHooks | undefined => {
  if (notifications === undefined) return undefined
  return {
    onOnboardingCompleted: async ({ tenantId, db }) => {
      await notifications.onboardingCompleted(tenantId, db)
    },
    onSubscriptionActivated: async ({ tenantId, subscriptionId, db }) => {
      await notifications.subscriptionActivated({ tenantId, subscriptionId }, db)
    },
    onPaymentActionRequired: async ({ tenantId, idempotencyKey }) => {
      await notifications.paymentActionRequired({ tenantId, idempotencyKey })
    },
    onPaymentFailed: async ({ tenantId, idempotencyKey }) => {
      await notifications.paymentFailed({ tenantId, idempotencyKey })
    },
    onSubscriptionCancelled: async ({ tenantId, providerSubscriptionId, idempotencyKey }) => {
      await notifications.subscriptionCancelled({ tenantId, providerSubscriptionId, idempotencyKey })
    },
    onPlanChanged: async ({ tenantId, idempotencyKey, previousPlanName, newPlanName }) => {
      await notifications.planChanged({ tenantId, idempotencyKey, previousPlanName, newPlanName })
    },
  }
}
