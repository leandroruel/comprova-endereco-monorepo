/**
 * Recarga pré-paga da wallet via provider (Stripe Checkout).
 *
 * Fluxo:
 *   1. `createRecharge` persiste a intenção (valor/moeda congelados) e cria a
 *      Checkout Session no provider, com idempotência por tenant+chave.
 *   2. `handleProviderEvent` aplica eventos do provedor. O crédito só ocorre
 *      com pagamento confirmado (`checkout.session.async_payment_succeeded`,
 *      `checkout.session.completed` pago ou `payment_intent.succeeded`).
 *   3. `syncRecharge` recupera o estado no provedor (reconciliação agendada ou
 *      manual) e aplica o MESMO caminho idempotente de crédito/compensação.
 *
 * Regras financeiras:
 *   - Nenhum crédito na criação da sessão, no redirect do cliente ou por
 *     informação do frontend.
 *   - Crédito via `wallet_credit` (valor, moeda e referência validados no SQL).
 *   - Reembolsos/chargebacks NUNCA editam o ledger: geram lançamentos
 *     compensatórios (`wallet_admin_adjust` negativo) com chave própria.
 *   - Compensação nunca deixa o saldo negativo: se já foi consumido, fica
 *     `insufficient_balance` e a reconciliação tenta novamente depois.
 */

import { randomUUID } from 'node:crypto'
import type { Db, DbTx } from '@comprova/db'
import * as t from '@comprova/db'
import {
  adjustWallet,
  and,
  creditWallet,
  desc,
  eq,
  getWalletBalance,
  isNull,
  sql,
  withTenant,
} from '@comprova/db'
import type { Logger, Metrics } from '@comprova/observability'
import { isValidAmountForCurrency, providerAmountToMicros } from './currency.js'
import type { NormalizedWebhookEvent, ProviderRechargeCheckout } from './provider.js'
import type { ProviderRegistry } from './provider-registry.js'

export const RECHARGE_MIN_MICROS = 100_000_000n
export const RECHARGE_MAX_MICROS = 1_000_000_000_000n

export type RechargeStatus = t.WalletRecharge['status']

export class RechargeError extends Error {
  constructor(
    readonly code:
      | 'INVALID_AMOUNT'
      | 'INVALID_CURRENCY'
      | 'IDEMPOTENCY_MISMATCH'
      | 'WALLET_CURRENCY_MISMATCH'
      | 'RECHARGE_NOT_FOUND'
      | 'PROVIDER_ERROR',
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'RechargeError'
  }
}

export interface RechargeView {
  readonly rechargeId: string
  readonly status: RechargeStatus
  readonly amountMicros: string
  readonly currency: string
  readonly checkoutUrl: string | null
  readonly refundedMicros: string
  readonly disputedMicros: string
  readonly compensatedMicros: string
  readonly compensationStatus: t.WalletRecharge['compensationStatus']
  readonly disputeStatus: t.WalletRecharge['disputeStatus']
  readonly failureReason: string | null
  readonly createdAt: string
  readonly confirmedAt: string | null
  readonly canceledAt: string | null
}

export interface RechargeServiceDeps {
  readonly db: Db
  /**
   * Pool administrativo, necessário para localizar recargas por referência do
   * provedor (o tenant só é conhecido depois da leitura, e a tabela tem RLS).
   * No worker de reconciliação, use o mesmo pool admin em `db` e `adminDb`.
   */
  readonly adminDb?: Db
  readonly providerRegistry: ProviderRegistry
  readonly logger?: Logger
  readonly metrics?: Pick<Metrics, 'billingRecharges'>
}

const centsToMicros = (cents: number, currency: string): bigint => providerAmountToMicros(cents, currency)

const present = (row: t.WalletRecharge): RechargeView => ({
  rechargeId: row.rechargeId,
  status: row.status,
  amountMicros: row.amountMicros.toString(),
  currency: row.currency,
  checkoutUrl: row.checkoutUrl,
  refundedMicros: row.refundedMicros.toString(),
  disputedMicros: row.disputedMicros.toString(),
  compensatedMicros: row.compensatedMicros.toString(),
  compensationStatus: row.compensationStatus,
  disputeStatus: row.disputeStatus,
  failureReason: row.failureReason,
  createdAt: row.createdAt.toISOString(),
  confirmedAt: row.confirmedAt?.toISOString() ?? null,
  canceledAt: row.canceledAt?.toISOString() ?? null,
})

