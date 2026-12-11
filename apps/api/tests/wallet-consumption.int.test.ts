import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import {
  adjustWallet,
  and,
  captureConsumptionWallet,
  createDbPool,
  creditWallet,
  eq,
  getWalletBalance,
  listWalletLedger,
  recordUsageEventInTx,
  releaseConsumptionWallet,
  reserveConsumptionWallet,
  runMigrations,
  sql,
  validationBillingKey,
  withTenant,
  type WalletMicros,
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
  readonly currency?: string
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
        currency: options.currency ?? 'BRL',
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

const credit = async (tenantId: string, amountMicros: WalletMicros, currency = 'BRL') =>
  withTenant(appPool.db, tenantId, (tx) =>
    creditWallet(
      tx,
      amountMicros,
      'payment',
      randomUUID(),
      'test',
      'test credit',
      `test-credit:${randomUUID()}`,
      currency,
    ),
  )

const balance = async (tenantId: string) => withTenant(appPool.db, tenantId, (tx) => getWalletBalance(tx))
const ledger = async (tenantId: string) =>
  withTenant(appPool.db, tenantId, (tx) => listWalletLedger(tx, { limit: 100, offset: 0 }))
const service = () => makeConsumptionService({ db: appPool.db })

const reserve = async (tenantId: string, validationId?: string) => {
  const id = (validationId ?? randomUUID()) as ReturnType<typeof randomUUID>
  return withTenant(appPool.db, tenantId, (tx) =>
    service().reserveConsumption(
      {
        tenantId,
        validationId: id,
        idempotencyKey: validationBillingKey(id),
        units: 1,
        attemptId: randomUUID(),
      },
      tx,
    ),
  )
}

const confirm = async (
  tenantId: string,
  reservationId: string,
  validationId: string,
  billingPeriodId: string,
) =>
  withTenant(appPool.db, tenantId, async (tx) => {
    const [current] = await tx
      .select({ attemptId: t.tenantConsumptionReservation.attemptId })
      .from(t.tenantConsumptionReservation)
      .where(eq(t.tenantConsumptionReservation.reservationId, reservationId))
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
      { tenantId, reservationId, usageEventId: event.eventId!, attemptId: current?.attemptId ?? undefined },
      tx,
    )
    return { confirmed, event }
  })

