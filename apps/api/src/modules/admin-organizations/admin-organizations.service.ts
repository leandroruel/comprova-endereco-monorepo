import { randomUUID } from 'node:crypto'
import { and, eq, isNull, sql, SOFT_THRESHOLD_PERCENT } from '@comprova/db'
import * as t from '@comprova/db'
import type { Db } from '@comprova/db'
import { makeAssignmentService } from '@comprova/billing-core'
import type { NotificationDispatcher } from '@comprova/notifications'
import { hashInviteToken } from '../organizations/organizations.service.js'
import { presentPlanAssignment } from './plan-assignment.presenter.js'
import type {
  AdminFinance,
  AdminOrganizationDetailResponse,
  AdminOrganizationListItem,
  AdminOrganizationsQuery,
  AdminOrganizationsResponse,
  AdminUsage,
  AdminUsagePeriodQuery,
  AdminSubscription,
  CreateAdminOrganizationBody,
  CreateAdminOrganizationResponse,
  ReissueOwnerInvitationResponse,
} from './admin-organizations.schema.js'

export interface AdminOrganizationsDeps {
  readonly adminDb: Db
  readonly termsVersion: string | null
  readonly termsDocumentHash: string | null
  readonly notifications?: NotificationDispatcher
}

export class AdminOrganizationRegistrationError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'AdminOrganizationRegistrationError'
  }
}

const OWNER_INVITATION_DAYS = 7

interface ListRow extends Record<string, unknown> {
  readonly total: number
  readonly tenantId: string
  readonly name: string
  readonly legalName: string | null
  readonly document: string | null
  readonly type: string
  readonly status: string
  readonly onboardingStatus: string
  readonly createdAt: Date
  readonly planId: string | null
  readonly planName: string | null
  readonly planSlug: string | null
  readonly assignedPlanId: string | null
  readonly assignedPlanName: string | null
  readonly assignedPlanSlug: string | null
  readonly subscriptionStatus: AdminOrganizationListItem['subscriptionStatus']
  readonly currentPeriodEnd: Date | null
  readonly usageUnits: number
  readonly usageEventCount: number
}

const iso = (value: Date | string): string =>
  value instanceof Date ? value.toISOString() : new Date(value).toISOString()
const optionalIso = (value: Date | string | null): string | null => (value === null ? null : iso(value))
const escapeLike = (value: string): string => value.replace(/[\\%_]/g, (char) => `\\${char}`)
// O segundo AT TIME ZONE devolve timestamptz: sem ele, o Postgres interpreta
// o timestamp sem fuso na TimeZone da sessão ao comparar com occurred_at.
// O intervalo do limite final é somado antes dessa conversão para que a
// aritmética de meses não use o calendário/offset da sessão.
const currentPeriodStart = sql`(date_trunc('month', transaction_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`
const nextPeriodStart = sql`((date_trunc('month', transaction_timestamp() AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC')`

const selectedSubscription = (tenantId: string | ReturnType<typeof sql>) => sql`
  SELECT DISTINCT ON (tenant_id)
    tenant_id, subscription_id AS id, plan_id, status, period_start, period_end, current_period_start,
    current_period_end, trial_start, trial_end, canceled_at, created_at
  FROM tenant_subscription
  WHERE tenant_id = ${tenantId}
  ORDER BY tenant_id,
    CASE WHEN status IN ('active', 'trialing', 'incomplete', 'past_due', 'paused', 'unpaid') THEN 0 ELSE 1 END,
    created_at DESC
`

const activeAssignment = (tenantId: string | ReturnType<typeof sql>) => sql`
  SELECT tenant_id, assignment_id, plan_id
  FROM tenant_plan_assignment
  WHERE tenant_id = ${tenantId} AND ended_at IS NULL
`

