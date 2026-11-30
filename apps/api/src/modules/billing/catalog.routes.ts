import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { ProblemSchema } from '@comprova/contracts'
import type { FastifyInstance } from 'fastify'
import { makeCatalogController } from './catalog.controller.js'
import {
  CreateServiceBody,
  ListServicesQuery,
  ServiceIdParams,
  ServiceResponse,
  ServicesResponse,
  UpdateServiceBody,
} from './catalog.schema.js'
import type { Db } from '@comprova/db'
import { requireAdmin } from './admin-guard.js'

/** O catálogo é local: nenhum endpoint toca o provider (Stripe). */
export type CatalogRoutesDeps = {
  readonly db: Db
}

export const registerCatalogRoutes = (instance: FastifyInstance, deps: CatalogRoutesDeps): void => {
  const app = instance.withTypeProvider<ZodTypeProvider>()
  const controller = makeCatalogController(deps)

  app.get(
    '/services',
    {
      preHandler: requireAdmin,
      schema: { querystring: ListServicesQuery, response: { 200: ServicesResponse } },
    },
    async (request, reply) => {
      return controller.listServices(request.query, reply)
    },
  )

  app.post(
    '/services',
    {
      preHandler: requireAdmin,
      schema: {
        body: CreateServiceBody,
        response: { 201: ServiceResponse, 400: ProblemSchema, 409: ProblemSchema },
      },
    },
    async (request, reply) => {
      return controller.createService(request.body, reply)
    },
  )

  app.get(
    '/services/:serviceId',
    {
      preHandler: requireAdmin,
      schema: { params: ServiceIdParams, response: { 200: ServiceResponse, 404: ProblemSchema } },
    },
    async (request, reply) => {
      return controller.getService(request.params.serviceId, reply)
    },
  )

  app.patch(
    '/services/:serviceId',
    {
      preHandler: requireAdmin,
      schema: {
        params: ServiceIdParams,
        body: UpdateServiceBody,
        response: { 200: ServiceResponse, 400: ProblemSchema, 404: ProblemSchema, 409: ProblemSchema },
      },
    },
    async (request, reply) => {
      return controller.updateService(request.params.serviceId, request.body, reply)
    },
  )

  app.post(
    '/services/:serviceId/archive',
    {
      preHandler: requireAdmin,
      schema: { params: ServiceIdParams, response: { 200: ServiceResponse, 404: ProblemSchema } },
    },
    async (request, reply) => {
      return controller.archiveService(request.params.serviceId, reply)
    },
  )

  app.post(
    '/services/:serviceId/reactivate',
    {
      preHandler: requireAdmin,
      schema: { params: ServiceIdParams, response: { 200: ServiceResponse, 404: ProblemSchema } },
    },
    async (request, reply) => {
      return controller.reactivateService(request.params.serviceId, reply)
    },
  )
}
