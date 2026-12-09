import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import {
  and,
  createDbPool,
  creditWallet,
  eq,
  getWalletBalance,
  listWalletLedger,
  recordUsageEventInTx,
  runMigrations,
  sql,
  validationBillingKey,
  withTenant,
} from '@comprova/db'
import * as t from '@comprova/db'
import { ConsumptionServiceError, makeConsumptionService } from '@comprova/billing-core'
import { createTenant, startTestDb, TEST_APP_DB_PASSWORD } from '@comprova/testing'

const testDb = await startTestDb()
await runMigrations({ adminUrl: testDb.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
const adminPool = createDbPool(testDb.adminUrl)
const appPool = createDbPool(testDb.appUrl)

afterAll(async () => {
  await appPool.end()
  await adminPool.end()
  await testDb.stop()
})

interface TenantOptions {
  readonly includedValidations?: number
  readonly priceMicros?: number
  readonly overageAllowed?: boolean
  readonly maxOverageUnits?: number | null
  readonly overageEnabled?: boolean
  readonly overageLimitAdditional?: number | null
}

const createCommercialTenant = async (options: TenantOptions = {}) => {
  const tenantId = await createTenant(adminPool.db, { name: `wallet-${randomUUID()}` })
  const [assignment] = await adminPool.db
    .select()
    .from(t.tenantPlanAssignment)
    .where(and(eq(t.tenantPlanAssignment.tenantId, tenantId), sql`${t.tenantPlanAssignment.endedAt} IS NULL`))
    .limit(1)
  if (!assignment) throw new Error('assignment fixture missing')
  const snapshot = assignment.commercialSnapshot
  await adminPool.db
    .update(t.tenantPlanAssignment)
    .set({
      commercialSnapshot: {
        ...snapshot,
        includedValidations: options.includedValidations ?? 0,
        pricePerValidationMicros: options.priceMicros ?? 20_000,
        overageAllowed: options.overageAllowed ?? true,
        maxOverageUnits: options.maxOverageUnits === undefined ? 100 : options.maxOverageUnits,
      },
    })
    .where(eq(t.tenantPlanAssignment.assignmentId, assignment.assignmentId))

  const overageEnabled = options.overageEnabled ?? true
  await adminPool.db
    .update(t.tenantBillingSettings)
    .set({
      overageEnabled,
      overageLimitType: options.overageLimitAdditional === null ? 'unlimited' : 'limited',
      overageLimitAdditional: overageEnabled
        ? options.overageLimitAdditional === undefined
          ? 100
          : options.overageLimitAdditional
        : 0,
    })
    .where(eq(t.tenantBillingSettings.tenantId, tenantId))

  const [period] = await adminPool.db
    .select()
    .from(t.tenantBillingPeriod)
    .where(eq(t.tenantBillingPeriod.tenantId, tenantId))
    .limit(1)
  if (!period) throw new Error('billing period fixture missing')
  return { tenantId, assignment, period }
}

const credit = async (tenantId: string, amountMicros: number) =>
  withTenant(appPool.db, tenantId, (tx) =>
    creditWallet(
      tx,
      amountMicros,
      'payment',
      randomUUID(),
      'test',
      'test credit',
      `test-credit:${randomUUID()}`,
    ),
  )

const balance = async (tenantId: string) => withTenant(appPool.db, tenantId, (tx) => getWalletBalance(tx))
const ledger = async (tenantId: string) =>
  withTenant(appPool.db, tenantId, (tx) => listWalletLedger(tx, { limit: 100, offset: 0 }))
const service = () => makeConsumptionService({ db: appPool.db })

const reserve = async (tenantId: string, validationId = randomUUID()) =>
  withTenant(appPool.db, tenantId, (tx) =>
    service().reserveConsumption(
      { tenantId, validationId, idempotencyKey: validationBillingKey(validationId), units: 1 },
      tx,
    ),
  )

const confirm = async (
  tenantId: string,
  reservationId: string,
  validationId: string,
  billingPeriodId: string,
) =>
  withTenant(appPool.db, tenantId, async (tx) => {
    const event = await recordUsageEventInTx(tx, {
      tenantId,
      eventType: 'usage_event',
      kind: 'validation',
      units: 1,
      validationId,
      idempotencyKey: validationBillingKey(validationId),
      billable: true,
      source: 'test',
      billingPeriodId,
    })
    const confirmed = await service().confirmConsumption(
      { tenantId, reservationId, usageEventId: event.eventId! },
      tx,
    )
    return { confirmed, event }
  })

const release = async (tenantId: string, reservationId: string) =>
  withTenant(appPool.db, tenantId, (tx) =>
    service().releaseConsumption({ tenantId, reservationId, reason: 'teste não faturável' }, tx),
  )

const expectConsumptionError = async (promise: Promise<unknown>, code: string) => {
  try {
    await promise
    throw new Error(`expected ConsumptionServiceError ${code}`)
  } catch (error) {
    expect(error).toBeInstanceOf(ConsumptionServiceError)
    expect((error as ConsumptionServiceError).code).toBe(code)
  }
}

describe('wallet no ciclo de consumo', () => {
  it('franquia confirma sem criar wallet, reserva ou débito, mesmo com saldo zero', async () => {
    const { tenantId, period } = await createCommercialTenant({
      includedValidations: 1,
      overageEnabled: false,
    })
    const validationId = randomUUID()
    const reserved = await reserve(tenantId, validationId)
    expect(reserved.bucket).toBe('included')
    expect(reserved.financial).toBeNull()

    const { confirmed } = await confirm(tenantId, reserved.reservationId, validationId, period.id)
    expect(confirmed.status).toBe('confirmed')
    expect(confirmed.financial).toBeNull()
    expect(await balance(tenantId)).toBeNull()
    expect(await ledger(tenantId)).toHaveLength(0)
  })

  it('excedente reserva antes, captura uma vez e referencia validação, evento, reserva e período', async () => {
    const { tenantId, period } = await createCommercialTenant({ priceMicros: 20_000 })
    await credit(tenantId, 50_000)
    const validationId = randomUUID()
    const reserved = await reserve(tenantId, validationId)

    expect(reserved.bucket).toBe('overage')
    expect(reserved.financial).toMatchObject({
      status: 'reserved',
      amountMicros: 20_000,
      unitPriceMicros: 20_000,
    })
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 30_000,
      reservedBalanceMicros: 20_000,
    })

    const { confirmed, event } = await confirm(tenantId, reserved.reservationId, validationId, period.id)
    expect(confirmed.financial).toMatchObject({ status: 'captured', usageEventId: event.eventId })
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 30_000,
      reservedBalanceMicros: 0,
    })

    await confirm(tenantId, reserved.reservationId, validationId, period.id)
    await reserve(tenantId, validationId)
    const entries = await ledger(tenantId)
    expect(entries.filter((entry) => entry.entryType === 'debit')).toHaveLength(1)
    const debit = entries.find((entry) => entry.entryType === 'debit')!
    expect(debit.referenceType).toBe('consumption_reservation')
    expect(debit.referenceId).toBe(reserved.reservationId)
    expect(debit.metadata).toMatchObject({
      validation_id: validationId,
      usage_event_id: event.eventId,
      billing_period_id: period.id,
    })
  })

  it('usa o preço congelado no snapshot, não uma alteração posterior do catálogo', async () => {
    const { tenantId, assignment } = await createCommercialTenant({ priceMicros: 20_000 })
    await adminPool.db
      .update(t.billingPlan)
      .set({ pricePerValidationMicros: 999_999 })
      .where(eq(t.billingPlan.id, assignment.planId))
    await credit(tenantId, 20_000)
    const reserved = await reserve(tenantId)
    expect(reserved.financial?.amountMicros).toBe(20_000)
  })

  it('bloqueia excedente sem saldo, sem débito e sem reserva ativa; franquia continua', async () => {
    const { tenantId, period } = await createCommercialTenant({ priceMicros: 20_000 })
    await credit(tenantId, 10_000)
    const validationId = randomUUID()
    await expectConsumptionError(reserve(tenantId, validationId), 'INSUFFICIENT_WALLET_BALANCE')
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 10_000,
      reservedBalanceMicros: 0,
    })
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'debit')).toHaveLength(0)
    const [orphan] = await adminPool.db
      .select()
      .from(t.tenantConsumptionReservation)
      .where(eq(t.tenantConsumptionReservation.validationId, validationId))
    expect(orphan).toBeUndefined()

    await adminPool.db
      .update(t.tenantPlanAssignment)
      .set({ commercialSnapshot: sql`jsonb_set(commercial_snapshot, '{includedValidations}', '1')` })
      .where(eq(t.tenantPlanAssignment.tenantId, tenantId))
    const included = await reserve(tenantId)
    expect(included.bucket).toBe('included')
    await confirm(tenantId, included.reservationId, included.validationId, period.id)
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'debit')).toHaveLength(0)
  })

  it('respeita excedente desabilitado e os limites adicional/comercial antes do financeiro', async () => {
    const disabled = await createCommercialTenant({ overageEnabled: false })
    await credit(disabled.tenantId, 100_000)
    await expectConsumptionError(reserve(disabled.tenantId), 'OVERAGE_NOT_ALLOWED')

    const limited = await createCommercialTenant({ overageLimitAdditional: 1, maxOverageUnits: 100 })
    await credit(limited.tenantId, 100_000)
    const first = await reserve(limited.tenantId)
    await confirm(limited.tenantId, first.reservationId, first.validationId, limited.period.id)
    await expectConsumptionError(reserve(limited.tenantId), 'OVERAGE_ABOVE_COMMERCIAL_CEILING')

    const commercial = await createCommercialTenant({ overageLimitAdditional: 100, maxOverageUnits: 0 })
    await credit(commercial.tenantId, 100_000)
    await expectConsumptionError(reserve(commercial.tenantId), 'OVERAGE_ABOVE_COMMERCIAL_CEILING')
  })

  it('excedente com preço zero no snapshot é rastreado sem movimentar a wallet', async () => {
    const { tenantId, period } = await createCommercialTenant({ priceMicros: 0 })
    const reserved = await reserve(tenantId)
    expect(reserved.financial).toMatchObject({ status: 'not_required', amountMicros: 0 })
    const { confirmed } = await confirm(tenantId, reserved.reservationId, reserved.validationId, period.id)
    expect(confirmed.financial?.status).toBe('not_required')
    expect(await ledger(tenantId)).toHaveLength(0)
  })

  it('excedente gratuito não faturável libera o consumo sem violar o estado financeiro', async () => {
    const { tenantId } = await createCommercialTenant({ priceMicros: 0 })
    const reserved = await reserve(tenantId)
    const released = await release(tenantId, reserved.reservationId)
    expect(released.status).toBe('released')
    expect(released.financial?.status).toBe('not_required')
    await release(tenantId, reserved.reservationId)
    expect(await ledger(tenantId)).toHaveLength(0)
  })

  it('reserva reclassificada de excedente para franquia nunca captura a operação antiga', async () => {
    const { tenantId, period } = await createCommercialTenant({ includedValidations: 1 })
    await credit(tenantId, 20_000)
    const included = await reserve(tenantId)
    const overage = await reserve(tenantId)
    expect(overage.bucket).toBe('overage')

    await release(tenantId, overage.reservationId)
    await release(tenantId, included.reservationId)
    const reopened = await reserve(tenantId, overage.validationId as ReturnType<typeof randomUUID>)
    expect(reopened.bucket).toBe('included')
    await confirm(tenantId, reopened.reservationId, reopened.validationId, period.id)

    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'debit')).toHaveLength(0)
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 20_000,
      reservedBalanceMicros: 0,
    })
  })

  it('reserva mista cobra somente as unidades acima da franquia', async () => {
    const { tenantId, period } = await createCommercialTenant({ includedValidations: 1 })
    await credit(tenantId, 20_000)
    const validationId = randomUUID()
    const reserved = await withTenant(appPool.db, tenantId, (tx) =>
      service().reserveConsumption(
        { tenantId, validationId, idempotencyKey: validationBillingKey(validationId), units: 2 },
        tx,
      ),
    )
    expect(reserved).toMatchObject({ bucket: 'overage', units: 2 })
    expect(reserved.financial).toMatchObject({ amountMicros: 20_000, unitPriceMicros: 20_000 })

    const event = await withTenant(appPool.db, tenantId, async (tx) => {
      const usage = await recordUsageEventInTx(tx, {
        tenantId,
        eventType: 'usage_event',
        kind: 'validation',
        units: 2,
        validationId,
        idempotencyKey: validationBillingKey(validationId),
        billable: true,
        source: 'test',
        billingPeriodId: period.id,
      })
      await service().confirmConsumption(
        { tenantId, reservationId: reserved.reservationId, usageEventId: usage.eventId! },
        tx,
      )
      return usage
    })
    expect(event.eventId).not.toBeNull()
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'debit')).toHaveLength(1)
    expect((await ledger(tenantId)).find((entry) => entry.entryType === 'debit')?.amountMicros).toBe(20_000)
  })

  it('liberação devolve saldo uma única vez e nunca libera captura', async () => {
    const { tenantId, period } = await createCommercialTenant()
    await credit(tenantId, 50_000)
    const reserved = await reserve(tenantId)
    await release(tenantId, reserved.reservationId)
    await release(tenantId, reserved.reservationId)
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 50_000,
      reservedBalanceMicros: 0,
    })
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'release')).toHaveLength(1)

    const confirmedReservation = await reserve(tenantId)
    await confirm(tenantId, confirmedReservation.reservationId, confirmedReservation.validationId, period.id)
    await expectConsumptionError(
      release(tenantId, confirmedReservation.reservationId),
      'RESERVATION_ALREADY_CONFIRMED',
    )
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'release')).toHaveLength(1)
  })

  it('falha depois da captura faz rollback do débito e permite liberação posterior', async () => {
    const { tenantId, period } = await createCommercialTenant()
    await credit(tenantId, 20_000)
    const reserved = await reserve(tenantId)
    await expect(
      withTenant(appPool.db, tenantId, async (tx) => {
        const event = await recordUsageEventInTx(tx, {
          tenantId,
          eventType: 'usage_event',
          kind: 'validation',
          units: 1,
          validationId: reserved.validationId,
          idempotencyKey: validationBillingKey(reserved.validationId),
          billable: true,
          source: 'test',
          billingPeriodId: period.id,
        })
        await service().confirmConsumption(
          { tenantId, reservationId: reserved.reservationId, usageEventId: event.eventId! },
          tx,
        )
        throw new Error('falha posterior à captura')
      }),
    ).rejects.toThrow('falha posterior à captura')

    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'debit')).toHaveLength(0)
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 0,
      reservedBalanceMicros: 20_000,
    })
    await release(tenantId, reserved.reservationId)
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 20_000,
      reservedBalanceMicros: 0,
    })
  })

  it('duas reservas concorrentes não compartilham o mesmo saldo', async () => {
    const { tenantId } = await createCommercialTenant()
    await credit(tenantId, 20_000)
    const results = await Promise.allSettled([reserve(tenantId), reserve(tenantId)])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.find((result) => result.status === 'rejected') as PromiseRejectedResult
    expect(rejected.reason).toBeInstanceOf(ConsumptionServiceError)
    expect(rejected.reason.code).toBe('INSUFFICIENT_WALLET_BALANCE')
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 0,
      reservedBalanceMicros: 20_000,
    })
  })

  it('confirmação e liberação concorrentes são idempotentes', async () => {
    const { tenantId, period } = await createCommercialTenant()
    await credit(tenantId, 60_000)
    const first = await reserve(tenantId)
    const confirmations = await Promise.all([
      confirm(tenantId, first.reservationId, first.validationId, period.id),
      confirm(tenantId, first.reservationId, first.validationId, period.id),
    ])
    expect(confirmations).toHaveLength(2)
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'debit')).toHaveLength(1)

    const second = await reserve(tenantId)
    await Promise.all([release(tenantId, second.reservationId), release(tenantId, second.reservationId)])
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'release')).toHaveLength(1)
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 40_000,
      reservedBalanceMicros: 0,
    })
  })
})