const listOrganizations = async (
  db: Db,
  query: AdminOrganizationsQuery,
): Promise<AdminOrganizationsResponse> => {
  const conditions = [sql`true`]
  const search = query.search?.trim()
  if (search) {
    const pattern = `%${escapeLike(search)}%`
    conditions.push(sql`(
      t.name ILIKE ${pattern} ESCAPE '\\' OR
      t.legal_name ILIKE ${pattern} ESCAPE '\\' OR
      t.document ILIKE ${pattern} ESCAPE '\\' OR
      t.tenant_id::text ILIKE ${pattern} ESCAPE '\\'
    )`)
  }
  if (query.status) conditions.push(sql`t.status = ${query.status}`)
  if (query.onboardingStatus) conditions.push(sql`t.onboarding_status = ${query.onboardingStatus}`)
  if (query.planId) conditions.push(sql`assigned.plan_id = ${query.planId}`)
  if (query.subscriptionStatus === 'none') {
    conditions.push(sql`selected.tenant_id IS NULL`)
  } else if (query.subscriptionStatus) {
    conditions.push(sql`selected.status = ${query.subscriptionStatus}`)
  }

  const [countRow] = await db.execute<{ readonly total: number }>(sql`
    SELECT count(*)::int AS total
    FROM tenant t
    LEFT JOIN LATERAL (${selectedSubscription(sql.raw('t.tenant_id'))}) selected ON selected.tenant_id = t.tenant_id
    LEFT JOIN LATERAL (${activeAssignment(sql.raw('t.tenant_id'))}) assigned ON assigned.tenant_id = t.tenant_id
    LEFT JOIN billing_plan bp ON bp.plan_id = selected.plan_id
    LEFT JOIN billing_plan assigned_bp ON assigned_bp.plan_id = assigned.plan_id
    WHERE ${and(...conditions)}
  `)

  const rows = await db.execute<ListRow>(sql`
    SELECT
      t.tenant_id AS "tenantId",
      t.name,
      t.legal_name AS "legalName",
      t.document,
      t.type,
      t.status,
      t.onboarding_status AS "onboardingStatus",
      t.created_at AS "createdAt",
      selected.plan_id AS "planId",
      bp.name AS "planName",
      bp.slug AS "planSlug",
      assigned.plan_id AS "assignedPlanId",
      assigned_bp.name AS "assignedPlanName",
      assigned_bp.slug AS "assignedPlanSlug",
      selected.status AS "subscriptionStatus",
      selected.current_period_end AS "currentPeriodEnd",
      COALESCE(usage.units, 0)::int AS "usageUnits",
      COALESCE(usage.event_count, 0)::int AS "usageEventCount"
    FROM tenant t
    LEFT JOIN LATERAL (${selectedSubscription(sql.raw('t.tenant_id'))}) selected ON selected.tenant_id = t.tenant_id
    LEFT JOIN LATERAL (${activeAssignment(sql.raw('t.tenant_id'))}) assigned ON assigned.tenant_id = t.tenant_id
    LEFT JOIN billing_plan bp ON bp.plan_id = selected.plan_id
    LEFT JOIN billing_plan assigned_bp ON assigned_bp.plan_id = assigned.plan_id
    LEFT JOIN LATERAL (
      SELECT
        SUM(units) FILTER (WHERE billable) AS units,
        COUNT(*) AS event_count
      FROM usage_event
      WHERE tenant_id = t.tenant_id
        AND occurred_at >= ${currentPeriodStart} AND occurred_at < ${nextPeriodStart}
    ) usage ON true
    WHERE ${and(...conditions)}
    ORDER BY t.created_at DESC, t.tenant_id ASC
    LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}
  `)

  const organizations = rows.map((row): AdminOrganizationListItem => ({
    tenantId: row.tenantId,
    name: row.name,
    legalName: row.legalName,
    document: row.document,
    type: row.type,
    status: row.status,
    onboardingStatus: row.onboardingStatus,
    createdAt: iso(row.createdAt),
    plan: row.planId === null ? null : { id: row.planId, name: row.planName!, slug: row.planSlug! },
    assignedPlan:
      row.assignedPlanId === null
        ? null
        : { id: row.assignedPlanId, name: row.assignedPlanName!, slug: row.assignedPlanSlug! },
    subscriptionStatus: row.subscriptionStatus,
    currentPeriodEnd: optionalIso(row.currentPeriodEnd),
    usage: { units: Number(row.usageUnits), eventCount: Number(row.usageEventCount) },
  }))

  return {
    organizations,
    total: Number(countRow?.total ?? 0),
    page: query.page,
    pageSize: query.pageSize,
  }
}

