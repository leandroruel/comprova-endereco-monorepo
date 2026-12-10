import { sql } from 'drizzle-orm'
import type { DbTx } from './client.js'

export type WalletMicros = number | bigint

const requireMicros = (value: WalletMicros, allowZero = false): bigint => {
  const parsed = BigInt(value)
  if ((!allowZero && parsed <= 0n) || (allowZero && parsed < 0n)) {
    throw new Error('amountMicros must be positive')
  }
  return parsed
}

const micros = (value: number | string | bigint | null): bigint => BigInt(value ?? 0)
const jsonMetadata = (metadata: Record<string, unknown>): string =>
  JSON.stringify(metadata, (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value))

/** Resultado de uma operação de débito na wallet. */
export interface WalletDebitResult {
  readonly entryId: bigint
  readonly availableBalanceMicros: bigint
  readonly reservedBalanceMicros: bigint
}

/**
 * Resultado de uma tentativa de débito por conclusão de validação.
 *
 * O débito é contábil e best-effort: a validação já foi concluída quando ele
 * roda, então uma wallet ausente ou saldo insuficiente NÃO pode abortar a
 * transação (o que devolveria 500 e deixaria a validação persistida sem
 * resposta). Nesses casos o uso continua registrado em `usage_billing_unit`
 * para cobrança posterior; o ledger nunca fica negativo.
 */
export type WalletDebitOutcome =
  | ({ readonly status: 'debited' } & WalletDebitResult)
  | ({ readonly status: 'replayed' } & WalletDebitResult)
  | { readonly status: 'skipped'; readonly reason: 'no_wallet' | 'insufficient_balance' }

/** Resultado de uma operação de crédito na wallet. */
export interface WalletCreditResult {
  readonly entryId: bigint
  readonly availableBalanceMicros: bigint
  readonly reservedBalanceMicros: bigint
}

/**
 * Débita a wallet do tenant. Chama a função SQL `wallet_debit` que:
 * - Adquire lock na wallet (ROW EXCLUSIVE)
 * - Verifica idempotência pela `idempotency_key`
 * - Verifica saldo suficiente
 * - Atualiza saldo disponível
 * - Insere entrada no ledger
 * - Retorna o saldo após a operação
 *
 * @param tx Transação já com contexto de tenant (`withTenant`)
 * @param amountMicros Valor em micros (sempre positivo)
 * @param validationId ID da validação que originou o débito
 * @param idempotencyKey Chave de idempotência (canônica: `validation:<validationId>`)
 * @returns Resultado discriminado: debitado, replay idempotente ou ignorado
 */
export const debitWalletForValidation = async (
  tx: DbTx,
  amountMicros: WalletMicros,
  validationId: string,
  idempotencyKey: string,
): Promise<WalletDebitOutcome> => {
  const amount = requireMicros(amountMicros)

  const rows = await tx.execute(sql`
    SELECT *
    FROM wallet_debit(
      app_tenant_id(),
      ${amount}::bigint,
      'validation'::text,
      ${validationId}::uuid,
      'system'::text,
      'validation completed'::text,
      ${idempotencyKey}::text,
      '{}'::jsonb
    )
  `)

  const row = rows[0] as
    | {
        status: string
        entry_id: number | null
        available_balance_micros: number | null
        reserved_balance_micros: number | null
        reason: string | null
      }
    | undefined

  // A função SQL sempre retorna uma linha (debited, replayed, ou skipped)
  if (!row) {
    throw new Error('wallet_debit returned no rows')
  }

  // entry_id NULL indica replay ou skipped
  if (row.entry_id === null) {
    if (row.status === 'replayed') {
      // Replay inclui os saldos atuais
      return {
        status: 'replayed',
        entryId: 0n, // não aplicável para replay
        availableBalanceMicros: micros(row.available_balance_micros),
        reservedBalanceMicros: micros(row.reserved_balance_micros),
      }
    }
    if (row.status === 'skipped') {
      return { status: 'skipped', reason: row.reason as 'no_wallet' | 'insufficient_balance' }
    }
    throw new Error(`Unexpected wallet_debit status: ${row.status}`)
  }

  // Debitado com sucesso
  return {
    status: 'debited',
    entryId: micros(row.entry_id),
    availableBalanceMicros: micros(row.available_balance_micros),
    reservedBalanceMicros: micros(row.reserved_balance_micros),
  }
}

