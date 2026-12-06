import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import postgres from 'postgres'
import { createDbPool, runMigrations } from '@comprova/db'
import * as t from '@comprova/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTenant, startTestDb, TEST_APP_DB_PASSWORD } from '@comprova/testing'

/**
 * Preflight da 0099 contra dados legados reais.
 *
 * Estratégia: aplica todas as migrations, DESFAZ os artefatos da 0099 e
 * reconstrói o estado da 0098. Insere atribuições históricas incompatíveis com
 * as novas CHECK constraints, executa o arquivo da 0099 e verifica que a
 * migration falha de forma explícita — sem corrigir preço, período ou motivo.
 * Em seguida remove os registros incompatíveis e confirma que a migration roda
 * em banco com dados legados compatíveis.
 */

const db = await startTestDb()
await runMigrations({ adminUrl: db.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
const admin = postgres(db.adminUrl, { max: 1 })
const adminPool = createDbPool(db.adminUrl)

const migrationPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../packages/db/migrations/0099_plan_assignment_administration.sql',
)

let planId: string
let tenantBadReason: string
let tenantBadPrice: string
let tenantBadSnapshot: string
let tenantCompatible: string

const insertLegacyAssignment = async (input: {
  tenantId: string
  startedAt: string
  endedAt: string | null
  endReason: string | null
  agreedPriceMicros: number
}): Promise<string> => {
  const assignmentId = randomUUID()
  await admin`
    INSERT INTO tenant_plan_assignment (
      assignment_id, tenant_id, plan_id, started_at, ended_at, end_reason,
      agreed_price_micros, currency, source, provider_sync_status
    ) VALUES (
      ${assignmentId}, ${input.tenantId}, ${planId}, ${input.startedAt}, ${input.endedAt},
      ${input.endReason}, ${input.agreedPriceMicros}, 'BRL', 'admin', 'pending'
    )
  `
  return assignmentId
}

beforeAll(async () => {
  // Este teste reconstrói o schema legado e insere atribuições históricas
  // diretamente; os tenants não devem nascer com atribuição ativa.
  tenantBadReason = await createTenant(adminPool.db, { name: 'legacy-bad-reason', operational: false })
  tenantBadPrice = await createTenant(adminPool.db, { name: 'legacy-bad-price', operational: false })
  tenantBadSnapshot = await createTenant(adminPool.db, { name: 'legacy-bad-snapshot', operational: false })
  tenantCompatible = await createTenant(adminPool.db, { name: 'legacy-compatible', operational: false })

  planId = randomUUID()
  await adminPool.db.insert(t.billingPlan).values({
    id: planId,
    name: 'Plano Legado',
    slug: 'plano-legado',
    billingModel: 'postpaid',
    currency: 'BRL',
    monthlyPriceMicros: 100_000_000,
    includedValidations: 10,
    providerName: 'stripe',
    providerProductId: 'prod_legacy',
    providerPriceId: 'price_legacy',
  })

  // ---- Reconstrói o estado anterior à 0099 ----
  await admin.unsafe(`
    DROP TABLE IF EXISTS tenant_billing_operation CASCADE;
    DROP VIEW IF EXISTS tenant_plan_assignment_backfill_review CASCADE;
    DROP FUNCTION IF EXISTS backfill_tenant_plan_assignment_0099() CASCADE;
    DROP FUNCTION IF EXISTS billing_plan_commercial_snapshot(uuid, bigint) CASCADE;
    DROP FUNCTION IF EXISTS billing_plan_commercial_snapshot(uuid) CASCADE;
    ALTER TABLE tenant_plan_assignment
      DROP CONSTRAINT IF EXISTS ck_tenant_plan_assignment_snapshot_object,
      DROP CONSTRAINT IF EXISTS ck_tenant_plan_assignment_period,
      DROP CONSTRAINT IF EXISTS ck_tenant_plan_assignment_end_reason,
      DROP CONSTRAINT IF EXISTS ck_tenant_plan_assignment_agreed_price,
      DROP COLUMN IF EXISTS commercial_snapshot;
    DROP INDEX IF EXISTS uq_tenant_active_assignment;
    DELETE FROM schema_migrations WHERE name = '0099_plan_assignment_administration.sql';
  `)

  // ---- Dados legados incompatíveis ----
  // O intervalo invertido é impossível de inserir antes da 0099 porque a
  // constraint EXCLUDE da 0098 já o rejeita; o preflight mantém a checagem
  // como defesa para schemas legados divergentes.
  await insertLegacyAssignment({
    tenantId: tenantBadReason,
    startedAt: '2026-01-01T00:00:00Z',
    endedAt: null,
    endReason: 'admin_override',
    agreedPriceMicros: 100_000_000,
  })
  await insertLegacyAssignment({
    tenantId: tenantBadPrice,
    startedAt: '2026-01-01T00:00:00Z',
    endedAt: null,
    endReason: null,
    agreedPriceMicros: -1,
  })

  const badSnapshotAssignment = await insertLegacyAssignment({
    tenantId: tenantBadSnapshot,
    startedAt: '2026-01-01T00:00:00Z',
    endedAt: null,
    endReason: null,
    agreedPriceMicros: 100_000_000,
  })
  // Simula uma tentativa anterior que adicionou a coluna mas gravou JSON inválido.
  await admin.unsafe(`
    ALTER TABLE tenant_plan_assignment
      ADD COLUMN IF NOT EXISTS commercial_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb;
    UPDATE tenant_plan_assignment
    SET commercial_snapshot = '[]'::jsonb
    WHERE assignment_id = '${badSnapshotAssignment}';
  `)
})

afterAll(async () => {
  await admin.end()
  await adminPool.end()
  await db.stop()
})

describe('migration 0099 — preflight de dados legados', () => {
  it('falha explicitamente diante de dados incompatíveis e não corrige o histórico', async () => {
    const content = await readFile(migrationPath, 'utf8')
    await expect(admin.unsafe(content)).rejects.toThrow(/0099 preflight/)

    // Nenhuma informação comercial foi "corrigida" silenciosamente.
    const rows = await admin<{ agreed_price_micros: string }[]>`
      SELECT agreed_price_micros FROM tenant_plan_assignment
      WHERE tenant_id = ${tenantBadPrice}
    `
    expect(Number(rows[0]!.agreed_price_micros)).toBe(-1)

    // As constraints não foram aplicadas porque a migration abortou.
    const constraints = await admin<{ conname: string }[]>`
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'tenant_plan_assignment'::regclass
        AND conname = 'ck_tenant_plan_assignment_agreed_price'
    `
    expect(constraints).toHaveLength(0)
  })

  it('aplica integralmente quando os dados legados são compatíveis', async () => {
    await admin`
      DELETE FROM tenant_plan_assignment
      WHERE tenant_id IN (${tenantBadReason}, ${tenantBadPrice}, ${tenantBadSnapshot})
    `

    const assignmentId = await insertLegacyAssignment({
      tenantId: tenantCompatible,
      startedAt: '2026-01-01T00:00:00Z',
      endedAt: '2026-02-01T00:00:00Z',
      endReason: 'admin_override',
      agreedPriceMicros: 500,
    })

    const content = await readFile(migrationPath, 'utf8')
    await admin.unsafe(content)

    const rows = await admin<
      {
        agreed_price_micros: string
        commercial_snapshot: { version: number; agreedPriceMicros: number; planName: string }
      }[]
    >`
      SELECT agreed_price_micros, commercial_snapshot
      FROM tenant_plan_assignment
      WHERE assignment_id = ${assignmentId}
    `
    expect(Number(rows[0]!.agreed_price_micros)).toBe(500)
    expect(rows[0]!.commercial_snapshot).toMatchObject({
      version: 1,
      planName: 'Plano Legado',
      agreedPriceMicros: 500,
    })

    const constraints = await admin<{ conname: string }[]>`
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'tenant_plan_assignment'::regclass
        AND conname IN (
          'ck_tenant_plan_assignment_snapshot_object',
          'ck_tenant_plan_assignment_period',
          'ck_tenant_plan_assignment_end_reason',
          'ck_tenant_plan_assignment_agreed_price'
        )
      ORDER BY conname
    `
    expect(constraints.map((row) => row.conname)).toEqual([
      'ck_tenant_plan_assignment_agreed_price',
      'ck_tenant_plan_assignment_end_reason',
      'ck_tenant_plan_assignment_period',
      'ck_tenant_plan_assignment_snapshot_object',
    ])

    // O ledger novo exige classificação explícita de falha.
    const column = await admin<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_name = 'tenant_billing_operation' AND column_name = 'failure_class'
    `
    expect(column).toHaveLength(1)

    await expect(
      admin`
        INSERT INTO tenant_billing_operation (
          tenant_id, plan_id, assignment_id, idempotency_key, status, completed_at
        ) VALUES (
          ${tenantCompatible}, ${planId}, ${assignmentId}, ${`legacy-failed-${Date.now()}`}, 'failed', now()
        )
      `,
    ).rejects.toThrow(/ck_tenant_billing_operation_failure_class/)
  })
})
