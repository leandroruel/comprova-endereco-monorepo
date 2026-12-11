/**
 * Billing Schema — Tabelas de billing (planos, assinaturas, faturas, pagamentos, webhooks).
 *
 * Criadas pela migration 0094 (provider abstraction layer).
 */

import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  jsonb,
  pgEnum,
} from 'drizzle-orm/pg-core'
import { tenant } from './tenancy.js'
import { adminAuthUser, verifierAuthUser } from './auth.js'

// ============================================================================
// Enums
// ============================================================================
// As migrações criam estas colunas como `text` + CHECK (0077/0094); os
// pgEnums aqui existem apenas para tipagem TS — Drizzle não emite DDL neste
// repo (migrations SQL + db:fence).

export const billingPlanStatusEnum = pgEnum('billing_plan_status', ['active', 'archived', 'deprecated'])
export const subscriptionStatusEnum = pgEnum('subscription_status', [
  'incomplete',
  'trialing',
  'active',
  'past_due',
  'canceled',
  'unpaid',
  'paused',
  'incomplete_expired',
])
export const invoiceStatusEnum = pgEnum('invoice_status', [
  'draft',
  'open',
  'paid',
  'void',
  'uncollectible',
  'pending',
])
export const paymentStatusEnum = pgEnum('payment_status', [
  'pending',
  'succeeded',
  'failed',
  'refunded',
  'partially_refunded',
])

// ============================================================================
// billing_plan — Planos de billing configurados pelo admin
// ============================================================================

