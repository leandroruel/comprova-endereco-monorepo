/**
 * Assignment Service — decisão comercial de plano, independente da contratação.
 *
 * Toda mutação serializa o tenant com FOR UPDATE antes de validar operação de
 * contratação, subscription e atribuição. Nenhuma chamada externa é feita aqui.
 */

import type { Db, DbTx } from '@comprova/db'
import * as t from '@comprova/db'
import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from '@comprova/db'

export interface AssignmentAdmin {
  readonly id: string
  readonly name: string
  readonly email: string
}

export interface ActivePlanAssignment {
  readonly assignment: t.TenantPlanAssignment
  readonly plan: t.BillingPlan
  readonly createdByAdmin: AssignmentAdmin | null
}

export type PlanAssignmentErrorCode =
  | 'ORGANIZATION_NOT_FOUND'
  | 'PLAN_NOT_FOUND'
  | 'PLAN_UNAVAILABLE'
  | 'ASSIGNMENT_NOT_FOUND'
  | 'ASSIGNMENT_ALREADY_EXISTS'
  | 'ASSIGNMENT_CONFLICT'
  | 'ASSIGNMENT_LOCKED'
  | 'PLAN_ASSIGNMENT_REQUIRED'
  | 'PLAN_MISMATCH'

export class PlanAssignmentError extends Error {
  constructor(
    public readonly code: PlanAssignmentErrorCode,
    message: string,
    public readonly status: 400 | 404 | 409 = 409,
  ) {
    super(message)
    this.name = 'PlanAssignmentError'
  }
}

export class PlanMismatchError extends PlanAssignmentError {
  constructor(
    public readonly expectedPlanId: string,
    public readonly actualPlanId: string,
  ) {
    super('PLAN_MISMATCH', `Plano informado (${actualPlanId}) difere do plano atribuído (${expectedPlanId})`)
    this.name = 'PlanMismatchError'
  }
}

export class AssignmentLockedError extends PlanAssignmentError {
  constructor(
    public readonly tenantId: string,
    public readonly reason: string,
  ) {
    super('ASSIGNMENT_LOCKED', reason)
    this.name = 'AssignmentLockedError'
  }
}

export interface AssignmentServiceDeps {
  readonly db: Db
}

export interface AssignPlanInput {
  readonly tenantId: string
  readonly planId: string
  readonly adminUserId: string
  readonly reason?: string
  /**
   * Reservado para importação/backfill. A API administrativa não expõe preço
   * negociado; sem valor, usa o preço vigente do catálogo.
   */
  readonly agreedPriceMicros?: number
}

export interface ReplaceAssignmentInput extends AssignPlanInput {
  readonly expectedAssignmentId: string
}

export interface CancelAssignmentInput {
  readonly tenantId: string
  readonly adminUserId: string
  readonly expectedAssignmentId: string
  readonly reason?: string
}

export interface AssignmentBlock {
  readonly code:
    | 'CONTRACTING_IN_PROGRESS'
    | 'CONTRACTING_RECONCILIATION'
    | 'SUBSCRIPTION_INCOMPLETE'
    | 'SUBSCRIPTION_EFFECTIVE'
  readonly operationId?: string
  /** Classificação da falha quando `code = 'CONTRACTING_RECONCILIATION'`. */
  readonly failureClass?: t.BillingFailureClass
  readonly subscriptionId?: string
  readonly subscriptionStatus?: t.TenantSubscription['status']
}

const EFFECTIVE_SUBSCRIPTION_STATUSES = ['active', 'trialing', 'past_due', 'paused', 'unpaid'] as const

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

const lockTenant = async (tx: DbTx, tenantId: string): Promise<void> => {
  const rows = await tx.execute(sql`SELECT tenant_id FROM tenant WHERE tenant_id = ${tenantId} FOR UPDATE`)
  if (rows.length === 0) {
    throw new PlanAssignmentError('ORGANIZATION_NOT_FOUND', 'Organização não encontrada', 404)
  }
}

const getAdmin = async (client: Db | DbTx, adminId: string | null): Promise<AssignmentAdmin | null> => {
  if (adminId === null) return null
  const [admin] = await client
    .select({ id: t.adminAuthUser.id, name: t.adminAuthUser.name, email: t.adminAuthUser.email })
    .from(t.adminAuthUser)
    .where(eq(t.adminAuthUser.id, adminId))
    .limit(1)
  return admin ?? null
}