describe('reconciliação financeira', () => {
  it('expira reserva abandonada, libera fundos e é repetível', async () => {
    const { tenantId } = await createCommercialTenant()
    await credit(tenantId, 20_000)
    const reserved = await reserve(tenantId)
    await adminPool.db
      .update(t.tenantConsumptionReservation)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(t.tenantConsumptionReservation.reservationId, reserved.reservationId))

    const first = await withTenant(appPool.db, tenantId, (tx) =>
      service().reconcileConsumptionReservations(tenantId, tx),
    )
    expect(first).toMatchObject({ expired: 1, financialReleased: 1 })
    const second = await withTenant(appPool.db, tenantId, (tx) =>
      service().reconcileConsumptionReservations(tenantId, tx),
    )
    expect(second.financialReleased).toBe(0)
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 20_000,
      reservedBalanceMicros: 0,
    })
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'release')).toHaveLength(1)
  })

  it('captura consumo confirmado cuja liquidação foi interrompida, sem duplicar', async () => {
    const { tenantId, period } = await createCommercialTenant()
    await credit(tenantId, 20_000)
    const reserved = await reserve(tenantId)
    const event = await withTenant(appPool.db, tenantId, (tx) =>
      recordUsageEventInTx(tx, {
        tenantId,
        eventType: 'usage_event',
        kind: 'validation',
        units: 1,
        validationId: reserved.validationId,
        idempotencyKey: validationBillingKey(reserved.validationId),
        billable: true,
        source: 'test',
        billingPeriodId: period.id,
      }),
    )
    await adminPool.db
      .update(t.tenantConsumptionReservation)
      .set({ status: 'confirmed', usageEventId: event.eventId, confirmedAt: new Date() })
      .where(eq(t.tenantConsumptionReservation.reservationId, reserved.reservationId))

    const result = await withTenant(appPool.db, tenantId, (tx) =>
      service().reconcileConsumptionReservations(tenantId, tx),
    )
    expect(result.financialCaptured).toBe(1)
    expect(result.divergences.some((item) => item.type === 'confirmed_without_capture')).toBe(true)
    await withTenant(appPool.db, tenantId, (tx) => service().reconcileConsumptionReservations(tenantId, tx))
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'debit')).toHaveLength(1)
  })

  it('libera operação financeira cuja reserva de consumo já não está ativa', async () => {
    const { tenantId } = await createCommercialTenant()
    await credit(tenantId, 20_000)
    const reserved = await reserve(tenantId)
    await adminPool.db
      .update(t.tenantConsumptionReservation)
      .set({ status: 'released', releasedAt: new Date(), releaseReason: 'interrupção simulada' })
      .where(eq(t.tenantConsumptionReservation.reservationId, reserved.reservationId))

    const result = await withTenant(appPool.db, tenantId, (tx) =>
      service().reconcileConsumptionReservations(tenantId, tx),
    )
    expect(result.financialReleased).toBe(1)
    expect(
      result.divergences.some((item) => item.type === 'reserved_financial_without_active_reservation'),
    ).toBe(true)
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 20_000,
      reservedBalanceMicros: 0,
    })
  })

  it('detecta débito duplicado sem criar lançamento compensatório silencioso', async () => {
    const { tenantId, period } = await createCommercialTenant()
    await credit(tenantId, 20_000)
    const reserved = await reserve(tenantId)
    await confirm(tenantId, reserved.reservationId, reserved.validationId, period.id)
    await adminPool.db.execute(sql`
      INSERT INTO wallet_ledger (
        tenant_id, entry_type, amount_micros, balance_after_micros, reserved_after_micros,
        reference_type, reference_id, idempotency_key, actor, reason, metadata
      )
      SELECT tenant_id, 'debit', amount_micros, balance_after_micros, reserved_after_micros,
             reference_type, reference_id, ${`duplicate:${randomUUID()}`}, 'test', 'duplicidade simulada', metadata
      FROM wallet_ledger
      WHERE tenant_id = ${tenantId}
        AND reference_type = 'consumption_reservation'
        AND reference_id = ${reserved.reservationId}
        AND entry_type = 'debit'
    `)

    const result = await withTenant(appPool.db, tenantId, (tx) =>
      service().reconcileConsumptionReservations(tenantId, tx),
    )
    expect(result.divergences.some((item) => item.type === 'duplicate_capture')).toBe(true)
    expect(result.financialAmbiguous).toBeGreaterThan(0)
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'debit')).toHaveLength(2)
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'release')).toHaveLength(0)
  })

  it('preserva captura sem consumo confirmado como ambígua, sem estorno silencioso', async () => {
    const { tenantId, period } = await createCommercialTenant()
    await credit(tenantId, 20_000)
    const reserved = await reserve(tenantId)
    const { confirmed } = await confirm(tenantId, reserved.reservationId, reserved.validationId, period.id)
    expect(confirmed.financial?.status).toBe('captured')
    await adminPool.db
      .update(t.tenantConsumptionReservation)
      .set({ status: 'reserved', usageEventId: null, confirmedAt: null })
      .where(eq(t.tenantConsumptionReservation.reservationId, reserved.reservationId))
    // Sem a unidade canônica, o reconciler não pode provar que o consumo foi
    // confirmado e deve preservar a divergência para análise.
    await adminPool.db
      .delete(t.usageBillingUnit)
      .where(eq(t.usageBillingUnit.validationId, reserved.validationId))

    const result = await withTenant(appPool.db, tenantId, (tx) =>
      service().reconcileConsumptionReservations(tenantId, tx),
    )
    expect(result.financialAmbiguous).toBeGreaterThan(0)
    expect(result.divergences.some((item) => item.type === 'capture_with_reservation_not_confirmed')).toBe(
      true,
    )
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'release')).toHaveLength(0)
    expect(await balance(tenantId)).toMatchObject({ availableBalanceMicros: 0, reservedBalanceMicros: 0 })
  })
})