const release = async (tenantId: string, reservationId: string) =>
  withTenant(appPool.db, tenantId, async (tx) => {
    const [current] = await tx
      .select({ attemptId: t.tenantConsumptionReservation.attemptId })
      .from(t.tenantConsumptionReservation)
      .where(eq(t.tenantConsumptionReservation.reservationId, reservationId))
    return service().releaseConsumption(
      {
        tenantId,
        reservationId,
        attemptId: current?.attemptId ?? undefined,
        reason: 'teste não faturável',
      },
      tx,
    )
  })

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
      amountMicros: 20_000n,
      unitPriceMicros: 20_000n,
    })
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 30_000n,
      reservedBalanceMicros: 20_000n,
    })

    const { confirmed, event } = await confirm(tenantId, reserved.reservationId, validationId, period.id)
    expect(confirmed.financial).toMatchObject({ status: 'captured', usageEventId: event.eventId })
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 30_000n,
      reservedBalanceMicros: 0n,
    })

    await confirm(tenantId, reserved.reservationId, validationId, period.id)
    await reserve(tenantId, validationId)
    const entries = await ledger(tenantId)
    expect(entries.filter((entry) => entry.entryType === 'debit')).toHaveLength(1)
    const debit = entries.find((entry) => entry.entryType === 'debit')!
    expect(debit.referenceType).toBe('consumption_reservation')
    expect(debit.referenceId).toBe(reserved.financial?.walletReferenceId)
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
    expect(reserved.financial?.amountMicros).toBe(20_000n)
  })

  it('bloqueia excedente sem saldo, sem débito e sem reserva ativa; franquia continua', async () => {
    const { tenantId, period } = await createCommercialTenant({ priceMicros: 20_000 })
    await credit(tenantId, 10_000)
    const validationId = randomUUID()
    await expectConsumptionError(reserve(tenantId, validationId), 'INSUFFICIENT_WALLET_BALANCE')
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 10_000n,
      reservedBalanceMicros: 0n,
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
    expect(reserved.financial).toMatchObject({ status: 'not_required', amountMicros: 0n })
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
      availableBalanceMicros: 20_000n,
      reservedBalanceMicros: 0n,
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
    expect(reserved.financial).toMatchObject({ amountMicros: 20_000n, unitPriceMicros: 20_000n })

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
        {
          tenantId,
          reservationId: reserved.reservationId,
          usageEventId: usage.eventId!,
          attemptId: reserved.attemptId ?? undefined,
        },
        tx,
      )
      return usage
    })
    expect(event.eventId).not.toBeNull()
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'debit')).toHaveLength(1)
    expect((await ledger(tenantId)).find((entry) => entry.entryType === 'debit')?.amountMicros).toBe(20_000n)
  })

  it('reabertura de reserva mista recalcula o valor do excedente', async () => {
    const { tenantId } = await createCommercialTenant({ includedValidations: 1 })
    await credit(tenantId, 20_000)
    const validationId = randomUUID()
    const first = await withTenant(appPool.db, tenantId, (tx) =>
      service().reserveConsumption(
        { tenantId, validationId, idempotencyKey: validationBillingKey(validationId), units: 2 },
        tx,
      ),
    )
    expect(first).toMatchObject({ bucket: 'overage', units: 2 })
    expect(first.financial).toMatchObject({ amountMicros: 20_000n })
    await release(tenantId, first.reservationId)

    // Outra validação consome a única unidade de franquia.
    const other = await reserve(tenantId)
    expect(other.bucket).toBe('included')

    // Reabrir as duas unidades exige 40.000 micros; o saldo de 20.000 não
    // pode autorizar a operação com o valor antigo de uma unidade.
    await expectConsumptionError(
      withTenant(appPool.db, tenantId, (tx) =>
        service().reserveConsumption(
          { tenantId, validationId, idempotencyKey: validationBillingKey(validationId), units: 2 },
          tx,
        ),
      ),
      'INSUFFICIENT_WALLET_BALANCE',
    )
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 20_000n,
      reservedBalanceMicros: 0n,
    })
  })

  it('liberação devolve saldo uma única vez e nunca libera captura', async () => {
    const { tenantId, period } = await createCommercialTenant()
    await credit(tenantId, 50_000)
    const reserved = await reserve(tenantId)
    await release(tenantId, reserved.reservationId)
    await release(tenantId, reserved.reservationId)
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 50_000n,
      reservedBalanceMicros: 0n,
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
          {
            tenantId,
            reservationId: reserved.reservationId,
            usageEventId: event.eventId!,
            attemptId: reserved.attemptId ?? undefined,
          },
          tx,
        )
        throw new Error('falha posterior à captura')
      }),
    ).rejects.toThrow('falha posterior à captura')

    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'debit')).toHaveLength(0)
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 0n,
      reservedBalanceMicros: 20_000n,
    })
    await release(tenantId, reserved.reservationId)
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 20_000n,
      reservedBalanceMicros: 0n,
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
      availableBalanceMicros: 0n,
      reservedBalanceMicros: 20_000n,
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
      availableBalanceMicros: 40_000n,
      reservedBalanceMicros: 0n,
    })
  })
})

