import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import postgres from 'postgres'
import { runMigrations } from '@comprova/db'
import { startTestDb, TEST_APP_DB_PASSWORD } from '@comprova/testing'
import { afterAll, describe, expect, it } from 'vitest'

const db = await startTestDb()
await runMigrations({ adminUrl: db.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
const admin = postgres(db.adminUrl, { max: 1 })

afterAll(async () => {
  await admin.end()
  await db.stop()
})

describe('migration 0102 — ledger da 0099 antiga', () => {
  it('adiciona colunas ausentes de forma idempotente', async () => {
    await admin.unsafe(`
      ALTER TABLE tenant_billing_operation
        DROP COLUMN IF EXISTS failure_class,
        DROP COLUMN IF EXISTS provider_price_id,
        DROP COLUMN IF EXISTS provider_trial_days
    `)
    const migration = await readFile(
      path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        '../../../packages/db/migrations/0102_billing_operation_ledger_columns.sql',
      ),
      'utf8',
    )

    await admin.unsafe(migration)
    await admin.unsafe(migration)

    const columns = await admin`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_name = 'tenant_billing_operation'
        AND column_name IN ('failure_class', 'provider_price_id', 'provider_trial_days')
      ORDER BY column_name
    `
    expect(columns.map((row) => row.column_name)).toEqual([
      'failure_class',
      'provider_price_id',
      'provider_trial_days',
    ])
  })
})
