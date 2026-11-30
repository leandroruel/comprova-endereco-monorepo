import { PROBLEM_CONTENT_TYPE, problem, problems } from '@comprova/contracts'
import type { FastifyReply, FastifyRequest } from 'fastify'

/**
 * Guarda das rotas administrativas de billing/catálogo.
 *
 * A sessão é resolvida pelo middleware global (`makeSessionMiddleware`) a
 * partir do cookie do dashboard admin. Sem sessão → 401; sessão sem role
 * administrativo → 403. Usuários comuns (verifier) nunca manipulam o catálogo.
 */
export const requireAdmin = async (
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply | void> => {
  if (request.sessionUser === undefined) {
    return reply.code(401).type(PROBLEM_CONTENT_TYPE).send(problems.unauthorized())
  }
  if (request.sessionUser.role !== 'admin' && request.sessionUser.role !== 'superadmin') {
    return reply
      .code(403)
      .type(PROBLEM_CONTENT_TYPE)
      .send(problem(403, 'FORBIDDEN', 'Admin access required'))
  }
}
