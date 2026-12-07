import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import postgres from 'postgres'
import { runMigrations } from '@comprova/db'
import { afterAll, describe, expect, it } from 'vitest'
import { startTestDb, TEST_APP_DB_PASSWORD } from '@comprova/testing'

/**
 * Teste da migration 0108 contra PostgreSQL real.
 *
 * Reconstrói o estado pré-migration, insere tenants existentes, aplica o SQL e
 * comprova backfill, defaults para novos tenants e reaplicação idempotente sem
 * sobrescrever uma configuração alterada.
 */
const db = await startTestDb()
await runMigrations({ adminUrl: db.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
const admin = postgres(db.adminUrl, { max: 1 })

const migrationPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../packages/db/migrations/0108_tenant_billing_settings.sql',
)
const migrationSql = await readFile(migrationPath, 'utf8')

const existingTenantA = randomUUID()
const existingTenantB = randomUUID()
const newTenant = randomUUID()

const settingsOf = async (tenantId: string) => {
  const rows = await admin`
    SELECT tenant_id, overage_enabled, overage_limit_type, overage_limit_additional
    FROM tenant_billing_settings
    WHERE tenant_id = ${tenantId}
  `
  return rows[0]
}

afterAll(async () => {
  await admin.end()
  await db.stop()
})

describe('migration 0108 — tenant_billing_settings', () => {
  it('faz backfill dos tenants existentes, inicializa novos e não sobrescreve ao reaplicar', async () => {
    // Estado pré-0108: a tabela e o trigger deixam de existir antes de inserir
    // os tenants que representam organizações já existentes.
    await admin.unsafe(`
      DROP TRIGGER IF EXISTS trigger_tenant_initialize_billing_settings ON tenant;
      DROP FUNCTION IF EXISTS initialize_tenant_billing_settings();
      DROP TABLE IF EXISTS tenant_billing_settings CASCADE;
      DELETE FROM schema_migrations WHERE name = '0108_tenant_billing_settings.sql';
    `)
    await admin`
      INSERT INTO tenant (tenant_id, name)
      VALUES (${existingTenantA}, 'Tenant pré-0108 A'), (${existingTenantB}, 'Tenant pré-0108 B')
    `

    await admin.unsafe(migrationSql)

    for (const tenantId of [existingTenantA, existingTenantB]) {
      expect(await settingsOf(tenantId)).toMatchObject({
        tenant_id: tenantId,
        overage_enabled: false,
        overage_limit_type: 'limited',
        overage_limit_additional: 0,
      })
    }

    // Um tenant criado por qualquer fluxo após a migration recebe os defaults
    // pelo trigger, sem depender de um serviço específico.
    await admin`INSERT INTO tenant (tenant_id, name) VALUES (${newTenant}, 'Tenant pós-0108')`
    expect(await settingsOf(newTenant)).toMatchObject({
      tenant_id: newTenant,
      overage_enabled: false,
      overage_limit_type: 'limited',
      overage_limit_additional: 0,
    })

    // Reaplicação integral: CREATE IF NOT EXISTS, drops/recreates e backfill
    // devem ser idempotentes e preservar a configuração editada.
    await admin`
      UPDATE tenant_billing_settings
      SET overage_enabled = true, overage_limit_type = 'limited', overage_limit_additional = 25
      WHERE tenant_id = ${existingTenantA}
    `
    await admin.unsafe(migrationSql)
    expect(await settingsOf(existingTenantA)).toMatchObject({
      overage_enabled: true,
      overage_limit_type: 'limited',
      overage_limit_additional: 25,
    })
    expect(await settingsOf(existingTenantB)).toMatchObject({
      overage_enabled: false,
      overage_limit_additional: 0,
    })
  })
})