const getPlan = async (client: Db | DbTx, planId: string): Promise<t.BillingPlan> => {
  const [plan] = await client.select().from(t.billingPlan).where(eq(t.billingPlan.id, planId)).limit(1)
  if (!plan) throw new PlanAssignmentError('PLAN_NOT_FOUND', 'Plano não encontrado', 404)
  if (!plan.isActive || plan.status !== 'active') {
    throw new PlanAssignmentError('PLAN_UNAVAILABLE', 'Plano não está disponível para novas atribuições')
  }
  return plan
}

const buildCommercialSnapshot = async (
  client: Db | DbTx,
  plan: t.BillingPlan,
  agreedPriceMicros: number,
): Promise<t.CommercialPlanSnapshot> => {
  const services = await client
    .select({
      serviceId: t.catalogService.id,
      name: t.catalogService.name,
      slug: t.catalogService.slug,
      enabled: t.billingPlanService.enabled,
      includedQuantity: t.billingPlanService.includedQuantity,
      maxUsage: t.billingPlanService.maxUsage,
      config: t.billingPlanService.config,
    })
    .from(t.billingPlanService)
    .innerJoin(t.catalogService, eq(t.billingPlanService.serviceId, t.catalogService.id))
    .where(eq(t.billingPlanService.planId, plan.id))
    .orderBy(t.catalogService.name, t.catalogService.id)

  return {
    version: 2,
    planName: plan.name,
    planSlug: plan.slug,
    billingModel: plan.billingModel,
    currency: plan.currency,
    planMonthlyPriceMicros: plan.monthlyPriceMicros,
    providerPriceId: plan.providerPriceId,
    agreedPriceMicros,
    includedValidations: plan.includedValidations,
    includedCredentials: plan.includedCredentials,
    pricePerValidationMicros: plan.pricePerValidationMicros,
    pricePerCredentialMicros: plan.pricePerCredentialMicros,
    maxValidationsPerMonth: plan.maxValidationsPerMonth,
    maxCredentialsPerMonth: plan.maxCredentialsPerMonth,
    maxApiKeys: plan.maxApiKeys,
    maxWebhooks: plan.maxWebhooks,
    overageAllowed: plan.overageAllowed,
    maxOverageUnits: plan.maxOverageUnits,
    features: asRecord(plan.features),
    interval: plan.interval,
    intervalCount: plan.intervalCount,
    trialPeriodDays: plan.trialPeriodDays,
    services: services.map((service) => ({ ...service, config: asRecord(service.config) })),
  }
}

