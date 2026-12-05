import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { ProblemSchema } from '@comprova/contracts'
import { desc, eq, withTenant } from '@comprova/db'
import * as t from '@comprova/db'
import {
  BillingError,
  BillingPlanService,
  CustomerService,
  InvoiceService,
  isBillingError,
  makeAssignmentService,
  PlanAssignmentError,
  SubscriptionService,
  type BillingContact,
} from '@comprova/billing-core'
import { makeOrganizationsService } from '../organizations/organizations.service.js'
import { makeBillingNotificationHooks } from './billing-notifications.js'
import { requireOrganizationAccess, requireOwner } from '../../plugins/organization.js'
import type { BillingServiceDeps } from './billing.service.js'
import { VerifierPlanAssignment } from '../organizations/organizations.schema.js'

const BillingContactBody = z.object({
  email: z.string().email(),
  companyName: z.string().trim().min(1).max(200),
  taxId: z.string().trim().min(1).max(32),
  address: z.object({
    street: z.string().trim().min(1).max(200),
    city: z.string().trim().min(1).max(120),
    state: z.string().trim().min(1).max(80),
    zip: z.string().trim().min(1).max(20),
    country: z.string().trim().min(2).max(2).optional(),
  }),
  contactEmail: z.string().email().optional(),
})

const ActivateBody = z.object({
  expectedAssignmentId: z.uuid(),
  paymentMethodId: z.string().regex(/^pm_[A-Za-z0-9_]+$/),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{15,254}$/),
  billingContact: BillingContactBody,
})

const BillingParams = z.object({ tenantId: z.uuid() })

const BillingState = z.object({
  assignment: VerifierPlanAssignment.nullable(),
  operation: z
    .object({
      status: z.enum(['in_progress', 'succeeded', 'failed']),
      failureClass: z.enum(['pre_provider', 'uncertain', 'persistence']).nullable(),
      providerPaymentMethodId: z.string().nullable(),
      retryable: z.boolean(),
    })
    .nullable(),
  subscription: z.object({ status: z.string() }).nullable(),
  paymentIntent: z
    .object({
      status: z.enum([
        'requires_payment_method',
        'requires_confirmation',
        'requires_action',
        'processing',
        'succeeded',
        'requires_capture',
        'canceled',
        'unknown',
      ]),
      clientSecret: z.string().nullable(),
    })
    .nullable(),
  onboardingStatus: z.string(),
  accessAuthorized: z.boolean(),
  blockedReason: z.string().nullable(),
})

type BillingStateType = z.infer<typeof BillingState>

const sendProblem = (
  reply: FastifyReply,
  status: number,
  code: string,
  title: string,
  detail?: string,
): FastifyReply => reply.code(status).send({ type: 'about:blank', status, code, title, detail })

const makeSubscriptionService = (deps: BillingServiceDeps): SubscriptionService => {
  const customerService = new CustomerService(deps.db, deps.providerRegistry)
  const invoiceService = new InvoiceService(deps.db, deps.providerRegistry, customerService)
  const planService = new BillingPlanService(deps.db, deps.providerRegistry)
  return new SubscriptionService(
    deps.db,
    deps.providerRegistry,
    planService,
    customerService,
    invoiceService,
    makeBillingNotificationHooks(deps.notifications),
  )
}

const presentState = async (
  deps: BillingServiceDeps,
  tenantId: string,
  userId: string,
  isOwner: boolean,
): Promise<BillingStateType> => {
  const organizations = makeOrganizationsService({
    db: deps.db,
    termsVersion: deps.termsVersion ?? null,
    termsApproved: true,
    termsDocumentHash: null,
  })
  const assignment = await organizations.getAssignedPlan(tenantId, userId)
  const data = await withTenant(deps.db, tenantId, async (tx) => {
    const [tenant] = await tx.select().from(t.tenant).where(eq(t.tenant.tenantId, tenantId)).limit(1)
    if (!tenant) throw new BillingError('not_found', 'Organização não encontrada')
    const [subscription] = await tx
      .select()
      .from(t.tenantSubscription)
      .where(eq(t.tenantSubscription.tenantId, tenantId))
      .orderBy(desc(t.tenantSubscription.createdAt))
      .limit(1)
    const [operation] = await tx
      .select()
      .from(t.tenantBillingOperation)
      .where(eq(t.tenantBillingOperation.tenantId, tenantId))
      .orderBy(desc(t.tenantBillingOperation.createdAt))
      .limit(1)
    return { tenant, subscription: subscription ?? null, operation: operation ?? null }
  })

  let paymentIntent: BillingStateType['paymentIntent'] = null
  if (data.subscription?.providerSubscriptionId) {
    try {
      const providerSubscription = await deps.providerRegistry
        .get(data.subscription.providerName)
        .getSubscription(data.subscription.providerSubscriptionId)
      if (providerSubscription?.paymentIntent) {
        const intent = providerSubscription.paymentIntent
        paymentIntent = {
          status: intent.status,
          // Client secrets are returned only to the authenticated organization
          // flow and are never persisted or included in logs.
          clientSecret:
            isOwner && ['requires_action', 'requires_confirmation'].includes(intent.status)
              ? intent.clientSecret
              : null,
        }
      }
    } catch {
      // The local snapshot remains authoritative for rendering a recoverable
      // state. The next explicit refresh/webhook can reconcile the provider.
    }
  }

  const hasCurrentTerms = Boolean(
    data.tenant.termsAcceptedAt && deps.termsVersion && data.tenant.termsVersion === deps.termsVersion,
  )
  let blockedReason: string | null = null
  if (!assignment) blockedReason = 'PLAN_ASSIGNMENT_REQUIRED'
  else if (!hasCurrentTerms) blockedReason = 'TERMS_ACCEPTANCE_REQUIRED'
  else if (data.operation?.status === 'in_progress') blockedReason = 'CONTRACTING_IN_PROGRESS'
  else if (data.subscription && !['active', 'trialing'].includes(data.subscription.status)) {
    blockedReason = `SUBSCRIPTION_${data.subscription.status.toUpperCase()}`
  }

  return {
    assignment,
    operation: data.operation
      ? {
          status: data.operation.status,
          failureClass: data.operation.failureClass,
          providerPaymentMethodId: data.operation.providerPaymentMethodId,
          retryable: data.operation.status === 'failed' && data.operation.failureClass === 'pre_provider',
        }
      : null,
    subscription: data.subscription ? { status: data.subscription.status } : null,
    paymentIntent,
    onboardingStatus: data.tenant.onboardingStatus,
    accessAuthorized: data.tenant.onboardingStatus === 'completed',
    blockedReason,
  }
}