const getUsage = async (
  db: Db,
  tenantId: string,
  monthlyQuota: number | null,
  query: AdminUsagePeriodQuery,
): Promise<AdminUsage> => {
  const now = new Date()
  const periodStart = query.periodStart
    ? new Date(query.periodStart)
    : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  const periodEnd = query.periodEnd
    ? new Date(query.periodEnd)
    : new Date(Date.UTC(periodStart.getUTCFullYear(), periodStart.getUTCMonth() + 1, 1))

  const [summary] = await db.execute<{
    readonly totalEvents: number
    readonly billableUnits: number
  }>(sql`
    SELECT
      count(*)::int AS "totalEvents",
      COALESCE(sum(units) FILTER (WHERE billable), 0)::int AS "billableUnits"
    FROM usage_event
    WHERE tenant_id = ${tenantId}
      AND occurred_at >= ${periodStart.toISOString()}
      AND occurred_at < ${periodEnd.toISOString()}
  `)

  const totalEvents = Number(summary?.totalEvents ?? 0)
  const billableUnits = Number(summary?.billableUnits ?? 0)
  const utilizationPercent =
    monthlyQuota === null || monthlyQuota <= 0 ? null : (billableUnits / monthlyQuota) * 100
  const remainingUnits = monthlyQuota === null ? null : Math.max(0, monthlyQuota - billableUnits)

  const bySource = await db.execute<{
    readonly source: string | null
    readonly units: number
    readonly eventCount: number
  }>(sql`
    SELECT
      source,
      COALESCE(sum(units) FILTER (WHERE billable), 0)::int AS units,
      count(*)::int AS "eventCount"
    FROM usage_event
    WHERE tenant_id = ${tenantId}
      AND occurred_at >= ${periodStart.toISOString()}
      AND occurred_at < ${periodEnd.toISOString()}
    GROUP BY source
    ORDER BY units DESC, source ASC
  `)

  const history = await db.execute<{
    readonly periodStart: Date
    readonly units: number
    readonly eventCount: number
  }>(sql`
    SELECT
      date_trunc('month', occurred_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS "periodStart",
      COALESCE(sum(units) FILTER (WHERE billable), 0)::int AS units,
      count(*)::int AS "eventCount"
    FROM usage_event
    WHERE tenant_id = ${tenantId}
      AND occurred_at >= ${periodStart.toISOString()}
      AND occurred_at < ${periodEnd.toISOString()}
    GROUP BY date_trunc('month', occurred_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
    ORDER BY "periodStart" ASC
  `)

  const events = await db.execute<{
    readonly eventId: string
    readonly occurredAt: Date
    readonly eventType: string
    readonly kind: string
    readonly units: number
    readonly billable: boolean
    readonly source: string | null
  }>(sql`
    SELECT
      event_id AS "eventId",
      occurred_at AS "occurredAt",
      event_type AS "eventType",
      kind,
      units,
      billable,
      source
    FROM usage_event
    WHERE tenant_id = ${tenantId}
      AND occurred_at >= ${periodStart.toISOString()}
      AND occurred_at < ${periodEnd.toISOString()}
    ORDER BY occurred_at DESC, event_id DESC
    LIMIT 20
  `)

  return {
    periodStart: periodStart.toISOString(),
    periodEnd: periodEnd.toISOString(),
    totalEvents,
    billableUnits,
    hasUsageData: totalEvents > 0,
    monthlyQuota,
    softThresholdPercent: SOFT_THRESHOLD_PERCENT,
    isSoftLimitReached: utilizationPercent !== null && utilizationPercent >= SOFT_THRESHOLD_PERCENT,
    isHardLimitReached: utilizationPercent !== null && utilizationPercent >= 100,
    remainingUnits,
    utilizationPercent,
    bySource: bySource.map((row) => ({
      source: row.source,
      units: Number(row.units),
      eventCount: Number(row.eventCount),
    })),
    history: history.map((row) => ({
      periodStart: iso(row.periodStart),
      units: Number(row.units),
      eventCount: Number(row.eventCount),
    })),
    events: events.map((row) => ({
      eventId: row.eventId,
      occurredAt: iso(row.occurredAt),
      eventType: row.eventType,
      kind: row.kind,
      units: Number(row.units),
      billable: row.billable,
      source: row.source,
    })),
  }
}