export const billingPlan = pgTable(
  'billing_plan',
  {
    // A migration 0077 criou a PK como `plan_id`; o nome do campo Drizzle é
    // mantido como `id` para preservar a API dos serviços.
    id: uuid('plan_id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    slug: text('slug').notNull().unique(),
    description: text('description'),
    billingModel: text('billing_model').notNull(), // 'prepaid' | 'postpaid' | 'hybrid'
    currency: text('currency').notNull().default('BRL'),
    monthlyPriceMicros: bigint('monthly_price_micros', { mode: 'number' }).notNull().default(0),
    includedValidations: integer('included_validations').notNull().default(0),
    includedCredentials: integer('included_credentials').notNull().default(0),
    pricePerValidationMicros: bigint('price_per_validation_micros', { mode: 'number' }).notNull().default(0),
    pricePerCredentialMicros: bigint('price_per_credential_micros', { mode: 'number' }).notNull().default(0),
    maxValidationsPerMonth: integer('max_validations_per_month'),
    maxCredentialsPerMonth: integer('max_credentials_per_month'),
    maxApiKeys: integer('max_api_keys'),
    maxWebhooks: integer('max_webhooks'),
    overageAllowed: boolean('overage_allowed').notNull().default(false),
    maxOverageUnits: integer('max_overage_units'),
    features: jsonb('features').notNull().default('{}'),
    status: billingPlanStatusEnum('status').notNull().default('active'),
    metadata: jsonb('metadata').notNull().default('{}'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),

    // Provider fields (migration 0094)
    providerName: text('provider_name').notNull().default('stripe'),
    providerProductId: text('provider_product_id'),
    providerPriceId: text('provider_price_id'),
    interval: text('interval').notNull().default('month'),
    intervalCount: integer('interval_count').notNull().default(1),
    trialPeriodDays: integer('trial_period_days').default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdByAdminId: text('created_by_admin_id').references(() => adminAuthUser.id),
  },
  (t) => [
    index('idx_billing_plan_active_provider').on(t.isActive, t.providerName),
    unique('uq_billing_plan_provider_price').on(t.providerName, t.providerPriceId),
  ],
)

export type BillingPlan = typeof billingPlan.$inferSelect
export type NewBillingPlan = typeof billingPlan.$inferInsert

// ============================================================================
// tenant_subscription — Assinaturas ativas dos tenants
// ============================================================================

export const tenantSubscription = pgTable(
  'tenant_subscription',
  {
    // A migration 0077 criou a PK como `subscription_id`.
    id: uuid('subscription_id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenant.tenantId),
    planId: uuid('plan_id')
      .notNull()
      .references(() => billingPlan.id),
    periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
    periodEnd: timestamp('period_end', { withTimezone: true }).notNull(),
    status: subscriptionStatusEnum('status').notNull().default('incomplete'),
    billingCycleAnchor: timestamp('billing_cycle_anchor', { withTimezone: true }).notNull(),
    agreedPriceMicros: bigint('agreed_price_micros', { mode: 'number' }).notNull().default(0),
    currency: text('currency').notNull().default('BRL'),
    validationsUsed: integer('validations_used').notNull().default(0),
    credentialsUsed: integer('credentials_used').notNull().default(0),
    trialEnd: timestamp('trial_end', { withTimezone: true }),
    canceledAt: timestamp('canceled_at', { withTimezone: true }),
    cancelReason: text('cancel_reason'),
    metadata: jsonb('metadata').notNull().default('{}'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),

    // Provider fields (migration 0094)
    providerName: text('provider_name').notNull().default('stripe'),
    providerCustomerId: text('provider_customer_id'),
    providerSubscriptionId: text('provider_subscription_id').unique(),
    currentPeriodStart: timestamp('current_period_start', { withTimezone: true }),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
    trialStart: timestamp('trial_start', { withTimezone: true }),
    cancelAtPeriodEnd: boolean('cancel_at_period_end').default(false),
    pausedAt: timestamp('paused_at', { withTimezone: true }),
    paymentMethodId: text('payment_method_id'),
    billingContactEmail: text('billing_contact_email'),
    billingCompanyName: text('billing_company_name'),
    billingCnpj: text('billing_cnpj'),
    billingAddress: jsonb('billing_address'),
  },
  (t) => [
    index('idx_tenant_subscription_tenant_provider').on(t.tenantId, t.providerName),
    index('idx_tenant_subscription_provider_sub').on(t.providerName, t.providerSubscriptionId),
    index('idx_tenant_subscription_status').on(t.status),
  ],
)

export type TenantSubscription = typeof tenantSubscription.$inferSelect
export type NewTenantSubscription = typeof tenantSubscription.$inferInsert

// ============================================================================
// invoice — Faturas geradas pelo provider
// ============================================================================

export const invoice = pgTable(
  'invoice',
  {
    // A migration 0077 criou a PK como `invoice_id`.
    id: uuid('invoice_id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenant.tenantId),
    subscriptionId: uuid('subscription_id').references(() => tenantSubscription.id, { onDelete: 'set null' }),
    number: text('number').notNull(),
    status: invoiceStatusEnum('status').notNull().default('draft'),
    periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
    periodEnd: timestamp('period_end', { withTimezone: true }).notNull(),
    subtotalMicros: bigint('subtotal_micros', { mode: 'number' }).notNull().default(0),
    discountMicros: bigint('discount_micros', { mode: 'number' }).notNull().default(0),
    taxMicros: bigint('tax_micros', { mode: 'number' }).notNull().default(0),
    totalMicros: bigint('total_micros', { mode: 'number' }).notNull().default(0),
    paidMicros: bigint('paid_micros', { mode: 'number' }).notNull().default(0),
    currency: text('currency').notNull().default('BRL'),
    issuedAt: timestamp('issued_at', { withTimezone: true }),
    dueAt: timestamp('due_at', { withTimezone: true }),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    paymentMethod: text('payment_method'),
    paymentReference: text('payment_reference'),
    paidMicrosTotal: bigint('paid_micros_total', { mode: 'number' }).notNull().default(0),
    canceledAt: timestamp('canceled_at', { withTimezone: true }),
    canceledReason: text('canceled_reason'),
    refundedMicros: bigint('refunded_micros', { mode: 'number' }).notNull().default(0),
    items: jsonb('items').notNull().default('[]'),
    metadata: jsonb('metadata').notNull().default('{}'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),

    // Provider fields (migration 0094)
    providerName: text('provider_name').notNull().default('stripe'),
    providerInvoiceId: text('provider_invoice_id').unique(),
    providerInvoicePdf: text('provider_invoice_pdf'),
    amountDueMicros: bigint('amount_due_micros', { mode: 'number' }),
    amountPaidMicros: bigint('amount_paid_micros', { mode: 'number' }),
    hostedInvoiceUrl: text('hosted_invoice_url'),
    invoicePdfUrl: text('invoice_pdf_url'),
    dueDate: timestamp('due_date', { withTimezone: true }),
  },
  (t) => [
    index('idx_invoice_provider').on(t.providerName, t.providerInvoiceId),
    index('idx_invoice_subscription_status').on(t.subscriptionId, t.status),
    index('idx_invoice_tenant_status').on(t.tenantId, t.status),
    unique('uq_invoice_tenant_number').on(t.tenantId, t.number),
  ],
)

export type Invoice = typeof invoice.$inferSelect
export type NewInvoice = typeof invoice.$inferInsert

// ============================================================================
// payment — Pagamentos processados
// ============================================================================

export const payment = pgTable(
  'payment',
  {
    // A migration 0077 criou a PK como `payment_id`.
    id: uuid('payment_id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenant.tenantId),
    invoiceId: uuid('invoice_id').references(() => invoice.id, { onDelete: 'set null' }),
    amountMicros: bigint('amount_micros', { mode: 'number' }).notNull(),
    currency: text('currency').notNull().default('BRL'),
    status: paymentStatusEnum('status').notNull().default('pending'),
    provider: text('provider').notNull(),
    providerPaymentId: text('provider_payment_id').unique(),
    providerData: jsonb('provider_data').notNull().default('{}'),
    referenceType: text('reference_type'),
    referenceId: uuid('reference_id'),
    idempotencyKey: text('idempotency_key'),
    method: text('method'),
    metadata: jsonb('metadata').notNull().default('{}'),
    initiatedAt: timestamp('initiated_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    failedAt: timestamp('failed_at', { withTimezone: true }),
    failureReason: text('failure_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),

    // Provider fields (migration 0094)
    providerName: text('provider_name').notNull().default('stripe'),
    providerChargeId: text('provider_charge_id'),
    paymentMethodType: text('payment_method_type'),
    providerFeeMicros: bigint('provider_fee_micros', { mode: 'number' }),
    receiptUrl: text('receipt_url'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    refundedAt: timestamp('refunded_at', { withTimezone: true }),
  },
  (t) => [
    index('idx_payment_provider').on(t.providerName, t.providerPaymentId),
    index('idx_payment_invoice_status').on(t.invoiceId, t.status),
    index('idx_payment_tenant_status').on(t.tenantId, t.status),
  ],
)

export type Payment = typeof payment.$inferSelect
export type NewPayment = typeof payment.$inferInsert

// ============================================================================
// provider_webhook_event — Idempotência de webhooks
// ============================================================================

export const providerWebhookEvent = pgTable(
  'provider_webhook_event',
  {
    // PK é bigserial na migração 0094 (sequence, não IDENTITY). O marker
    // abaixo existe só para tornar `id` opcional no tipo de insert — Drizzle
    // não emite DDL neste repo (migrations SQL + db:fence).
    id: bigint('id', { mode: 'number' }).primaryKey().generatedByDefaultAsIdentity(),
    providerName: text('provider_name').notNull(),
    providerEventId: text('provider_event_id').notNull(),
    eventType: text('event_type').notNull(),
    payload: jsonb('payload').notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    processingError: text('processing_error'),
    retryCount: integer('retry_count').notNull().default(0),
    // Instante em que uma entrega reservou o evento para processamento.
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('provider_webhook_event_provider_name_provider_event_id_key').on(
      t.providerName,
      t.providerEventId,
    ),
    index('idx_provider_webhook_event_created').on(t.createdAt),
  ],
)

export type ProviderWebhookEvent = typeof providerWebhookEvent.$inferSelect
export type NewProviderWebhookEvent = typeof providerWebhookEvent.$inferInsert

// ============================================================================
// tenant_billing_period — Períodos de cobrança por assinatura
// ============================================================================

export const billingPeriodStatusEnum = pgEnum('billing_period_status', ['active', 'completed', 'canceled'])

export const tenantBillingPeriod = pgTable(
  'tenant_billing_period',
  {
    id: uuid('billing_period_id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenant.tenantId, { onDelete: 'cascade' }),
    // A FK é composta (subscription_id, tenant_id) na migration 0106, para
    // impedir que um período aponte para assinatura de outro tenant.
    subscriptionId: uuid('subscription_id').notNull(),
    periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
    periodEnd: timestamp('period_end', { withTimezone: true }).notNull(),
    status: billingPeriodStatusEnum('status').notNull().default('active'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'fk_tenant_billing_period_subscription',
      columns: [t.subscriptionId, t.tenantId],
      foreignColumns: [tenantSubscription.id, tenantSubscription.tenantId],
    }).onDelete('cascade'),
    // Alvo da FK composta de usage_event: garante que o evento e o período
    // pertençam ao mesmo tenant.
    unique('uq_tenant_billing_period_id_tenant').on(t.id, t.tenantId),
    unique('uq_tenant_billing_period_subscription_period').on(t.tenantId, t.subscriptionId, t.periodStart),
    // No máximo um ciclo vigente por assinatura (migration 0107). Períodos
    // encerrados (`completed`/`canceled`) não entram no índice e formam o
    // histórico.
    uniqueIndex('uq_tenant_billing_period_active_subscription')
      .on(t.subscriptionId)
      .where(sql`${t.status} = 'active'`),
    index('idx_tenant_billing_period_tenant').on(t.tenantId),
    index('idx_tenant_billing_period_subscription').on(t.subscriptionId),
    index('idx_tenant_billing_period_period').on(t.periodStart, t.periodEnd),
    index('idx_tenant_billing_period_status').on(t.status),
  ],
)

export type TenantBillingPeriod = typeof tenantBillingPeriod.$inferSelect
export type NewTenantBillingPeriod = typeof tenantBillingPeriod.$inferInsert

// ============================================================================
// tenant_billing_settings — Configurações de uso excedente por tenant
// ============================================================================
// Criada pela migration 0108. Uma linha por tenant, com constraint de
// consistência que impede estados contraditórios (ex.: excedente habilitado
// com tipo ilimitado e adicional preenchido).

export const tenantBillingSettings = pgTable(
  'tenant_billing_settings',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenant.tenantId, { onDelete: 'cascade' }),
    overageEnabled: boolean('overage_enabled').notNull().default(false),
    overageLimitType: text('overage_limit_type')
      .notNull()
      .default('limited')
      .$type<'limited' | 'unlimited'>(),
    overageLimitAdditional: integer('overage_limit_additional').default(0),
    updatedBy: text('updated_by').references(() => verifierAuthUser.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_tenant_billing_settings_updated_by').on(t.updatedBy)],
)

export type TenantBillingSettings = typeof tenantBillingSettings.$inferSelect
export type NewTenantBillingSettings = typeof tenantBillingSettings.$inferInsert

// ============================================================================
// tenant_consumption_reservation — Reserva durável de consumo por tenant
// ============================================================================
// Criada pela migration 0109. Representa o ciclo de vida de reservas de
// consumo (franquia e excedente) por organização.

export const tenantConsumptionReservation = pgTable(
  'tenant_consumption_reservation',
  {
    reservationId: uuid('reservation_id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenant.tenantId, { onDelete: 'cascade' }),
    validationId: uuid('validation_id').notNull(),
    billingPeriodId: uuid('billing_period_id')
      .notNull()
      .references(() => tenantBillingPeriod.id),
    idempotencyKey: text('idempotency_key').notNull(),
    bucket: text('bucket').notNull().default('included').$type<'included' | 'overage'>(),
    units: integer('units').notNull(),
    status: text('status')
      .notNull()
      .default('reserved')
      .$type<'reserved' | 'confirmed' | 'released' | 'expired' | 'ambiguous'>(),
    usageEventId: uuid('usage_event_id'),
    /** Autorização lógica atual; uma reabertura cria outra, preservando o histórico. */
    authorizationId: uuid('authorization_id').notNull().defaultRandom(),
    /** Owner/fencing da tentativa que pode confirmar ou liberar esta autorização. */
    attemptId: uuid('attempt_id'),
    attemptExpiresAt: timestamp('attempt_expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    releaseReason: text('release_reason'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    updatedBy: text('updated_by').references(() => verifierAuthUser.id),
  },
  (t) => [
    unique('uq_tenant_consumption_reservation_validation').on(t.tenantId, t.validationId),
    unique('uq_tenant_consumption_reservation_idempotency').on(t.tenantId, t.idempotencyKey),
    index('idx_tenant_consumption_reservation_tenant_status').on(t.tenantId, t.status),
    index('idx_tenant_consumption_reservation_period').on(t.tenantId, t.billingPeriodId),
    index('idx_tenant_consumption_reservation_expires')
      .on(t.expiresAt)
      .where(sql`status = 'reserved'`),
    // Consistência: se há usage_event_id, o status deve ser confirmed.
    check(
      'ck_tenant_consumption_reservation_event_status',
      sql`(usage_event_id IS NULL AND status IN ('reserved', 'released', 'expired', 'ambiguous')) OR (usage_event_id IS NOT NULL AND status = 'confirmed')`,
    ),
    // bucket válido.
    check('ck_tenant_consumption_reservation_bucket', sql`bucket IN ('included', 'overage')`),
    // status válido.
    check(
      'ck_tenant_consumption_reservation_status',
      sql`status IN ('reserved', 'confirmed', 'released', 'expired', 'ambiguous')`,
    ),
    // units positivo.
    check('ck_tenant_consumption_reservation_units', sql`units > 0`),
  ],
)

export type TenantConsumptionReservation = typeof tenantConsumptionReservation.$inferSelect
export type NewTenantConsumptionReservation = typeof tenantConsumptionReservation.$inferInsert

// ============================================================================
// tenant_consumption_financial_op — Operação financeira da reserva de consumo
// ============================================================================
// Criada pela migration 0111. Liga a reserva de consumo de excedente ao
// wallet e ao ledger financeiro. Unidades de franquia nunca geram linha aqui.

export const tenantConsumptionFinancialOp = pgTable(
  'tenant_consumption_financial_op',
  {
    financialOpId: uuid('financial_op_id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenant.tenantId, { onDelete: 'cascade' }),
    reservationId: uuid('reservation_id')
      .notNull()
      .references(() => tenantConsumptionReservation.reservationId, { onDelete: 'cascade' }),
    validationId: uuid('validation_id').notNull(),
    billingPeriodId: uuid('billing_period_id').notNull(),
    /** Autorização à qual esta operação pertence; operações antigas são imutáveis. */
    authorizationId: uuid('authorization_id').notNull(),
    /** Referência da wallet/ledger única por autorização (nunca compartilhada). */
    walletReferenceId: uuid('wallet_reference_id').notNull(),
    bucket: text('bucket').notNull().default('overage').$type<'overage'>(),
    units: integer('units').notNull(),
    unitPriceMicros: bigint('unit_price_micros', { mode: 'bigint' }).notNull(),
    amountMicros: bigint('amount_micros', { mode: 'bigint' }).notNull(),
    currency: text('currency').notNull(),
    status: text('status')
      .notNull()
      .default('reserved')
      .$type<'not_required' | 'reserved' | 'captured' | 'released' | 'failed' | 'ambiguous'>(),
    reserveIdempotencyKey: text('reserve_idempotency_key').notNull(),
    captureIdempotencyKey: text('capture_idempotency_key'),
    releaseIdempotencyKey: text('release_idempotency_key'),
    reserveAttempts: integer('reserve_attempts').notNull().default(0),
    releaseAttempts: integer('release_attempts').notNull().default(0),
    reserveLedgerEntryId: bigint('reserve_ledger_entry_id', { mode: 'bigint' }),
    captureLedgerEntryId: bigint('capture_ledger_entry_id', { mode: 'bigint' }),
    releaseLedgerEntryId: bigint('release_ledger_entry_id', { mode: 'bigint' }),
    usageEventId: uuid('usage_event_id'),
    failureReason: text('failure_reason'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    capturedAt: timestamp('captured_at', { withTimezone: true }),
    releasedAt: timestamp('released_at', { withTimezone: true }),
  },
  (t) => [
    unique('uq_tenant_consumption_financial_op_authorization').on(
      t.tenantId,
      t.reservationId,
      t.authorizationId,
    ),
    unique('uq_tenant_consumption_financial_op_wallet_reference').on(t.tenantId, t.walletReferenceId),
    index('idx_tenant_consumption_financial_op_tenant_status').on(t.tenantId, t.status),
    index('idx_tenant_consumption_financial_op_tenant_created').on(t.tenantId, t.createdAt),
    check('ck_tenant_consumption_financial_op_bucket', sql`bucket = 'overage'`),
    check('ck_tenant_consumption_financial_op_units', sql`units > 0`),
    check('ck_tenant_consumption_financial_op_unit_price', sql`unit_price_micros >= 0`),
    check(
      'ck_tenant_consumption_financial_op_amount',
      sql`(status = 'not_required' AND amount_micros = 0) OR (status <> 'not_required' AND amount_micros > 0)`,
    ),
    check(
      'ck_tenant_consumption_financial_op_status',
      sql`status IN ('not_required', 'reserved', 'captured', 'released', 'failed', 'ambiguous')`,
    ),
  ],
)

export type TenantConsumptionFinancialOp = typeof tenantConsumptionFinancialOp.$inferSelect
export type NewTenantConsumptionFinancialOp = typeof tenantConsumptionFinancialOp.$inferInsert

/** Recarga pré-paga da wallet (migration 0116). */
export const walletRecharge = pgTable(
  'wallet_recharge',
  {
    rechargeId: uuid('recharge_id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenant.tenantId, { onDelete: 'cascade' }),
    amountMicros: bigint('amount_micros', { mode: 'bigint' }).notNull(),
    currency: text('currency').notNull(),
    status: text('status')
      .notNull()
      .default('pending')
      .$type<
        | 'pending'
        | 'action_required'
        | 'confirmed'
        | 'failed'
        | 'canceled'
        | 'refunded_partial'
        | 'refunded_full'
        | 'disputed'
      >(),
    providerName: text('provider_name').notNull().default('stripe'),
    providerCheckoutSessionId: text('provider_checkout_session_id'),
    providerPaymentId: text('provider_payment_id'),
    providerChargeId: text('provider_charge_id'),
    checkoutUrl: text('checkout_url'),
    idempotencyKey: text('idempotency_key').notNull(),
    creditIdempotencyKey: text('credit_idempotency_key').notNull(),
    creditLedgerEntryId: bigint('credit_ledger_entry_id', { mode: 'bigint' }),
    refundedMicros: bigint('refunded_micros', { mode: 'bigint' }).notNull().default(0n),
    disputedMicros: bigint('disputed_micros', { mode: 'bigint' }).notNull().default(0n),
    refundUpdatedAt: timestamp('refund_updated_at', { withTimezone: true }),
    successUrl: text('success_url'),
    cancelUrl: text('cancel_url'),
    compensatedMicros: bigint('compensated_micros', { mode: 'bigint' }).notNull().default(0n),
    compensationStatus: text('compensation_status')
      .notNull()
      .default('not_required')
      .$type<'not_required' | 'pending' | 'applied' | 'insufficient_balance'>(),
    disputeStatus: text('dispute_status').$type<'open' | 'won' | 'lost'>(),
    failureReason: text('failure_reason'),
    providerUpdatedAt: timestamp('provider_updated_at', { withTimezone: true }),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    canceledAt: timestamp('canceled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_wallet_recharge_tenant_idempotency').on(t.tenantId, t.idempotencyKey),
    unique('uq_wallet_recharge_credit_key').on(t.creditIdempotencyKey),
    index('idx_wallet_recharge_tenant_created').on(t.tenantId, t.createdAt),
    check('ck_wallet_recharge_amount', sql`amount_micros > 0`),
    check(
      'ck_wallet_recharge_refund_bounds',
      sql`refunded_micros <= amount_micros AND disputed_micros <= amount_micros AND compensated_micros <= refunded_micros + disputed_micros`,
    ),
  ],
)

export type WalletRecharge = typeof walletRecharge.$inferSelect
export type NewWalletRecharge = typeof walletRecharge.$inferInsert