const handleBillingError = (reply: FastifyReply, error: unknown): FastifyReply => {
  if (error instanceof PlanAssignmentError) {
    return sendProblem(reply, error.status, error.code, error.message)
  }
  if (isBillingError(error)) {
    const status =
      error.kind === 'not_found'
        ? 404
        : error.kind === 'conflict'
          ? 409
          : error.kind === 'provider'
            ? 502
            : 400
    return sendProblem(reply, status, error.kind.toUpperCase(), error.message)
  }
  if (error instanceof Error && /payment method|customer/i.test(error.message)) {
    return sendProblem(reply, 400, 'PAYMENT_METHOD_INVALID', 'Meio de pagamento inválido', error.message)
  }
  return sendProblem(reply, 500, 'BILLING_INTERNAL_ERROR', 'Erro ao processar a contratação')
}

export const registerVerifierBillingRoutes = (instance: FastifyInstance, deps: BillingServiceDeps): void => {
  const app = instance.withTypeProvider<ZodTypeProvider>()
  const subscriptionService = makeSubscriptionService(deps)

  app.get(
    '/organizations/:tenantId/billing',
    {
      preHandler: requireOrganizationAccess(deps.db),
      schema: {
        params: BillingParams,
        response: { 200: BillingState, 403: ProblemSchema, 404: ProblemSchema },
      },
    },
    async (request, reply) => {
      try {
        // Reconcile the latest local subscription before rendering the state,
        // but never hold a database transaction during the provider request.
        await subscriptionService.refreshSubscription(request.params.tenantId)
        if (deps.termsVersion) {
          await subscriptionService.completeOnboardingIfEligible(request.params.tenantId, deps.termsVersion)
        }
        return reply.send(
          await presentState(
            deps,
            request.params.tenantId,
            request.sessionUser!.id,
            request.organization?.role === 'owner',
          ),
        )
      } catch (error) {
        return handleBillingError(reply, error)
      }
    },
  )

  app.post(
    '/organizations/:tenantId/billing/activate',
    {
      preHandler: [requireOrganizationAccess(deps.db), requireOwner],
      schema: {
        params: BillingParams,
        body: ActivateBody,
        response: {
          200: BillingState,
          400: ProblemSchema,
          403: ProblemSchema,
          409: ProblemSchema,
          502: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const tenantId = request.params.tenantId
      try {
        const current = await withTenant(deps.db, tenantId, async (tx) => {
          const [tenant] = await tx.select().from(t.tenant).where(eq(t.tenant.tenantId, tenantId)).limit(1)
          const active = await makeAssignmentService({ db: deps.db }).getActiveAssignment(tenantId, tx)
          return { tenant: tenant ?? null, active }
        })
        if (!current.tenant)
          return sendProblem(reply, 404, 'ORGANIZATION_NOT_FOUND', 'Organização não encontrada')
        if (current.tenant.onboardingStep !== 'billing') {
          return sendProblem(
            reply,
            409,
            'BILLING_STEP_REQUIRED',
            'Avance o onboarding até a etapa de contratação',
          )
        }
        if (
          !deps.termsVersion ||
          current.tenant.termsVersion !== deps.termsVersion ||
          !current.tenant.termsAcceptedAt
        ) {
          return sendProblem(
            reply,
            409,
            'TERMS_ACCEPTANCE_REQUIRED',
            'Aceite os termos vigentes antes de contratar',
          )
        }
        if (!current.active) {
          return sendProblem(
            reply,
            409,
            'PLAN_ASSIGNMENT_REQUIRED',
            'A organização não possui plano atribuído',
          )
        }

        const billingContact: BillingContact = request.body.billingContact
        await subscriptionService.activateBilling({
          tenantId,
          expectedAssignmentId: request.body.expectedAssignmentId,
          paymentMethodId: request.body.paymentMethodId,
          billingContact,
          idempotencyKey: request.body.idempotencyKey,
        })
        await subscriptionService.completeOnboardingIfEligible(tenantId, deps.termsVersion)
        return reply.send(await presentState(deps, tenantId, request.sessionUser!.id, true))
      } catch (error) {
        return handleBillingError(reply, error)
      }
    },
  )
}
