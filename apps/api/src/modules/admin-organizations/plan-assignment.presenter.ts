import { assignmentStatus } from '@comprova/db'
import type { ActivePlanAssignment } from '@comprova/billing-core'
import type { AdminPlanAssignment } from './admin-organizations.schema.js'

const iso = (value: Date | string): string =>
  value instanceof Date ? value.toISOString() : new Date(value).toISOString()

export const presentPlanAssignment = ({
  assignment,
  plan,
  createdByAdmin,
}: ActivePlanAssignment): AdminPlanAssignment => ({
  assignmentId: assignment.assignmentId,
  status: assignmentStatus(assignment),
  startedAt: iso(assignment.startedAt),
  endedAt: assignment.endedAt === null ? null : iso(assignment.endedAt),
  endReason: assignment.endReason,
  agreedPriceMicros: assignment.agreedPriceMicros,
  currency: assignment.currency,
  source: assignment.source,
  changeReason: assignment.changeReason,
  providerSyncStatus: assignment.providerSyncStatus,
  subscriptionId: assignment.subscriptionId,
  commercialSnapshot: assignment.commercialSnapshot as unknown as Record<string, unknown>,
  plan: {
    id: plan.id,
    name: plan.name,
    slug: plan.slug,
    currency: plan.currency,
    monthlyPriceMicros: plan.monthlyPriceMicros,
    interval: plan.interval,
    intervalCount: plan.intervalCount,
    trialPeriodDays: plan.trialPeriodDays,
    status: plan.status,
    isActive: plan.isActive,
  },
  createdByAdmin,
})
