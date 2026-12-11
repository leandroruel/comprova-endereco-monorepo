import { z } from 'zod'

export const WalletTenantParams = z.object({ tenantId: z.uuid() })

/** Micros monetários como string decimal exata (compatível com bigint). */
const Micros = z.string().regex(/^-?\d+$/)
const Currency = z.string().regex(/^[A-Z]{3}$/)

export const WalletEntriesQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  entryType: z.enum(['credit', 'debit', 'reservation', 'release', 'adjustment']).optional(),
  referenceType: z.enum(['consumption_reservation', 'payment', 'adjustment', 'refund', 'plan']).optional(),
})

export const WalletOperationsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  status: z.enum(['not_required', 'reserved', 'captured', 'released', 'failed', 'ambiguous']).optional(),
  pending: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
})

export const WalletLedgerEntryResponse = z.object({
  entryId: Micros,
  entryType: z.enum(['credit', 'debit', 'reservation', 'release', 'adjustment']),
  amountMicros: Micros,
  balanceAfterMicros: Micros,
  reservedAfterMicros: Micros,
  currency: Currency,
  referenceType: z.string().nullable(),
  referenceId: z.string().nullable(),
  validationId: z.string().nullable(),
  usageEventId: z.string().nullable(),
  billingPeriodId: z.string().nullable(),
  actor: z.string(),
  reason: z.string().nullable(),
  createdAt: z.string(),
})

export const WalletOverviewResponse = z.object({
  tenantId: z.uuid(),
  currency: Currency,
  consumption: z
    .object({
      includedValidations: z.number().int().nonnegative(),
      confirmedUnits: z.number().int().nonnegative(),
      remainingIncludedUnits: z.number().int().nonnegative(),
      overageConfirmedUnits: z.number().int().nonnegative(),
      overageReservedUnits: z.number().int().nonnegative(),
      overageEnabled: z.boolean(),
      overageLimitType: z.enum(['limited', 'unlimited']),
      overageLimitAdditional: z.number().int().nonnegative(),
      availableOverageUnits: z.number().int().nonnegative().nullable(),
      periodStart: z.string(),
      periodEnd: z.string(),
    })
    .nullable(),
  balance: z.object({
    availableBalanceMicros: Micros,
    reservedBalanceMicros: Micros,
    totalBalanceMicros: Micros,
    version: z.number().int(),
    updatedAt: z.string().nullable(),
  }),
  totals: z.object({
    overageDebitMicros: Micros,
    creditMicros: Micros,
    releaseMicros: Micros,
    adjustmentMicros: Micros,
  }),
  overage: z.object({
    enabled: z.boolean(),
    unitPriceMicros: Micros,
    currency: Currency,
    hasSufficientBalance: z.boolean(),
  }),
})

export const WalletEntriesResponse = z.object({
  entries: z.array(WalletLedgerEntryResponse),
  limit: z.number().int(),
  offset: z.number().int(),
})

export const WalletOperationResponse = z.object({
  financialOpId: z.uuid(),
  reservationId: z.uuid(),
  validationId: z.uuid(),
  billingPeriodId: z.uuid(),
  usageEventId: z.uuid().nullable(),
  status: z.enum(['not_required', 'reserved', 'captured', 'released', 'failed', 'ambiguous']),
  units: z.number().int(),
  unitPriceMicros: Micros,
  amountMicros: Micros,
  currency: Currency,
  failureReason: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  capturedAt: z.string().nullable(),
  releasedAt: z.string().nullable(),
})

export const WalletOperationsResponse = z.object({
  operations: z.array(WalletOperationResponse),
  limit: z.number().int(),
  offset: z.number().int(),
})

export const AdminWalletMutationBody = z.object({
  amountMicros: z.union([
    z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    z.string().regex(/^\d{1,19}$/),
  ]),
  currency: Currency.optional(),
  reason: z.string().trim().min(10).max(1000),
  idempotencyKey: z.string().trim().min(8).max(200),
})

export const AdminWalletAdjustmentBody = AdminWalletMutationBody.extend({
  amountMicros: z
    .union([
      z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
      z.string().regex(/^-?\d{1,19}$/),
    ])
    .refine((value) => BigInt(value) !== 0n, { message: 'amountMicros não pode ser zero' }),
})

export const AdminWalletMutationResponse = z.object({
  status: z.enum(['adjusted', 'replayed']),
  entryId: Micros,
  balance: z.object({
    availableBalanceMicros: Micros,
    reservedBalanceMicros: Micros,
    totalBalanceMicros: Micros,
  }),
  currency: Currency,
})

export const WalletReconciliationResponse = z.object({
  confirmed: z.number().int(),
  expired: z.number().int(),
  ambiguous: z.number().int(),
  processed: z.number().int(),
  financialCaptured: z.number().int(),
  financialReleased: z.number().int(),
  financialAmbiguous: z.number().int(),
  divergences: z.array(
    z.object({
      type: z.string(),
      reservationId: z.string().nullable(),
      financialOpId: z.string().nullable(),
      description: z.string(),
    }),
  ),
})

export type WalletEntriesQuery = z.infer<typeof WalletEntriesQuery>
export type WalletOperationsQuery = z.infer<typeof WalletOperationsQuery>
export type AdminWalletMutationBody = z.infer<typeof AdminWalletMutationBody>
export type AdminWalletAdjustmentBody = z.infer<typeof AdminWalletAdjustmentBody>

/** Recarga pré-paga via Stripe Checkout. */
export const WalletRechargeCreateBody = z.object({
  amountMicros: z.string().regex(/^\d+$/),
  currency: Currency.optional(),
  idempotencyKey: z.string().min(8).max(200),
  successUrl: z.string().url().max(2000).optional(),
  cancelUrl: z.string().url().max(2000).optional(),
})

export const WalletRechargesQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
})

export const WalletRechargeParams = WalletTenantParams.extend({ rechargeId: z.uuid() })

export const WalletRechargeResponse = z.object({
  rechargeId: z.uuid(),
  status: z.enum([
    'pending',
    'action_required',
    'confirmed',
    'failed',
    'canceled',
    'refunded_partial',
    'refunded_full',
    'disputed',
  ]),
  amountMicros: Micros,
  currency: Currency,
  checkoutUrl: z.string().nullable(),
  refundedMicros: Micros,
  compensatedMicros: Micros,
  compensationStatus: z.enum(['not_required', 'pending', 'applied', 'insufficient_balance']),
  disputeStatus: z.enum(['open', 'won', 'lost']).nullable(),
  failureReason: z.string().nullable(),
  createdAt: z.string(),
  confirmedAt: z.string().nullable(),
  canceledAt: z.string().nullable(),
})

export const WalletRechargesResponse = z.object({
  limit: z.number().int(),
  offset: z.number().int(),
  recharges: z.array(WalletRechargeResponse),
})
