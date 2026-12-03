import { PROBLEM_CONTENT_TYPE, problem } from '@comprova/contracts'
import type { FastifyReply } from 'fastify'
import { eq } from '@comprova/db'
import * as t from '@comprova/db'
import { makeAssignmentService, PlanAssignmentError } from '@comprova/billing-core'
import type { AdminOrganizationsDeps } from './admin-organizations.service.js'
import type { CreatePlanAssignmentBody, ReplacePlanAssignmentBody } from './plan-assignment.schema.js'
import { presentPlanAssignment } from './plan-assignment.presenter.js'

const unavailable = (reply: FastifyReply) =>
  reply
    .code(503)
    .type(PROBLEM_CONTENT_TYPE)
    .send(problem(503, 'ADMIN_DATABASE_UNAVAILABLE', 'DATABASE_ADMIN_URL não configurada'))

const notFound = (reply: FastifyReply) =>
  reply
    .code(404)
    .type(PROBLEM_CONTENT_TYPE)
    .send(problem(404, 'ORGANIZATION_NOT_FOUND', 'Organização não encontrada'))

const domainError = (error: unknown, reply: FastifyReply): FastifyReply => {
  if (error instanceof PlanAssignmentError) {
    return reply
      .code(error.status)
      .type(PROBLEM_CONTENT_TYPE)
      .send(problem(error.status, error.code, error.message))
  }
  throw error
}

export const makePlanAssignmentController = (deps: Partial<AdminOrganizationsDeps>) => {
  const service = deps.adminDb === undefined ? null : makeAssignmentService({ db: deps.adminDb })

  const organizationExists = async (tenantId: string): Promise<boolean> => {
    if (!deps.adminDb) return false
    const [organization] = await deps.adminDb
      .select({ tenantId: t.tenant.tenantId })
      .from(t.tenant)
      .where(eq(t.tenant.tenantId, tenantId))
      .limit(1)
    return organization !== undefined
  }

  return {
    current: async (tenantId: string, reply: FastifyReply) => {
      if (!service) return unavailable(reply)
      if (!(await organizationExists(tenantId))) return notFound(reply)
      const current = await service.getActiveAssignment(tenantId)
      return reply.send({ assignment: current === null ? null : presentPlanAssignment(current) })
    },

    history: async (tenantId: string, reply: FastifyReply) => {
      if (!service) return unavailable(reply)
      if (!(await organizationExists(tenantId))) return notFound(reply)
      const history = await service.getAssignmentHistory(tenantId)
      return reply.send({ history: history.map(presentPlanAssignment) })
    },

    create: async (
      tenantId: string,
      body: CreatePlanAssignmentBody,
      adminUserId: string,
      reply: FastifyReply,
    ) => {
      if (!service) return unavailable(reply)
      try {
        const result = await service.assignPlan({
          tenantId,
          planId: body.planId,
          adminUserId,
          reason: body.reason,
        })
        return reply.code(201).send({ assignment: presentPlanAssignment(result) })
      } catch (error) {
        return domainError(error, reply)
      }
    },

    replace: async (
      tenantId: string,
      body: ReplacePlanAssignmentBody,
      adminUserId: string,
      reply: FastifyReply,
    ) => {
      if (!service) return unavailable(reply)
      try {
        const result = await service.replaceAssignment({
          tenantId,
          planId: body.planId,
          expectedAssignmentId: body.expectedAssignmentId,
          adminUserId,
          reason: body.reason,
        })
        return reply.send({ assignment: presentPlanAssignment(result) })
      } catch (error) {
        return domainError(error, reply)
      }
    },
  }
}