describe('autorização, fencing e compatibilidade', () => {
  it('rejeita chave compartilhada entre validações e permite caminhos distintos na mesma validação', async () => {
    const { tenantId } = await createCommercialTenant()
    await credit(tenantId, 40_000)
    const first = await reserve(tenantId)
    const otherValidation = randomUUID()
    await expectConsumptionError(
      withTenant(appPool.db, tenantId, (tx) =>
        service().reserveConsumption(
          {
            tenantId,
            validationId: otherValidation,
            idempotencyKey: first.idempotencyKey,
            units: 1,
            attemptId: randomUUID(),
          },
          tx,
        ),
      ),
      'IDEMPOTENCY_MISMATCH',
    )
    // Fast Path e Deep Enrich podem usar chaves diferentes para a MESMA
    // validação: a identidade lógica é o validationId, e a chave original
    // permanece intacta (não é reatribuída).
    const replay = await withTenant(appPool.db, tenantId, (tx) =>
      service().reserveConsumption(
        {
          tenantId,
          validationId: first.validationId,
          idempotencyKey: `different:${randomUUID()}`,
          units: 1,
          attemptId: randomUUID(),
        },
        tx,
      ),
    )
    expect(replay.reservationId).toBe(first.reservationId)
    expect(replay.idempotencyKey).toBe(first.idempotencyKey)
    expect(replay.authorizationId).toBe(first.authorizationId)
  })

  it('replay ativo preserva a classificação original mesmo quando a franquia é reaberta', async () => {
    const { tenantId } = await createCommercialTenant({ includedValidations: 1 })
    await credit(tenantId, 20_000)
    const included = await reserve(tenantId)
    const overage = await reserve(tenantId)
    await release(tenantId, included.reservationId)

    const replay = await reserve(tenantId, overage.validationId)
    expect(replay.bucket).toBe('overage')
    expect(replay.authorizationId).toBe(overage.authorizationId)
    expect(replay.financial?.status).toBe('reserved')
  })

  it('reabertura cria nova autorização e nova operação, preservando a anterior', async () => {
    const { tenantId } = await createCommercialTenant()
    await credit(tenantId, 40_000)
    const first = await reserve(tenantId)
    await release(tenantId, first.reservationId)
    const reopened = await reserve(tenantId, first.validationId)

    expect(reopened.authorizationId).not.toBe(first.authorizationId)
    expect(reopened.financial?.financialOpId).not.toBe(first.financial?.financialOpId)
    expect(reopened.financial?.walletReferenceId).not.toBe(first.financial?.walletReferenceId)
    expect(reopened.financial).toMatchObject({ status: 'reserved', amountMicros: 20_000n, currency: 'BRL' })
    const ops = await adminPool.db
      .select()
      .from(t.tenantConsumptionFinancialOp)
      .where(eq(t.tenantConsumptionFinancialOp.reservationId, first.reservationId))
    expect(ops).toHaveLength(2)
    expect(ops.find((op) => op.financialOpId === first.financial?.financialOpId)?.status).toBe('released')
  })

  it('tentativa antiga não libera nem confirma a tentativa mais recente', async () => {
    const { tenantId, period } = await createCommercialTenant()
    await credit(tenantId, 20_000)
    const validationId = randomUUID()
    const attemptA = randomUUID()
    const attemptB = randomUUID()
    const first = await withTenant(appPool.db, tenantId, (tx) =>
      service().reserveConsumption(
        {
          tenantId,
          validationId,
          idempotencyKey: validationBillingKey(validationId),
          units: 1,
          attemptId: attemptA,
        },
        tx,
      ),
    )
    const second = await withTenant(appPool.db, tenantId, (tx) =>
      service().reserveConsumption(
        {
          tenantId,
          validationId,
          idempotencyKey: validationBillingKey(validationId),
          units: 1,
          attemptId: attemptB,
        },
        tx,
      ),
    )
    // Uma requisição concorrente da MESMA operação reutiliza o dono ativo.
    // Ela não rouba o fencing de uma tentativa viva.
    expect(second.attemptId).toBe(attemptA)
    expect(second.authorizationId).toBe(first.authorizationId)

    // Token que nunca foi proprietário não pode liberar.
    await expectConsumptionError(
      withTenant(appPool.db, tenantId, (tx) =>
        service().releaseConsumption(
          {
            tenantId,
            reservationId: first.reservationId,
            attemptId: attemptB,
            reason: 'tentativa que nunca foi dona',
          },
          tx,
        ),
      ),
      'RESERVATION_ATTEMPT_FENCED',
    )
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 0n,
      reservedBalanceMicros: 20_000n,
    })

    // Lease expirado: a nova tentativa assume a reserva com nova autorização.
    await adminPool.db
      .update(t.tenantConsumptionReservation)
      .set({ expiresAt: new Date(Date.now() - 1000), attemptExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(t.tenantConsumptionReservation.reservationId, first.reservationId))
    const third = await withTenant(appPool.db, tenantId, (tx) =>
      service().reserveConsumption(
        {
          tenantId,
          validationId,
          idempotencyKey: validationBillingKey(validationId),
          units: 1,
          attemptId: attemptB,
        },
        tx,
      ),
    )
    expect(third.attemptId).toBe(attemptB)
    expect(third.authorizationId).not.toBe(first.authorizationId)
    expect(third.financial?.status).toBe('reserved')

    const event = await withTenant(appPool.db, tenantId, (tx) =>
      recordUsageEventInTx(tx, {
        tenantId,
        eventType: 'usage_event',
        kind: 'validation',
        units: 1,
        validationId,
        idempotencyKey: validationBillingKey(validationId),
        billable: true,
        source: 'test',
        billingPeriodId: period.id,
      }),
    )
    // O dono antigo não pode confirmar a reserva nova.
    await expectConsumptionError(
      withTenant(appPool.db, tenantId, (tx) =>
        service().confirmConsumption(
          { tenantId, reservationId: third.reservationId, usageEventId: event.eventId!, attemptId: attemptA },
          tx,
        ),
      ),
      'RESERVATION_ATTEMPT_FENCED',
    )
    await withTenant(appPool.db, tenantId, (tx) =>
      service().confirmConsumption(
        { tenantId, reservationId: third.reservationId, usageEventId: event.eventId!, attemptId: attemptB },
        tx,
      ),
    )
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'debit')).toHaveLength(1)
  })

  it('retry de reserva liberada reabre pela chave original, nunca por UUID novo', async () => {
    const { tenantId } = await createCommercialTenant()
    await credit(tenantId, 20_000)
    const original = randomUUID()
    const key = validationBillingKey(original)
    const first = await withTenant(appPool.db, tenantId, (tx) =>
      service().reserveConsumption(
        { tenantId, validationId: original, idempotencyKey: key, units: 1, attemptId: randomUUID() },
        tx,
      ),
    )
    await release(tenantId, first.reservationId)

    // Um retry que inventa outro UUID não pode inserir uma segunda reserva
    // para a mesma chave; o chamador deve reler a identidade canônica.
    await expectConsumptionError(
      withTenant(appPool.db, tenantId, (tx) =>
        service().reserveConsumption(
          {
            tenantId,
            validationId: randomUUID(),
            idempotencyKey: key,
            units: 1,
            attemptId: randomUUID(),
          },
          tx,
        ),
      ),
      'IDEMPOTENCY_MISMATCH',
    )

    const reopened = await withTenant(appPool.db, tenantId, (tx) =>
      service().reserveConsumption(
        { tenantId, validationId: original, idempotencyKey: key, units: 1, attemptId: randomUUID() },
        tx,
      ),
    )
    expect(reopened.reservationId).toBe(first.reservationId)
    expect(reopened.status).toBe('reserved')
    expect(reopened.authorizationId).not.toBe(first.authorizationId)
  })

  it('reserva expirada permite nova autorização sem reutilizar a operação antiga', async () => {
    const { tenantId } = await createCommercialTenant()
    await credit(tenantId, 40_000)
    const first = await reserve(tenantId)
    await adminPool.db
      .update(t.tenantConsumptionReservation)
      .set({ expiresAt: new Date(Date.now() - 1000), attemptExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(t.tenantConsumptionReservation.reservationId, first.reservationId))

    const retry = await reserve(tenantId, first.validationId)
    expect(retry.status).toBe('reserved')
    expect(retry.authorizationId).not.toBe(first.authorizationId)
    expect(retry.financial?.status).toBe('reserved')
    const oldOp = await adminPool.db
      .select()
      .from(t.tenantConsumptionFinancialOp)
      .where(eq(t.tenantConsumptionFinancialOp.financialOpId, first.financial!.financialOpId))
    expect(oldOp[0]?.status).toBe('released')
  })

  it('não expira uma reserva cuja tentativa ainda está ativa', async () => {
    const { tenantId } = await createCommercialTenant()
    await credit(tenantId, 20_000)
    const reserved = await reserve(tenantId)
    await adminPool.db
      .update(t.tenantConsumptionReservation)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(t.tenantConsumptionReservation.reservationId, reserved.reservationId))

    const result = await withTenant(appPool.db, tenantId, (tx) =>
      service().reconcileConsumptionReservations(tenantId, tx),
    )
    expect(result.expired).toBe(0)
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 0n,
      reservedBalanceMicros: 20_000n,
    })
  })

  it('reserva legada sem operação não executa sem funding e pode ser autorizada após recarga', async () => {
    const { tenantId, period } = await createCommercialTenant()
    const validationId = randomUUID()
    await adminPool.db.insert(t.tenantConsumptionReservation).values({
      tenantId,
      validationId,
      billingPeriodId: period.id,
      idempotencyKey: validationBillingKey(validationId),
      bucket: 'overage',
      units: 1,
      status: 'reserved',
      expiresAt: new Date(Date.now() + 60_000),
      attemptExpiresAt: new Date(Date.now() + 60_000),
    })
    await expectConsumptionError(reserve(tenantId, validationId), 'INSUFFICIENT_WALLET_BALANCE')
    await credit(tenantId, 20_000)
    const authorized = await reserve(tenantId, validationId)
    expect(authorized.financial?.status).toBe('reserved')
  })

  it('replay legado confirmado sem captura é bloqueado sem cobrança retroativa', async () => {
    const { tenantId, period } = await createCommercialTenant()
    const validationId = randomUUID()
    const event = await withTenant(appPool.db, tenantId, (tx) =>
      recordUsageEventInTx(tx, {
        tenantId,
        eventType: 'usage_event',
        kind: 'validation',
        units: 1,
        validationId,
        idempotencyKey: validationBillingKey(validationId),
        billable: true,
        source: 'test',
        billingPeriodId: period.id,
      }),
    )
    await adminPool.db.insert(t.tenantConsumptionReservation).values({
      tenantId,
      validationId,
      billingPeriodId: period.id,
      idempotencyKey: validationBillingKey(validationId),
      bucket: 'overage',
      units: 1,
      status: 'confirmed',
      usageEventId: event.eventId,
      confirmedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    })

    await expectConsumptionError(reserve(tenantId, validationId), 'FINANCIAL_AUTHORIZATION_REQUIRED')
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'debit')).toHaveLength(0)
  })

  it('rejeita moeda divergente e preserva moeda compatível em todo o fluxo', async () => {
    const mismatch = await createCommercialTenant({ currency: 'USD' })
    await credit(mismatch.tenantId, 20_000, 'BRL')
    await expectConsumptionError(reserve(mismatch.tenantId), 'WALLET_CURRENCY_MISMATCH')
    expect((await ledger(mismatch.tenantId)).filter((entry) => entry.entryType === 'debit')).toHaveLength(0)

    const compatible = await createCommercialTenant({ currency: 'USD' })
    await credit(compatible.tenantId, 20_000, 'USD')
    const reserved = await reserve(compatible.tenantId)
    await confirm(compatible.tenantId, reserved.reservationId, reserved.validationId, compatible.period.id)
    const entries = await ledger(compatible.tenantId)
    expect(entries.find((entry) => entry.entryType === 'debit')).toMatchObject({
      amountMicros: 20_000n,
      currency: 'USD',
    })
  })

  it('preserva precisão acima de MAX_SAFE_INTEGER no saldo acumulado e na reserva', async () => {
    const { tenantId } = await createCommercialTenant()
    const amount = 9_000_000_000_000_000n
    await credit(tenantId, amount)
    await credit(tenantId, amount)
    const reserved = await reserve(tenantId)
    expect(reserved.financial?.amountMicros).toBe(20_000n)
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: amount * 2n - 20_000n,
      reservedBalanceMicros: 20_000n,
      totalBalanceMicros: amount * 2n,
    })
  })

  it('overflow do saldo é rejeitado atomicamente', async () => {
    const { tenantId } = await createCommercialTenant()
    const max = 9_223_372_036_854_775_807n
    await credit(tenantId, max)
    await expect(credit(tenantId, 1n)).rejects.toThrow()
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: max,
      reservedBalanceMicros: 0n,
      totalBalanceMicros: max,
    })
  })

  it('ajustes concorrentes com a mesma chave são únicos e crédito/débito não compartilham identidade', async () => {
    const { tenantId } = await createCommercialTenant()
    const key = `adjust:${randomUUID()}`
    const referenceId = randomUUID()
    const [first, second] = await Promise.all([
      withTenant(appPool.db, tenantId, (tx) =>
        adjustWallet(tx, {
          amountMicros: 20_000n,
          referenceId,
          currency: 'BRL',
          actor: 'admin:test',
          reason: 'crédito concorrente',
          idempotencyKey: key,
          metadata: { action: 'wallet.credit' },
        }),
      ),
      withTenant(appPool.db, tenantId, (tx) =>
        adjustWallet(tx, {
          amountMicros: 20_000n,
          referenceId,
          currency: 'BRL',
          actor: 'admin:test',
          reason: 'crédito concorrente',
          idempotencyKey: key,
          metadata: { action: 'wallet.credit' },
        }),
      ),
    ])
    expect([first.status, second.status].sort()).toEqual(['adjusted', 'replayed'])
    const negative = await withTenant(appPool.db, tenantId, (tx) =>
      adjustWallet(tx, {
        amountMicros: -20_000n,
        referenceId,
        currency: 'BRL',
        actor: 'admin:test',
        reason: 'crédito concorrente',
        idempotencyKey: key,
        metadata: { action: 'wallet.credit' },
      }),
    )
    expect(negative).toMatchObject({ status: 'skipped', reason: 'idempotency_mismatch' })
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 20_000n,
      reservedBalanceMicros: 0n,
    })
  })
})

