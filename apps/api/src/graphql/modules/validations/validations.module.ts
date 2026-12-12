import type { GraphQLModule } from '../index.js'
import { validationsTypeDefs } from './validations.schema.js'
import { validationResolvers } from './validations.resolvers.js'

export const validationsModule: GraphQLModule = {
  typeDefs: validationsTypeDefs,
  resolvers: validationResolvers as unknown as GraphQLModule['resolvers'],
}
