/**
 * Módulo GraphQL: Meta
 * Expõe informações de versão, health check e metadados da API
 *
 * Tipos (MetaInfo, HealthStatus, RequestInfo) são definidos no schema base.
 * Este módulo apenas estende o tipo Query e fornece os resolvers.
 */
import type { GraphQLModule } from '../index.js'
import { sql } from '@comprova/db'

export const metaTypeDefs = `
  # Types are defined in base schema.graphql
  # This module only provides resolvers for the Query fields
`

// Use `any` for context to satisfy Mercurius' IResolvers type
// The actual context at runtime will have our custom properties:
// config: { VERSION?: string; NODE_ENV?: string }
// db: Drizzle instance with execute(sql) method
// redis: { ping: () => Promise<string> }
// requestId: string
type ResolverContext = any

export const metaResolvers = {
  Query: {
    meta: async (_parent: unknown, _args: unknown, context: ResolverContext) => {
      return {
        version: context.config.VERSION ?? '0.1.0',
        name: 'comprova-endereco',
        environment: context.config.NODE_ENV ?? 'development',
      }
    },

    health: async (_parent: unknown, _args: unknown, context: ResolverContext) => {
      const [database, redis] = await Promise.all([checkDatabase(context.db), checkRedis(context.redis)])
      return {
        status: database && redis ? 'ok' : 'degraded',
        database,
        redis,
        timestamp: new Date().toISOString(),
      }
    },

    requestInfo: (_parent: unknown, _args: unknown, context: ResolverContext) => {
      return {
        requestId: context.requestId,
        timestamp: new Date().toISOString(),
      }
    },
  },
}

async function checkDatabase(db: unknown): Promise<boolean> {
  try {
    // @ts-expect-error - db is a Drizzle instance with execute(sql) method
    await db.execute(sql`SELECT 1`)
    return true
  } catch {
    return false
  }
}

async function checkRedis(redis: unknown): Promise<boolean> {
  try {
    // @ts-expect-error - redis structure varies
    await redis.ping()
    return true
  } catch {
    return false
  }
}

export const metaModule: GraphQLModule = {
  typeDefs: metaTypeDefs,
  resolvers: metaResolvers,
}