describe('replay canônico de reserva', () => {
  it('hold liberado pelo replay não bloqueia novas tentativas nem cobra retroativo', async () => {
    const { tenantId, period } = await createCommercialTenant()
    await credit(tenantId, 20_000)
    const first = await reserve(tenantId)
    expect(first.financial).toMatchObject({ status: 'reserved', amountMicros: 20_000n })

    // Unidade canônica anterior à autorização: o replay libera o hold e
    // confirma o consumo sem débito.
    const event = await withTenant(appPool.db, tenantId, (tx) =>
      recordUsageEventInTx(tx, {
        tenantId,
        eventType: 'usage_event',
        kind: 'validation',
        units: 1,
        validationId: first.validationId,
        idempotencyKey: validationBillingKey(first.validationId),
        billable: true,
        source: 'test',
        billingPeriodId: period.id,
      }),
    )
    await adminPool.db
      .update(t.usageBillingUnit)
      .set({ createdAt: new Date(Date.now() - 3_600_000) })
      .where(eq(t.usageBillingUnit.eventId, event.eventId!))

    const replay = await reserve(tenantId, first.validationId)
    expect(replay.status).toBe('confirmed')
    expect(replay.bucket).toBe('included')
    expect(replay.financial?.status).toBe('released')

    // Uma nova tentativa não pode falhar com FINANCIAL_AUTHORIZATION_REQUIRED.
    const third = await reserve(tenantId, first.validationId)
    expect(third.status).toBe('confirmed')
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'debit')).toHaveLength(0)
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 20_000n,
      reservedBalanceMicros: 0n,
    })
  })
})

