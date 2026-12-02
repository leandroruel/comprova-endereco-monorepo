import {
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
  bigint,
  jsonb,
} from 'drizzle-orm/pg-core'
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
// tenant_plan_assignment
// ============================================================================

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

    // Preço acordado no momento da atribuição (imutável)
    agreedPriceMicros: bigint('agreed_price_micros', { mode: 'number' }).notNull(),
    currency: text('currency').notNull().default('BRL'),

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