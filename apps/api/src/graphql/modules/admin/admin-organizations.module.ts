import type { GraphQLModule } from '../index.js'
import { adminOrgsTypeDefs } from './admin-organizations.schema.js'
import { adminOrgsResolvers } from './admin-organizations.resolvers.js'

export const adminOrganizationsModule: GraphQLModule = {
  typeDefs: adminOrgsTypeDefs,
  resolvers: adminOrgsResolvers as unknown as GraphQLModule['resolvers'],
}