export const makeRechargeService = (deps: RechargeServiceDeps) => {
  const { db, providerRegistry } = deps

  const observe = (
    outcome: string,
    fields: Record<string, unknown> = {},
    level: 'info' | 'warn' | 'error' = 'info',
  ) => {
    deps.metrics?.billingRecharges.labels(outcome).inc()
    deps.logger?.[level]({ event: 'billing.recharge', outcome, ...fields }, `billing recharge: ${outcome}`)
  }

  const lockTenant = async (c: DbTx, tenantId: string): Promise<void> => {
    await c.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId.toLowerCase()}::text, 0))`)
  }

  const findById = async (
    c: DbTx,
    tenantId: string,
    rechargeId: string,
  ): Promise<t.WalletRecharge | undefined> => {
    const [row] = await c
      .select()
      .from(t.walletRecharge)
      .where(and(eq(t.walletRecharge.tenantId, tenantId), eq(t.walletRecharge.rechargeId, rechargeId)))
      .limit(1)
      .for('update')
    return row
  }

  const isStale = (row: t.WalletRecharge, eventAt: Date | undefined, kind: 'payment' | 'refund'): boolean => {
    if (eventAt === undefined) return false
    const watermark = kind === 'refund' ? row.refundUpdatedAt : row.providerUpdatedAt
    return watermark !== null && eventAt.getTime() < watermark.getTime()
  }

  // ---------------------------------------------------------------------------
  // Criação
  // ---------------------------------------------------------------------------

  const createRecharge = async (input: {
    readonly tenantId: string
    readonly amountMicros: bigint
    readonly currency: string
    readonly idempotencyKey: string
    readonly successUrl: string
    readonly cancelUrl: string
    readonly actor: string
  }): Promise<RechargeView> => {
    const amount = input.amountMicros
    if (
      amount < RECHARGE_MIN_MICROS ||
      amount > RECHARGE_MAX_MICROS ||
      !isValidAmountForCurrency(amount, input.currency)
    ) {
      throw new RechargeError(
        'INVALID_AMOUNT',
        `O valor deve ser múltiplo de 0,01 entre ${RECHARGE_MIN_MICROS} e ${RECHARGE_MAX_MICROS} micros`,
        400,
      )
    }
    if (!/^[A-Z]{3}$/.test(input.currency)) {
      throw new RechargeError('INVALID_CURRENCY', 'Moeda deve ser um código ISO 4217 em maiúsculas', 400)
    }

    const rechargeId = randomUUID()
    const row = await withTenant(db, input.tenantId, async (tx) => {
      await lockTenant(tx, input.tenantId)
      const [existing] = await tx
        .select()
        .from(t.walletRecharge)
        .where(
          and(
            eq(t.walletRecharge.tenantId, input.tenantId),
            eq(t.walletRecharge.idempotencyKey, input.idempotencyKey),
          ),
        )
        .limit(1)
        .for('update')
      if (existing) {
        if (existing.amountMicros !== amount || existing.currency !== input.currency) {
          throw new RechargeError(
            'IDEMPOTENCY_MISMATCH',
            'A chave de idempotência já foi usada com outro valor ou moeda',
            409,
          )
        }
        return existing
      }

      const wallet = await getWalletBalance(tx)
      if (wallet && wallet.currency !== input.currency) {
        throw new RechargeError(
          'WALLET_CURRENCY_MISMATCH',
          'A moeda da recarga difere da moeda da wallet',
          409,
        )
      }

      const [inserted] = await tx
        .insert(t.walletRecharge)
        .values({
          rechargeId,
          tenantId: input.tenantId,
          amountMicros: amount,
          currency: input.currency,
          status: 'pending',
          idempotencyKey: input.idempotencyKey,
          creditIdempotencyKey: `recharge-credit:${rechargeId}`,
          successUrl: input.successUrl,
          cancelUrl: input.cancelUrl,
        })
        .returning()
      if (!inserted) throw new RechargeError('PROVIDER_ERROR', 'Não foi possível registrar a recarga', 500)
      observe('created', { tenantId: input.tenantId, rechargeId })
      return inserted
    })

    if (row.providerCheckoutSessionId) {
      return present(row)
    }

    // Chamada ao provider fora de transação, com chave estável por recarga:
    // retry da mesma operação devolve a mesma sessão no Stripe.
    let checkout: ProviderRechargeCheckout
    try {
      checkout = await providerRegistry.get('stripe').createRechargeCheckout({
        rechargeId: row.rechargeId,
        tenantId: input.tenantId,
        amountMicros: row.amountMicros,
        currency: row.currency,
        successUrl: input.successUrl,
        cancelUrl: input.cancelUrl,
        idempotencyKey: `recharge:${row.rechargeId}`,
      })
    } catch (error) {
      deps.logger?.error(
        {
          event: 'billing.recharge.provider_error',
          rechargeId: row.rechargeId,
          error: error instanceof Error ? error.message : String(error),
        },
        'failed to create recharge checkout session',
      )
      await withTenant(db, input.tenantId, async (tx) => {
        await tx
          .update(t.walletRecharge)
          .set({
            status: 'failed',
            failureReason: 'falha ao criar a sessão de pagamento no provedor',
            updatedAt: new Date(),
          })
          .where(eq(t.walletRecharge.rechargeId, row.rechargeId))
      })
      observe('provider_error', { tenantId: input.tenantId, rechargeId: row.rechargeId }, 'error')
      throw new RechargeError('PROVIDER_ERROR', 'Não foi possível criar a sessão de pagamento', 502)
    }

    const updated = await withTenant(db, input.tenantId, async (tx) => {
      const [saved] = await tx
        .update(t.walletRecharge)
        .set({
          providerCheckoutSessionId: checkout.sessionId,
          providerPaymentId: checkout.paymentIntentId,
          providerChargeId: checkout.chargeId,
          checkoutUrl: checkout.url,
          status: 'pending',
          failureReason: null,
          providerUpdatedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(t.walletRecharge.rechargeId, row.rechargeId))
        .returning()
      return saved ?? row
    })
    return present(updated)
  }

  // ---------------------------------------------------------------------------
  // Crédito e compensações (sempre em transação tenant-scoped)
  // ---------------------------------------------------------------------------

  const confirmAndCredit = async (
    c: DbTx,
    row: t.WalletRecharge,
    refs: { paymentId?: string | null; chargeId?: string | null },
    eventAt: Date | undefined,
  ): Promise<t.WalletRecharge> => {
    if (row.creditLedgerEntryId !== null) {
      // Crédito já aplicado: apenas garante o estado e as referências.
      // 1.3: Preservar o estado de disputa durante replay/confirmação
      // Não apagar disputa aberta ao confirmar/replay
      const [replayed] = await c
        .update(t.walletRecharge)
        .set({
          status:
            row.disputeStatus === 'open' ? 'disputed' : row.refundedMicros > 0n ? row.status : 'confirmed',
          providerPaymentId: refs.paymentId ?? row.providerPaymentId,
          providerChargeId: refs.chargeId ?? row.providerChargeId,
          providerUpdatedAt: eventAt ?? row.providerUpdatedAt,
          updatedAt: new Date(),
        })
        .where(eq(t.walletRecharge.rechargeId, row.rechargeId))
        .returning()
      return replayed ?? row
    }

    if (row.status === 'canceled' || row.status === 'disputed' || row.refundedMicros > 0n) {
      // Cancelamento, disputa ou reembolso impedem novo crédito. Uma tentativa
      // FALHA anterior NÃO é terminal: o cliente pode tentar pagar de novo e um
      // sucesso verificado pelo provedor precisa ser aceito.
      observe('credit_skipped_terminal', { rechargeId: row.rechargeId, status: row.status }, 'warn')
      return row
    }

    const credited = await creditWallet(
      c,
      row.amountMicros,
      'payment',
      row.rechargeId,
      'stripe:webhook',
      `Recarga de créditos ${row.rechargeId}`,
      row.creditIdempotencyKey,
      row.currency,
    )
    if (!credited) {
      throw new RechargeError('PROVIDER_ERROR', 'O crédito da recarga não foi registrado', 500)
    }

    const [updated] = await c
      .update(t.walletRecharge)
      .set({
        status: 'confirmed',
        creditLedgerEntryId: credited.entryId,
        confirmedAt: row.confirmedAt ?? new Date(),
        providerPaymentId: refs.paymentId ?? row.providerPaymentId,
        providerChargeId: refs.chargeId ?? row.providerChargeId,
        failureReason: null,
        providerUpdatedAt: eventAt ?? row.providerUpdatedAt,
        updatedAt: new Date(),
      })
      .where(eq(t.walletRecharge.rechargeId, row.rechargeId))
      .returning()
    observe('credited', {
      tenantId: row.tenantId,
      rechargeId: row.rechargeId,
      entryId: credited.entryId.toString(),
    })
    return updated ?? row
  }

  const compensate = async (
    c: DbTx,
    row: t.WalletRecharge,
    params: { readonly deltaMicros: bigint; readonly key: string; readonly reason: string },
  ): Promise<{ readonly status: t.WalletRecharge['compensationStatus']; readonly applied: bigint }> => {
    if (params.deltaMicros <= 0n) return { status: row.compensationStatus, applied: 0n }
    const result = await adjustWallet(c, {
      amountMicros: -params.deltaMicros,
      referenceId: row.rechargeId,
      currency: row.currency,
      actor: 'stripe:webhook',
      reason: params.reason,
      idempotencyKey: params.key,
      metadata: { action: 'wallet.recharge_compensation', recharge_id: row.rechargeId },
    })
    if (result.status === 'skipped') {
      if (result.reason === 'insufficient_balance') {
        // O saldo já foi consumido: nunca deixar negativo. A reconciliação
        // tenta compensar novamente após novas entradas de saldo.
        observe('compensation_insufficient_balance', { rechargeId: row.rechargeId }, 'warn')
        return { status: 'insufficient_balance', applied: 0n }
      }
      throw new RechargeError('PROVIDER_ERROR', `Compensação rejeitada (${result.reason})`, 409)
    }
    return { status: 'applied', applied: params.deltaMicros }
  }

  const applyRefundTotal = async (
    c: DbTx,
    row: t.WalletRecharge,
    params: {
      readonly refundedTotalMicros: bigint
      readonly disputedTotalMicros: bigint
      readonly idempotencyKey: string
      readonly eventAt: Date | undefined
      readonly reason: string
    },
  ): Promise<t.WalletRecharge> => {
    // 1.1: Não compensar uma recarga que ainda não foi creditada (refund antes do crédito)
    // Se não há crédito confirmado, não podemos compensar - apenas registramos o estado pendente
    if (row.creditLedgerEntryId === null) {
      // Reembolso antes do crédito: NUNCA debita o saldo de outras operações.
      // O crédito continua possível e a reconciliação aplica o reembolso depois,
      // pelo total acumulado no provedor.
      await c
        .update(t.walletRecharge)
        .set({
          compensationStatus: 'pending',
          refundUpdatedAt: params.eventAt ?? row.refundUpdatedAt,
          updatedAt: new Date(),
        })
        .where(eq(t.walletRecharge.rechargeId, row.rechargeId))
      observe('refund_before_credit_ignored', { rechargeId: row.rechargeId }, 'warn')
      return row
    }

    // 1.2: Impedir compensações acumuladas acima do crédito original
    // O total a compensar (refund + disputa) não pode exceder o valor creditado
    const reversedTotal = params.refundedTotalMicros + params.disputedTotalMicros
    if (params.refundedTotalMicros > row.amountMicros || params.disputedTotalMicros > row.amountMicros) {
      // Divergência com o provedor: não compensa automaticamente.
      const [divergent] = await c
        .update(t.walletRecharge)
        .set({
          compensationStatus: 'pending',
          failureReason: 'reembolso ou disputa informados excedem o valor creditado',
          providerUpdatedAt: params.eventAt ?? new Date(),
          updatedAt: new Date(),
        })
        .where(eq(t.walletRecharge.rechargeId, row.rechargeId))
        .returning()
      observe('refund_exceeds_credit', { rechargeId: row.rechargeId }, 'error')
      return divergent ?? row
    }

    // 1.2: Impedir compensações acumuladas acima do crédito original
    if (reversedTotal < row.refundedMicros + row.disputedMicros) {
      // Um total lido antes de outra escrita (webhook ou outra reconciliação)
      // não pode regredir o acumulado já persistido.
      observe('refund_total_stale_ignored', { rechargeId: row.rechargeId })
      return row
    }
    const delta = params.refundedTotalMicros - row.refundedMicros
    const compensatedDelta = reversedTotal - row.compensatedMicros
    // Garantir que não ultrapasse o total creditado
    const maxCompensable = row.amountMicros
    if (row.compensatedMicros + (reversedTotal - row.compensatedMicros) > maxCompensable) {
      observe('compensation_exceeds_credit', { rechargeId: row.rechargeId }, 'error')
      return row
    }
    const compensation = await compensate(c, row, {
      deltaMicros: compensatedDelta,
      key: params.idempotencyKey,
      reason: params.reason,
    })
    const newStatus: RechargeStatus =
      params.refundedTotalMicros >= row.amountMicros ? 'refunded_full' : 'refunded_partial'
    const [updated] = await c
      .update(t.walletRecharge)
      .set({
        status: row.disputeStatus === 'lost' ? 'disputed' : newStatus,
        refundedMicros: params.refundedTotalMicros,
        disputedMicros: params.disputedTotalMicros,
        compensatedMicros: row.compensatedMicros + compensation.applied,
        compensationStatus:
          row.compensatedMicros + compensation.applied >=
          params.refundedTotalMicros + params.disputedTotalMicros
            ? 'applied'
            : compensation.status,
        failureReason: null,
        refundUpdatedAt: params.eventAt ?? row.refundUpdatedAt,
        updatedAt: new Date(),
      })
      .where(eq(t.walletRecharge.rechargeId, row.rechargeId))
      .returning()
    if (delta > 0n) observe('refund_compensated', { rechargeId: row.rechargeId, delta: delta.toString() })
    return updated ?? row
  }

  // ---------------------------------------------------------------------------
  // Eventos do provider
  // ---------------------------------------------------------------------------

  const handleProviderEvent = async (event: NormalizedWebhookEvent): Promise<boolean> => {
    const payload = (event.payload ?? {}) as Record<string, unknown>
    const metadata = (payload.metadata ?? {}) as Record<string, unknown>
    const rechargeIdFromMetadata = typeof metadata.recharge_id === 'string' ? metadata.recharge_id : undefined
    const sessionId = event.providerCheckoutSessionId
    const paymentId = event.providerPaymentId
    const isRechargeEvent =
      event.type.startsWith('checkout.session.') ||
      event.type === 'charge.refunded' ||
      event.type.startsWith('charge.dispute.') ||
      ((event.type === 'payment_intent.succeeded' || event.type === 'payment_intent.payment_failed') &&
        rechargeIdFromMetadata !== undefined)
    if (!isRechargeEvent) return false

    return handleEvent(event, payload, rechargeIdFromMetadata, sessionId, paymentId)
  }

  const handleEvent = async (
    event: NormalizedWebhookEvent,
    payload: Record<string, unknown>,
    rechargeIdFromMetadata: string | undefined,
    sessionId: string | undefined,
    paymentId: string | undefined,
  ): Promise<boolean> => {
    if (!deps.adminDb) {
      // Sem pool admin a tabela (RLS) não pode ser lida cross-tenant. Falhar o
      // processamento faz o provedor reentregar, em vez de reconhecer um
      // pagamento que não conseguimos registrar.
      throw new Error('recharge webhook handling requires adminDb')
    }
    // O tenant é descoberto pela recarga (referência do provedor), nunca por
    // dados do evento controlados pelo cliente.
    const lookup = await deps.adminDb
      .select({
        rechargeId: t.walletRecharge.rechargeId,
        tenantId: t.walletRecharge.tenantId,
      })
      .from(t.walletRecharge)
      .where(
        rechargeIdFromMetadata
          ? eq(t.walletRecharge.rechargeId, rechargeIdFromMetadata)
          : sessionId
            ? eq(t.walletRecharge.providerCheckoutSessionId, sessionId)
            : paymentId
              ? eq(t.walletRecharge.providerPaymentId, paymentId)
              : sql`false`,
      )
      .limit(1)
    const found = lookup[0]
    if (!found) return false

    return withTenant(db, found.tenantId, async (tx) => {
      await lockTenant(tx, found.tenantId)
      const row = await findById(tx, found.tenantId, found.rechargeId)
      if (!row) return false
      const eventAt = event.createdAt
      const eventKind =
        event.type === 'charge.refunded' || event.type.startsWith('charge.dispute.') ? 'refund' : 'payment'
      if (isStale(row, eventAt, eventKind)) {
        observe('stale_event_ignored', { rechargeId: row.rechargeId, type: event.type })
        return true
      }

      switch (event.type) {
        case 'checkout.session.completed': {
          const paid = payload.payment_status === 'paid'
          if (paid) {
            await confirmAndCredit(tx, row, { paymentId, chargeId: event.providerChargeId ?? null }, eventAt)
          } else {
            await tx
              .update(t.walletRecharge)
              .set({
                status: 'action_required',
                providerUpdatedAt: eventAt ?? row.providerUpdatedAt,
                updatedAt: new Date(),
              })
              .where(eq(t.walletRecharge.rechargeId, row.rechargeId))
            observe('action_required', { rechargeId: row.rechargeId })
          }
          return true
        }
        case 'checkout.session.async_payment_succeeded':
        case 'payment_intent.succeeded': {
          await confirmAndCredit(tx, row, { paymentId, chargeId: event.providerChargeId ?? null }, eventAt)
          return true
        }
        case 'checkout.session.async_payment_failed':
        case 'payment_intent.payment_failed': {
          if (row.creditLedgerEntryId === null) {
            await tx
              .update(t.walletRecharge)
              .set({
                status: 'failed',
                failureReason: 'pagamento não confirmado pelo provedor',
                providerUpdatedAt: eventAt ?? row.providerUpdatedAt,
                updatedAt: new Date(),
              })
              .where(eq(t.walletRecharge.rechargeId, row.rechargeId))
            observe('payment_failed', { rechargeId: row.rechargeId }, 'warn')
          }
          return true
        }
        case 'checkout.session.expired': {
          if (row.creditLedgerEntryId === null) {
            await tx
              .update(t.walletRecharge)
              .set({
                status: 'canceled',
                canceledAt: new Date(),
                providerUpdatedAt: eventAt ?? row.providerUpdatedAt,
                updatedAt: new Date(),
              })
              .where(eq(t.walletRecharge.rechargeId, row.rechargeId))
            observe('canceled', { rechargeId: row.rechargeId })
          }
          return true
        }
        case 'charge.refunded': {
          if (row.creditLedgerEntryId === null) {
            // Reembolso antes do crédito: NUNCA debita o saldo de outras
            // operações. O crédito continua possível e a reconciliação aplica
            // o reembolso depois, pelo total acumulado no provedor.
            await tx
              .update(t.walletRecharge)
              .set({
                compensationStatus: 'pending',
                providerUpdatedAt: eventAt ?? row.providerUpdatedAt,
                updatedAt: new Date(),
              })
              .where(eq(t.walletRecharge.rechargeId, row.rechargeId))
            observe('refund_before_credit_ignored', { rechargeId: row.rechargeId }, 'warn')
            return true
          }
          const refundedTotal = centsToMicros(Number(payload.amount_refunded ?? 0), row.currency)
          await applyRefundTotal(tx, row, {
            refundedTotalMicros: refundedTotal,
            disputedTotalMicros: row.disputedMicros,
            idempotencyKey: `recharge-refund:${row.rechargeId}:${event.providerEventId}`,
            eventAt,
            reason: 'Compensação de reembolso da recarga',
          })
          return true
        }
        case 'charge.dispute.created': {
          await tx
            .update(t.walletRecharge)
            .set({
              status: 'disputed',
              disputeStatus: 'open',
              providerUpdatedAt: eventAt ?? row.providerUpdatedAt,
              updatedAt: new Date(),
            })
            .where(eq(t.walletRecharge.rechargeId, row.rechargeId))
          observe('dispute_opened', { rechargeId: row.rechargeId }, 'warn')
          return true
        }
        case 'charge.dispute.closed': {
          const outcome = typeof payload.status === 'string' ? payload.status : ''
          await applyDisputeOutcome(tx, row, {
            outcome,
            disputedMicros: centsToMicros(Number(payload.amount ?? 0), row.currency),
            idempotencyKey: `recharge-chargeback:${row.rechargeId}:${event.providerEventId}`,
            eventAt,
          })
          return true
        }
        default:
          return false
      }
    })
  }

  /** Aplica o desfecho de uma disputa (webhook ou reconciliação).
   * 1.4: Agrega estados de disputa antes de atualizar o status.
   * Se houver qualquer disputa aberta, a recarga permanece em 'disputed'.
   * Só marca como 'confirmed' quando TODAS as disputas estão resolvidas sem perda. */
  const applyDisputeOutcome = async (
    c: DbTx,
    row: t.WalletRecharge,
    params: {
      readonly outcome: string
      readonly disputedMicros: bigint
      readonly idempotencyKey: string
      readonly eventAt: Date | undefined
    },
  ): Promise<void> => {
    const { outcome } = params
    if (outcome === 'won') {
      await c
        .update(t.walletRecharge)
        .set({
          status: row.refundedMicros > 0n ? row.status : 'confirmed',
          disputeStatus: 'won',
          providerUpdatedAt: params.eventAt ?? row.providerUpdatedAt,
          updatedAt: new Date(),
        })
        .where(eq(t.walletRecharge.rechargeId, row.rechargeId))
      observe('dispute_won', { rechargeId: row.rechargeId })
      return
    }

    if (outcome !== 'lost') {
      // `warning_closed` (inquiry) não tem impacto financeiro: preserva o
      // crédito e encerra a disputa sem compensação.
      await c
        .update(t.walletRecharge)
        .set({
          status: row.refundedMicros > 0n ? row.status : 'confirmed',
          disputeStatus: null,
          providerUpdatedAt: params.eventAt ?? row.providerUpdatedAt,
          updatedAt: new Date(),
        })
        .where(eq(t.walletRecharge.rechargeId, row.rechargeId))
      observe('dispute_closed_without_loss', { rechargeId: row.rechargeId, outcome })
      return
    }

    // Perda da disputa: compensa o VALOR da disputa (pode ser parcial), nunca
    // automaticamente o valor integral da recarga.
    const chargebackMicros = params.disputedMicros > 0n ? params.disputedMicros : row.amountMicros
    if (chargebackMicros > row.amountMicros) {
      observe('dispute_amount_exceeds_credit', { rechargeId: row.rechargeId }, 'error')
      return
    }
    await applyRefundTotal(c, row, {
      refundedTotalMicros: row.refundedMicros,
      disputedTotalMicros: chargebackMicros,
      idempotencyKey: params.idempotencyKey,
      eventAt: params.eventAt,
      reason: 'Compensação de chargeback da recarga',
    })
    await c
      .update(t.walletRecharge)
      .set({ status: 'disputed', disputeStatus: 'lost', updatedAt: new Date() })
      .where(eq(t.walletRecharge.rechargeId, row.rechargeId))
    observe('dispute_lost', { rechargeId: row.rechargeId, amount: chargebackMicros.toString() }, 'warn')
  }

  // ---------------------------------------------------------------------------
  // Reconciliação (agendada ou manual)
  // ---------------------------------------------------------------------------

  const syncRecharge = async (tenantId: string, rechargeId: string): Promise<RechargeView> => {
    let [snapshot] = await withTenant(db, tenantId, async (tx) =>
      tx
        .select()
        .from(t.walletRecharge)
        .where(and(eq(t.walletRecharge.tenantId, tenantId), eq(t.walletRecharge.rechargeId, rechargeId)))
        .limit(1),
    )
    if (!snapshot) throw new RechargeError('RECHARGE_NOT_FOUND', 'Recarga não encontrada', 404)

    const provider = providerRegistry.get('stripe')
    if (!snapshot.providerCheckoutSessionId && !snapshot.providerPaymentId) {
      // O processo parou entre persistir a intenção e criar a sessão: recupera
      // criando a sessão agora (idempotente no provedor pela mesma chave), em
      // vez de deixar a linha mais antiga travar a fila de reconciliação.
      const checkout = await provider.createRechargeCheckout({
        rechargeId: snapshot.rechargeId,
        tenantId,
        amountMicros: snapshot.amountMicros,
        currency: snapshot.currency,
        successUrl: snapshot.successUrl ?? 'https://comprova.local/wallet?recarga=sucesso',
        cancelUrl: snapshot.cancelUrl ?? 'https://comprova.local/wallet?recarga=cancelada',
        idempotencyKey: `recharge:${snapshot.rechargeId}`,
      })
      await withTenant(db, tenantId, async (tx) => {
        await tx
          .update(t.walletRecharge)
          .set({
            providerCheckoutSessionId: checkout.sessionId,
            providerPaymentId: checkout.paymentIntentId,
            providerChargeId: checkout.chargeId,
            checkoutUrl: checkout.url,
            status: 'pending',
            failureReason: null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(t.walletRecharge.rechargeId, rechargeId),
              isNull(t.walletRecharge.providerCheckoutSessionId),
            ),
          )
      })
      const refreshed = await withTenant(db, tenantId, async (tx) => {
        const [row] = await tx
          .select()
          .from(t.walletRecharge)
          .where(and(eq(t.walletRecharge.tenantId, tenantId), eq(t.walletRecharge.rechargeId, rechargeId)))
          .limit(1)
        return row
      })
      if (refreshed) snapshot = refreshed
    }

    if (snapshot.providerCheckoutSessionId) {
      const checkout = await provider.getRechargeCheckout(snapshot.providerCheckoutSessionId)
      if (checkout) {
        await withTenant(db, tenantId, async (tx) => {
          await lockTenant(tx, tenantId)
          const row = await findById(tx, tenantId, rechargeId)
          if (!row) return
          if (checkout.paymentStatus === 'paid') {
            await confirmAndCredit(
              tx,
              row,
              { paymentId: checkout.paymentIntentId, chargeId: checkout.chargeId },
              new Date(),
            )
          } else if (checkout.status === 'expired') {
            if (row.creditLedgerEntryId === null) {
              await tx
                .update(t.walletRecharge)
                .set({ status: 'canceled', canceledAt: new Date(), updatedAt: new Date() })
                .where(eq(t.walletRecharge.rechargeId, rechargeId))
            }
          } else if (checkout.status === 'complete') {
            await tx
              .update(t.walletRecharge)
              .set({ status: 'action_required', updatedAt: new Date() })
              .where(eq(t.walletRecharge.rechargeId, rechargeId))
          }
        })
      }
    } else if (snapshot.providerPaymentId) {
      const payment = await provider.getPayment(snapshot.providerPaymentId)
      if (payment?.status === 'succeeded') {
        await withTenant(db, tenantId, async (tx) => {
          await lockTenant(tx, tenantId)
          const row = await findById(tx, tenantId, rechargeId)
          if (row) await confirmAndCredit(tx, row, { paymentId: payment.id, chargeId: null }, new Date())
        })
      }
    }

    // Reembolsos também são reconciliados pelo total acumulado no provedor.
    const [current] = await withTenant(db, tenantId, async (tx) =>
      tx
        .select()
        .from(t.walletRecharge)
        .where(and(eq(t.walletRecharge.tenantId, tenantId), eq(t.walletRecharge.rechargeId, rechargeId)))
        .limit(1),
    )
    if (current?.providerPaymentId) {
      const refunds = await provider.listRefunds(current.providerPaymentId)
      // Reembolsos falhos/cancelados não devolveram dinheiro ao cliente: não
      // entram no acumulado (a compensação no ledger segue a mesma regra).
      const total = refunds
        .filter((refund) => refund.status === 'succeeded')
        .reduce((sum, refund) => sum + BigInt(refund.amountMicros), 0n)
      if (total > current.refundedMicros) {
        await withTenant(db, tenantId, async (tx) => {
          await lockTenant(tx, tenantId)
          const row = await findById(tx, tenantId, rechargeId)
          if (!row) return
          await applyRefundTotal(tx, row, {
            refundedTotalMicros: total,
            disputedTotalMicros: row.disputedMicros,
            idempotencyKey: `recharge-refund-sync:${row.rechargeId}:${total.toString()}`,
            eventAt: new Date(),
            reason: 'Compensação de reembolso da recarga (reconciliação)',
          })
        })
      }
      // Compensação pendente por saldo insuficiente: nova tentativa agora que
      // pode existir saldo disponível.
      if (
        current.compensationStatus === 'insufficient_balance' &&
        current.refundedMicros > current.compensatedMicros
      ) {
        await withTenant(db, tenantId, async (tx) => {
          await lockTenant(tx, tenantId)
          const row = await findById(tx, tenantId, rechargeId)
          if (!row) return
          await applyRefundTotal(tx, row, {
            refundedTotalMicros: row.refundedMicros,
            disputedTotalMicros: row.disputedMicros,
            idempotencyKey: `recharge-compensation-retry:${row.rechargeId}:${row.refundedMicros.toString()}`,
            eventAt: new Date(),
            reason: 'Compensação pendente da recarga (reconciliação)',
          })
        })
      }
    }

    // Disputas: o desfecho também é recuperado pelo provedor (não depende de
    // o webhook ter chegado).
    if (current?.providerChargeId) {
      let disputes: readonly { id: string; status: string; amountMicros: bigint }[]
      try {
        disputes = await provider.listDisputesForCharge(current.providerChargeId)
      } catch (error) {
        // Falha de leitura da disputa NÃO encerra a reconciliação: a recarga
        // continua elegível para retry mesmo com o pagamento já confirmado.
        await withTenant(db, tenantId, async (tx) => {
          await tx
            .update(t.walletRecharge)
            .set({ compensationStatus: 'pending', updatedAt: new Date() })
            .where(eq(t.walletRecharge.rechargeId, rechargeId))
        })
        throw error
      }
      for (const dispute of disputes) {
        await withTenant(db, tenantId, async (tx) => {
          await lockTenant(tx, tenantId)
          const row = await findById(tx, tenantId, rechargeId)
          if (!row) return
          if (dispute.status !== 'won' && dispute.status !== 'lost' && dispute.status !== 'warning_closed') {
            return
          }
          await applyDisputeOutcome(tx, row, {
            outcome: dispute.status,
            disputedMicros: BigInt(dispute.amountMicros),
            idempotencyKey: `recharge-chargeback-sync:${row.rechargeId}:${dispute.id}`,
            eventAt: undefined,
          })
        })
      }
      // 1.4: Agrega estados de disputa ANTES de escrever status.
      // Se houver qualquer disputa aberta, a recarga permanece 'disputed'.
      // Só marca como 'confirmed' quando TODAS as disputas fecham sem perda.
      const hasOpenDispute = disputes.some(
        (dispute) =>
          dispute.status !== 'won' && dispute.status !== 'lost' && dispute.status !== 'warning_closed',
      )
      const allWon = disputes.length > 0 && disputes.every((d) => d.status === 'won')
      const allLost = disputes.length > 0 && disputes.every((d) => d.status === 'lost')

      if (hasOpenDispute) {
        await withTenant(db, tenantId, async (tx) => {
          await tx
            .update(t.walletRecharge)
            .set({ status: 'disputed', disputeStatus: 'open', updatedAt: new Date() })
            .where(eq(t.walletRecharge.rechargeId, rechargeId))
        })
      } else if (allLost) {
        // Perda de disputa: compensa o VALOR da disputa (pode ser parcial), nunca
        // automaticamente o valor integral da recarga.
        await withTenant(db, tenantId, async (tx) => {
          await lockTenant(tx, tenantId)
          const row = await findById(tx, tenantId, rechargeId)
          if (!row) return
          await applyRefundTotal(tx, row, {
            refundedTotalMicros: snapshot.refundedMicros,
            disputedTotalMicros: disputes.reduce((sum, d) => sum + BigInt(d.amountMicros), 0n),
            idempotencyKey: `recharge-chargeback-sync:${snapshot.rechargeId}:${disputes.map((d) => d.id).join(',')}`,
            eventAt: undefined,
            reason: 'Compensação de chargeback da recarga (reconciliação)',
          })
        })
        await withTenant(db, tenantId, async (tx) => {
          await tx
            .update(t.walletRecharge)
            .set({ status: 'disputed', disputeStatus: 'lost', updatedAt: new Date() })
            .where(eq(t.walletRecharge.rechargeId, rechargeId))
        })
      } else if (allWon) {
        // Todas as disputas ganhas: recarga confirmada
        await withTenant(db, tenantId, async (tx) => {
          await tx
            .update(t.walletRecharge)
            .set({ status: 'confirmed', disputeStatus: 'won', updatedAt: new Date() })
            .where(eq(t.walletRecharge.rechargeId, rechargeId))
        })
      }
    }

    // Rotaciona o cursor de reconciliação inclusive em tentativas sem mudança
    // de estado, para que uma linha não monopolize os próximos lotes.
    await withTenant(db, tenantId, async (tx) => {
      await tx
        .update(t.walletRecharge)
        .set({ updatedAt: new Date() })
        .where(eq(t.walletRecharge.rechargeId, rechargeId))
    })

    const [final] = await withTenant(db, tenantId, async (tx) =>
      tx
        .select()
        .from(t.walletRecharge)
        .where(and(eq(t.walletRecharge.tenantId, tenantId), eq(t.walletRecharge.rechargeId, rechargeId)))
        .limit(1),
    )
    return present(final ?? snapshot)
  }

  const listRecharges = async (
    tenantId: string,
    page: { readonly limit: number; readonly offset: number },
  ): Promise<{ readonly limit: number; readonly offset: number; readonly recharges: RechargeView[] }> => {
    const rows = await withTenant(db, tenantId, async (tx) =>
      tx
        .select()
        .from(t.walletRecharge)
        .where(eq(t.walletRecharge.tenantId, tenantId))
        .orderBy(desc(t.walletRecharge.createdAt))
        .limit(page.limit)
        .offset(page.offset),
    )
    return { limit: page.limit, offset: page.offset, recharges: rows.map(present) }
  }

  const getRecharge = async (tenantId: string, rechargeId: string): Promise<RechargeView> => {
    const [row] = await withTenant(db, tenantId, async (tx) =>
      tx
        .select()
        .from(t.walletRecharge)
        .where(and(eq(t.walletRecharge.tenantId, tenantId), eq(t.walletRecharge.rechargeId, rechargeId)))
        .limit(1),
    )
    if (!row) throw new RechargeError('RECHARGE_NOT_FOUND', 'Recarga não encontrada', 404)
    return present(row)
  }

  return {
    createRecharge,
    handleProviderEvent,
    syncRecharge,
    listRecharges,
    getRecharge,
  }
}
export type RechargeService = ReturnType<typeof makeRechargeService>
