import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { createLogger } from '@comprova/observability'
import { createDbPool, runMigrations, sql } from '@comprova/db'
import * as t from '@comprova/db'
import { createTenant, createVerifierUser, startTestDb, TEST_APP_DB_PASSWORD } from '@comprova/testing'
import {
  EmailSendError,
  EmailService,
  NotificationDispatcher,
  type EmailProvider,
  type EmailSendInput,
} from '@comprova/notifications'
import { makeOrganizationsService } from '../src/modules/organizations/organizations.service.js'

class FakeEmailProvider implements EmailProvider {
  readonly name = 'fake-resend'
  readonly calls: EmailSendInput[] = []
  private readonly failures = new Map<string, EmailSendError[]>()

  failOnce(idempotencyKey: string, error: EmailSendError): void {
    this.failures.set(idempotencyKey, [...(this.failures.get(idempotencyKey) ?? []), error])
  }

  async send(input: EmailSendInput): Promise<{ providerMessageId: string }> {
    this.calls.push(input)
    const error = this.failures.get(input.idempotencyKey)?.shift()
    if (error) throw error
    return { providerMessageId: `resend-msg-${this.calls.length}` }
  }
}

const db = await startTestDb()
await runMigrations({ adminUrl: db.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
const adminPool = createDbPool(db.adminUrl)
const appPool = createDbPool(db.appUrl)
const logger = createLogger({ level: 'silent' })
const provider = new FakeEmailProvider()
const emailService = new EmailService({
  db: appPool.db,
  provider,
  from: 'Comprova <transacional@example.com>',
  replyTo: 'suporte@example.com',
  payloadEncryptionKey: 'email-test-encryption-key-32-chars',
  logger,
})
const dispatcher = new NotificationDispatcher({
  db: appPool.db,
  emailService,
  appBaseUrl: 'https://verifier.example.com',
  supportEmail: 'suporte@example.com',
  logger,
})

afterAll(async () => {
  await appPool.end()
  await adminPool.end()
  await db.stop()
})

const ownerEmail = `owner-email-${Date.now()}@example.com`
const ownerId = await createVerifierUser(adminPool.db, { email: ownerEmail, name: 'Owner Test' })
const tenantId = await createTenant(adminPool.db, { name: 'Organização E-mail' })
await adminPool.db.insert(t.organizationMember).values({
  organizationMemberId: randomUUID(),
  tenantId,
  userId: ownerId,
  role: 'owner',
})

const organizations = makeOrganizationsService({
  db: appPool.db,
  termsVersion: null,
  termsApproved: false,
  termsDocumentHash: null,
  notifications: dispatcher,
})

describe('transactional email integration', () => {
  it('enfileira o convite no evento de domínio, protege o token e envia pelo provider mock', async () => {
    const invitation = await organizations.createInvitation(
      tenantId,
      'membro@example.com',
      'member',
      ownerId,
      7,
    )

    const deliveries = await adminPool.db.execute<{
      email_delivery_id: string
      template_key: string
      recipient_email: string
      idempotency_key: string
      payload: Record<string, unknown>
      sensitive_payload_enc: Buffer
    }>(sql`
      SELECT email_delivery_id, template_key, recipient_email, idempotency_key, payload, sensitive_payload_enc
      FROM email_delivery
      WHERE tenant_id = ${tenantId}
    `)
    expect(deliveries).toHaveLength(1)
    const delivery = deliveries[0]!
    expect(delivery.template_key).toBe('organization-invitation')
    expect(delivery.recipient_email).toBe('membro@example.com')
    expect(delivery.idempotency_key).toBe(`organization-invitation:${invitation.organizationInvitationId}`)
    expect(JSON.stringify(delivery.payload)).not.toContain(invitation.token)
    expect(delivery.sensitive_payload_enc.toString('utf8')).not.toContain(invitation.token)

    const result = await emailService.processDue()
    expect(result).toMatchObject({ claimed: 1, sent: 1, retried: 0, failed: 0 })
    expect(provider.calls).toHaveLength(1)
    expect(provider.calls[0]).toMatchObject({
      subject: 'Convite para Organização E-mail no Comprova',
      replyTo: 'suporte@example.com',
      idempotencyKey: delivery.idempotency_key,
    })
    expect(provider.calls[0]!.html).toContain('Organização E-mail')
    expect(provider.calls[0]!.html).toContain(encodeURIComponent(invitation.token))
    expect(provider.calls[0]!.text).toContain('Acessar o Comprova')

    const [sent] = await adminPool.db
      .select()
      .from(t.emailDelivery)
      .where(sql`${t.emailDelivery.emailDeliveryId} = ${delivery.email_delivery_id}`)
    expect(sent).toMatchObject({ status: 'sent', attempt: 1, providerName: 'fake-resend' })
    expect(sent!.providerMessageId).toBe('resend-msg-1')

    // Repetir o mesmo evento não cria outra linha nem outro envio.
    const duplicated = await dispatcher.organizationInvitation({
      tenantId,
      invitationId: invitation.organizationInvitationId,
      email: 'membro@example.com',
      role: 'member',
      token: invitation.token,
      expiresAt: new Date(invitation.expiresAt),
      organizationName: 'Organização E-mail',
    })
    expect(duplicated).toBe(false)
    expect(await emailService.processDue()).toMatchObject({ claimed: 0 })
  })

  it('agenda retry exponencial em falha temporária e conclui na tentativa seguinte', async () => {
    const idempotencyKey = 'retry-temporario-1'
    provider.failOnce(idempotencyKey, new EmailSendError('rate limited', true, 429))
    await emailService.enqueue({
      templateKey: 'payment-action-required',
      recipient: { email: ownerEmail, name: 'Owner Test' },
      idempotencyKey,
      tenantId,
      data: { organizationName: 'Organização E-mail', recipientName: 'Owner Test' },
      sensitive: { actionUrl: 'https://verifier.example.com/' },
    })

    expect(await emailService.processDue()).toMatchObject({ claimed: 1, sent: 0, retried: 1, failed: 0 })
    const [pending] = await adminPool.db
      .select()
      .from(t.emailDelivery)
      .where(sql`${t.emailDelivery.idempotencyKey} = ${idempotencyKey}`)
    expect(pending).toMatchObject({ status: 'pending', attempt: 1, lastError: 'rate limited' })
    expect(pending!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now())

    await adminPool.db
      .update(t.emailDelivery)
      .set({ nextAttemptAt: new Date(Date.now() - 1_000) })
      .where(sql`${t.emailDelivery.idempotencyKey} = ${idempotencyKey}`)
    expect(await emailService.processDue()).toMatchObject({ claimed: 1, sent: 1, retried: 0, failed: 0 })
    const [sent] = await adminPool.db
      .select()
      .from(t.emailDelivery)
      .where(sql`${t.emailDelivery.idempotencyKey} = ${idempotencyKey}`)
    expect(sent).toMatchObject({ status: 'sent', attempt: 2, lastError: null })
  })

  it('marca falha permanente sem novas tentativas', async () => {
    const idempotencyKey = 'falha-permanente-1'
    provider.failOnce(idempotencyKey, new EmailSendError('invalid recipient', false, 422))
    await emailService.enqueue({
      templateKey: 'payment-failed',
      recipient: { email: 'invalido@example.com' },
      idempotencyKey,
      tenantId,
      data: { organizationName: 'Organização E-mail' },
      sensitive: { actionUrl: 'https://verifier.example.com/' },
    })

    expect(await emailService.processDue()).toMatchObject({ claimed: 1, sent: 0, retried: 0, failed: 1 })
    const [failed] = await adminPool.db
      .select()
      .from(t.emailDelivery)
      .where(sql`${t.emailDelivery.idempotencyKey} = ${idempotencyKey}`)
    expect(failed).toMatchObject({ status: 'failed', attempt: 1, lastError: 'invalid recipient' })
    expect(failed!.processedAt).not.toBeNull()
    expect(await emailService.processDue()).toMatchObject({ claimed: 0 })
  })

  it('aplica eventos do provedor com idempotência e atualiza o histórico', async () => {
    const event = {
      providerName: 'resend',
      providerEventId: 'evt-delivered-1',
      eventType: 'email.delivered',
      emailMessageId: 'resend-msg-1',
      payload: { type: 'email.delivered', data: { email_id: 'resend-msg-1' } },
    }
    expect(await emailService.recordProviderEvent(event)).toEqual({ duplicate: false, deliveryUpdated: true })
    expect(await emailService.recordProviderEvent(event)).toEqual({ duplicate: true, deliveryUpdated: false })

    const [delivered] = await adminPool.db
      .select()
      .from(t.emailDelivery)
      .where(sql`${t.emailDelivery.providerMessageId} = 'resend-msg-1'`)
    expect(delivered!.status).toBe('delivered')
    const events = await adminPool.db.select().from(t.emailProviderEvent)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ providerEventId: 'evt-delivered-1', eventType: 'email.delivered' })
  })
})
