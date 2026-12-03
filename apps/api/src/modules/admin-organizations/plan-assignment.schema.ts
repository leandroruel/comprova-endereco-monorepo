import { z } from 'zod'
import { AdminPlanAssignment } from './admin-organizations.schema.js'

export const CreatePlanAssignmentBody = z.object({
  planId: z.uuid(),
  reason: z.string().trim().max(1000).optional(),
})

export const ReplacePlanAssignmentBody = CreatePlanAssignmentBody.extend({
  expectedAssignmentId: z.uuid(),
})

export const PlanAssignmentResponse = z.object({
  assignment: AdminPlanAssignment.nullable(),
})

export const PlanAssignmentMutationResponse = z.object({
  assignment: AdminPlanAssignment,
})

export const PlanAssignmentHistoryResponse = z.object({
  history: z.array(AdminPlanAssignment),
})

export type CreatePlanAssignmentBody = z.infer<typeof CreatePlanAssignmentBody>
export type ReplacePlanAssignmentBody = z.infer<typeof ReplacePlanAssignmentBody>
