/**
 * Erros de domínio do billing/catálogo.
 *
 * A camada HTTP mapeia `kind` para o status apropriado (400/404/409/502) sem
 * inspecionar mensagens de erro do banco ou do provider.
 */

export type BillingErrorKind = 'validation' | 'not_found' | 'conflict' | 'provider'

export class BillingError extends Error {
  constructor(
    readonly kind: BillingErrorKind,
    message: string,
  ) {
    super(message)
    this.name = 'BillingError'
  }
}

export const isBillingError = (error: unknown): error is BillingError => error instanceof BillingError

/** Violação de unicidade do Postgres (`23505`), inclusive dentro do DrizzleQueryError. */
export const isUniqueViolation = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false
  const cause = (error as { readonly cause?: unknown }).cause
  return (
    typeof cause === 'object' &&
    cause !== null &&
    (cause as { readonly code?: unknown }).code === '23505'
  )
}
