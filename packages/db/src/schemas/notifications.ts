import {
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { bytea } from './custom-types.js'
import { tenant } from './tenancy.js'

/**
 * Fila/outbox de e-mails transacionais.
 *
 * A tabela é a própria fila durável: o enfileiramento acontece na mesma
 * transação do fato de domínio (quando houver transação) e um consumidor
 * interno reivindica linhas com `FOR UPDATE SKIP LOCKED`. Isso evita um
 * segundo broker (Redis/BullMQ) e reaproveita a infraestrutura de worker já
 * existente. Não há RLS: o consumidor atravessa tenants e nenhuma rota da API
 * expõe o histórico; o vínculo com a organização é apenas diagnóstico.
 */
export const emailDelivery = pgTable(
  'email_delivery',
  {
    emailDeliveryId: uuid('email_delivery_id').primaryKey(),
    tenantId: uuid('tenant_id').references(() => tenant.tenantId, { onDelete: 'set null' }),
    templateKey: text('template_key').notNull(),
    recipientEmail: text('recipient_email').notNull(),
    recipientName: text('recipient_name'),
    /** Chave de idempotência do evento de domínio (única). */
    idempotencyKey: text('idempotency_key').notNull(),
    /** pending | processing | sent | delivered | bounced | complained | failed */
    status: text('status').notNull().default('pending'),
    attempt: integer('attempt').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(6),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    claimedBy: text('claimed_by'),
    providerName: text('provider_name'),
    providerMessageId: text('provider_message_id'),
    lastError: text('last_error'),
    /** Dados não sensíveis usados na renderização (nome, plano, etc.). */
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    /**
     * Dados sensíveis (links com token de convite/ativação) cifrados com
     * AES-256-GCM. Nunca são persistidos em texto puro.
     */
    sensitivePayloadEnc: bytea('sensitive_payload_enc'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('email_delivery_idempotency_uq').on(t.idempotencyKey),
    index('idx_email_delivery_due').on(t.status, t.nextAttemptAt),
    index('idx_email_delivery_provider_message').on(t.providerMessageId),
    index('idx_email_delivery_tenant').on(t.tenantId, t.createdAt),
  ],
)

export type EmailDelivery = typeof emailDelivery.$inferSelect
export type NewEmailDelivery = typeof emailDelivery.$inferInsert

/**
 * Eventos de entrega enviados pelo provedor (webhooks Resend/Svix).
 * A chave única garante idempotência mesmo com reentregas do provedor.
 */
export const emailProviderEvent = pgTable(
  'email_provider_event',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedByDefaultAsIdentity(),
    providerName: text('provider_name').notNull(),
    providerEventId: text('provider_event_id').notNull(),
    eventType: text('event_type').notNull(),
    emailDeliveryId: uuid('email_delivery_id').references(() => emailDelivery.emailDeliveryId, {
      onDelete: 'set null',
    }),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('email_provider_event_provider_event_uq').on(t.providerName, t.providerEventId)],
)

export type EmailProviderEvent = typeof emailProviderEvent.$inferSelect
export type NewEmailProviderEvent = typeof emailProviderEvent.$inferInsert
