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
import type { GraphQLModule } from '../index.js'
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

const m2mTypeDefs = `
  "Credencial de API da organização (segredo nunca é reexposto)."
  type ApiKey {
    id: ID!
    apiKeyId: ID!
    tenantId: ID!
    keyPrefix: String!
    scopes: [String!]!
    keyType: String!
    revokedAt: String
    expiresAt: String
    lastUsedAt: String
    createdAt: String!
  }

  extend type Query {
    "Credenciais ativas da organização (somente sessão de dashboard)."
    apiKeys(tenantId: ID!): [ApiKey!]!
  }
`

const m2mResolvers = {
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

export const m2mModule: GraphQLModule = {
  typeDefs: m2mTypeDefs,
  resolvers: m2mResolvers as unknown as GraphQLModule['resolvers'],
}
