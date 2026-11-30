/**
 * Catalog Schema — Catálogo comercial (serviços e associação com planos).
 *
 * Criado pela migration 0097. O catálogo é global (não pertence a um tenant):
 * o plano (`billing_plan`) é a unidade comercial e os serviços descrevem as
 * capacidades oferecidas por ele.
 */

import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'
import { billingPlan } from './billing.js'

export type CatalogServiceStatus = 'active' | 'archived'

/**
 * Serviço comercial. Nunca é removido fisicamente: arquivar preserva o
 * histórico de associações com planos.
 */
export const catalogService = pgTable(
  'catalog_service',
  {
    id: uuid('service_id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    slug: text('slug').notNull().unique(),
    description: text('description'),
    status: text('status').notNull().default('active').$type<CatalogServiceStatus>(),
    /** Configurações específicas do serviço (sem duplicar dados do plano). */
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_catalog_service_status').on(t.status), index('idx_catalog_service_name').on(t.name)],
)

export type CatalogService = typeof catalogService.$inferSelect
export type NewCatalogService = typeof catalogService.$inferInsert

/**
 * Associação muitos-para-muitos entre plano e serviço.
 *
 * Guarda apenas o que é específico da associação (franquia, limite, flag de
 * habilitado e configuração). Nome/descrição/status do serviço permanecem na
 * tabela `catalog_service` — nunca são duplicados aqui.
 */
export const billingPlanService = pgTable(
  'billing_plan_service',
  {
    id: uuid('plan_service_id').primaryKey().defaultRandom(),
    planId: uuid('plan_id')
      .notNull()
      .references(() => billingPlan.id),
    serviceId: uuid('service_id')
      .notNull()
      .references(() => catalogService.id),
    enabled: boolean('enabled').notNull().default(true),
    /** Franquia específica do serviço no plano; NULL = herda a franquia global. */
    includedQuantity: integer('included_quantity'),
    /** Limite de uso do serviço no plano; NULL = ilimitado. */
    maxUsage: integer('max_usage'),
    /** Configurações específicas desta associação. */
    config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('billing_plan_service_plan_service_uq').on(t.planId, t.serviceId),
    index('idx_billing_plan_service_service').on(t.serviceId),
  ],
)

export type BillingPlanService = typeof billingPlanService.$inferSelect
export type NewBillingPlanService = typeof billingPlanService.$inferInsert
