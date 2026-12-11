/**
 * Módulo GraphQL: Estatísticas
 *
 * Leitura agregada das validações do tenant. Espelha `GET /v1/stats`: exige
 * sessão de dashboard com role global `admin` (o REST também bloqueia não
 * admins) e mantém o filtro por usuário apenas para sessões do Verifier —
 * sessão do admin consulta o tenant inteiro.
 */
import { GraphQLError } from 'graphql'
import type { GraphQLModule } from '../index.js'
import { requireSessionUser, resolveSessionTenant, type GraphQLContext } from '../../auth.js'
import { getStats } from '../../../modules/stats/stats.service.js'

const statsTypeDefs = `
  "Contagem agrupada por chave (tipo de documento, veredito, etc.)."
  type CountEntry {
    key: String!
    count: Int!
  }

  type Stats {
    total: Int!
    uniqueDocuments: Int!
    byDocType: [CountEntry!]!
    byVerdict: [CountEntry!]!
    completed: Int!
    partial: Int!
    failed: Int!
    avgConfidence: Float!
    avgScore: Float!
  }

  extend type Query {
    "Estatísticas agregadas do tenant (somente sessão admin)."
    stats(tenantId: ID!): Stats!
  }
`

const toEntries = (record: Record<string, number>): { key: string; count: number }[] =>
  Object.entries(record).map(([key, count]) => ({ key, count }))

const statsResolvers = {
  Query: {
    stats: async (_parent: unknown, args: { readonly tenantId: string }, context: GraphQLContext) => {
      const user = requireSessionUser(context)
      if (user.role !== 'admin') {
        throw new GraphQLError('acesso restrito a administradores', {
          extensions: { code: 'FORBIDDEN' },
        })
      }
      const { tenantId } = await resolveSessionTenant(context, args.tenantId)
      const stats = await getStats(context.db, tenantId, user.source === 'verifier' ? user.id : null)
      return {
        total: stats.total,
        uniqueDocuments: stats.unique_documents,
        byDocType: toEntries(stats.by_doc_type),
        byVerdict: toEntries(stats.by_verdict),
        completed: stats.completed,
        partial: stats.partial,
        failed: stats.failed,
        avgConfidence: stats.avg_confidence,
        avgScore: stats.avg_score,
      }
    },
  },
}

export const statsModule: GraphQLModule = {
  typeDefs: statsTypeDefs,
  resolvers: statsResolvers as unknown as GraphQLModule['resolvers'],
}