export const makeAssignmentService = (deps: AssignmentServiceDeps) => {
  const { db } = deps

  const getActiveAssignment = async (
    tenantId: string,
    tx?: Db | DbTx,
  ): Promise<ActivePlanAssignment | null> => {
    const client = tx ?? db
    const [assignment] = await client
      .select()
      .from(t.tenantPlanAssignment)
      .where(and(eq(t.tenantPlanAssignment.tenantId, tenantId), isNull(t.tenantPlanAssignment.endedAt)))
      .orderBy(desc(t.tenantPlanAssignment.startedAt))
      .limit(1)
    if (!assignment) return null

    const [[plan], createdByAdmin] = await Promise.all([
      client.select().from(t.billingPlan).where(eq(t.billingPlan.id, assignment.planId)).limit(1),
      getAdmin(client, assignment.createdByAdminId),
    ])
    if (!plan) return null
    return { assignment, plan, createdByAdmin }
  }

  const getActiveAssignmentForUpdate = async (
    tenantId: string,
    tx: DbTx,
  ): Promise<ActivePlanAssignment | null> => {
    const [assignment] = await tx
      .select()
      .from(t.tenantPlanAssignment)
      .where(and(eq(t.tenantPlanAssignment.tenantId, tenantId), isNull(t.tenantPlanAssignment.endedAt)))
      .orderBy(desc(t.tenantPlanAssignment.startedAt))
      .limit(1)
      .for('update')
    if (!assignment) return null

    const [[plan], createdByAdmin] = await Promise.all([
      tx.select().from(t.billingPlan).where(eq(t.billingPlan.id, assignment.planId)).limit(1),
      getAdmin(tx, assignment.createdByAdminId),
    ])
    if (!plan) return null
    return { assignment, plan, createdByAdmin }
  }

  const getAssignmentBlock = async (tenantId: string, tx?: Db | DbTx): Promise<AssignmentBlock | null> => {
    const client = tx ?? db
    const [operation] = await client
      .select({
        operationId: t.tenantBillingOperation.operationId,
        status: t.tenantBillingOperation.status,
        failureClass: t.tenantBillingOperation.failureClass,
      })
      .from(t.tenantBillingOperation)
      .where(
        and(
          eq(t.tenantBillingOperation.tenantId, tenantId),
          or(
            eq(t.tenantBillingOperation.status, 'in_progress'),
            and(
              eq(t.tenantBillingOperation.status, 'failed'),
              isNull(t.tenantBillingOperation.reconciledAt),
              // Falhas comprovadamente anteriores ao provider não bloqueiam a
              // atribuição. Resultados incertos, falhas de persistência e
              // registros legados sem classificação continuam bloqueando.
              or(
                eq(t.tenantBillingOperation.failureClass, 'uncertain'),
                eq(t.tenantBillingOperation.failureClass, 'persistence'),
                isNull(t.tenantBillingOperation.failureClass),
                isNotNull(t.tenantBillingOperation.providerSubscriptionId),
              ),
            ),
          ),
        ),
      )
      .orderBy(desc(t.tenantBillingOperation.createdAt))
      .limit(1)
    if (operation) {
      return {
        code: operation.status === 'failed' ? 'CONTRACTING_RECONCILIATION' : 'CONTRACTING_IN_PROGRESS',
        operationId: operation.operationId,
        failureClass: operation.failureClass ?? undefined,
      }
    }

    const [incomplete] = await client
      .select({ id: t.tenantSubscription.id, status: t.tenantSubscription.status })
      .from(t.tenantSubscription)
      .where(and(eq(t.tenantSubscription.tenantId, tenantId), eq(t.tenantSubscription.status, 'incomplete')))
      .orderBy(desc(t.tenantSubscription.createdAt))
      .limit(1)
    if (incomplete) {
      return {
        code: 'SUBSCRIPTION_INCOMPLETE',
        subscriptionId: incomplete.id,
        subscriptionStatus: incomplete.status,
      }
    }

    const [effective] = await client
      .select({ id: t.tenantSubscription.id, status: t.tenantSubscription.status })
      .from(t.tenantSubscription)
      .where(
        and(
          eq(t.tenantSubscription.tenantId, tenantId),
          inArray(t.tenantSubscription.status, [...EFFECTIVE_SUBSCRIPTION_STATUSES]),
        ),
      )
      .orderBy(desc(t.tenantSubscription.createdAt))
      .limit(1)
    if (effective) {
      return {
        code: 'SUBSCRIPTION_EFFECTIVE',
        subscriptionId: effective.id,
        subscriptionStatus: effective.status,
      }
    }
    return null
  }

  const assertCanModify = async (tenantId: string, tx: DbTx): Promise<void> => {
    const block = await getAssignmentBlock(tenantId, tx)
    if (!block) return
    const reason =
      block.code === 'CONTRACTING_IN_PROGRESS'
        ? 'Existe uma operação de contratação em andamento'
        : block.code === 'CONTRACTING_RECONCILIATION'
          ? 'Uma operação de contratação falhou com resultado externo incerto e precisa de retry ou reconciliação'
          : block.code === 'SUBSCRIPTION_INCOMPLETE'
            ? 'Existe uma contratação incompleta aguardando conclusão ou reconciliação'
            : `Existe uma assinatura efetiva (${block.subscriptionStatus}); use o fluxo de upgrade/downgrade`
    throw new AssignmentLockedError(tenantId, reason)
  }

  const insertAssignment = async (
    tx: DbTx,
    input: AssignPlanInput,
    source: t.AssignmentSource,
  ): Promise<ActivePlanAssignment> => {
    const plan = await getPlan(tx, input.planId)
    const agreedPriceMicros = input.agreedPriceMicros ?? plan.monthlyPriceMicros
    const snapshot = await buildCommercialSnapshot(tx, plan, agreedPriceMicros)
    const [assignment] = await tx
      .insert(t.tenantPlanAssignment)
      .values({
        tenantId: input.tenantId,
        planId: input.planId,
        startedAt: sql`now()`,
        agreedPriceMicros,
        currency: plan.currency,
        commercialSnapshot: snapshot,
        source,
        createdByAdminId: input.adminUserId,
        changeReason: input.reason?.trim() || null,
      })
      .returning()
    if (!assignment) throw new Error('Falha ao persistir atribuição')

    const createdByAdmin = await getAdmin(tx, input.adminUserId)
    return { assignment, plan, createdByAdmin }
  }

  const insertAudit = async (
    tx: DbTx,
    action:
      | 'tenant_plan_assignment.created'
      | 'tenant_plan_assignment.replaced'
      | 'tenant_plan_assignment.canceled',
    result: ActivePlanAssignment,
    adminUserId: string,
    reason?: string,
    previousAssignmentId?: string,
  ): Promise<void> => {
    await tx.insert(t.auditLog).values({
      tenantId: result.assignment.tenantId,
      actor: adminUserId,
      action,
      targetType: 'tenant_plan_assignment',
      targetId: result.assignment.assignmentId,
      details: {
        planId: result.assignment.planId,
        assignmentId: result.assignment.assignmentId,
        previousAssignmentId: previousAssignmentId ?? null,
        reason: reason?.trim() || null,
      },
    })
  }

  const assignPlan = async (input: AssignPlanInput, tx?: DbTx): Promise<ActivePlanAssignment> => {
    const run = async (client: DbTx): Promise<ActivePlanAssignment> => {
      await lockTenant(client, input.tenantId)
      await assertCanModify(input.tenantId, client)
      const current = await getActiveAssignmentForUpdate(input.tenantId, client)
      if (current) {
        throw new PlanAssignmentError(
          'ASSIGNMENT_ALREADY_EXISTS',
          'Já existe uma atribuição vigente; use a operação de substituição',
        )
      }
      const result = await insertAssignment(client, input, 'admin')
      await insertAudit(client, 'tenant_plan_assignment.created', result, input.adminUserId, input.reason)
      return result
    }
    // Permite que cadastros maiores (ex.: organização + owner) compartilhem a
    // mesma transação; sem tx explícita, preserva o comportamento original.
    return tx ? run(tx) : db.transaction(run)
  }

  const replaceAssignment = async (input: ReplaceAssignmentInput): Promise<ActivePlanAssignment> =>
    db.transaction(async (tx) => {
      await lockTenant(tx, input.tenantId)
      await assertCanModify(input.tenantId, tx)
      const current = await getActiveAssignmentForUpdate(input.tenantId, tx)
      if (!current) {
        throw new PlanAssignmentError('ASSIGNMENT_NOT_FOUND', 'Nenhuma atribuição vigente encontrada', 404)
      }
      if (current.assignment.assignmentId !== input.expectedAssignmentId) {
        throw new PlanAssignmentError(
          'ASSIGNMENT_CONFLICT',
          'A atribuição foi alterada por outra operação; recarregue antes de tentar novamente',
        )
      }

      await tx
        .update(t.tenantPlanAssignment)
        .set({ endedAt: sql`now()`, endReason: 'admin_override', updatedAt: sql`now()` })
        .where(eq(t.tenantPlanAssignment.assignmentId, current.assignment.assignmentId))

      const result = await insertAssignment(tx, input, 'admin')
      await insertAudit(
        tx,
        'tenant_plan_assignment.replaced',
        result,
        input.adminUserId,
        input.reason,
        current.assignment.assignmentId,
      )
      return result
    })

  const cancelAssignment = async (input: CancelAssignmentInput): Promise<ActivePlanAssignment> =>
    db.transaction(async (tx) => {
      await lockTenant(tx, input.tenantId)
      await assertCanModify(input.tenantId, tx)
      const current = await getActiveAssignmentForUpdate(input.tenantId, tx)
      if (!current) {
        throw new PlanAssignmentError('ASSIGNMENT_NOT_FOUND', 'Nenhuma atribuição vigente encontrada', 404)
      }
      if (current.assignment.assignmentId !== input.expectedAssignmentId) {
        throw new PlanAssignmentError(
          'ASSIGNMENT_CONFLICT',
          'A atribuição foi alterada por outra operação; recarregue antes de tentar novamente',
        )
      }

      const [assignment] = await tx
        .update(t.tenantPlanAssignment)
        .set({ endedAt: sql`now()`, endReason: 'cancellation', updatedAt: sql`now()` })
        .where(eq(t.tenantPlanAssignment.assignmentId, current.assignment.assignmentId))
        .returning()
      if (!assignment) throw new Error('Falha ao cancelar atribuição')
      const result = { ...current, assignment }
      await insertAudit(tx, 'tenant_plan_assignment.canceled', result, input.adminUserId, input.reason)
      return result
    })

  const getAssignmentHistory = async (tenantId: string): Promise<readonly ActivePlanAssignment[]> => {
    const rows = await db
      .select({
        assignment: t.tenantPlanAssignment,
        plan: t.billingPlan,
        adminId: t.adminAuthUser.id,
        adminName: t.adminAuthUser.name,
        adminEmail: t.adminAuthUser.email,
      })
      .from(t.tenantPlanAssignment)
      .innerJoin(t.billingPlan, eq(t.tenantPlanAssignment.planId, t.billingPlan.id))
      .leftJoin(t.adminAuthUser, eq(t.tenantPlanAssignment.createdByAdminId, t.adminAuthUser.id))
      .where(eq(t.tenantPlanAssignment.tenantId, tenantId))
      .orderBy(desc(t.tenantPlanAssignment.startedAt), desc(t.tenantPlanAssignment.createdAt))

    return rows.map(({ assignment, plan, adminId, adminName, adminEmail }) => ({
      assignment,
      plan,
      createdByAdmin:
        adminId === null || adminName === null || adminEmail === null
          ? null
          : { id: adminId, name: adminName, email: adminEmail },
    }))
  }

  const updateProviderSyncStatus = async (
    assignmentId: string,
    status: 'synced' | 'divergent' | 'failed',
    tx?: DbTx,
  ): Promise<void> => {
    const client = tx ?? db
    await client
      .update(t.tenantPlanAssignment)
      .set({ providerSyncStatus: status, lastSyncedAt: sql`now()`, updatedAt: sql`now()` })
      .where(eq(t.tenantPlanAssignment.assignmentId, assignmentId))
  }

  const validatePlanAssignment = async (tenantId: string, planId: string, tx?: DbTx): Promise<void> => {
    const active = await getActiveAssignment(tenantId, tx)
    if (!active) {
      throw new PlanAssignmentError(
        'PLAN_ASSIGNMENT_REQUIRED',
        'A organização precisa de uma atribuição vigente antes da contratação',
      )
    }
    if (active.assignment.planId !== planId) throw new PlanMismatchError(active.assignment.planId, planId)
  }

  return {
    getActiveAssignment,
    getActivePlanAssignment: getActiveAssignment,
    getActiveAssignmentForUpdate,
    getAssignmentBlock,
    getAssignmentHistory,
    assignPlan,
    replaceAssignment,
    cancelAssignment,
    updateProviderSyncStatus,
    validatePlanAssignment,
    hasActiveSubscription: async (tenantId: string, tx?: Db | DbTx): Promise<boolean> =>
      (await getAssignmentBlock(tenantId, tx)) !== null,
    canModifyAssignment: async (tenantId: string, tx?: Db | DbTx): Promise<boolean> =>
      (await getAssignmentBlock(tenantId, tx)) === null,
    /** @deprecated Use assignPlan; mantido apenas para compatibilidade do PR #98. */
    createAssignment: async (
      tenantId: string,
      planId: string,
      options: {
        readonly createdByAdminId?: string
        readonly changeReason?: string
        readonly agreedPriceMicros?: number
      } = {},
    ): Promise<t.TenantPlanAssignment> => {
      if (!options.createdByAdminId) {
        throw new PlanAssignmentError(
          'ASSIGNMENT_CONFLICT',
          'createdByAdminId é obrigatório para atribuições administrativas',
          400,
        )
      }
      const result = await assignPlan({
        tenantId,
        planId,
        adminUserId: options.createdByAdminId,
        reason: options.changeReason,
        agreedPriceMicros: options.agreedPriceMicros,
      })
      return result.assignment
    },
  }
}

export type AssignmentService = ReturnType<typeof makeAssignmentService>
