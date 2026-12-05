import { hostname } from 'node:os'
import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, isNull, lt, lte, or, sql, type Db, type DbTx } from '@comprova/db'
import * as t from '@comprova/db'
import type { Logger } from '@comprova/observability'
import { decryptJson, encryptJson } from '../crypto'
import {
  renderEmailByKey,
  splitTemplateData,
  validateTemplateData,
} from '../templates/email-template.registry'
import {
  EmailSendError,
  type EmailEvent,
  type EmailProvider,
  type EmailTemplateKey,
} from '../types/email.types'

/** Depois disso, uma linha `processing` é considerada órfã e pode ser retomada. */
const CLAIM_STALE_MS = 15 * 60 * 1000

/** Backoff exponencial: 30s, 1m, 2m, 4m, 8m... limitado a 6h. */
export const retryDelayMs = (attempt: number): number =>
  Math.min(30_000 * 2 ** Math.max(0, attempt - 1), 6 * 60 * 60 * 1000)

export interface EmailServiceOptions {
  readonly db: Db
  readonly provider: EmailProvider | null
  readonly from: string
  readonly replyTo?: string
  /** Chave usada para cifrar os dados sensíveis da fila (AES-256-GCM). */
  readonly payloadEncryptionKey: string
  readonly logger: Logger
  readonly now?: () => Date
  /** Identificador do consumidor; aparece em `claimed_by` para diagnóstico. */
  readonly consumerId?: string
}

export interface ProcessDueResult {
  readonly claimed: number
  readonly sent: number
  readonly retried: number
  readonly failed: number
}

export interface RecordProviderEventInput {
  readonly providerName: string
  readonly providerEventId: string
  readonly eventType: string
  readonly emailMessageId?: string
  readonly payload: Record<string, unknown>
}

export interface RecordProviderEventResult {
  readonly duplicate: boolean
  readonly deliveryUpdated: boolean
}

/**
 * Serviço central de e-mails transacionais.
 *
 * `enqueue` só aceita uma chave de template + dados validados: HTML arbitrário
 * nunca entra na fila. `processDue` é o consumidor durável, usado pelo worker.
 * A API apenas enfileira; o worker envia.
 */
export class EmailService {
  private readonly consumerId: string
  private readonly now: () => Date

  constructor(private readonly options: EmailServiceOptions) {
    this.consumerId = options.consumerId ?? `${hostname()}:${process.pid}:${randomUUID()}`
    this.now = options.now ?? (() => new Date())
  }

  /**
   * Enfileira um evento de domínio. A chave de idempotência é única no banco,
   * então repetir o mesmo evento (retry de webhook, GET concorrente) não cria
   * uma segunda linha.
   */
  async enqueue(event: EmailEvent, tx?: Db | DbTx): Promise<boolean> {
    const conn = tx ?? this.options.db
    const merged = { ...event.data, ...event.sensitive }
    // Valida o conjunto completo antes de separar: um layout que exige
    // `actionUrl` falha no enqueue, não no worker.
    const validated = validateTemplateData(event.templateKey, merged) as Record<string, unknown>
    const { payload, sensitive } = splitTemplateData(event.templateKey, validated)

    const sensitivePayloadEnc =
      Object.keys(sensitive).length > 0 ? encryptJson(this.options.payloadEncryptionKey, sensitive) : null

    const inserted = await conn
      .insert(t.emailDelivery)
      .values({
        emailDeliveryId: randomUUID(),
        tenantId: event.tenantId ?? null,
        templateKey: event.templateKey,
        recipientEmail: event.recipient.email.trim().toLowerCase(),
        recipientName: event.recipient.name ?? null,
        idempotencyKey: event.idempotencyKey,
        status: 'pending',
        attempt: 0,
        maxAttempts: event.maxAttempts ?? 6,
        nextAttemptAt: this.now(),
        payload,
        sensitivePayloadEnc,
      })
      .onConflictDoNothing({ target: t.emailDelivery.idempotencyKey })
      .returning({ id: t.emailDelivery.emailDeliveryId })

    const created = inserted.length > 0
    this.options.logger.info(
      {
        event: 'email.enqueued',
        email_delivery_id: inserted[0]?.id ?? null,
        template_key: event.templateKey,
        tenant_id: event.tenantId ?? null,
        idempotency_key: event.idempotencyKey,
        created,
      },
      created ? 'email enqueued' : 'email already enqueued',
    )
    return created
  }

