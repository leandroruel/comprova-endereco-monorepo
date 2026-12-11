import type { ProviderRegistry } from '@comprova/billing-core'
import type { NormalizedWebhookEvent } from '@comprova/billing-core'
import type { Db } from '@comprova/db'
import { BillingPlanService } from '@comprova/billing-core'
import { CustomerService } from '@comprova/billing-core'
import { InvoiceService } from '@comprova/billing-core'
import { SubscriptionService } from '@comprova/billing-core'
import { makeRechargeService } from '@comprova/billing-core'
import type { NotificationDispatcher } from '@comprova/notifications'
import { makeBillingNotificationHooks } from './billing-notifications.js'

export interface BillingServiceDeps {
  readonly db: Db
  /** Pool admin para localizar recargas por referência do provedor (RLS). */
  readonly adminDb?: Db
  readonly providerRegistry: ProviderRegistry
  readonly termsVersion?: string | null
  readonly notifications?: NotificationDispatcher
}

/** Erro de verificação de assinatura Stripe — HTTP 400, sem retry do Stripe. */
export class StripeWebhookSignatureError extends Error {
  constructor(detail: string) {
    super(detail)
    this.name = 'StripeWebhookSignatureError'
  }
}

/**
 * Verifica a assinatura Stripe sobre o payload RAW, normaliza o evento e
 * delega o processamento idempotente ao SubscriptionService.
 */
export const processStripeWebhook = async (
  deps: BillingServiceDeps,
  rawBody: string | Buffer,
  signature: string,
): Promise<void> => {
  const stripeProvider = deps.providerRegistry.get('stripe')

  let normalizedEvent: NormalizedWebhookEvent
  try {
    // constructEvent exige os bytes raw exatos enviados pelo Stripe.
    const providerEvent = stripeProvider.constructEvent(rawBody, signature)
    normalizedEvent = stripeProvider.parseWebhookEvent(providerEvent)
  } catch (error) {
    throw new StripeWebhookSignatureError(error instanceof Error ? error.message : String(error))
  }

  const customerService = new CustomerService(deps.db, deps.providerRegistry)
  const invoiceService = new InvoiceService(deps.db, deps.providerRegistry, customerService)
  const planService = new BillingPlanService(deps.db, deps.providerRegistry)
  const subscriptionService = new SubscriptionService(
    deps.db,
    deps.providerRegistry,
    planService,
    customerService,
    invoiceService,
    makeBillingNotificationHooks(deps.notifications),
    {
      handle: (event) =>
        makeRechargeService({
          db: deps.db,
          ...(deps.adminDb !== undefined ? { adminDb: deps.adminDb } : {}),
          providerRegistry: deps.providerRegistry,
        }).handleProviderEvent(event),
    },
  )

  await subscriptionService.handleWebhookEvent(normalizedEvent, {
    onboardingTermsVersion: deps.termsVersion,
  })
}
