/**
 * Assignment Service — Gerencia atribuições de planos comerciais a tenants.
 *
 * Separa a decisão comercial (admin atribui plano) da contratação técnica
 * (subscription no Stripe).
 */

import type { Db, DbTx } from '@comprova/db'
import * as t from '@comprova/db'
import { eq, and, isNull, sql } from '@comprova/db'

export interface ActivePlanAssignment {
  readonly assignment: t.TenantPlanAssignment
  readonly plan: t.BillingPlan
}

export interface AssignmentServiceDeps {
  readonly db: Db
}

/**
 * Erro quando plano atribuído difere do plano da contratação.
 */
export class PlanMismatchError extends Error {
  constructor(
    public readonly expectedPlanId: string,
    public readonly actualPlanId: string,
  ) {
    super(`Plano informado (${actualPlanId}) difere do plano atribuído (${expectedPlanId})`)
    this.name = 'PlanMismatchError'
  }
}

export const makeAssignmentService = (deps: AssignmentServiceDeps) => {
  const { db } = deps

  /**
   * Busca a atribuição vigente do tenant.
   */
  const getActiveAssignment = async (
    tenantId: string,
    tx?: Db | DbTx,
  ): Promise<ActivePlanAssignment | null> => {
    const client = tx ?? db

    // Busca atribuição vigente (ended_at IS NULL)
    const [assignmentRow] = await client
      .select()
      .from(t.tenantPlanAssignment)
      .where(and(eq(t.tenantPlanAssignment.tenantId, tenantId), isNull(t.tenantPlanAssignment.endedAt)))
      .orderBy(sql`${t.tenantPlanAssignment.startedAt} DESC`)
      .limit(1)

    if (!assignmentRow) return null

    const [plan] = await client
      .select()
      .from(t.billingPlan)
      .where(eq(t.billingPlan.id, assignmentRow.planId))
      .limit(1)

    if (!plan) return null

    return { assignment: assignmentRow, plan }
  }

  /**
   * Busca atribuição vigente COM lock (FOR UPDATE).
   * Usado antes de operações de billing para prevenir race conditions.
   */
  const getActiveAssignmentForUpdate = async (
    tenantId: string,
    tx: Db | DbTx,
  ): Promise<ActivePlanAssignment | null> => {
    const client = tx

    const [assignmentRow] = await client
      .select()
      .from(t.tenantPlanAssignment)
      .where(and(eq(t.tenantPlanAssignment.tenantId, tenantId), isNull(t.tenantPlanAssignment.endedAt)))
      .orderBy(sql`${t.tenantPlanAssignment.startedAt} DESC`)
      .limit(1)
      .for('update')

    if (!assignmentRow) return null

    const [plan] = await client
      .select()
      .from(t.billingPlan)
      .where(eq(t.billingPlan.id, assignmentRow.planId))
      .limit(1)

    if (!plan) return null

    return { assignment: assignmentRow, plan }
  }

  /**
   * Cria uma nova atribuição de plano (inicial ou upgrade/downgrade).
   * Se já existe atribuição vigente, encerra a anterior antes de criar nova.
   */
  const createAssignment = async (
    tenantId: string,
    planId: string,
    options: {
      readonly source?: 'admin' | 'onboarding' | 'upgrade' | 'downgrade' | 'webhook_sync' | 'migration'
      readonly createdByAdminId?: string
      readonly changeReason?: string
      readonly agreedPriceMicros?: number
      readonly currency?: string
      readonly tx?: DbTx
    } = {},
  ): Promise<t.TenantPlanAssignment> => {
    const {
      source = 'admin',
      createdByAdminId,
      changeReason,
      agreedPriceMicros,
      currency,
      tx,
    } = options

    const client = tx ?? db

    // Busca plano
    const [plan] = await client.select().from(t.billingPlan).where(eq(t.billingPlan.id, planId)).limit(1)
    if (!plan) {
      throw new Error(`Plan not found: ${planId}`)
    }

    const agreedPrice = agreedPriceMicros ?? plan.monthlyPriceMicros

    return client.transaction(async (tx) => {
      // Busca atribuição vigente COM lock DENTRO da transação
      const activeAssignment = await getActiveAssignmentForUpdate(tenantId, tx)

      if (activeAssignment) {
        // Encerra atribuição anterior
        const endReason =
          source === 'upgrade' ? 'upgrade' : source === 'downgrade' ? 'downgrade' : 'admin_override'

        await tx
          .update(t.tenantPlanAssignment)
          .set({
            endedAt: sql`now()`,
            endReason,
            // Preserva o changeReason original da atribuição antiga
            updatedAt: sql`now()`,
          })
          .where(eq(t.tenantPlanAssignment.assignmentId, activeAssignment.assignment.assignmentId))
      }

      // Cria nova atribuição
      const [assignment] = await tx
        .insert(t.tenantPlanAssignment)
        .values({
          tenantId,
          planId,
          startedAt: sql`now()`,
          agreedPriceMicros: agreedPrice,
          currency: currency ?? plan.currency,
          source,
          createdByAdminId,
          // Novo motivo é armazenado apenas na nova atribuição
          changeReason: changeReason ?? `Atribuição inicial (${source})`,
        })
        .returning()

      if (!assignment) {
        throw new Error('Failed to create plan assignment')
      }

      return assignment
    })
  }

  /**
   * Encerra atribuição vigente (cancelamento, upgrade, downgrade).
   */
  const endAssignment = async (
    tenantId: string,
    endReason: 'cancellation' | 'upgrade' | 'downgrade' | 'admin_override',
    tx?: DbTx,
  ): Promise<t.TenantPlanAssignment | null> => {
    const client = tx ?? db

    const [updated] = await client
      .update(t.tenantPlanAssignment)
      .set({
        endedAt: sql`statement_timestamp()`,
        endReason,
        updatedAt: sql`now()`,
      })
      .where(and(eq(t.tenantPlanAssignment.tenantId, tenantId), isNull(t.tenantPlanAssignment.endedAt)))
      .returning()

    return updated ?? null
  }

  /**
   * Lista histórico de atribuições do tenant.
   */
  const getAssignmentHistory = async (
    tenantId: string,
    tx?: Db | DbTx,
  ): Promise<readonly (t.TenantPlanAssignment & { plan: t.BillingPlan })[]> => {
    const client = tx ?? db

    const assignments = await client
      .select({
        assignment: t.tenantPlanAssignment,
        plan: t.billingPlan,
      })
      .from(t.tenantPlanAssignment)
      .innerJoin(t.billingPlan, eq(t.tenantPlanAssignment.planId, t.billingPlan.id))
      .where(eq(t.tenantPlanAssignment.tenantId, tenantId))
      .orderBy(sql`${t.tenantPlanAssignment.startedAt} DESC`)

    return assignments.map(({ assignment, plan }) => ({ ...assignment, plan }))
  }

  /**
   * Busca atribuição vigente (pública, sem lock).
   */
  const getActivePlanAssignment = async (
    tenantId: string,
    tx?: Db | DbTx,
  ): Promise<ActivePlanAssignment | null> => {
    return getActiveAssignment(tenantId, tx)
  }

  /**
   * Atualiza status de sincronização com provider (Stripe).
   */
  const updateProviderSyncStatus = async (
    assignmentId: string,
    status: 'synced' | 'divergent' | 'failed',
    tx?: DbTx,
  ): Promise<void> => {
    const client = tx ?? db

    await client
      .update(t.tenantPlanAssignment)
      .set({
        providerSyncStatus: status,
        lastSyncedAt: sql`now()`,
        updatedAt: sql`now()`,
      })
      .where(eq(t.tenantPlanAssignment.assignmentId, assignmentId))
  }

  /**
   * Valida se o plano informado corresponde ao plano atribuído.
   * Lança PlanMismatchError se divergir.
   */
  const validatePlanAssignment = async (tenantId: string, planId: string, tx?: DbTx): Promise<void> => {
    const activeAssignment = await getActiveAssignment(tenantId, tx)

    if (!activeAssignment) {
      throw new Error(`No active plan assignment for tenant ${tenantId}`)
    }

    if (activeAssignment.assignment.planId !== planId) {
      throw new PlanMismatchError(activeAssignment.assignment.planId, planId)
    }
  }

  return {
    getActiveAssignment,
    getActiveAssignmentForUpdate,
    createAssignment,
    endAssignment,
    getAssignmentHistory,
    getActivePlanAssignment,
    updateProviderSyncStatus,
    validatePlanAssignment,
  }
}

export type AssignmentService = ReturnType<typeof makeAssignmentService>