const getFinance = async (db: Db, tenantId: string): Promise<AdminFinance> => {
  const totals = await db.execute<{
    readonly currency: string
    readonly totalInvoicedMicros: number
    readonly totalPaidMicros: number
    readonly totalPendingMicros: number
  }>(sql`
    SELECT
      currency,
      COALESCE(sum(amount_due_micros), 0) AS "totalInvoicedMicros",
      COALESCE(sum(amount_paid_micros), 0) AS "totalPaidMicros",
      COALESCE(sum(GREATEST(amount_due_micros - amount_paid_micros, 0)) FILTER (WHERE status IN ('open', 'pending')), 0) AS "totalPendingMicros"
    FROM invoice
    WHERE tenant_id = ${tenantId}
      AND status <> 'void'
    GROUP BY currency
    ORDER BY currency ASC
  `)

  const [counts] = await db.execute<{
    readonly openInvoicesCount: number
    readonly overdueInvoicesCount: number
  }>(sql`
    SELECT
      count(*) FILTER (WHERE status = 'open')::int AS "openInvoicesCount",
      count(*) FILTER (WHERE status = 'open' AND due_date < transaction_timestamp())::int AS "overdueInvoicesCount"
    FROM invoice
    WHERE tenant_id = ${tenantId}
  `)

  const invoices = await db.execute<{
    readonly id: string
    readonly number: string
    readonly status: string
    readonly amountDueMicros: number | null
    readonly amountPaidMicros: number | null
    readonly currency: string
    readonly dueDate: Date | null
    readonly paidAt: Date | null
    readonly createdAt: Date
  }>(sql`
    SELECT
      invoice_id AS id,
      number,
      status,
      amount_due_micros AS "amountDueMicros",
      amount_paid_micros AS "amountPaidMicros",
      currency,
      due_date AS "dueDate",
      paid_at AS "paidAt",
      created_at AS "createdAt"
    FROM invoice
    WHERE tenant_id = ${tenantId}
    ORDER BY created_at DESC, invoice_id DESC
    LIMIT 20
  `)

  const payments =
    invoices.length === 0
      ? []
      : await db.execute<{
          readonly id: string
          readonly invoiceId: string | null
          readonly status: string
          readonly amountMicros: number
          readonly currency: string
          readonly paidAt: Date | null
          readonly receiptUrl: string | null
        }>(sql`
          SELECT
            payment_id AS id,
            invoice_id AS "invoiceId",
            status,
            amount_micros AS "amountMicros",
            currency,
            paid_at AS "paidAt",
            receipt_url AS "receiptUrl"
          FROM payment
          WHERE tenant_id = ${tenantId}
            AND invoice_id IN (${sql.join(
              invoices.map((invoice) => sql`${invoice.id}`),
              sql`, `,
            )})
          ORDER BY created_at DESC, payment_id DESC
        `)

  const paymentsByInvoice = Array.from(payments).reduce<Record<string, Array<(typeof payments)[number]>>>(
    (groups, payment) => ({
      ...groups,
      [payment.invoiceId ?? 'unassigned']: [...(groups[payment.invoiceId ?? 'unassigned'] ?? []), payment],
    }),
    {},
  )
  return {
    totals: totals.map((total) => ({
      currency: total.currency,
      totalInvoicedMicros: Number(total.totalInvoicedMicros),
      totalPaidMicros: Number(total.totalPaidMicros),
      totalPendingMicros: Number(total.totalPendingMicros),
    })),
    openInvoicesCount: Number(counts?.openInvoicesCount ?? 0),
    overdueInvoicesCount: Number(counts?.overdueInvoicesCount ?? 0),
    invoices: invoices.map((invoice) => ({
      id: invoice.id,
      number: invoice.number,
      status: invoice.status,
      amountDueMicros: invoice.amountDueMicros === null ? null : Number(invoice.amountDueMicros),
      amountPaidMicros: invoice.amountPaidMicros === null ? null : Number(invoice.amountPaidMicros),
      currency: invoice.currency,
      dueDate: optionalIso(invoice.dueDate),
      paidAt: optionalIso(invoice.paidAt),
      createdAt: iso(invoice.createdAt),
      payments: (paymentsByInvoice[invoice.id] ?? []).map((payment) => ({
        id: payment.id,
        status: payment.status,
        amountMicros: Number(payment.amountMicros),
        currency: payment.currency,
        paidAt: optionalIso(payment.paidAt),
        receiptUrl: payment.receiptUrl,
      })),
    })),
  }
}