/**
 * Credita a wallet do tenant. Chama a função SQL `wallet_credit`.
 *
 * @param tx Transação já com contexto de tenant (`withTenant`)
 * @param amountMicros Valor em micros (sempre positivo)
 * @param referenceType Tipo de referência (ex: 'payment', 'adjustment')
 * @param referenceId ID da referência
 * @param actor Quem realizou a operação
 * @param reason Justificativa
 * @param idempotencyKey Chave de idempotência
 * @returns Saldo após crédito ou null se replay (idempotência)
 */
export const creditWallet = async (
  tx: DbTx,
  amountMicros: WalletMicros,
  referenceType: string,
  referenceId: string,
  actor: string,
  reason: string,
  idempotencyKey: string,
  currency = 'BRL',
): Promise<WalletCreditResult | null> => {
  const amount = requireMicros(amountMicros)

  const rows = await tx.execute(sql`
    SELECT *
    FROM wallet_credit(
      app_tenant_id(),
      ${amount}::bigint,
      ${referenceType}::text,
      ${referenceId}::uuid,
      ${actor}::text,
      ${reason}::text,
      ${idempotencyKey}::text,
      '{}'::jsonb,
      ${currency}::text
    )
  `)

  const row = rows[0] as
    { entry_id: number; available_balance_micros: number; reserved_balance_micros: number } | undefined

  if (!row) {
    return null
  }

  return {
    entryId: micros(row.entry_id),
    availableBalanceMicros: micros(row.available_balance_micros),
    reservedBalanceMicros: micros(row.reserved_balance_micros),
  }
}

/** Motivos de uma operação financeira de consumo não aplicada. */
export type ConsumptionWalletSkipReason =
  | 'no_wallet'
  | 'insufficient_balance'
  | 'already_captured'
  | 'not_reserved'
  | 'amount_mismatch'
  | 'insufficient_reserved'
  | 'currency_mismatch'
  | 'idempotency_mismatch'

/** Resultado de uma operação financeira de reserva de consumo. */
export type ConsumptionWalletOutcome =
  | {
      readonly status: 'reserved' | 'captured' | 'released' | 'replayed'
      readonly entryId: bigint | null
      readonly availableBalanceMicros: bigint
      readonly reservedBalanceMicros: bigint
    }
  | { readonly status: 'skipped'; readonly reason: ConsumptionWalletSkipReason }

type ConsumptionWalletFunction =
  'wallet_reserve_consumption' | 'wallet_capture_consumption' | 'wallet_release_consumption'

/**
 * Chama uma das funções SQL de operação financeira de consumo.
 *
 * As funções são SECURITY DEFINER, validam o tenant da sessão e são
 * idempotentes por `idempotencyKey`. Elas devolvem `skipped` (em vez de
 * levantar exceção) quando a operação não pode ser aplicada, mantendo a
 * transação do chamador utilizável.
 */
const callConsumptionWallet = async (
  tx: DbTx,
  fn: ConsumptionWalletFunction,
  params: {
    readonly amountMicros: WalletMicros
    readonly walletReferenceId: string
    readonly currency: string
    readonly actor: string
    readonly reason: string
    readonly idempotencyKey: string
    readonly metadata?: Record<string, unknown>
  },
): Promise<ConsumptionWalletOutcome> => {
  const amount = requireMicros(params.amountMicros)
  if (!/^[A-Z]{3}$/.test(params.currency)) throw new Error('currency must be an ISO 4217 uppercase code')

  const rows = await tx.execute(sql`
    SELECT *
    FROM ${sql.raw(fn)}(
      app_tenant_id(),
      ${amount}::bigint,
      ${params.walletReferenceId}::uuid,
      ${params.actor}::text,
      ${params.reason}::text,
      ${params.idempotencyKey}::text,
      ${jsonMetadata(params.metadata ?? {})}::jsonb,
      ${params.currency}::text
    )
  `)

  const row = rows[0] as
    | {
        status: string
        entry_id: number | null
        available_balance_micros: number | null
        reserved_balance_micros: number | null
        reason: string | null
      }
    | undefined

  if (!row) {
    throw new Error(`${fn} returned no rows`)
  }

  if (row.status === 'skipped') {
    return { status: 'skipped', reason: row.reason as ConsumptionWalletSkipReason }
  }

  if (
    row.status !== 'reserved' &&
    row.status !== 'captured' &&
    row.status !== 'released' &&
    row.status !== 'replayed'
  ) {
    throw new Error(`Unexpected ${fn} status: ${row.status}`)
  }

  return {
    status: row.status,
    entryId: row.entry_id === null ? null : micros(row.entry_id),
    availableBalanceMicros: micros(row.available_balance_micros),
    reservedBalanceMicros: micros(row.reserved_balance_micros),
  }
}