  /**
   * Reivindica e processa até `limit` linhas vencidas. O claim usa
   * `FOR UPDATE SKIP LOCKED` para permitir mais de um consumidor sem
   * duplicar trabalho. O envio acontece fora da transação do claim.
   */
  async processDue(limit = 10): Promise<ProcessDueResult> {
    if (this.options.provider === null) {
      this.options.logger.warn(
        { event: 'email.processor_disabled' },
        'email processor skipped: provider not configured',
      )
      return { claimed: 0, sent: 0, retried: 0, failed: 0 }
    }

    const now = this.now()
    const staleBefore = new Date(now.getTime() - CLAIM_STALE_MS)

    const claimed = await this.options.db.transaction(async (tx) => {
      const due = await tx
        .select({ id: t.emailDelivery.emailDeliveryId })
        .from(t.emailDelivery)
        .where(
          or(
            and(eq(t.emailDelivery.status, 'pending'), lte(t.emailDelivery.nextAttemptAt, now)),
            and(eq(t.emailDelivery.status, 'processing'), lt(t.emailDelivery.claimedAt, staleBefore)),
          ),
        )
        .orderBy(asc(t.emailDelivery.nextAttemptAt))
        .limit(limit)
        .for('update', { skipLocked: true })

      if (due.length === 0) return []

      return tx
        .update(t.emailDelivery)
        .set({
          status: 'processing',
          claimedAt: now,
          claimedBy: this.consumerId,
          attempt: sql`${t.emailDelivery.attempt} + 1`,
          updatedAt: now,
        })
        .where(
          inArray(
            t.emailDelivery.emailDeliveryId,
            due.map((row) => row.id),
          ),
        )
        .returning()
    })

    let sent = 0
    let retried = 0
    let failed = 0
    for (const row of claimed) {
      const outcome = await this.deliver(row)
      if (outcome === 'sent') sent += 1
      else if (outcome === 'retried') retried += 1
      else failed += 1
    }

    return { claimed: claimed.length, sent, retried, failed }
  }

