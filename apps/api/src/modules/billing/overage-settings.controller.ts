import type { FastifyReply } from 'fastify'
import { PROBLEM_CONTENT_TYPE, problem } from '@comprova/contracts'
import { makeOverageSettingsService, OverageSettingsError } from '@comprova/billing-core'
import type { BillingServiceDeps } from './billing.service.js'
import { sendBillingError } from './billing-problem.js'
import type { UpdateOverageSettingsBodyPayload } from './overage-settings.schema.js'

export interface OverageSettingsController {
  readonly getOverageSettings: (tenantId: string, reply: FastifyReply) => Promise<FastifyReply>
  readonly updateOverageSettings: (
    tenantId: string,
    body: UpdateOverageSettingsBodyPayload,
    updatedBy: string,
    reply: FastifyReply,
  ) => Promise<FastifyReply>
}

export const makeOverageSettingsController = (deps: BillingServiceDeps): OverageSettingsController => {
  const overageSettingsService = () => makeOverageSettingsService({ db: deps.db })

  const getOverageSettings = async (tenantId: string, reply: FastifyReply) => {
    try {
      const settings = await overageSettingsService().getOverageSettings(tenantId)
      return reply.send(settings)
    } catch (error) {
      if (error instanceof OverageSettingsError) {
        reply.log.warn({ err: error.message, code: error.code, tenantId }, 'Overage settings domain error')
        return reply
          .code(error.status)
          .type(PROBLEM_CONTENT_TYPE)
          .send(problem(error.status, error.code, 'Erro de configuração de excedente', error.message))
      }
      return sendBillingError(reply, error, reply.log, 'Failed to get overage settings')
    }
  }

  const updateOverageSettings = async (
    tenantId: string,
    body: UpdateOverageSettingsBodyPayload,
    updatedBy: string,
    reply: FastifyReply,
  ) => {
    try {
      const settings = await overageSettingsService().updateOverageSettings(tenantId, body, updatedBy)
      return reply.send(settings)
    } catch (error) {
      if (error instanceof OverageSettingsError) {
        reply.log.warn({ err: error.message, code: error.code, tenantId }, 'Overage settings domain error')
        return reply
          .code(error.status)
          .type(PROBLEM_CONTENT_TYPE)
          .send(problem(error.status, error.code, 'Erro de configuração de excedente', error.message))
      }
      return sendBillingError(reply, error, reply.log, 'Failed to update overage settings')
    }
  }

  return {
    getOverageSettings,
    updateOverageSettings,
  }
}
