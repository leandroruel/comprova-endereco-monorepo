import {
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
  bigint,
  jsonb,
  uniqueIndex,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { tenant } from './tenancy.js'
import { billingPlan } from './billing.js'
import { tenantSubscription } from './billing.js'
import { adminAuthUser } from './auth.js'

// ============================================================================
// Enums
// ============================================================================

export const assignmentSourceEnum = pgEnum('assignment_source', [
  'admin',
  'onboarding',
  'upgrade',
  'downgrade',
  'webhook_sync',
  'migration',
])

export const assignmentProviderSyncStatusEnum = pgEnum('assignment_provider_sync_status', [
  'pending',
  'synced',
  'divergent',
  'failed',
])

export const assignmentEndReasonEnum = pgEnum('assignment_end_reason', [
  'upgrade',
  'downgrade',
  'cancellation',
  'admin_override',
  'migration',
])

// ============================================================================
// Snapshot comercial e tenant_plan_assignment
// ============================================================================

/**
 * Fotografia das condições comerciais vigentes na atribuição.
 *
 * Não contém IDs do provider nem interpreta a unidade de cobrança do ADR-0044.
 * A versão permite evoluir o contrato sem reescrever o histórico.
 *
 * @deprecated Use CommercialPlanSnapshotV2. Mantida para leitura de
 * snapshots históricos armazenados antes da inclusão dos campos de uso
 * excedente (overageAllowed / maxOverageUnits). Snapshots V1 não possuem
 * esses campos e devem ser interpretados de forma conservadora:
 * overageAllowed = false, maxOverageUnits = 0.
 */
export interface CommercialPlanSnapshotV1 {
  readonly version: 1
  readonly planName: string
  readonly planSlug: string
  readonly billingModel: string
  readonly currency: string
  /** Preço de catálogo no momento da atribuição. */
  readonly planMonthlyPriceMicros: number
  /** Price do provider congelado na atribuição, quando registrado. */
  readonly providerPriceId?: string | null
  /** Preço efetivamente atribuído (catálogo ou negociado, quando houver). */
  readonly agreedPriceMicros: number
  readonly includedValidations: number
  readonly includedCredentials: number
  readonly pricePerValidationMicros: number
  readonly pricePerCredentialMicros: number
  readonly maxValidationsPerMonth: number | null
  readonly maxCredentialsPerMonth: number | null
  readonly maxApiKeys: number | null
  readonly maxWebhooks: number | null
  readonly features: Record<string, unknown>
  readonly interval: string
  readonly intervalCount: number
  readonly trialPeriodDays: number | null
  readonly services: readonly {
    readonly serviceId: string
    readonly name: string
    readonly slug: string
    readonly enabled: boolean
    readonly includedQuantity: number | null
    readonly maxUsage: number | null
    readonly config: Record<string, unknown>
  }[]
}

/**
 * Fotografia comercial versão 2, acrescida das condições de uso excedente.
 *
 * Inclui os campos de overageAllowed e maxOverageUnits, que permitem
 * interpretar as condições comerciais de excedente de uma atribuição.
 */
export interface CommercialPlanSnapshotV2 {
  readonly version: 2
  readonly planName: string
  readonly planSlug: string
  readonly billingModel: string
  readonly currency: string
  /** Preço de catálogo no momento da atribuição. */
  readonly planMonthlyPriceMicros: number
  /** Price do provider congelado na atribuição, quando registrado. */
  readonly providerPriceId?: string | null
  /** Preço efetivamente atribuído (catálogo ou negociado, quando houver). */
  readonly agreedPriceMicros: number
  readonly includedValidations: number
  readonly includedCredentials: number
  readonly pricePerValidationMicros: number
  readonly pricePerCredentialMicros: number
  readonly maxValidationsPerMonth: number | null
  readonly maxCredentialsPerMonth: number | null
  readonly maxApiKeys: number | null
  readonly maxWebhooks: number | null
  /** Se o plano permite comercialmente uso excedente de validações. */
  readonly overageAllowed: boolean
  /** Teto máximo de unidades excedentes adicionais por ciclo. Null = sem teto quantitativo. */
  readonly maxOverageUnits: number | null
  readonly features: Record<string, unknown>
  readonly interval: string
  readonly intervalCount: number
  readonly trialPeriodDays: number | null
  readonly services: readonly {
    readonly serviceId: string
    readonly name: string
    readonly slug: string
    readonly enabled: boolean
    readonly includedQuantity: number | null
    readonly maxUsage: number | null
    readonly config: Record<string, unknown>
  }[]
}

export type CommercialPlanSnapshot = CommercialPlanSnapshotV2

/**
 * Normaliza um snapshot comercial (V1 ou V2) para o tipo V2, aplicando
 * valores conservadores quando os campos de uso excedente estão ausentes.
 *
 * Snapshots V1 históricos não contêm overageAllowed nem maxOverageUnits.
 * Nessas condições, a interpretação conservadora é:
 *   overageAllowed = false
 *   maxOverageUnits = 0
 *
 * Nunca interpretamos a ausência desses campos como autorização para uso
 * excedente.
 */
export const normalizeCommercialSnapshot = (
  snapshot: CommercialPlanSnapshotV1 | CommercialPlanSnapshotV2,
): CommercialPlanSnapshotV2 => {
  if (snapshot.version === 2) {
    return snapshot
  }
  return {
    version: 2,
    planName: snapshot.planName,
    planSlug: snapshot.planSlug,
    billingModel: snapshot.billingModel,
    currency: snapshot.currency,
    planMonthlyPriceMicros: snapshot.planMonthlyPriceMicros,
    providerPriceId: snapshot.providerPriceId,
    agreedPriceMicros: snapshot.agreedPriceMicros,
    includedValidations: snapshot.includedValidations,
    includedCredentials: snapshot.includedCredentials,
    pricePerValidationMicros: snapshot.pricePerValidationMicros,
    pricePerCredentialMicros: snapshot.pricePerCredentialMicros,
    maxValidationsPerMonth: snapshot.maxValidationsPerMonth,
    maxCredentialsPerMonth: snapshot.maxCredentialsPerMonth,
    maxApiKeys: snapshot.maxApiKeys,
    maxWebhooks: snapshot.maxWebhooks,
    overageAllowed: false,
    maxOverageUnits: 0,
    features: snapshot.features,
    interval: snapshot.interval,
    intervalCount: snapshot.intervalCount,
    trialPeriodDays: snapshot.trialPeriodDays,
    services: snapshot.services,
  }
}

export const tenantPlanAssignment = pgTable(
  'tenant_plan_assignment',
  {
    assignmentId: uuid('assignment_id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenant.tenantId, { onDelete: 'cascade' }),
    planId: uuid('plan_id')
      .notNull()
      .references(() => billingPlan.id),
    subscriptionId: uuid('subscription_id').references(() => tenantSubscription.id, { onDelete: 'set null' }),

    // Período de vigência comercial
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endReason: text('end_reason').$type<AssignmentEndReason>(),

    // Preço acordado e fotografia comercial no momento da atribuição (imutáveis)
    agreedPriceMicros: bigint('agreed_price_micros', { mode: 'number' }).notNull(),
    currency: text('currency').notNull().default('BRL'),
    commercialSnapshot: jsonb('commercial_snapshot')
      .$type<CommercialPlanSnapshot>()
      .notNull()
      .default(sql`'{}'::jsonb`),

    // Origem da atribuição
    source: assignmentSourceEnum('source').notNull().default('admin'),
    createdByAdminId: text('created_by_admin_id').references(() => adminAuthUser.id),

    // Motivo da alteração (auditoria)
    changeReason: text('change_reason'),

    // Sincronização com provider
    providerSyncStatus: assignmentProviderSyncStatusEnum('provider_sync_status').notNull().default('pending'),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),

    // Metadados extensíveis
    metadata: jsonb('metadata').notNull().default('{}'),

    // Auditoria
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_tenant_plan_assignment_tenant').on(t.tenantId),
    index('idx_tenant_plan_assignment_plan').on(t.planId),
    index('idx_tenant_plan_assignment_subscription').on(t.subscriptionId),
    index('idx_tenant_plan_assignment_effective').on(t.startedAt, t.endedAt),
    uniqueIndex('uq_tenant_active_assignment')
      .on(t.tenantId)
      .where(sql`ended_at IS NULL`),
  ],
)

export type TenantPlanAssignment = typeof tenantPlanAssignment.$inferSelect
export type NewTenantPlanAssignment = typeof tenantPlanAssignment.$inferInsert

// ============================================================================
// Types para Enums
// ============================================================================

export type AssignmentSource = (typeof assignmentSourceEnum.enumValues)[number]
export type AssignmentProviderSyncStatus = (typeof assignmentProviderSyncStatusEnum.enumValues)[number]
export type AssignmentEndReason = (typeof assignmentEndReasonEnum.enumValues)[number]
export type AssignmentStatus = 'active' | 'superseded' | 'canceled'

export const assignmentStatus = (
  assignment: Pick<TenantPlanAssignment, 'endedAt' | 'endReason'>,
): AssignmentStatus => {
  if (assignment.endedAt === null) return 'active'
  return assignment.endReason === 'cancellation' ? 'canceled' : 'superseded'
}

// ============================================================================
// tenant_billing_operation — contratação em andamento, sem transação no provider
// ============================================================================

export type BillingOperationStatus = 'in_progress' | 'succeeded' | 'failed'

/**
 * Classifica uma operação `failed` conforme a possibilidade de efeito externo.
 *
 * - `pre_provider`: falhou comprovadamente antes de criar assinatura no provider;
 *   não bloqueia alteração administrativa e pode ser repetida com a mesma chave.
 * - `uncertain`: a chamada de criação pode ter sido processada; exige retry com a
 *   mesma chave ou reconciliação manual.
 * - `persistence`: o provider confirmou a assinatura, mas a persistência local
 *   falhou; preserva o ID do provider e exige retry/reconciliação.
 */
export type BillingFailureClass = 'pre_provider' | 'uncertain' | 'persistence'

export const tenantBillingOperation = pgTable(
  'tenant_billing_operation',
  {
    operationId: uuid('operation_id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenant.tenantId, { onDelete: 'cascade' }),
    planId: uuid('plan_id')
      .notNull()
      .references(() => billingPlan.id),
    assignmentId: uuid('assignment_id')
      .notNull()
      .references(() => tenantPlanAssignment.assignmentId),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    status: text('status').$type<BillingOperationStatus>().notNull().default('in_progress'),
    failureClass: text('failure_class').$type<BillingFailureClass>(),
    providerSubscriptionId: text('provider_subscription_id'),
    /** Termos do provider congelados na reserva para retries idempotentes. */
    providerPriceId: text('provider_price_id'),
    providerTrialDays: integer('provider_trial_days'),
    /** Payment Method congelado na reserva para retries idempotentes. */
    providerPaymentMethodId: text('provider_payment_method_id'),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    /** Marca revisão manual de uma falha cujo resultado externo é incerto. */
    reconciledAt: timestamp('reconciled_at', { withTimezone: true }),
  },
  (t) => [
    index('idx_tenant_billing_operation_tenant').on(t.tenantId),
    index('idx_tenant_billing_operation_assignment').on(t.assignmentId),
    uniqueIndex('uq_tenant_billing_operation_in_progress')
      .on(t.tenantId)
      .where(sql`status = 'in_progress'`),
  ],
)

export type TenantBillingOperation = typeof tenantBillingOperation.$inferSelect
export type NewTenantBillingOperation = typeof tenantBillingOperation.$inferInsert
