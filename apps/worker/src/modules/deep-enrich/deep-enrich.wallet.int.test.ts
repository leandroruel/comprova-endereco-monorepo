import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import {
  and,
  createDbPool,
  creditWallet,
  eq,
  getWalletBalance,
  listWalletLedger,
  makeCepReader,
  makeCnaeCategoriaReader,
  makeCnefeReader,
  makeKnownSharedReader,
  makeProfileReader,
  makeRegistryReader,
  runMigrations,
  sql,
  validationBillingKey,
  withTenant,
} from '@comprova/db'
import * as t from '@comprova/db'
import { loadPolicy, policyHashOf, systemClock, type Checker, type Signal } from '@comprova/core'
import { makeT0Checkers, makeT1Checkers } from '@comprova/checkers'
import { makeFakeGeocoder, makeFakePlaces } from '@comprova/providers'
import {
  createSubject,
  createTenant,
  createValidation,
  seedGoldenDataset,
  startTestDb,
  TEST_APP_DB_PASSWORD,
} from '@comprova/testing'
import { makeConsumptionService } from '@comprova/billing-core'
import { createLogger } from '@comprova/observability'
import { consumptionReconciliationTick } from '../billing/consumption-reconciliation.service.js'
import { runFastPath } from '../../../../api/src/services/fastpath.js'
import { deepEnrich } from './deep-enrich.service.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../../../../../')
const policyYaml = readFileSync(path.join(repoRoot, 'policies', '2026.11.1.yaml'), 'utf8')
const policy = loadPolicy(policyYaml)
const policyHash = policyHashOf(policyYaml)