describe('limites de saldo', () => {
  it('crédito que estoura o saldo total é rejeitado sem corromper o saldo', async () => {
    const { tenantId } = await createCommercialTenant()
    await credit(tenantId, 9_223_372_036_854_775_807n)
    const reserved = await reserve(tenantId)
    expect(reserved.financial?.amountMicros).toBe(20_000n)

    const failure = await credit(tenantId, 1n).then(
      () => null,
      (error: unknown) => error,
    )
    expect(failure).toBeInstanceOf(Error)
    // O Drizzle embrulha o erro do Postgres em `cause`.
    const chain = [failure, (failure as { cause?: unknown } | null)?.cause].map(String).join(' | ')
    expect(chain).toContain('wallet balance overflow')
    const adjustment = await withTenant(appPool.db, tenantId, (tx) =>
      adjustWallet(tx, {
        amountMicros: 1n,
        referenceId: randomUUID(),
        currency: 'BRL',
        actor: 'test',
        reason: 'overflow test',
        idempotencyKey: `overflow:${randomUUID()}`,
      }),
    )
    expect(adjustment).toMatchObject({ status: 'skipped', reason: 'balance_overflow' })
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 9_223_372_036_854_775_807n - 20_000n,
      reservedBalanceMicros: 20_000n,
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
      .set({ expiresAt: new Date(Date.now() - 1000), attemptExpiresAt: new Date(Date.now() - 1000) })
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
      availableBalanceMicros: 20_000n,
      reservedBalanceMicros: 0n,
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
    await adminPool.db
      .update(t.tenantConsumptionFinancialOp)
      .set({ usageEventId: null })
      .where(eq(t.tenantConsumptionFinancialOp.financialOpId, reserved.financial!.financialOpId))

    // Duas reconciliações concorrentes usam o evento da reserva e criam uma
    // única captura, mesmo com usage_event_id nulo na operação.
    const results = await Promise.all([
      withTenant(appPool.db, tenantId, (tx) => service().reconcileConsumptionReservations(tenantId, tx)),
      withTenant(appPool.db, tenantId, (tx) => service().reconcileConsumptionReservations(tenantId, tx)),
    ])
    // A ordem de aquisição do lock é indeterminada: o total capturado é que
    // precisa ser exatamente 1, nunca dois débitos.
    expect(results.reduce((total, item) => total + item.financialCaptured, 0)).toBe(1)
    expect(
      results.some((item) =>
        item.divergences.some((divergence) => divergence.type === 'confirmed_without_capture'),
      ),
    ).toBe(true)
    await withTenant(appPool.db, tenantId, (tx) => service().reconcileConsumptionReservations(tenantId, tx))
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'debit')).toHaveLength(1)
    const [op] = await adminPool.db
      .select()
      .from(t.tenantConsumptionFinancialOp)
      .where(eq(t.tenantConsumptionFinancialOp.financialOpId, reserved.financial!.financialOpId))
    expect(op?.usageEventId).toBe(event.eventId)
  })

  it('replay tardio libera a autorização e confirma sem novo débito', async () => {
    const { tenantId, period } = await createCommercialTenant()
    await credit(tenantId, 20_000)
    const reserved = await reserve(tenantId)
    expect(reserved.financial).toMatchObject({ status: 'reserved', amountMicros: 20_000n })

    // Unidade comercial canônica criada ANTES desta autorização, com hold real
    // e sem nenhum débito: o reconciler deve devolver o saldo e confirmar pelo
    // evento canônico, sem captura retroativa.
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
      .update(t.usageBillingUnit)
      .set({ createdAt: new Date(Date.now() - 3_600_000) })
      .where(eq(t.usageBillingUnit.eventId, event.eventId!))

    const result = await withTenant(appPool.db, tenantId, (tx) =>
      service().reconcileConsumptionReservations(tenantId, tx),
    )
    expect(result.financialReleased).toBe(1)
    expect(result.financialCaptured).toBe(0)
    expect(result.financialAmbiguous).toBe(0)
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'debit')).toHaveLength(0)
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 20_000n,
      reservedBalanceMicros: 0n,
    })

    const [reservation] = await adminPool.db
      .select()
      .from(t.tenantConsumptionReservation)
      .where(eq(t.tenantConsumptionReservation.reservationId, reserved.reservationId))
    expect(reservation?.status).toBe('confirmed')
    expect(reservation?.usageEventId).toBe(event.eventId)
    const [op] = await adminPool.db
      .select()
      .from(t.tenantConsumptionFinancialOp)
      .where(eq(t.tenantConsumptionFinancialOp.financialOpId, reserved.financial!.financialOpId))
    expect(op?.status).toBe('released')

    // Repetível: a operação liberada não é capturada na varredura seguinte e
    // nenhuma divergência nova é criada.
    const second = await withTenant(appPool.db, tenantId, (tx) =>
      service().reconcileConsumptionReservations(tenantId, tx),
    )
    expect(second.financialCaptured).toBe(0)
    expect(second.financialReleased).toBe(0)
    expect(second.financialAmbiguous).toBe(0)
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'debit')).toHaveLength(0)
  })

  it('falha ao liberar autorização histórica não aborta a reconciliação do tenant', async () => {
    const { tenantId, period } = await createCommercialTenant()
    await credit(tenantId, 20_000)
    const reserved = await reserve(tenantId)
    await confirm(tenantId, reserved.reservationId, reserved.validationId, period.id)

    // A reserva foi substituída por outra autorização, mas a operação antiga
    // diz `reserved` enquanto o ledger já tem o débito: a liberação falha com
    // `already_captured` e precisa virar divergência, não abortar a varredura.
    await adminPool.db
      .update(t.tenantConsumptionReservation)
      .set({
        status: 'released',
        usageEventId: null,
        confirmedAt: null,
        releasedAt: new Date(),
        authorizationId: randomUUID(),
      })
      .where(eq(t.tenantConsumptionReservation.reservationId, reserved.reservationId))
    await adminPool.db
      .update(t.tenantConsumptionFinancialOp)
      .set({ status: 'reserved' })
      .where(eq(t.tenantConsumptionFinancialOp.financialOpId, reserved.financial!.financialOpId))

    const result = await withTenant(appPool.db, tenantId, (tx) =>
      service().reconcileConsumptionReservations(tenantId, tx),
    )
    expect(result.financialAmbiguous).toBe(1)
    const [op] = await adminPool.db
      .select()
      .from(t.tenantConsumptionFinancialOp)
      .where(eq(t.tenantConsumptionFinancialOp.financialOpId, reserved.financial!.financialOpId))
    expect(op?.status).toBe('ambiguous')
  })

  it('reconciliação concorrente com processamento normal não gera deadlock nem débito duplicado', async () => {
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

    const [confirmed] = await Promise.all([
      withTenant(appPool.db, tenantId, (tx) =>
        service().confirmConsumption(
          {
            tenantId,
            reservationId: reserved.reservationId,
            usageEventId: event.eventId!,
            attemptId: reserved.attemptId ?? undefined,
          },
          tx,
        ),
      ),
      withTenant(appPool.db, tenantId, (tx) => service().reconcileConsumptionReservations(tenantId, tx)),
    ])
    expect(confirmed.status).toBe('confirmed')
    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'debit')).toHaveLength(1)
    expect(await balance(tenantId)).toMatchObject({ availableBalanceMicros: 0n, reservedBalanceMicros: 0n })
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
      availableBalanceMicros: 20_000n,
      reservedBalanceMicros: 0n,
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
        AND reference_id = ${reserved.financial?.walletReferenceId}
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
    expect(await balance(tenantId)).toMatchObject({ availableBalanceMicros: 0n, reservedBalanceMicros: 0n })
  })
})

