import type { GraphQLModule } from '../index.js'
import { adminUsageTypeDefs } from './admin-usage.schema.js'
import { adminUsageResolvers } from './admin-usage.resolvers.js'

export const adminUsageModule: GraphQLModule = {
  typeDefs: adminUsageTypeDefs,
  resolvers: adminUsageResolvers as unknown as GraphQLModule['resolvers'],
}