const getSubscription = async (db: Db, tenantId: string): Promise<AdminSubscription | null> => {
  const [row] = await db.execute<{
    readonly id: string
    readonly status: AdminSubscription['status']
    readonly periodStart: Date
    readonly periodEnd: Date
    readonly currentPeriodStart: Date | null
    readonly currentPeriodEnd: Date | null
    readonly trialStart: Date | null
    readonly trialEnd: Date | null
    readonly canceledAt: Date | null
    readonly createdAt: Date
    readonly planId: string
    readonly planName: string
    readonly planSlug: string
    readonly currency: string
    readonly monthlyPriceMicros: number
    readonly interval: string
    readonly intervalCount: number
    readonly trialPeriodDays: number | null
  }>(sql`
    SELECT
      selected.id,
      selected.status,
      selected.period_start AS "periodStart",
      selected.period_end AS "periodEnd",
      selected.current_period_start AS "currentPeriodStart",
      selected.current_period_end AS "currentPeriodEnd",
      selected.trial_start AS "trialStart",
      selected.trial_end AS "trialEnd",
      selected.canceled_at AS "canceledAt",
      selected.created_at AS "createdAt",
      bp.plan_id AS "planId",
      bp.name AS "planName",
      bp.slug AS "planSlug",
      bp.currency,
      bp.monthly_price_micros AS "monthlyPriceMicros",
      bp.interval,
      bp.interval_count AS "intervalCount",
      bp.trial_period_days AS "trialPeriodDays"
    FROM (${selectedSubscription(tenantId)}) selected
    INNER JOIN billing_plan bp ON bp.plan_id = selected.plan_id
    WHERE selected.tenant_id = ${tenantId}
    LIMIT 1
  `)
  if (!row) return null

  const services = await db.execute<{
    readonly id: string
    readonly name: string
    readonly slug: string
    readonly enabled: boolean
    readonly includedQuantity: number | null
    readonly maxUsage: number | null
  }>(sql`
    SELECT
      cs.service_id AS id,
      cs.name,
      cs.slug,
      bps.enabled,
      bps.included_quantity AS "includedQuantity",
      bps.max_usage AS "maxUsage"
    FROM billing_plan_service bps
    INNER JOIN catalog_service cs ON cs.service_id = bps.service_id
    WHERE bps.plan_id = ${row.planId}
    ORDER BY cs.name ASC
  `)

  return {
    id: row.id,
    status: row.status,
    periodStart: iso(row.periodStart),
    periodEnd: iso(row.periodEnd),
    currentPeriodStart: optionalIso(row.currentPeriodStart),
    currentPeriodEnd: optionalIso(row.currentPeriodEnd),
    trialStart: optionalIso(row.trialStart),
    trialEnd: optionalIso(row.trialEnd),
    canceledAt: optionalIso(row.canceledAt),
    createdAt: iso(row.createdAt),
    plan: {
      id: row.planId,
      name: row.planName,
      slug: row.planSlug,
      currency: row.currency,
      monthlyPriceMicros: Number(row.monthlyPriceMicros),
      interval: row.interval,
      intervalCount: Number(row.intervalCount),
      trialPeriodDays: row.trialPeriodDays,
    },
    services: services.map((service) => ({
      service: { id: service.id, name: service.name, slug: service.slug },
      enabled: service.enabled,
      includedQuantity: service.includedQuantity,
      maxUsage: service.maxUsage,
    })),
  }
}

