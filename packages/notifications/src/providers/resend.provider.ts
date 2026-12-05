import { Resend } from 'resend'
import {
  EmailSendError,
  type EmailProvider,
  type EmailSendInput,
  type EmailSendResult,
} from '../types/email.types'

/**
 * Códigos do Resend que indicam falha temporária. Rate limit e erros internos
 * podem ser repetidos; erros de validação, autenticação e endereço inválido
 * são permanentes e não devem consumir tentativas da fila.
 */
const RETRYABLE_CODES = new Set([
  'rate_limit_exceeded',
  'application_error',
  'internal_server_error',
  'concurrent_idempotent_requests',
  'invalid_idempotent_request',
])

const isRetryable = (code: string | undefined, statusCode: number | null | undefined): boolean => {
  if (code !== undefined && RETRYABLE_CODES.has(code)) return true
  if (statusCode === null || statusCode === undefined) return true
  return statusCode === 408 || statusCode === 429 || statusCode >= 500
}

export interface ResendEmailProviderOptions {
  readonly apiKey: string
  readonly baseUrl?: string
}

/**
 * Adaptador do SDK oficial do Resend. Nenhuma parte da aplicação importa o
 * SDK diretamente: o contrato `EmailProvider` é a fronteira.
 */
export class ResendEmailProvider implements EmailProvider {
  readonly name = 'resend'
  private readonly client: Resend

  constructor(options: ResendEmailProviderOptions) {
    this.client = new Resend(
      options.apiKey,
      options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : undefined,
    )
  }

  async send(input: EmailSendInput): Promise<EmailSendResult> {
    const to = input.to.name ? `${input.to.name} <${input.to.email}>` : input.to.email

    let response: Awaited<ReturnType<Resend['emails']['send']>>
    try {
      response = await this.client.emails.send(
        {
          from: input.from,
          to,
          subject: input.subject,
          html: input.html,
          text: input.text,
          ...(input.replyTo !== undefined ? { replyTo: input.replyTo } : {}),
        },
        // O Resend deduplica reenvios dentro da janela de idempotência. A
        // chave é a mesma da linha da fila, então um retry nunca duplica.
        { idempotencyKey: input.idempotencyKey },
      )
    } catch (error) {
      // Falha de rede/timeout: o resultado é incerto, então a fila tenta de
      // novo. O Resend deduplica pelo idempotencyKey.
      throw new EmailSendError(error instanceof Error ? error.message : String(error), true)
    }

    if (response.error) {
      throw new EmailSendError(
        response.error.message,
        isRetryable(response.error.name, response.error.statusCode),
        response.error.statusCode ?? undefined,
      )
    }
    if (!response.data?.id) {
      throw new EmailSendError('resend returned no message id', false)
    }

    return { providerMessageId: response.data.id }
  }
}
