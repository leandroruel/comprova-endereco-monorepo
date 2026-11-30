import type { FastifyReply } from 'fastify'
import type { Db } from '@comprova/db'
import {
  CatalogService,
  type CreateCatalogServiceInput,
  type ListCatalogServicesFilter,
  type UpdateCatalogServiceInput,
} from '@comprova/billing-core'
import { sendBillingError } from './billing-problem.js'
import type {
  CreateServiceBodyPayload,
  ListServicesQueryPayload,
  UpdateServiceBodyPayload,
} from './catalog.schema.js'

export interface CatalogControllerDeps {
  readonly db: Db
}

export interface CatalogController {
  readonly listServices: (query: ListServicesQueryPayload, reply: FastifyReply) => Promise<FastifyReply>
  readonly getService: (serviceId: string, reply: FastifyReply) => Promise<FastifyReply>
  readonly createService: (body: CreateServiceBodyPayload, reply: FastifyReply) => Promise<FastifyReply>
  readonly updateService: (
    serviceId: string,
    body: UpdateServiceBodyPayload,
    reply: FastifyReply,
  ) => Promise<FastifyReply>
  readonly archiveService: (serviceId: string, reply: FastifyReply) => Promise<FastifyReply>
  readonly reactivateService: (serviceId: string, reply: FastifyReply) => Promise<FastifyReply>
}

export const makeCatalogController = (deps: CatalogControllerDeps): CatalogController => {
  // O catálogo é global e lê/escreve pelo mesmo pool da API. As rotas exigem
  // sessão administrativa (requireAdmin) — a proteção é na rota, não aqui.
  const service = () => new CatalogService(deps.db)

  return {
    listServices: async (query, reply) => {
      try {
        const filter: ListCatalogServicesFilter = {
          ...(query.status !== undefined ? { status: query.status } : {}),
          ...(query.search !== undefined ? { search: query.search } : {}),
        }
        const services = await service().listServices(filter)
        return reply.send({ services })
      } catch (error) {
        return sendBillingError(reply, error, reply.log, 'Failed to list catalog services')
      }
    },

    getService: async (serviceId, reply) => {
      try {
        const found = await service().getService(serviceId)
        return reply.send({ service: found })
      } catch (error) {
        return sendBillingError(reply, error, reply.log, 'Failed to get catalog service')
      }
    },

    createService: async (body, reply) => {
      try {
        const input: CreateCatalogServiceInput = {
          name: body.name,
          ...(body.slug !== undefined ? { slug: body.slug } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
        }
        const created = await service().createService(input)
        return reply.code(201).send({ service: created })
      } catch (error) {
        return sendBillingError(reply, error, reply.log, 'Failed to create catalog service')
      }
    },

    updateService: async (serviceId, body, reply) => {
      try {
        const input: UpdateCatalogServiceInput = {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.slug !== undefined ? { slug: body.slug } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
        }
        const updated = await service().updateService(serviceId, input)
        return reply.send({ service: updated })
      } catch (error) {
        return sendBillingError(reply, error, reply.log, 'Failed to update catalog service')
      }
    },

    archiveService: async (serviceId, reply) => {
      try {
        const archived = await service().archiveService(serviceId)
        return reply.send({ service: archived })
      } catch (error) {
        return sendBillingError(reply, error, reply.log, 'Failed to archive catalog service')
      }
    },

    reactivateService: async (serviceId, reply) => {
      try {
        const reactivated = await service().reactivateService(serviceId)
        return reply.send({ service: reactivated })
      } catch (error) {
        return sendBillingError(reply, error, reply.log, 'Failed to reactivate catalog service')
      }
    },
  }
}
