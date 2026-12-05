import type { ComponentType } from 'react'
import type { ZodType } from 'zod'

/** Contrato fechado de templates. Uma chave nova exige layout + registry + teste. */
export const EMAIL_TEMPLATE_KEYS = [
  'organization-invitation',
  'account-activation',
  'onboarding-completed',
  'payment-action-required',
  'subscription-activated',
  'payment-failed',
  'subscription-cancelled',
  'plan-changed',
] as const

export type EmailTemplateKey = (typeof EMAIL_TEMPLATE_KEYS)[number]

export interface EmailRecipient {
  readonly email: string
  readonly name?: string | null
}

export interface EmailTemplateDefinition<TData> {
  readonly component: ComponentType<TData>
  readonly schema: ZodType<TData>
  readonly subject: (data: TData) => string
  /**
   * Campos que jamais podem ir para o `payload` em texto puro. O serviço os
   * move para o bloco cifrado antes de persistir.
   */
  readonly sensitiveKeys: readonly string[]
  /** Dados representativos para preview/testes, sem envio real. */
  readonly preview: TData
}

export interface EmailEvent {
  readonly templateKey: EmailTemplateKey
  readonly recipient: EmailRecipient
  /** Dados de apresentação; nunca inclua tokens/links sensíveis aqui. */
  readonly data: Record<string, unknown>
  /** Dados sensíveis (links com token) cifrados antes da persistência. */
  readonly sensitive?: Record<string, string>
  /** Chave de idempotência do evento de domínio. */
  readonly idempotencyKey: string
  readonly tenantId?: string | null
  readonly maxAttempts?: number
}

export interface RenderedEmail {
  readonly subject: string
  readonly html: string
  readonly text: string
}

export interface EmailSendInput {
  readonly to: EmailRecipient
  readonly from: string
  readonly replyTo?: string
  readonly subject: string
  readonly html: string
  readonly text: string
  readonly idempotencyKey: string
}

export interface EmailSendResult {
  readonly providerMessageId: string
}

/**
 * Contrato interno de entrega. A aplicação depende dele, nunca do SDK do
 * provedor diretamente.
 */
export interface EmailProvider {
  readonly name: string
  send(input: EmailSendInput): Promise<EmailSendResult>
}

/**
 * Falha estruturada do provedor. `retryable` decide se a fila agenda nova
 * tentativa ou encerra o envio como falha permanente.
 */
export class EmailSendError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly statusCode?: number,
  ) {
    super(message)
    this.name = 'EmailSendError'
  }
}
