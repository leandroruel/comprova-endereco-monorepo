import type { GraphQLModule } from '../index.js'
import { catalogTypeDefs } from './catalog.schema.js'
import { catalogResolvers } from './catalog.resolvers.js'

export const catalogModule: GraphQLModule = {
  typeDefs: catalogTypeDefs,
  resolvers: catalogResolvers as unknown as GraphQLModule['resolvers'],
}
