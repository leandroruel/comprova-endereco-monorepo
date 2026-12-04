import { z } from 'zod'

export const SUBSCRIPTION_STATUSES = [
  'incomplete',
  'trialing',
  'active',
  'past_due',
  'canceled',
  'unpaid',
  'paused',
  'incomplete_expired',
] as const

export const AdminOrganizationsQuery = z.object({
  search: z.string().trim().max(200).optional(),
  status: z.string().trim().max(40).optional(),
  onboardingStatus: z.string().trim().max(40).optional(),
  planId: z.uuid().optional(),
  subscriptionStatus: z.enum([...SUBSCRIPTION_STATUSES, 'none']).optional(),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
})

export const AdminTenantParams = z.object({ tenantId: z.uuid() })

export const AdminUsagePeriodQuery = z
  .object({
    periodStart: z.iso.datetime().optional(),
    periodEnd: z.iso.datetime().optional(),
  })
  .refine((value) => value.periodEnd === undefined || value.periodStart !== undefined, {
    message: 'periodEnd exige periodStart',
    path: ['periodEnd'],
  })
  .refine(
    (value) =>
      value.periodStart === undefined ||
      value.periodEnd === undefined ||
      Date.parse(value.periodStart) < Date.parse(value.periodEnd),
    { message: 'periodStart deve ser anterior a periodEnd' },
  )

export type AdminOrganizationsQuery = z.infer<typeof AdminOrganizationsQuery>
export type AdminTenantParams = z.infer<typeof AdminTenantParams>
export type AdminUsagePeriodQuery = z.infer<typeof AdminUsagePeriodQuery>

export const AdminPlan = z.object({ id: z.uuid(), name: z.string(), slug: z.string() })

export const AdminOrganizationListItem = z.object({
  tenantId: z.uuid(),
  name: z.string(),
  legalName: z.string().nullable(),
  document: z.string().nullable(),
  type: z.string(),
  status: z.string(),
  onboardingStatus: z.string(),
  createdAt: z.iso.datetime(),
  /** Plano da subscription selecionada (compatibilidade; não é a atribuição). */
  plan: AdminPlan.nullable(),
  /** Plano comercial vigente, mesmo quando ainda não existe contratação. */
  assignedPlan: AdminPlan.nullable(),
  subscriptionStatus: z.enum(SUBSCRIPTION_STATUSES).nullable(),
  currentPeriodEnd: z.iso.datetime().nullable(),
  usage: z.object({ units: z.number(), eventCount: z.number() }),
})

export const AdminOrganizationsResponse = z.object({
  organizations: z.array(AdminOrganizationListItem),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
})

export type AdminOrganizationListItem = z.infer<typeof AdminOrganizationListItem>
export type AdminOrganizationsResponse = z.infer<typeof AdminOrganizationsResponse>

export const AdminUsage = z.object({
  periodStart: z.iso.datetime(),
  periodEnd: z.iso.datetime(),
  totalEvents: z.number().int().nonnegative(),
  billableUnits: z.number().int().nonnegative(),
  hasUsageData: z.boolean(),
  monthlyQuota: z.number().nullable(),
  softThresholdPercent: z.number(),
  isSoftLimitReached: z.boolean(),
  isHardLimitReached: z.boolean(),
  remainingUnits: z.number().nullable(),
  utilizationPercent: z.number().nullable(),
  bySource: z.array(z.object({ source: z.string().nullable(), units: z.number(), eventCount: z.number() })),
  history: z.array(z.object({ periodStart: z.iso.datetime(), units: z.number(), eventCount: z.number() })),
  events: z.array(
    z.object({
      eventId: z.uuid(),
      occurredAt: z.iso.datetime(),
      eventType: z.string(),
      kind: z.string(),
      units: z.number(),
      billable: z.boolean(),
      source: z.string().nullable(),
    }),
  ),
})

export type AdminUsage = z.infer<typeof AdminUsage>

export const AdminSubscription = z.object({
  id: z.uuid(),
  status: z.enum(SUBSCRIPTION_STATUSES),
  periodStart: z.iso.datetime(),
  periodEnd: z.iso.datetime(),
  currentPeriodStart: z.iso.datetime().nullable(),
  currentPeriodEnd: z.iso.datetime().nullable(),
  trialStart: z.iso.datetime().nullable(),
  trialEnd: z.iso.datetime().nullable(),
  canceledAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  plan: AdminPlan.extend({
    currency: z.string(),
    monthlyPriceMicros: z.number(),
    interval: z.string(),
    intervalCount: z.number(),
    trialPeriodDays: z.number().nullable(),
  }),
  services: z.array(
    z.object({
      service: z.object({ id: z.uuid(), name: z.string(), slug: z.string() }),
      enabled: z.boolean(),
      includedQuantity: z.number().nullable(),
      maxUsage: z.number().nullable(),
    }),
  ),
})

export type AdminSubscription = z.infer<typeof AdminSubscription>

