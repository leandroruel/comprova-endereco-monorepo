import type { Db } from '@comprova/db'
import type { Logger } from '@comprova/observability'
import { EmailService, NotificationDispatcher } from '@comprova/notifications'
import type { AppConfig } from '../../config.js'

export interface NotificationRuntime {
  readonly emailService: EmailService
  readonly dispatcher: NotificationDispatcher
}

/**
 * Monta o produtor de e-mails da API. O provider fica de fora de propósito:
 * a API só enfileira; o worker é quem envia pelo Resend.
 */
export const makeNotificationRuntime = (input: {
  readonly config: AppConfig
  readonly db: Db
  readonly logger: Logger
  readonly verifierOrigins: readonly string[]
}): NotificationRuntime | null => {
  const { config } = input
  if (
    config.RESEND_API_KEY === undefined ||
    config.EMAIL_FROM === undefined ||
    config.EMAIL_PAYLOAD_ENCRYPTION_KEY === undefined
  ) {
    return null
  }

  const emailService = new EmailService({
    db: input.db,
    provider: null,
    from: config.EMAIL_FROM,
    ...(config.EMAIL_REPLY_TO !== undefined ? { replyTo: config.EMAIL_REPLY_TO } : {}),
    payloadEncryptionKey: config.EMAIL_PAYLOAD_ENCRYPTION_KEY,
    logger: input.logger,
  })

  return {
    emailService,
    dispatcher: new NotificationDispatcher({
      db: input.db,
      emailService,
      appBaseUrl: config.EMAIL_APP_BASE_URL ?? input.verifierOrigins[0] ?? 'http://localhost:5174',
      ...(config.EMAIL_REPLY_TO !== undefined ? { supportEmail: config.EMAIL_REPLY_TO } : {}),
      logger: input.logger,
    }),
  }
}