export const makeAdminOrganizationsService = ({
  adminDb,
  termsVersion,
  termsDocumentHash,
  notifications,
}: AdminOrganizationsDeps) => ({
  create: async (
    input: CreateAdminOrganizationBody,
    adminUserId: string,
  ): Promise<CreateAdminOrganizationResponse> => {
    const email = input.owner.email.trim().toLowerCase()
    // O owner é sempre uma identidade do Verifier, nunca um admin_user.
    const ownerUsers = await adminDb
      .select({ id: t.verifierAuthUser.id })
      .from(t.verifierAuthUser)
      .where(sql`lower(${t.verifierAuthUser.email}) = ${email}`)
      .limit(2)
    if (ownerUsers.length > 1) {
      throw new AdminOrganizationRegistrationError(
        409,
        'OWNER_AMBIGUOUS',
        'Mais de uma conta Verifier usa este e-mail; regularize as contas antes de vincular',
      )
    }
    const ownerUser = ownerUsers[0]
    const token = randomUUID()
    const expiresAt = new Date(Date.now() + OWNER_INVITATION_DAYS * 24 * 60 * 60 * 1000)
    const tenantId = randomUUID()
    const invitationId = ownerUser ? null : randomUUID()
    const assignmentService = makeAssignmentService({ db: adminDb })

    const assignment = await adminDb.transaction(async (tx) => {
      await tx.insert(t.tenant).values({
        tenantId,
        name: input.name,
        legalName: input.legalName ?? null,
        document: input.document ?? null,
        type: 'organization',
        // Cadastro administrativo não conclui onboarding nem aceite de termos.
        onboardingStatus: 'pending',
        dataRegion: input.dataRegion,
        termsVersion,
        termsDocumentHash,
      })

      if (ownerUser) {
        await tx.insert(t.organizationMember).values({
          organizationMemberId: randomUUID(),
          tenantId,
          userId: ownerUser.id,
          role: 'owner',
        })
      } else {
        // Sem conta Verifier: somente convite owner, com hash do token. O
        // responsável escolhe sua senha no signup e aceita o convite depois.
        await tx.insert(t.organizationInvitation).values({
          organizationInvitationId: invitationId!,
          tenantId,
          email,
          tokenHash: hashInviteToken(token),
          role: 'owner',
          expiresAt,
        })
      }

      // Falha de plano/validação aborta a transação inteira: não fica tenant,
      // membership ou convite parcialmente cadastrado.
      const assigned = await assignmentService.assignPlan(
        { tenantId, planId: input.planId, adminUserId, reason: input.reason },
        tx,
      )
      if (!ownerUser && invitationId !== null) {
        // O token só existe neste retorno; a fila o guarda cifrado. O insert
        // acontece na mesma transação do convite (outbox), sem bloquear a
        // resposta com uma chamada ao Resend.
        await notifications?.organizationInvitation(
          {
            tenantId,
            invitationId,
            email,
            role: 'owner',
            token,
            expiresAt,
            organizationName: input.name,
            recipientName: input.owner.name,
          },
          tx,
        )
      }
      return assigned
    })

    return {
      organization: {
        tenantId,
        name: input.name,
        legalName: input.legalName ?? null,
        document: input.document ?? null,
        type: 'organization',
        status: 'active',
        onboardingStatus: 'pending',
        dataRegion: input.dataRegion,
        termsVersion,
      },
      owner: {
        name: input.owner.name,
        email,
        state: ownerUser ? 'member' : 'invited',
        userId: ownerUser?.id ?? null,
      },
      assignment: presentPlanAssignment(assignment),
      invitation: ownerUser ? null : { token, expiresAt: expiresAt.toISOString() },
    }
  },

  reissueOwnerInvitation: async (
    tenantId: string,
    emailInput: string,
    adminUserId: string,
  ): Promise<ReissueOwnerInvitationResponse> => {
    const email = emailInput.trim().toLowerCase()
    const token = randomUUID()
    const expiresAt = new Date(Date.now() + OWNER_INVITATION_DAYS * 24 * 60 * 60 * 1000)

    return adminDb.transaction(async (tx) => {
      // Serializa reemissões do mesmo tenant: duas requisições concorrentes
      // não podem deixar dois tokens owner válidos.
      const organization = await tx.execute(
        sql`SELECT tenant_id FROM tenant WHERE tenant_id = ${tenantId} FOR UPDATE`,
      )
      if (organization.length === 0) {
        throw new AdminOrganizationRegistrationError(
          404,
          'ORGANIZATION_NOT_FOUND',
          'Organização não encontrada',
        )
      }
      const owners = await tx
        .select({ userId: t.organizationMember.userId })
        .from(t.organizationMember)
        .where(and(eq(t.organizationMember.tenantId, tenantId), eq(t.organizationMember.role, 'owner')))
        .limit(1)
      if (owners.length > 0) {
        throw new AdminOrganizationRegistrationError(
          409,
          'OWNER_ALREADY_ASSIGNED',
          'A organização já possui um owner vinculado',
        )
      }

      // Substitui convites owner pendentes: o token anterior deixa de ser
      // aceito, evitando múltiplos tokens válidos para o mesmo papel.
      await tx
        .delete(t.organizationInvitation)
        .where(
          and(
            eq(t.organizationInvitation.tenantId, tenantId),
            eq(t.organizationInvitation.role, 'owner'),
            isNull(t.organizationInvitation.acceptedAt),
          ),
        )
      const invitationId = randomUUID()
      await tx.insert(t.organizationInvitation).values({
        organizationInvitationId: invitationId,
        tenantId,
        email,
        tokenHash: hashInviteToken(token),
        role: 'owner',
        expiresAt,
      })
      await tx.insert(t.auditLog).values({
        tenantId,
        actor: adminUserId,
        action: 'organization_invitation.reissued',
        targetType: 'organization',
        targetId: tenantId,
        details: { email },
      })
      const [tenantRow] = await tx
        .select({ name: t.tenant.name })
        .from(t.tenant)
        .where(eq(t.tenant.tenantId, tenantId))
        .limit(1)
      await notifications?.organizationInvitation(
        {
          tenantId,
          invitationId,
          email,
          role: 'owner',
          token,
          expiresAt,
          organizationName: tenantRow?.name ?? tenantId,
        },
        tx,
      )

      return {
        owner: { email, state: 'invited' as const },
        invitation: { token, expiresAt: expiresAt.toISOString() },
      }
    })
  },

  list: (query: AdminOrganizationsQuery) => listOrganizations(adminDb, query),

  detail: async (tenantId: string): Promise<AdminOrganizationDetailResponse | null> => {
    const [organization] = await adminDb
      .select()
      .from(t.tenant)
      .where(eq(t.tenant.tenantId, tenantId))
      .limit(1)
    if (!organization) return null

    const assignmentService = makeAssignmentService({ db: adminDb })
    const [assignment, subscription, members, usage, finance] = await Promise.all([
      assignmentService.getActiveAssignment(tenantId),
      getSubscription(adminDb, tenantId),
      adminDb
        .select({
          userId: t.organizationMember.userId,
          name: t.verifierAuthUser.name,
          email: t.verifierAuthUser.email,
          role: t.organizationMember.role,
          joinedAt: t.organizationMember.joinedAt,
        })
        .from(t.organizationMember)
        .innerJoin(t.verifierAuthUser, eq(t.organizationMember.userId, t.verifierAuthUser.id))
        .where(eq(t.organizationMember.tenantId, tenantId))
        .orderBy(t.verifierAuthUser.name),
      getUsage(adminDb, tenantId, organization.monthlyQuota, {}),
      getFinance(adminDb, tenantId),
    ])

    return {
      organization: {
        tenantId: organization.tenantId,
        name: organization.name,
        legalName: organization.legalName,
        document: organization.document,
        type: organization.type,
        status: organization.status,
        onboardingStatus: organization.onboardingStatus,
        termsAcceptedAt: optionalIso(organization.termsAcceptedAt),
        termsAcceptedBy: organization.termsAcceptedBy,
        termsVersion: organization.termsVersion,
        dataRegion: organization.dataRegion,
        rateLimitRps: organization.rateLimitRps,
        burst: organization.burst,
        monthlyQuota: organization.monthlyQuota,
        createdAt: iso(organization.createdAt),
      },
      members: members.map((member) => ({
        userId: member.userId,
        name: member.name,
        email: member.email,
        role: member.role,
        joinedAt: iso(member.joinedAt),
      })),
      assignment: assignment === null ? null : presentPlanAssignment(assignment),
      subscription,
      usage,
      finance,
    }
  },

  usage: (tenantId: string, query: AdminUsagePeriodQuery) =>
    adminDb
      .select({ monthlyQuota: t.tenant.monthlyQuota })
      .from(t.tenant)
      .where(eq(t.tenant.tenantId, tenantId))
      .limit(1)
      .then((rows) => (rows[0] ? getUsage(adminDb, tenantId, rows[0].monthlyQuota, query) : null)),
})