export const AdminPlanAssignment = z.object({
  assignmentId: z.uuid(),
  status: z.enum(['active', 'superseded', 'canceled']),
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime().nullable(),
  endReason: z.string().nullable(),
  agreedPriceMicros: z.number().int().nonnegative(),
  currency: z.string(),
  source: z.string(),
  changeReason: z.string().nullable(),
  providerSyncStatus: z.string(),
  subscriptionId: z.uuid().nullable(),
  commercialSnapshot: z.record(z.string(), z.unknown()),
  plan: AdminPlan.extend({
    currency: z.string(),
    monthlyPriceMicros: z.number(),
    interval: z.string(),
    intervalCount: z.number(),
    trialPeriodDays: z.number().nullable(),
    status: z.string(),
    isActive: z.boolean(),
  }),
  createdByAdmin: z.object({ id: z.string(), name: z.string(), email: z.string().email() }).nullable(),
})

export type AdminPlanAssignment = z.infer<typeof AdminPlanAssignment>

export const AdminFinance = z.object({
  totals: z.array(
    z.object({
      currency: z.string(),
      totalInvoicedMicros: z.number(),
      totalPaidMicros: z.number(),
      totalPendingMicros: z.number(),
    }),
  ),
  openInvoicesCount: z.number().int().nonnegative(),
  overdueInvoicesCount: z.number().int().nonnegative(),
  invoices: z.array(
    z.object({
      id: z.uuid(),
      number: z.string(),
      status: z.string(),
      amountDueMicros: z.number().nullable(),
      amountPaidMicros: z.number().nullable(),
      currency: z.string(),
      dueDate: z.iso.datetime().nullable(),
      paidAt: z.iso.datetime().nullable(),
      createdAt: z.iso.datetime(),
      payments: z.array(
        z.object({
          id: z.uuid(),
          status: z.string(),
          amountMicros: z.number(),
          currency: z.string(),
          paidAt: z.iso.datetime().nullable(),
          receiptUrl: z.string().nullable(),
        }),
      ),
    }),
  ),
})

export type AdminFinance = z.infer<typeof AdminFinance>

export const AdminOrganizationDetailResponse = z.object({
  organization: z.object({
    tenantId: z.uuid(),
    name: z.string(),
    legalName: z.string().nullable(),
    document: z.string().nullable(),
    type: z.string(),
    status: z.string(),
    onboardingStatus: z.string(),
    termsAcceptedAt: z.iso.datetime().nullable(),
    termsAcceptedBy: z.string().nullable(),
    termsVersion: z.string().nullable(),
    dataRegion: z.string(),
    rateLimitRps: z.number(),
    burst: z.number(),
    monthlyQuota: z.number().nullable(),
    createdAt: z.iso.datetime(),
  }),
  members: z.array(
    z.object({
      userId: z.string(),
      name: z.string(),
      email: z.string().email(),
      role: z.string(),
      joinedAt: z.iso.datetime(),
    }),
  ),
  assignment: AdminPlanAssignment.nullable(),
  subscription: AdminSubscription.nullable(),
  usage: AdminUsage,
  finance: AdminFinance,
})

export type AdminOrganizationDetailResponse = z.infer<typeof AdminOrganizationDetailResponse>

export const AdminUsageResponse = z.object({ usage: AdminUsage })
export type AdminUsageResponse = z.infer<typeof AdminUsageResponse>

export const CreateAdminOrganizationBody = z.object({
  name: z.string().trim().min(1).max(200),
  legalName: z.string().trim().min(1).max(200).nullish(),
  document: z.string().trim().min(1).max(20).nullish(),
  dataRegion: z.string().trim().min(1).max(10).default('sa-east-1'),
  owner: z.object({
    name: z.string().trim().min(1).max(200),
    email: z.string().trim().email().max(320),
  }),
  planId: z.uuid(),
  reason: z.string().trim().max(1000).optional(),
})

export const CreateAdminOrganizationResponse = z.object({
  organization: z.object({
    tenantId: z.uuid(),
    name: z.string(),
    legalName: z.string().nullable(),
    document: z.string().nullable(),
    type: z.string(),
    status: z.string(),
    onboardingStatus: z.string(),
    dataRegion: z.string(),
    termsVersion: z.string().nullable(),
  }),
  owner: z.object({
    name: z.string(),
    email: z.string().email(),
    /** member = conta Verifier existente vinculada; invited = convite pendente. */
    state: z.enum(['member', 'invited']),
    userId: z.string().nullable(),
  }),
  assignment: AdminPlanAssignment,
  /** Token exibido uma única vez para entrega externa; nunca é persistido em claro. */
  invitation: z.object({ token: z.string(), expiresAt: z.iso.datetime() }).nullable(),
})

export type CreateAdminOrganizationBody = z.infer<typeof CreateAdminOrganizationBody>
export type CreateAdminOrganizationResponse = z.infer<typeof CreateAdminOrganizationResponse>

export const ReissueOwnerInvitationBody = z.object({
  email: z.string().trim().email().max(320),
})

export const ReissueOwnerInvitationResponse = z.object({
  owner: z.object({ email: z.string().email(), state: z.literal('invited') }),
  invitation: z.object({ token: z.string(), expiresAt: z.iso.datetime() }),
})

export type ReissueOwnerInvitationBody = z.infer<typeof ReissueOwnerInvitationBody>
export type ReissueOwnerInvitationResponse = z.infer<typeof ReissueOwnerInvitationResponse>
