import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import postgres from 'postgres'
import { createDbPool, runMigrations } from '@comprova/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTenant, startTestDb, TEST_APP_DB_PASSWORD } from '@comprova/testing'

/**
 * Teste da migration 0106 contra PostgreSQL real.
 *
 * Estratégia: sobe o banco com todas as migrations, DESFAZ os efeitos da 0106
 * (tabela, coluna e registro em `schema_migrations`), insere assinaturas no
 * estado pré-migration e executa o arquivo SQL como o runner faria. Assim a
 * inicialização dos períodos das assinaturas existentes é exercitada como em
 * produção.
 */

const db = await startTestDb()
await runMigrations({ adminUrl: db.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
const admin = postgres(db.adminUrl, { max: 1 })
const adminPool = createDbPool(db.adminUrl)

const migrationsDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../packages/db/migrations',
)
const migrationPath = path.join(migrationsDir, '0106_billing_periods.sql')
const singleActiveMigrationPath = path.join(migrationsDir, '0107_billing_period_single_active.sql')

let tenantActive: string
let tenantStale: string
let tenantCanceled: string
let tenantNoPeriod: string
let tenantLegacy: string
let planId: string
let activeSubscriptionId: string
let legacySubscriptionId: string
let legacyCycleStart: Date

const insertPlan = async (): Promise<string> => {
  const id = randomUUID()
  await admin`INSERT INTO billing_plan
    (plan_id, name, slug, billing_model, currency, provider_name, provider_product_id,
     provider_price_id, monthly_price_micros, included_validations)
    VALUES (${id}, 'Plano migration', ${`plano-${id}`}, 'postpaid', 'BRL', 'stripe',
      ${`prod_${id}`}, ${`price_${id}`}, 0, 0)`
  return id
}

const insertSubscription = async (input: {
  readonly tenantId: string
  readonly status: string
  readonly currentPeriodStart: Date | null
  readonly currentPeriodEnd: Date | null
}): Promise<string> => {
  const id = randomUUID()
  await admin`INSERT INTO tenant_subscription
    (subscription_id, tenant_id, plan_id, period_start, period_end, status,
     billing_cycle_anchor, current_period_start, current_period_end)
    VALUES (${id}, ${input.tenantId}, ${planId},
      ${new Date('2026-01-01T00:00:00Z')}, ${new Date('2026-02-01T00:00:00Z')},
      ${input.status}, ${new Date('2026-01-01T00:00:00Z')},
      ${input.currentPeriodStart}, ${input.currentPeriodEnd})`
  return id
}

beforeAll(async () => {
  tenantActive = await createTenant(adminPool.db, { name: 'migration-active', operational: false })
  tenantStale = await createTenant(adminPool.db, { name: 'migration-stale', operational: false })
  tenantCanceled = await createTenant(adminPool.db, {
    name: 'migration-canceled',
    operational: false,
  })
  tenantNoPeriod = await createTenant(adminPool.db, {
    name: 'migration-no-period',
    operational: false,
  })
  tenantLegacy = await createTenant(adminPool.db, { name: 'migration-legacy', operational: false })
  planId = await insertPlan()

  // ---- Reconstroi o estado pré-0106 ----
  await admin.unsafe(`
    DROP TABLE IF EXISTS tenant_billing_period CASCADE;
    ALTER TABLE usage_event DROP COLUMN IF EXISTS billing_period_id;
    DELETE FROM schema_migrations
      WHERE name IN ('0106_billing_periods.sql', '0107_billing_period_single_active.sql');
  `)

  const now = new Date()
  const cycleStart = new Date(now.getTime() - 86_400_000)
  const cycleEnd = new Date(now.getTime() + 30 * 86_400_000)

  // 1. Assinatura ativa com ciclo corrente cobrindo agora → período active.
  activeSubscriptionId = await insertSubscription({
    tenantId: tenantActive,
    status: 'active',
    currentPeriodStart: cycleStart,
    currentPeriodEnd: cycleEnd,
  })
  // 2. Assinatura ativa com ciclo já vencido → período completed.
  await insertSubscription({
    tenantId: tenantStale,
    status: 'active',
    currentPeriodStart: new Date('2026-01-01T00:00:00Z'),
    currentPeriodEnd: new Date('2026-02-01T00:00:00Z'),
  })
  // 3. Assinatura cancelada → nenhum período materializado.
  await insertSubscription({
    tenantId: tenantCanceled,
    status: 'canceled',
    currentPeriodStart: cycleStart,
    currentPeriodEnd: cycleEnd,
  })
  // 4. Assinatura sem current_period_* → nenhum período inventado.
  await insertSubscription({
    tenantId: tenantNoPeriod,
    status: 'active',
    currentPeriodStart: null,
    currentPeriodEnd: null,
  })
  // 5. Assinatura que já sofreu uma renovação concorrente: a 0107 precisa
  //    normalizar os dois períodos vigentes antes de criar o índice parcial.
  legacyCycleStart = cycleStart
  legacySubscriptionId = await insertSubscription({
    tenantId: tenantLegacy,
    status: 'active',
    currentPeriodStart: cycleStart,
    currentPeriodEnd: cycleEnd,
  })

  // Evento histórico gravado antes da 0106: deve permanecer sem associação.
  await admin`INSERT INTO usage_event (tenant_id, occurred_at, kind, units)
    VALUES (${tenantActive}, ${now}, 'fast', 1)`

  // ---- Executa a 0106 como o runner faria (arquivo completo) ----
  const content = await readFile(migrationPath, 'utf8')
  await admin.unsafe(content)

  // Duplicata legada: um segundo período vigente com início anterior ao ciclo
  // real. A 0107 deve encerrá-lo e manter o ciclo mais recente.
  await admin`INSERT INTO tenant_billing_period
      (tenant_id, subscription_id, period_start, period_end, status)
    VALUES (${tenantLegacy}, ${legacySubscriptionId},
      ${new Date(cycleStart.getTime() - 30 * 86_400_000)}, ${cycleStart}, 'active')`

  // ---- Executa a 0107 como o runner faria ----
  const singleActiveContent = await readFile(singleActiveMigrationPath, 'utf8')
  await admin.unsafe(singleActiveContent)
})

afterAll(async () => {
  await admin.end()
  await adminPool.end()
  await db.stop()
})

describe('migration 0106 — períodos de cobrança', () => {
  it('materializa o ciclo corrente de assinaturas existentes', async () => {
    const rows = await admin<
      { tenant_id: string; subscription_id: string; period_start: Date; period_end: Date; status: string }[]
    >`SELECT tenant_id, subscription_id, period_start, period_end, status
      FROM tenant_billing_period ORDER BY tenant_id`

    const byTenant = new Map(rows.map((row) => [row.tenant_id, row]))

    expect(byTenant.get(tenantActive)).toMatchObject({
      subscription_id: activeSubscriptionId,
      status: 'active',
    })
    expect(byTenant.get(tenantStale)).toMatchObject({ status: 'completed' })
    expect(byTenant.has(tenantCanceled)).toBe(false)
    expect(byTenant.has(tenantNoPeriod)).toBe(false)
  })

  it('não associa eventos históricos ao período inicializado', async () => {
    const rows = await admin<{ billing_period_id: string | null }[]>`
      SELECT billing_period_id FROM usage_event WHERE tenant_id = ${tenantActive}`
    expect(rows).toHaveLength(1)
    expect(rows[0]!.billing_period_id).toBeNull()
  })

  it('rejeita evento associado ao período de outro tenant', async () => {
    const [period] = await admin<{ billing_period_id: string }[]>`
      SELECT billing_period_id FROM tenant_billing_period WHERE tenant_id = ${tenantActive}`
    expect(period).toBeDefined()

    await expect(
      admin`INSERT INTO usage_event (tenant_id, billing_period_id, occurred_at, kind, units)
        VALUES (${tenantCanceled}, ${period!.billing_period_id}, now(), 'fast', 1)`,
    ).rejects.toThrow(/fk_usage_event_billing_period|foreign key/i)
  })

  it('0107 normaliza períodos vigentes duplicados mantendo o ciclo mais recente', async () => {
    const rows = await admin<{ period_start: Date; status: string }[]>`
      SELECT period_start, status FROM tenant_billing_period
      WHERE subscription_id = ${legacySubscriptionId}
      ORDER BY period_start`

    expect(rows).toHaveLength(2)
    const active = rows.filter((row) => row.status === 'active')
    expect(active).toHaveLength(1)
    expect(active[0]!.period_start).toEqual(legacyCycleStart)

    // O período anterior foi encerrado, preservando o histórico.
    expect(rows.filter((row) => row.status === 'completed')).toHaveLength(1)
  })

  it('0107 impede um segundo período vigente para a mesma assinatura', async () => {
    await expect(
      admin`INSERT INTO tenant_billing_period
          (tenant_id, subscription_id, period_start, period_end, status)
        VALUES (${tenantLegacy}, ${legacySubscriptionId},
          ${new Date(legacyCycleStart.getTime() + 86_400_000)},
          ${new Date(legacyCycleStart.getTime() + 31 * 86_400_000)}, 'active')`,
    ).rejects.toThrow(/uq_tenant_billing_period_active_subscription|duplicate key/i)
  })
})
