import type { Logger } from '@comprova/observability'
import type { EmailService, ProcessDueResult } from '../services/email.service'

export const DEFAULT_EMAIL_POLL_INTERVAL_MS = 5_000

/**
 * Um tick do consumidor da fila. Exportado para testes e para o worker
 * encaixar no ciclo de vida existente (`startLoop`).
 */
export const emailTick = async (
  emailService: EmailService,
  logger: Logger,
  batchSize = 10,
): Promise<ProcessDueResult> => {
  const result = await emailService.processDue(batchSize)
  if (result.claimed > 0) {
    logger.info(
      {
        event: 'email.processor_tick',
        claimed: result.claimed,
        sent: result.sent,
        retried: result.retried,
        failed: result.failed,
      },
      'email processor tick completed',
    )
  }
  return result
}

/**
 * Loop autônomo para quem não tem um agendador próprio (ex.: execução
 * standalone). O worker principal usa `startLoop` com `emailTick`.
 */
export const startEmailProcessorLoop = (
  emailService: EmailService,
  logger: Logger,
  intervalMs = DEFAULT_EMAIL_POLL_INTERVAL_MS,
): (() => Promise<void>) => {
  let inFlight: Promise<void> | null = null
  let stopped = false

  const timer = setInterval(() => {
    if (stopped || inFlight !== null) return
    inFlight = emailTick(emailService, logger)
      .then(() => undefined)
      .catch((error: unknown) => {
        logger.error(
          {
            event: 'email.processor_tick_failed',
            error_message: error instanceof Error ? error.message : String(error),
          },
          'email processor tick failed',
        )
      })
      .finally(() => {
        inFlight = null
      })
  }, intervalMs)

  return async () => {
    stopped = true
    clearInterval(timer)
    await inFlight
  }
}
