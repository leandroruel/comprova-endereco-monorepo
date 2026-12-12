import type { GraphQLModule } from '../index.js'
import { statsTypeDefs } from './stats.schema.js'
import { statsResolvers } from './stats.resolvers.js'

export const statsModule: GraphQLModule = {
  typeDefs: statsTypeDefs,
  resolvers: statsResolvers as unknown as GraphQLModule['resolvers'],
}
