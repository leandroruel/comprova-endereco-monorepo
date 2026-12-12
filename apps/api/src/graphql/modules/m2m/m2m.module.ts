import type { GraphQLModule } from '../index.js'
import { m2mTypeDefs } from './m2m.schema.js'
import { m2mResolvers } from './m2m.resolvers.js'

export const m2mModule: GraphQLModule = {
  typeDefs: m2mTypeDefs,
  resolvers: m2mResolvers as unknown as GraphQLModule['resolvers'],
}