/** Reserva fundos de uma unidade de excedente antes da execução. */
export const reserveConsumptionWallet = async (
  tx: DbTx,
  params: {
    readonly amountMicros: WalletMicros
    readonly walletReferenceId: string
    readonly currency: string
    readonly idempotencyKey: string
    readonly reason: string
    readonly metadata?: Record<string, unknown>
  },
): Promise<ConsumptionWalletOutcome> =>
  callConsumptionWallet(tx, 'wallet_reserve_consumption', { ...params, actor: 'system' })

/** Captura (débito definitivo) os fundos reservados por uma reserva. */
export const captureConsumptionWallet = async (
  tx: DbTx,
  params: {
    readonly amountMicros: WalletMicros
    readonly walletReferenceId: string
    readonly currency: string
    readonly idempotencyKey: string
    readonly reason: string
    readonly metadata?: Record<string, unknown>
  },
): Promise<ConsumptionWalletOutcome> =>
  callConsumptionWallet(tx, 'wallet_capture_consumption', { ...params, actor: 'system' })

/** Libera os fundos reservados por uma reserva, sem débito definitivo. */
export const releaseConsumptionWallet = async (
  tx: DbTx,
  params: {
    readonly amountMicros: WalletMicros
    readonly walletReferenceId: string
    readonly currency: string
    readonly idempotencyKey: string
    readonly reason: string
    readonly metadata?: Record<string, unknown>
  },
): Promise<ConsumptionWalletOutcome> =>
  callConsumptionWallet(tx, 'wallet_release_consumption', { ...params, actor: 'system' })

export type WalletAdminAdjustOutcome =
  | {
      readonly status: 'adjusted' | 'replayed'
      readonly entryId: bigint
      readonly availableBalanceMicros: bigint
      readonly reservedBalanceMicros: bigint
    }
  | {
      readonly status: 'skipped'
      readonly reason:
        | 'no_wallet'
        | 'insufficient_balance'
        | 'idempotency_mismatch'
        | 'currency_mismatch'
        | 'balance_overflow'
    }

/**
 * Aplica um ajuste administrativo idempotente. O valor pode ser positivo ou
 * negativo; a justificativa e o ator são obrigatórios também no banco.
 */
export const adjustWallet = async (
  tx: DbTx,
  params: {
    readonly amountMicros: WalletMicros
    readonly referenceId: string
    readonly currency: string
    readonly actor: string
    readonly reason: string
    readonly idempotencyKey: string
    readonly metadata?: Record<string, unknown>
  },
): Promise<WalletAdminAdjustOutcome> => {
  const amount = BigInt(params.amountMicros)
  if (amount === 0n) throw new Error('amountMicros must be non-zero')
  if (!/^[A-Z]{3}$/.test(params.currency)) throw new Error('currency must be an ISO 4217 uppercase code')

  const rows = await tx.execute(sql`
    SELECT *
    FROM wallet_admin_adjust(
      app_tenant_id(),
      ${amount}::bigint,
      ${params.referenceId}::uuid,
      ${params.actor}::text,
      ${params.reason}::text,
      ${params.idempotencyKey}::text,
      ${jsonMetadata(params.metadata ?? {})}::jsonb,
      ${params.currency}::text
    )
  `)
  const row = rows[0] as
    | {
        status: string
        entry_id: number | null
        available_balance_micros: number | null
        reserved_balance_micros: number | null
        reason: string | null
      }
    | undefined
  if (!row) throw new Error('wallet_admin_adjust returned no rows')
  if (row.status === 'skipped') {
    return {
      status: 'skipped',
      reason: row.reason as
        | 'no_wallet'
        | 'insufficient_balance'
        | 'idempotency_mismatch'
        | 'currency_mismatch'
        | 'balance_overflow',
    }
  }
  if (row.status !== 'adjusted' && row.status !== 'replayed') {
    throw new Error(`Unexpected wallet_admin_adjust status: ${row.status}`)
  }
  return {
    status: row.status,
    entryId: micros(row.entry_id),
    availableBalanceMicros: micros(row.available_balance_micros),
    reservedBalanceMicros: micros(row.reserved_balance_micros),
  }
}

