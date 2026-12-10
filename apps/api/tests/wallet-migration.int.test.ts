import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, symlink } from 'node:fs/promises'
import { afterAll, describe, expect, it } from 'vitest'
import { createDbPool, runMigrations, sql, validationBillingKey, withTenant } from '@comprova/db'
import * as t from '@comprova/db'
import { makeConsumptionService } from '@comprova/billing-core'
import { createTenant, startTestDb, TEST_APP_DB_PASSWORD } from '@comprova/testing'

const testDb = await startTestDb()
const adminPool = createDbPool(testDb.adminUrl)
const appPool = createDbPool(testDb.appUrl)

afterAll(async () => {
  await appPool.end()
  await adminPool.end()
  await testDb.stop()
})

describe('upgrade 0112 para o modelo de autorizações', () => {
  it('faz backfill de reservas existentes e preserva a referência original do ledger', async () => {
    const migrationsDir = `/tmp/opencode/wallet-migration-${randomUUID()}`
    await mkdir(migrationsDir, { recursive: true })
    for (const file of await readdir('packages/db/migrations')) {
      if (file.endsWith('.sql') && !file.startsWith('0113_') && !file.startsWith('0114_')) {
        await symlink(`${process.cwd()}/packages/db/migrations/${file}`, `${migrationsDir}/${file}`)
      }
    }
    await runMigrations({ adminUrl: testDb.adminUrl, rolePassword: TEST_APP_DB_PASSWORD, migrationsDir })

    const tenantId = await createTenant(adminPool.db)
    const [assignment] = await adminPool.db
      .select()
      .from(t.tenantPlanAssignment)
      .where(
        sql`${t.tenantPlanAssignment.tenantId} = ${tenantId} AND ${t.tenantPlanAssignment.endedAt} IS NULL`,
      )
    await adminPool.db
      .update(t.tenantPlanAssignment)
      .set({
        commercialSnapshot: {
          ...assignment!.commercialSnapshot,
          includedValidations: 0,
          pricePerValidationMicros: 20_000,
          overageAllowed: true,
          maxOverageUnits: 10,
        },
      })
      .where(sql`${t.tenantPlanAssignment.assignmentId} = ${assignment!.assignmentId}`)
    await adminPool.db
      .update(t.tenantBillingSettings)
      .set({ overageEnabled: true, overageLimitType: 'limited', overageLimitAdditional: 10 })
      .where(sql`${t.tenantBillingSettings.tenantId} = ${tenantId}`)
    const [period] = await adminPool.db
      .select()
      .from(t.tenantBillingPeriod)
      .where(sql`${t.tenantBillingPeriod.tenantId} = ${tenantId}`)
    const validationId = randomUUID()
    const reservationId = randomUUID()
    await adminPool.db.execute(sql`
      INSERT INTO tenant_consumption_reservation (
        reservation_id, tenant_id, validation_id, billing_period_id, idempotency_key,
        bucket, units, status, expires_at
      ) VALUES (
        ${reservationId}, ${tenantId}, ${validationId}, ${period!.id}, ${validationBillingKey(validationId)},
        'overage', 1, 'reserved', now() + interval '30 minutes'
      )
    `)
    await adminPool.db.execute(sql`
      INSERT INTO tenant_consumption_financial_op (
        tenant_id, reservation_id, validation_id, billing_period_id, bucket, units,
        unit_price_micros, amount_micros, currency, status, reserve_idempotency_key
      ) VALUES (
        ${tenantId}, ${reservationId}, ${validationId}, ${period!.id}, 'overage', 1,
        20000, 20000, 'BRL', 'reserved', ${`legacy:${reservationId}`}
      )
    `)
    await withTenant(appPool.db, tenantId, (tx) =>
      tx.execute(sql`
        SELECT * FROM wallet_credit(
          app_tenant_id(), 20000::bigint, 'payment', ${randomUUID()}::uuid,
          'test', 'legacy credit', ${`legacy:${randomUUID()}`}, '{}'::jsonb
        )
      `),
    )

    for (const file of ['0113_financial_hardening.sql', '0114_wallet_ledger_reference_validate.sql']) {
      await adminPool.db.execute(await readFile(`packages/db/migrations/${file}`, 'utf8'))
    }

    const [reservation] = await adminPool.db
      .select()
      .from(t.tenantConsumptionReservation)
      .where(sql`${t.tenantConsumptionReservation.reservationId} = ${reservationId}`)
    const [op] = await adminPool.db
      .select()
      .from(t.tenantConsumptionFinancialOp)
      .where(sql`${t.tenantConsumptionFinancialOp.reservationId} = ${reservationId}`)
    expect(reservation?.authorizationId).toBe(op?.authorizationId)
    expect(op?.walletReferenceId).toBe(reservationId)

    const replay = await withTenant(appPool.db, tenantId, (tx) =>
      makeConsumptionService({ db: appPool.db }).reserveConsumption(
        {
          tenantId,
          validationId,
          idempotencyKey: validationBillingKey(validationId),
          units: 1,
          attemptId: randomUUID(),
        },
        tx,
      ),
    )
    expect(replay.authorizationId).toBe(reservation?.authorizationId)
    expect(replay.financial?.walletReferenceId).toBe(reservationId)
    expect(replay.financial?.status).toBe('reserved')
  })
})
