import type { GraphQLModule } from '../index.js'
import { metaTypeDefs } from './meta.schema.js'
import { metaResolvers } from './meta.resolvers.js'

export const metaModule: GraphQLModule = {
  typeDefs: metaTypeDefs,
  resolvers: metaResolvers as unknown as GraphQLModule['resolvers'],
}
