import { GraphQLError } from 'graphql'
import { and, eq, sql, type Db } from '@comprova/db'
import * as t from '@comprova/db'
import type { TenantContext } from '../plugins/auth.js'
import { API_SCOPES } from '../plugins/scope.js'
import type { SessionUser } from '../plugins/session.js'
import { authorizationBlockedMessage } from '../modules/authorization/authorization.middleware.js'
import { makeAuthorizationService } from '../modules/authorization/authorization.service.js'

/**
 * Contexto compartilhado pelas resolvers GraphQL (montado em `app.ts` a partir
 * da request da mesma forma que as rotas REST).
 */
export interface GraphQLContext {
  readonly db: Db
  readonly redis: unknown
  readonly logger: unknown
  readonly config: {
    readonly TERMS_VERSION?: string | null
    readonly TERMS_APPROVED?: string | null
    readonly TERMS_DOCUMENT_HASH?: string | null
  }
  readonly requestId: string
  readonly sessionUser?: SessionUser
  readonly tenant?: TenantContext
  readonly organization?: {
    readonly tenantId: string
    readonly userId: string
    readonly role: string
    readonly source: 'verifier' | 'admin'
  }
  readonly notifications?: import('@comprova/notifications').NotificationDispatcher
  readonly providerRegistry?: import('@comprova/billing-core').ProviderRegistry
  readonly headers?: Record<string, string | string[] | undefined>
}

export interface SessionTenant {
  readonly tenantId: string
  readonly userId: string
  readonly role: string
}

const unauthenticated = (message = 'autenticação necessária'): GraphQLError =>
  new GraphQLError(message, { extensions: { code: 'UNAUTHENTICATED' } })

const forbidden = (message = 'acesso negado'): GraphQLError =>
  new GraphQLError(message, { extensions: { code: 'FORBIDDEN' } })

/** Exige sessão de dashboard (cookie Better Auth) no contexto GraphQL. */
export const requireSessionUser = (context: GraphQLContext): SessionUser => {
  if (context.sessionUser === undefined) throw unauthenticated()
  return context.sessionUser
}

/**
 * Exige sessão administrativa (`admin` ou `superadmin`), espelhando o guard
 * REST `requireAdmin` de `modules/billing/admin-guard.ts`.
 */
export const requireAdminSession = (context: GraphQLContext): SessionUser => {
  const user = requireSessionUser(context)
  if (user.role !== 'admin' && user.role !== 'superadmin') {
    throw forbidden('acesso restrito a administradores')
  }
  return user
}

/**
 * Resolve o tenant de um módulo exclusivo do dashboard (sessão), validando
 * membership como `requireOrganizationAccess` no REST.
 */
export const resolveSessionTenant = async (
  context: GraphQLContext,
  requestedTenantId: string,
): Promise<SessionTenant> => {
  const sessionUser = requireSessionUser(context)

  // Consulta dentro de transação com `app.user_id` para satisfazer a política
  // RLS de `organization_member` (mesma estratégia do plugin de escopo REST).
  const membership = await context.db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.user_id', ${sessionUser.id}, true)`)
    return tx
      .select({ tenantId: t.organizationMember.tenantId, role: t.organizationMember.role })
      .from(t.organizationMember)
      .where(
        and(
          eq(t.organizationMember.tenantId, requestedTenantId),
          eq(t.organizationMember.userId, sessionUser.id),
        ),
      )
      .limit(1)
  })

  const member = membership[0]
  if (member === undefined) throw forbidden('usuário não é membro da organização')
  return { tenantId: member.tenantId, userId: sessionUser.id, role: member.role }
}

/**
 * Resolve e autoriza o tenant de uma leitura GraphQL de consumo.
 *
 * Espelha `requireSessionOrM2MVerify` + `requireTenantMatch` do REST:
 * - credencial Bearer (M2M/user) presente: o `tenantId` pedido deve ser o do
 *   tenant autenticado e a chave precisa de `validate:read`;
 * - apenas sessão (cookie): valida membership do usuário na organização;
 * - sem credencial: `UNAUTHENTICATED`.
 *
 * O dashboard nunca escolhe o tenant de forma livre: o `tenantId` é só
 * contexto de consulta.
 */
export const resolveTenantId = async (
  context: GraphQLContext,
  requestedTenantId: string,
): Promise<string> => {
  const tenant = context.tenant
  if (tenant !== undefined) {
    if (tenant.tenantId.toLowerCase() !== requestedTenantId.toLowerCase()) {
      throw forbidden('tenantId não corresponde à credencial autenticada')
    }
    if (!tenant.scopes.includes(API_SCOPES.validateRead)) {
      throw forbidden('credencial sem scope validate:read')
    }
    return tenant.tenantId
  }

  const { tenantId } = await resolveSessionTenant(context, requestedTenantId)
  return tenantId
}

/**
 * Aplica a mesma autorização operacional exigida pelas rotas REST
 * (`requireOperationalAccess`): onboarding, plano, termos, contratação e
 * assinatura. Sem isso, o GraphQL seria um bypass do bloqueio de operação.
 */
export const assertOperationalAccess = async (context: GraphQLContext, tenantId: string): Promise<void> => {
  const service = makeAuthorizationService({
    db: context.db,
    termsVersion: context.config.TERMS_VERSION ?? null,
  })
  const result = await service.checkOperationalAccess(tenantId)
  if (result.authorized) return

  const code = result.blockedReason ?? 'ACCESS_DENIED'
  const message =
    result.blockedReason !== null
      ? authorizationBlockedMessage(result.blockedReason)
      : 'Acesso operacional não autorizado'
  throw new GraphQLError(message, {
    extensions: {
      code,
      status: code === 'CONTRACTING_IN_PROGRESS' ? 409 : 403,
      ...(result.details !== undefined ? { details: result.details } : {}),
    },
  })
}

/**
 * PreHandler combinado que aceita verifier (membership) OU admin.
 * Usado por rotas de leitura que devem funcionar para ambos os contextos.
 */
export const requireOrganizationOrAdminAccess =
  () =>
  async (context: GraphQLContext, _reply: unknown): Promise<void> => {
    const sessionUser = context.sessionUser
    if (sessionUser === undefined) {
      throw new GraphQLError('autenticação necessária', { extensions: { code: 'UNAUTHENTICATED' } })
    }

    // Se é admin, permite sem verificar membership
    if (sessionUser.role === 'admin') {
      return
    }

    // Senão, valida membership do verifier na organização via context.organization
    if (context.organization === undefined || context.organization.source !== 'verifier') {
      throw new GraphQLError('membership na organização necessária', { extensions: { code: 'FORBIDDEN' } })
    }
  }