  private async deliver(row: t.EmailDelivery): Promise<'sent' | 'retried' | 'failed'> {
    const now = this.now()
    try {
      const sensitive =
        row.sensitivePayloadEnc === null
          ? {}
          : decryptJson<Record<string, string>>(
              this.options.payloadEncryptionKey,
              Buffer.from(row.sensitivePayloadEnc),
            )
      const data = { ...row.payload, ...sensitive }
      const rendered = await renderEmailByKey(row.templateKey as EmailTemplateKey, data)

      const result = await this.options.provider!.send({
        to: { email: row.recipientEmail, name: row.recipientName },
        from: this.options.from,
        ...(this.options.replyTo !== undefined ? { replyTo: this.options.replyTo } : {}),
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        idempotencyKey: row.idempotencyKey,
      })

      await this.options.db.transaction(async (tx) => {
        const updated = await tx
          .update(t.emailDelivery)
          .set({
            status: 'sent',
            providerName: this.options.provider!.name,
            providerMessageId: result.providerMessageId,
            lastError: null,
            processedAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(t.emailDelivery.emailDeliveryId, row.emailDeliveryId),
              eq(t.emailDelivery.attempt, row.attempt),
            ),
          )
          .returning({ id: t.emailDelivery.emailDeliveryId })
        if (updated.length > 0) {
          // Um webhook pode ter chegado antes do providerMessageId ser
          // persistido. Os eventos ficaram pendentes e são aplicados agora.
          await this.reconcilePendingProviderEvents(tx, result.providerMessageId)
        }
      })

      this.options.logger.info(
        {
          event: 'email.sent',
          email_delivery_id: row.emailDeliveryId,
          template_key: row.templateKey,
          provider: this.options.provider!.name,
          provider_message_id: result.providerMessageId,
          attempt: row.attempt,
        },
        'email sent',
      )
      return 'sent'
    } catch (error) {
      const retryable = error instanceof EmailSendError ? error.retryable : true
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 2000)
      const canRetry = retryable && row.attempt < row.maxAttempts
      const status = canRetry ? 'pending' : 'failed'
      const nextAttemptAt = canRetry ? new Date(now.getTime() + retryDelayMs(row.attempt)) : row.nextAttemptAt

      try {
        await this.options.db
          .update(t.emailDelivery)
          .set({
            status,
            lastError: message,
            nextAttemptAt,
            ...(canRetry ? {} : { processedAt: now }),
            updatedAt: now,
          })
          .where(
            and(
              eq(t.emailDelivery.emailDeliveryId, row.emailDeliveryId),
              eq(t.emailDelivery.attempt, row.attempt),
            ),
          )
      } catch (updateError) {
        this.options.logger.error(
          {
            event: 'email.status_update_failed',
            email_delivery_id: row.emailDeliveryId,
            error_message: updateError instanceof Error ? updateError.message : String(updateError),
          },
          'failed to persist email delivery status',
        )
      }

      this.options.logger.warn(
        {
          event: canRetry ? 'email.retry_scheduled' : 'email.failed',
          email_delivery_id: row.emailDeliveryId,
          template_key: row.templateKey,
          attempt: row.attempt,
          max_attempts: row.maxAttempts,
          retryable,
          next_attempt_at: canRetry ? nextAttemptAt.toISOString() : null,
          error_message: message,
        },
        canRetry ? 'email send failed, retry scheduled' : 'email send failed permanently',
      )
      return canRetry ? 'retried' : 'failed'
    }
  }

  /**
   * Registra um evento de entrega do provedor com idempotência por
   * (provider, event_id) e reflete o estado em `email_delivery`.
   *
   * Insert, aplicação e vínculo são atômicos. Se o providerMessageId ainda não
   * estiver persistido, o evento permanece pendente para reconciliação após o
   * envio — nunca é descartado como duplicado aplicado.
   */
  async recordProviderEvent(input: RecordProviderEventInput): Promise<RecordProviderEventResult> {
    const result = await this.options.db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(t.emailProviderEvent)
        .values({
          providerName: input.providerName,
          providerEventId: input.providerEventId,
          eventType: input.eventType,
          payload: input.payload,
        })
        .onConflictDoNothing({
          target: [t.emailProviderEvent.providerName, t.emailProviderEvent.providerEventId],
        })
        .returning({ id: t.emailProviderEvent.id })

      if (!inserted) return { duplicate: true, deliveryUpdated: false }
      if (input.emailMessageId === undefined) return { duplicate: false, deliveryUpdated: false }

      const deliveryUpdated = await this.applyProviderEvent(
        tx,
        inserted.id,
        input.eventType,
        input.emailMessageId,
      )
      return { duplicate: false, deliveryUpdated }
    })

    this.options.logger.info(
      {
        event: result.duplicate ? 'email.provider_event_duplicate' : 'email.provider_event',
        provider: input.providerName,
        provider_event_id: input.providerEventId,
        event_type: input.eventType,
        delivery_updated: result.deliveryUpdated,
      },
      result.duplicate ? 'duplicate provider event ignored' : 'provider event recorded',
    )
    return result
  }

  private async reconcilePendingProviderEvents(tx: DbTx, providerMessageId: string): Promise<void> {
    const pending = await tx
      .select({ id: t.emailProviderEvent.id, eventType: t.emailProviderEvent.eventType })
      .from(t.emailProviderEvent)
      .where(
        and(
          isNull(t.emailProviderEvent.processedAt),
          sql`${t.emailProviderEvent.payload} -> 'data' ->> 'email_id' = ${providerMessageId}`,
        ),
      )
      .orderBy(asc(t.emailProviderEvent.createdAt), asc(t.emailProviderEvent.id))

    for (const event of pending) {
      await this.applyProviderEvent(tx, event.id, event.eventType, providerMessageId)
    }
  }

  /** Aplica o evento sem regredir o ciclo de vida e marca-o como processado. */
  private async applyProviderEvent(
    tx: DbTx,
    eventId: number,
    eventType: string,
    providerMessageId: string,
  ): Promise<boolean> {
    const [delivery] = await tx
      .select({ id: t.emailDelivery.emailDeliveryId, status: t.emailDelivery.status })
      .from(t.emailDelivery)
      .where(eq(t.emailDelivery.providerMessageId, providerMessageId))
      .limit(1)
      .for('update')
    if (!delivery) return false

    const nextStatus = providerEventStatus(eventType)
    const now = this.now()
    if (nextStatus !== null && deliveryStatusRank(nextStatus) > deliveryStatusRank(delivery.status)) {
      await tx
        .update(t.emailDelivery)
        .set({
          status: nextStatus,
          updatedAt: now,
          ...(nextStatus === 'delivered' || nextStatus === 'bounced' || nextStatus === 'complained'
            ? { processedAt: now }
            : {}),
        })
        .where(eq(t.emailDelivery.emailDeliveryId, delivery.id))
    }

    await tx
      .update(t.emailProviderEvent)
      .set({ emailDeliveryId: delivery.id, processedAt: now })
      .where(eq(t.emailProviderEvent.id, eventId))
    return true
  }
}

/**
 * Ordem monotônica do ciclo de vida. `complained` pode ocorrer depois de
 * `delivered`; `sent` nunca regride um estado terminal.
 */
const deliveryStatusRank = (status: string): number => {
  switch (status) {
    case 'sent':
      return 1
    case 'failed':
      return 2
    case 'delivered':
      return 3
    case 'bounced':
      return 4
    case 'complained':
      return 5
    default:
      return 0
  }
}

const providerEventStatus = (eventType: string): t.EmailDelivery['status'] | null => {
  switch (eventType) {
    case 'email.sent':
      return 'sent'
    case 'email.delivered':
      return 'delivered'
    case 'email.bounced':
      return 'bounced'
    case 'email.complained':
      return 'complained'
    case 'email.failed':
      return 'failed'
    default:
      return null
  }
}