const testDb = await startTestDb()
await runMigrations({ adminUrl: testDb.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
const adminPool = createDbPool(testDb.adminUrl)
await seedGoldenDataset(adminPool.db)
const appPool = createDbPool(testDb.appUrl)

afterAll(async () => {
  await appPool.end()
  await adminPool.end()
  await testDb.stop()
})

const registry = makeRegistryReader(adminPool.db)
const fastPathDeps = {
  db: adminPool.db,
  registry,
  checkers: makeT0Checkers({
    registry,
    cnefe: makeCnefeReader(adminPool.db),
    cep: makeCepReader(adminPool.db),
    profile: makeProfileReader(adminPool.db),
    knownShared: makeKnownSharedReader(adminPool.db),
    cnaeCategoria: makeCnaeCategoriaReader(adminPool.db),
  }),
  policy,
  policyHash,
  clock: systemClock,
  docHmacKey: 'deep-wallet-test',
}

const successfulCheckers = makeT1Checkers({
  geocoder: makeFakeGeocoder(() => ({
    point: { lat: -23.56, lon: -46.65 },
    precision: 'ROOFTOP' as const,
    label: 'Rua das Flores, 100',
  })),
  cnefeCoords: { coordFor: async () => ({ lat: -23.56, lon: -46.65 }) },
  places: makeFakePlaces([
    { name: 'Loja das Flores', lat: -23.56, lon: -46.65, categories: ['shop=florist'] },
  ]),
})

const unavailableCheckers: readonly Checker[] = [
  {
    id: 'wallet_deep_timeout',
    version: '1.0.0',
    tier: 1,
    appliesTo: ['CNPJ'],
    timeoutMs: 1000,
    run: async (): Promise<readonly Signal[]> => [
      {
        checkerId: 'wallet_deep_timeout',
        checkerVersion: '1.0.0',
        stance: 'unknown',
        strength: 0,
        confidence: 0,
        source: 'wallet_deep_timeout:timeout',
        observedAt: new Date().toISOString(),
        ttlSeconds: 300,
        detail: { reason: 'checker_timeout' },
      },
    ],
  },
]

const makeOverageTenant = async (priceMicros: number) => {
  const tenantId = await createTenant(adminPool.db, { name: `deep-wallet-${randomUUID()}` })
  const [assignment] = await adminPool.db
    .select()
    .from(t.tenantPlanAssignment)
    .where(and(eq(t.tenantPlanAssignment.tenantId, tenantId), sql`${t.tenantPlanAssignment.endedAt} IS NULL`))
  await adminPool.db
    .update(t.tenantPlanAssignment)
    .set({
      commercialSnapshot: {
        ...assignment!.commercialSnapshot,
        includedValidations: 0,
        pricePerValidationMicros: priceMicros,
        overageAllowed: true,
        maxOverageUnits: 100,
      },
    })
    .where(eq(t.tenantPlanAssignment.assignmentId, assignment!.assignmentId))
  await adminPool.db
    .update(t.tenantBillingSettings)
    .set({ overageEnabled: true, overageLimitType: 'limited', overageLimitAdditional: 100 })
    .where(eq(t.tenantBillingSettings.tenantId, tenantId))
  return { tenantId, assignmentId: assignment!.assignmentId }
}

const setPrice = async (assignmentId: string, priceMicros: number) => {
  await adminPool.db
    .update(t.tenantPlanAssignment)
    .set({
      commercialSnapshot: sql`jsonb_set(commercial_snapshot, '{pricePerValidationMicros}', ${JSON.stringify(priceMicros)}::jsonb)`,
    })
    .where(eq(t.tenantPlanAssignment.assignmentId, assignmentId))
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
      `deep-credit:${randomUUID()}`,
    ),
  )

const runFast = async (tenantId: string) =>
  runFastPath(
    fastPathDeps,
    { tenantId, apiKeyId: null },
    {
      documentType: 'CNPJ',
      documentValue: '12345678000195',
      addressInput: null,
      legalBasis: 'FRAUD_PREVENTION',
      idempotencyKey: `deep-wallet:${randomUUID()}`,
    },
  )

const detachConsumption = async (tenantId: string, validationId: string) => {
  // Simula uma validação/evento legados cuja reserva não existe mais. O Deep
  // Enrich deve recriar a reserva e liquidar exatamente uma vez.
  await adminPool.db
    .delete(t.tenantConsumptionReservation)
    .where(
      and(
        eq(t.tenantConsumptionReservation.tenantId, tenantId),
        eq(t.tenantConsumptionReservation.validationId, validationId),
      ),
    )
}

describe('Deep Enrich com wallet de excedente', () => {
  it('captura uma vez e não duplica em reexecução do worker', async () => {
    const { tenantId, assignmentId } = await makeOverageTenant(0)
    const created = await runFast(tenantId)
    await detachConsumption(tenantId, created.validationId)
    await setPrice(assignmentId, 20_000)
    await credit(tenantId, 20_000)

    const deps = { db: adminPool.db, t1Checkers: successfulCheckers, policy, policyHash, clock: systemClock }
    await deepEnrich(deps, { tenantId, validationId: created.validationId })
    await deepEnrich(deps, { tenantId, validationId: created.validationId })

    const entries = await withTenant(appPool.db, tenantId, (tx) =>
      listWalletLedger(tx, { limit: 100, offset: 0 }),
    )
    expect(entries.filter((entry) => entry.entryType === 'debit')).toHaveLength(1)
    expect(entries.find((entry) => entry.entryType === 'debit')?.metadata).toMatchObject({
      validation_id: created.validationId,
    })
    expect(await withTenant(appPool.db, tenantId, (tx) => getWalletBalance(tx))).toMatchObject({
      availableBalanceMicros: 0n,
      reservedBalanceMicros: 0n,
    })
  })

  it('resultado não faturável libera o saldo reservado antes dos checkers', async () => {
    const { tenantId, assignmentId } = await makeOverageTenant(0)
    const created = await runFast(tenantId)
    await detachConsumption(tenantId, created.validationId)
    await setPrice(assignmentId, 20_000)
    await credit(tenantId, 20_000)

    await deepEnrich(
      { db: adminPool.db, t1Checkers: unavailableCheckers, policy, policyHash, clock: systemClock },
      { tenantId, validationId: created.validationId },
    )

    const entries = await withTenant(appPool.db, tenantId, (tx) =>
      listWalletLedger(tx, { limit: 100, offset: 0 }),
    )
    expect(entries.filter((entry) => entry.entryType === 'debit')).toHaveLength(0)
    expect(entries.filter((entry) => entry.entryType === 'release')).toHaveLength(1)
    expect(await withTenant(appPool.db, tenantId, (tx) => getWalletBalance(tx))).toMatchObject({
      availableBalanceMicros: 20_000n,
      reservedBalanceMicros: 0n,
    })
  })

  it('saldo insuficiente impede qualquer checker de executar', async () => {
    const { tenantId } = await makeOverageTenant(20_000)
    const subjectId = await createSubject(adminPool.db, tenantId)
    const validationId = await createValidation(adminPool.db, tenantId, subjectId, { status: 'queued' })
    let calls = 0
    const probe: Checker = {
      id: 'wallet_probe',
      version: '1.0.0',
      tier: 1,
      appliesTo: ['CNPJ'],
      timeoutMs: 1000,
      run: async (): Promise<readonly Signal[]> => {
        calls += 1
        return []
      },
    }

    const result = await deepEnrich(
      { db: adminPool.db, t1Checkers: [probe], policy, policyHash, clock: systemClock },
      { tenantId, validationId },
    )
    expect(result.status).toBe('blocked_quota')
    expect(calls).toBe(0)
    const [blocked] = await adminPool.db
      .select()
      .from(t.validation)
      .where(eq(t.validation.validationId, validationId))
    expect(blocked?.status).toBe('blocked_quota')
    expect(blocked?.quotaBlockedReason).toContain('Saldo insuficiente')
  })

  it('falha de uma tentativa não libera a outra e preserva o erro original do checker', async () => {
    const { tenantId } = await makeOverageTenant(20_000)
    await credit(tenantId, 20_000)
    const subjectId = await createSubject(adminPool.db, tenantId)
    const validationId = await createValidation(adminPool.db, tenantId, subjectId, { status: 'queued' })
    const failing: Checker = {
      id: 'wallet_failing_attempt',
      version: '1.0.0',
      tier: 1,
      appliesTo: ['CNPJ'],
      timeoutMs: 1000,
      run: async (): Promise<readonly Signal[]> => {
        await new Promise((resolve) => setTimeout(resolve, 50))
        throw new Error('checker exploded')
      },
    }

    const first = deepEnrich(
      { db: adminPool.db, t1Checkers: [failing], policy, policyHash, clock: systemClock },
      { tenantId, validationId },
    )
    await new Promise((resolve) => setTimeout(resolve, 10))
    const second = deepEnrich(
      { db: adminPool.db, t1Checkers: [], policy, policyHash, clock: systemClock },
      { tenantId, validationId },
    )
    const [failed, active] = await Promise.allSettled([first, second])
    expect(failed.status).toBe('rejected')
    expect((failed as PromiseRejectedResult).reason.message).toBe('checker exploded')
    expect(active.status).toBe('fulfilled')
    expect(await withTenant(appPool.db, tenantId, (tx) => getWalletBalance(tx))).toMatchObject({
      availableBalanceMicros: 20_000n,
      reservedBalanceMicros: 0n,
    })
  })

  it('resultado parcial libera a reserva e permite retry sem expirar o fluxo', async () => {
    const { tenantId } = await makeOverageTenant(20_000)
    await credit(tenantId, 20_000)
    const subjectId = await createSubject(adminPool.db, tenantId)
    const validationId = await createValidation(adminPool.db, tenantId, subjectId, { status: 'queued' })
    const deps = { db: adminPool.db, t1Checkers: [], policy, policyHash, clock: systemClock }

    const first = await deepEnrich(deps, { tenantId, validationId })
    expect(first.status).toBe('partial')
    expect(await withTenant(appPool.db, tenantId, (tx) => getWalletBalance(tx))).toMatchObject({
      availableBalanceMicros: 20_000n,
      reservedBalanceMicros: 0n,
    })
    const [reservation] = await adminPool.db
      .select()
      .from(t.tenantConsumptionReservation)
      .where(eq(t.tenantConsumptionReservation.validationId, validationId))
    expect(reservation?.status).toBe('released')

    // Mesmo que o TTL antigo já tenha passado, a reserva liberada pode ser
    // reautorizada em vez de bloquear definitivamente o deep enrich.
    await adminPool.db
      .update(t.tenantConsumptionReservation)
      .set({ expiresAt: new Date(Date.now() - 1000), attemptExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(t.tenantConsumptionReservation.reservationId, reservation!.reservationId))
    const retry = await deepEnrich(deps, { tenantId, validationId })
    expect(retry.status).toBe('partial')
    const entries = await withTenant(appPool.db, tenantId, (tx) =>
      listWalletLedger(tx, { limit: 100, offset: 0 }),
    )
    expect(entries.filter((entry) => entry.entryType === 'debit')).toHaveLength(0)
  })

  it('operações terminais não escondem uma pendência além da antiga janela', async () => {
    const { tenantId } = await makeOverageTenant(20_000)
    await credit(tenantId, 20_000)
    const [period] = await adminPool.db
      .select()
      .from(t.tenantBillingPeriod)
      .where(eq(t.tenantBillingPeriod.tenantId, tenantId))
    for (let index = 0; index < 55; index += 1) {
      const reservationId = randomUUID()
      const authorizationId = randomUUID()
      await adminPool.db.insert(t.tenantConsumptionReservation).values({
        reservationId,
        tenantId,
        validationId: randomUUID(),
        billingPeriodId: period!.id,
        idempotencyKey: `terminal:${reservationId}`,
        authorizationId,
        bucket: 'overage',
        units: 1,
        status: 'released',
        releasedAt: new Date(),
        expiresAt: new Date(),
      })
      await adminPool.db.insert(t.tenantConsumptionFinancialOp).values({
        tenantId,
        reservationId,
        authorizationId,
        walletReferenceId: authorizationId,
        validationId: randomUUID(),
        billingPeriodId: period!.id,
        units: 1,
        unitPriceMicros: 20_000n,
        amountMicros: 20_000n,
        currency: 'BRL',
        status: 'released',
        releasedAt: new Date(),
        reserveIdempotencyKey: `terminal:${reservationId}`,
      })
    }

    const pendingValidation = randomUUID()
    const pending = await withTenant(appPool.db, tenantId, (tx) =>
      makeConsumptionService({ db: appPool.db }).reserveConsumption(
        {
          tenantId,
          validationId: pendingValidation,
          idempotencyKey: validationBillingKey(pendingValidation),
          units: 1,
          attemptId: randomUUID(),
        },
        tx,
      ),
    )
    await adminPool.db
      .update(t.tenantConsumptionReservation)
      .set({ expiresAt: new Date(Date.now() - 1000), attemptExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(t.tenantConsumptionReservation.reservationId, pending.reservationId))

    const result = await consumptionReconciliationTick({
      adminDb: adminPool.db,
      logger: createLogger({ level: 'silent' }),
    })
    expect(result.released).toBeGreaterThan(0)
    expect(await withTenant(appPool.db, tenantId, (tx) => getWalletBalance(tx))).toMatchObject({
      availableBalanceMicros: 20_000n,
      reservedBalanceMicros: 0n,
    })
  })

  it('loop global encontra reserva abandonada e libera o saldo', async () => {
    const { tenantId } = await makeOverageTenant(20_000)
    await credit(tenantId, 20_000)
    const validationId = randomUUID()
    const reserved = await withTenant(appPool.db, tenantId, (tx) =>
      makeConsumptionService({ db: appPool.db }).reserveConsumption(
        { tenantId, validationId, idempotencyKey: validationBillingKey(validationId), units: 1 },
        tx,
      ),
    )
    await adminPool.db
      .update(t.tenantConsumptionReservation)
      .set({ expiresAt: new Date(Date.now() - 1000), attemptExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(t.tenantConsumptionReservation.reservationId, reserved.reservationId))

    const result = await consumptionReconciliationTick({
      adminDb: adminPool.db,
      logger: createLogger({ level: 'silent' }),
    })
    expect(result.tenants).toBeGreaterThan(0)
    expect(result.released).toBeGreaterThan(0)
    expect(await withTenant(appPool.db, tenantId, (tx) => getWalletBalance(tx))).toMatchObject({
      availableBalanceMicros: 20_000n,
      reservedBalanceMicros: 0n,
    })
  })
})