/** Entrada de ledger financeiro pronta para apresentação. */
export interface WalletLedgerEntry {
  readonly entryId: bigint
  readonly entryType: 'credit' | 'debit' | 'reservation' | 'release' | 'adjustment'
  readonly amountMicros: bigint
  readonly balanceAfterMicros: bigint
  readonly reservedAfterMicros: bigint
  readonly currency: string
  readonly referenceType: string | null
  readonly referenceId: string | null
  readonly idempotencyKey: string | null
  readonly actor: string
  readonly reason: string | null
  readonly metadata: Record<string, unknown>
  readonly createdAt: Date
}

export interface ListWalletLedgerOptions {
  readonly limit: number
  readonly offset: number
  readonly entryType?: string
  readonly referenceType?: string
}

/** Lista o histórico financeiro do tenant, mais recente primeiro. */
export const listWalletLedger = async (
  tx: DbTx,
  options: ListWalletLedgerOptions,
): Promise<readonly WalletLedgerEntry[]> => {
  const limit = Math.min(Math.max(options.limit, 1), 100)
  const offset = Math.max(options.offset, 0)
  const entryType = options.entryType ?? null
  const referenceType = options.referenceType ?? null

  const rows = await tx.execute(sql`
    SELECT entry_id, entry_type, amount_micros, balance_after_micros, reserved_after_micros,
           currency, reference_type, reference_id, idempotency_key, actor, reason, metadata, created_at
    FROM wallet_ledger
    WHERE tenant_id = app_tenant_id()
      AND (${entryType}::text IS NULL OR entry_type = ${entryType}::text)
      AND (${referenceType}::text IS NULL OR reference_type = ${referenceType}::text)
    ORDER BY entry_id DESC
    LIMIT ${limit} OFFSET ${offset}
  `)

  return rows.map((raw) => {
    const row = raw as {
      entry_id: number | string
      entry_type: WalletLedgerEntry['entryType']
      amount_micros: number | string
      balance_after_micros: number | string
      reserved_after_micros: number | string
      currency: string
      reference_type: string | null
      reference_id: string | null
      idempotency_key: string | null
      actor: string
      reason: string | null
      metadata: Record<string, unknown> | null
      created_at: Date
    }
    return {
      entryId: micros(row.entry_id),
      entryType: row.entry_type,
      amountMicros: micros(row.amount_micros),
      balanceAfterMicros: micros(row.balance_after_micros),
      reservedAfterMicros: micros(row.reserved_after_micros),
      currency: row.currency,
      referenceType: row.reference_type,
      referenceId: row.reference_id,
      idempotencyKey: row.idempotency_key,
      actor: row.actor,
      reason: row.reason,
      metadata: row.metadata ?? {},
      createdAt: row.created_at,
    }
  })
}

/**
 * Obtém o saldo atual da wallet do tenant.
 */
export interface WalletBalance {
  readonly availableBalanceMicros: bigint
  readonly reservedBalanceMicros: bigint
  readonly totalBalanceMicros: bigint
  readonly currency: string
  readonly version: number
  readonly updatedAt: Date
}

export const getWalletBalance = async (tx: DbTx): Promise<WalletBalance | null> => {
  const rows = await tx.execute(sql`
    SELECT available_balance, reserved_balance, (available_balance + reserved_balance) AS total_balance, currency, version, updated_at
    FROM wallet_balance
    WHERE tenant_id = app_tenant_id()
    LIMIT 1
  `)

  const row = rows[0] as
    | {
        available_balance: number
        reserved_balance: number
        total_balance: number | string
        currency: string
        version: number
        updated_at: Date
      }
    | undefined

  if (!row) return null

  return {
    availableBalanceMicros: micros(row.available_balance),
    reservedBalanceMicros: micros(row.reserved_balance),
    totalBalanceMicros: micros(row.total_balance),
    currency: row.currency,
    version: Number(row.version),
    updatedAt: row.updated_at,
  }
}
