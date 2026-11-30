import { PROBLEM_CONTENT_TYPE, problem } from '@comprova/contracts'
import { isBillingError } from '@comprova/billing-core'
import type { FastifyBaseLogger, FastifyReply } from 'fastify'

/**
 * Mapeia erros de domínio do billing/catálogo para Problem Details.
 *
 * O domínio (`BillingError`) classifica o erro sem que a camada HTTP precise
 * inspecionar mensagens de banco/provider:
 *   validation → 400, not_found → 404, conflict → 409, provider → 502.
 * Erros desconhecidos continuam subindo para o handler global (500).
 */
const STATUS_BY_KIND = {
  validation: 400,
  not_found: 404,
  conflict: 409,
  provider: 502,
} as const

const CODE_BY_KIND = {
  validation: 'VALIDATION_ERROR',
  not_found: 'NOT_FOUND',
  conflict: 'CONFLICT',
  provider: 'BILLING_PROVIDER_ERROR',
} as const

export const sendBillingError = (
  reply: FastifyReply,
  error: unknown,
  log: FastifyBaseLogger,
  context: string,
): FastifyReply => {
  if (!isBillingError(error)) throw error

  const status = STATUS_BY_KIND[error.kind]
  const code = CODE_BY_KIND[error.kind]
  log.warn({ err: error.message, kind: error.kind }, context)

  return reply
    .code(status)
    .type(PROBLEM_CONTENT_TYPE)
    .send(problem(status, code, error.message))
}