describe('AUD-05 — replay por referência valida valor no SQL', () => {
  it('reserva: replay equivalente é aceito e divergência de valor é rejeitada', async () => {
    const { tenantId } = await createCommercialTenant()
    await credit(tenantId, 100_000)
    const referenceId = randomUUID()
    const first = await withTenant(appPool.db, tenantId, (tx) =>
      reserveConsumptionWallet(tx, {
        amountMicros: 20_000n,
        walletReferenceId: referenceId,
        currency: 'BRL',
        idempotencyKey: `reserve:${randomUUID()}`,
        reason: 'teste',
        metadata: {},
      }),
    )
    expect(first.status).toBe('reserved')

    const equivalent = await withTenant(appPool.db, tenantId, (tx) =>
      reserveConsumptionWallet(tx, {
        amountMicros: 20_000n,
        walletReferenceId: referenceId,
        currency: 'BRL',
        idempotencyKey: `reserve:${randomUUID()}`,
        reason: 'teste',
        metadata: {},
      }),
    )
    expect(equivalent.status).toBe('replayed')

    const divergent = await withTenant(appPool.db, tenantId, (tx) =>
      reserveConsumptionWallet(tx, {
        amountMicros: 30_000n,
        walletReferenceId: referenceId,
        currency: 'BRL',
        idempotencyKey: `reserve:${randomUUID()}`,
        reason: 'teste',
        metadata: {},
      }),
    )
    expect(divergent).toMatchObject({ status: 'skipped', reason: 'amount_mismatch' })
    expect(await balance(tenantId)).toMatchObject({
      availableBalanceMicros: 80_000n,
      reservedBalanceMicros: 20_000n,
    })
  })

  it('captura e liberação: replay equivalente é aceito e divergente é rejeitado', async () => {
    const { tenantId } = await createCommercialTenant()
    await credit(tenantId, 100_000)

    const reserveOp = async (referenceId: string) =>
      withTenant(appPool.db, tenantId, (tx) =>
        reserveConsumptionWallet(tx, {
          amountMicros: 20_000n,
          walletReferenceId: referenceId,
          currency: 'BRL',
          idempotencyKey: `reserve:${randomUUID()}`,
          reason: 'teste',
          metadata: {},
        }),
      )
    const captureOp = async (referenceId: string, amount: bigint) =>
      withTenant(appPool.db, tenantId, (tx) =>
        captureConsumptionWallet(tx, {
          amountMicros: amount,
          walletReferenceId: referenceId,
          currency: 'BRL',
          idempotencyKey: `capture:${randomUUID()}`,
          reason: 'teste',
          metadata: {},
        }),
      )
    const releaseOp = async (referenceId: string, amount: bigint) =>
      withTenant(appPool.db, tenantId, (tx) =>
        releaseConsumptionWallet(tx, {
          amountMicros: amount,
          walletReferenceId: referenceId,
          currency: 'BRL',
          idempotencyKey: `release:${randomUUID()}`,
          reason: 'teste',
          metadata: {},
        }),
      )

    const capturedRef = randomUUID()
    await reserveOp(capturedRef)
    expect((await captureOp(capturedRef, 20_000n)).status).toBe('captured')
    expect((await captureOp(capturedRef, 20_000n)).status).toBe('replayed')
    expect(await captureOp(capturedRef, 25_000n)).toMatchObject({
      status: 'skipped',
      reason: 'amount_mismatch',
    })

    const releasedRef = randomUUID()
    await reserveOp(releasedRef)
    expect((await releaseOp(releasedRef, 20_000n)).status).toBe('released')
    expect((await releaseOp(releasedRef, 20_000n)).status).toBe('replayed')
    expect(await releaseOp(releasedRef, 25_000n)).toMatchObject({
      status: 'skipped',
      reason: 'amount_mismatch',
    })

    expect((await ledger(tenantId)).filter((entry) => entry.entryType === 'debit')).toHaveLength(1)
  })
})
