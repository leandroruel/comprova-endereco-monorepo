/**
 * Módulo GraphQL: Credenciais M2M
 *
 * Expõe a listagem de API keys do dashboard (mesmo DTO do REST). Criação e
 * revogação continuam no REST: são operações administrativas com segredo
 * retornado uma única vez e ficam fora do escopo de leitura desta migração.
 *
 * A gestão de chaves é exclusiva de sessão de dashboard (`keyType = 'user'`),
 * exatamente como no REST; credenciais Bearer não administram outras chaves.
 */
import { GraphQLError } from 'graphql'
import { resolveSessionTenant, type GraphQLContext } from '../../auth.js'
import { makeM2MService } from '../../../modules/m2m/m2m.service.js'

const mapServiceError = (error: unknown): never => {
  const message = error instanceof Error ? error.message : String(error)
  if (message === 'organization not found' || message === 'membership not found') {
    throw new GraphQLError('Organização não encontrada', {
      extensions: { code: 'ORGANIZATION_NOT_FOUND' },
    })
  }
  if (message.startsWith('only ')) {
    throw new GraphQLError(message, { extensions: { code: 'FORBIDDEN' } })
  }
  throw error instanceof Error ? error : new GraphQLError(message)
}

export const m2mResolvers = {
  Query: {
    apiKeys: async (_parent: unknown, args: { readonly tenantId: string }, context: GraphQLContext) => {
      const { tenantId, userId } = await resolveSessionTenant(context, args.tenantId)
      try {
        return await makeM2MService({
          db: context.db,
          apiKeyPepper: '',
        }).listApiKeys(tenantId, userId)
      } catch (error) {
        return mapServiceError(error)
      }
    },
  },

  ApiKey: {
    id: (apiKey: { readonly apiKeyId: string }) => apiKey.apiKeyId,
  },
}
