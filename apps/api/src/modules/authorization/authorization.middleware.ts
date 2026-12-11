import { PROBLEM_CONTENT_TYPE, problem } from '@comprova/contracts'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { makeAuthorizationService, type OperationalAuthorizationResult } from './authorization.service.js'
import type { Db } from '@comprova/db'

/**
 * Middleware que verifica autorização operacional.
 *
 * Deve rodar APÓS a resolução do tenant (requireOrganizationAccess ou
 * requireSessionOrM2MVerify). O tenantId já deve estar disponível em
 * `request.tenant?.tenantId` ou `request.organization?.tenantId`.
 *
 * Para sessão de usuário: request.organization.tenantId
 * Para M2M: request.tenant.tenantId
 */
export interface OperationalAccessDeps {
  readonly db: Db
  /** Versão vigente dos termos; exigida no aceite quando configurada. */
  readonly termsVersion?: string | null
}

export const requireOperationalAccess =
  (deps: OperationalAccessDeps) =>
  async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | void> => {
    const tenantId = (request.organization?.tenantId ?? request.tenant?.tenantId) as string | undefined
    if (tenantId === undefined) {
      return reply
        .code(401)
        .type(PROBLEM_CONTENT_TYPE)
        .send(problem(401, 'UNAUTHORIZED', 'Tenant não resolvido'))
    }

    const authService = makeAuthorizationService({ db: deps.db, termsVersion: deps.termsVersion })
    const result = await authService.checkOperationalAccess(tenantId)

    if (!result.authorized) {
      const status = result.blockedReason === 'CONTRACTING_IN_PROGRESS' ? 409 : 403
      // result.blockedReason is guaranteed non-null when !authorized
      const blockedReason = result.blockedReason!
      return reply
        .code(status)
        .type(PROBLEM_CONTENT_TYPE)
        .send(
          problem(
            status,
            blockedReason,
            authorizationBlockedMessage(blockedReason),
            result.details ? JSON.stringify(result.details) : undefined,
          ),
        )
    }
  }

/**
 * Mensagens amigáveis para cada motivo de bloqueio.
 */
export function authorizationBlockedMessage(
  reason: Exclude<OperationalAuthorizationResult['blockedReason'], null>,
): string {
  switch (reason) {
    case 'ONBOARDING_INCOMPLETE':
      return 'Conclua o onboarding antes de usar funcionalidades operacionais'
    case 'PLAN_ASSIGNMENT_REQUIRED':
      return 'A organização precisa de um plano atribuído antes de usar funcionalidades operacionais'
    case 'TERMS_ACCEPTANCE_REQUIRED':
      return 'Aceite os termos vigentes antes de usar funcionalidades operacionais'
    case 'CONTRACTING_IN_PROGRESS':
      return 'A contratação está em andamento; aguarde a confirmação ou regularize a operação'
    case 'SUBSCRIPTION_NOT_FOUND':
      return 'Não há assinatura ativa para esta organização'
    case 'SUBSCRIPTION_INCOMPLETE':
      return 'A contratação está incompleta; regularize o pagamento para ativar'
    case 'SUBSCRIPTION_PAST_DUE':
      return 'A assinatura está com pagamento em atraso; regularize para restaurar o acesso'
    case 'SUBSCRIPTION_PAUSED':
      return 'A assinatura está pausada; reative para restaurar o acesso'
    case 'SUBSCRIPTION_UNPAID':
      return 'A assinatura não foi paga; regularize para restaurar o acesso'
    case 'SUBSCRIPTION_CANCELED':
      return 'A assinatura foi cancelada; entre em contato com o suporte para regularizar'
    case 'SUBSCRIPTION_INCOMPLETE_EXPIRED':
      return 'A contratação expirou sem confirmação; inicie uma nova contratação'
    default:
      return 'Acesso operacional não autorizado'
  }
}

// Re-export types for consumers
export type { OperationalAuthorizationResult, OperationalBlockedReason } from './authorization.service.js'
