/**
 * Registry de módulos GraphQL.
 * Cada módulo exporta: { typeDefs, resolvers, context? }
 */
import type { IResolvers } from 'mercurius'

export interface GraphQLModule {
  readonly typeDefs: string
  readonly resolvers: IResolvers
  readonly context?: (deps: ModuleContextDeps) => Promise<Record<string, unknown>> | Record<string, unknown>
}

export interface ModuleContextDeps {
  readonly db: unknown
  readonly redis: unknown
  readonly logger: unknown
  readonly config: unknown
  readonly sessionUser?: unknown
  readonly tenant?: unknown
  readonly notifications?: unknown
}

import { adminOrganizationsModule } from './admin/admin-organizations.module.js'
import { adminUsageModule } from './admin/admin-usage.module.js'
import { catalogModule } from './catalog/catalog.module.js'
import { m2mModule } from './m2m/m2m.module.js'
import { metaModule } from './meta/meta.module.js'
import { organizationsModule } from './organizations/organizations.module.js'
import { statsModule } from './stats/stats.module.js'
import { validationsModule } from './validations/validations.module.js'

/**
 * Carrega todos os módulos GraphQL registrados
 */
export const loadGraphQLModules = (): GraphQLModule[] => {
  const modules: GraphQLModule[] = []

  // Core modules
  modules.push(metaModule)

  // Dashboard de validações
  modules.push(validationsModule)

  // Dashboard de organizações (sessão)
  modules.push(organizationsModule)

  // Credenciais M2M (leitura do dashboard)
  modules.push(m2mModule)

  // Estatísticas agregadas (sessão admin)
  modules.push(statsModule)

  // Admin modules (sessão admin)
  modules.push(adminOrganizationsModule)
  modules.push(adminUsageModule)

  // Catálogo comercial: planos e serviços (sessão admin)
  modules.push(catalogModule)

  // Módulos serão importados dinamicamente aqui
  // Exemplo:
  // modules.push(await import('./validations/validations.module.js').then(m => m.validationsModule))

  return modules
}

/**
 * Combina typeDefs de todos os módulos
 */
export const mergeTypeDefs = (modules: GraphQLModule[]): string => {
  return modules.map((m) => m.typeDefs).join('\n\n')
}

/**
 * Combina resolvers de todos os módulos
 */
export const mergeResolvers = (modules: GraphQLModule[]): IResolvers => {
  const merged: IResolvers = {}

  for (const module of modules) {
    for (const [key, value] of Object.entries(module.resolvers)) {
      if (!merged[key]) {
        merged[key] = {}
      }
      Object.assign(merged[key], value)
    }
  }

  return merged
}

/**
 * Combina context factories de todos os módulos
 */
export const mergeContext = async (
  modules: GraphQLModule[],
  deps: ModuleContextDeps,
): Promise<Record<string, unknown>> => {
  const contexts = await Promise.all(modules.filter((m) => m.context).map((m) => m.context!(deps)))

  return Object.assign({}, ...contexts)
}
