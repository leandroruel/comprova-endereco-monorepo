import type { GraphQLModule } from '../index.js'
import { organizationsTypeDefs } from './organizations.schema.js'
import { organizationResolvers } from './organizations.resolvers.js'

export const organizationsModule: GraphQLModule = {
  typeDefs: organizationsTypeDefs,
  resolvers: organizationResolvers as unknown as GraphQLModule['resolvers'],
}
