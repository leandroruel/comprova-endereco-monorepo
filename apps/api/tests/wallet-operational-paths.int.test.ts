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
  withTenant,
} from '@comprova/db'
import * as t from '@comprova/db'
import { loadPolicy, policyHashOf, systemClock, type Checker, type Signal } from '@comprova/core'
import { makeT0Checkers } from '@comprova/checkers'
import { createTenant, startTestDb, TEST_APP_DB_PASSWORD } from '@comprova/testing'
import { runFastPath } from '../src/services/fastpath.js'
import { batchTick } from '../src/services/batch-processor.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../../../')
const policyYaml = readFileSync(path.join(repoRoot, 'policies', '2026.11.1.yaml'), 'utf8')
const policy = loadPolicy(policyYaml)
const policyHash = policyHashOf(policyYaml)

const testDb = await startTestDb()
await runMigrations({ adminUrl: testDb.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
const adminPool = createDbPool(testDb.adminUrl)
const appPool = createDbPool(testDb.appUrl)

afterAll(async () => {
  await appPool.end()
  await adminPool.end()
  await testDb.stop()
})

const registry = makeRegistryReader(adminPool.db)
const checkers = makeT0Checkers({
  registry,
  cnefe: makeCnefeReader(adminPool.db),
  cep: makeCepReader(adminPool.db),
  profile: makeProfileReader(adminPool.db),
  knownShared: makeKnownSharedReader(adminPool.db),
  cnaeCategoria: makeCnaeCategoriaReader(adminPool.db),
})
const fastPath = {
  db: adminPool.db,
  registry,
  checkers,
  policy,
  policyHash,
  clock: systemClock,
  docHmacKey: 'wallet-operational-test',
}

const makeOverageTenant = async () => {
  const tenantId = await createTenant(adminPool.db, { name: `wallet-path-${randomUUID()}` })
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
        pricePerValidationMicros: 20_000,
        overageAllowed: true,
        maxOverageUnits: 100,
      },
    })
    .where(eq(t.tenantPlanAssignment.assignmentId, assignment!.assignmentId))
  await adminPool.db
    .update(t.tenantBillingSettings)
    .set({ overageEnabled: true, overageLimitType: 'limited', overageLimitAdditional: 100 })
    .where(eq(t.tenantBillingSettings.tenantId, tenantId))
  return tenantId
}

const credit = async (tenantId: string) =>
  withTenant(appPool.db, tenantId, (tx) =>
    creditWallet(tx, 20_000, 'payment', randomUUID(), 'test', 'test credit', `path-credit:${randomUUID()}`),
  )

const request = (idempotencyKey: string) => ({
  documentType: 'CNPJ' as const,
  documentValue: '12345678000195',
  addressInput: null,
  legalBasis: 'FRAUD_PREVENTION',
  idempotencyKey,
})

describe('Fast Path: falhas e liberação financeira', () => {
  it('indisponibilidade externa não faturável devolve o saldo', async () => {
    const tenantId = await makeOverageTenant()
    await credit(tenantId)
    const timeoutChecker: Checker = {
      id: 'wallet_timeout',
      version: '1.0.0',
      tier: 0,
      appliesTo: ['CNPJ'],
      timeoutMs: 1,
      run: async (): Promise<readonly Signal[]> => {
        await new Promise((resolve) => setTimeout(resolve, 20))
        return []
      },
    }

    await runFastPath(
      { ...fastPath, checkers: [...checkers, timeoutChecker] },
      { tenantId, apiKeyId: null },
      request(`nonbillable:${randomUUID()}`),
    )

    expect(await withTenant(appPool.db, tenantId, (tx) => getWalletBalance(tx))).toMatchObject({
      availableBalanceMicros: 20_000n,
      reservedBalanceMicros: 0n,
    })
    const entries = await withTenant(appPool.db, tenantId, (tx) =>
      listWalletLedger(tx, { limit: 100, offset: 0 }),
    )
    expect(entries.filter((entry) => entry.entryType === 'debit')).toHaveLength(0)
    expect(entries.filter((entry) => entry.entryType === 'release')).toHaveLength(1)
  })

  it('erro de reader antes da persistência libera consumo e saldo', async () => {
    const tenantId = await makeOverageTenant()
    await credit(tenantId)
    const failingDeps = {
      ...fastPath,
      registry: {
        getEstabelecimento: async (): Promise<never> => {
          throw new Error('registry interrupted')
        },
      },
    }
    await expect(
      runFastPath(failingDeps, { tenantId, apiKeyId: null }, request(`reader:${randomUUID()}`)),
    ).rejects.toThrow('registry interrupted')

    expect(await withTenant(appPool.db, tenantId, (tx) => getWalletBalance(tx))).toMatchObject({
      availableBalanceMicros: 20_000n,
      reservedBalanceMicros: 0n,
    })
    expect(
      await adminPool.db.select().from(t.validation).where(eq(t.validation.tenantId, tenantId)),
    ).toHaveLength(0)
  })
})

describe('Batch: cobrança e reprocessamento idempotente', () => {
  it('reprocessar o mesmo item não cria segundo débito', async () => {
    const tenantId = await makeOverageTenant()
    await credit(tenantId)
    const batchId = randomUUID()
    const itemId = randomUUID()
    await adminPool.db.insert(t.batch).values({
      batchId,
      tenantId,
      totalItems: 1,
      mode: 'fast',
      legalBasis: 'FRAUD_PREVENTION',
    })
    await adminPool.db.insert(t.batchItem).values({
      itemId,
      batchId,
      tenantId,
      position: 1,
      docType: 'CNPJ',
      docDigits: '12345678000195',
    })

    await batchTick({ adminDb: adminPool.db, fastPath })
    await adminPool.db
      .update(t.batchItem)
      .set({ status: 'pending', processedAt: new Date(Date.now() - 120_000) })
      .where(eq(t.batchItem.itemId, itemId))
    await batchTick({ adminDb: adminPool.db, fastPath })

    const entries = await withTenant(appPool.db, tenantId, (tx) =>
      listWalletLedger(tx, { limit: 100, offset: 0 }),
    )
    expect(entries.filter((entry) => entry.entryType === 'debit')).toHaveLength(1)
    const [item] = await adminPool.db.select().from(t.batchItem).where(eq(t.batchItem.itemId, itemId))
    expect(item?.status).toBe('completed')
  })

  it('saldo insuficiente é preservado como motivo de bloqueio do item', async () => {
    const tenantId = await makeOverageTenant()
    const batchId = randomUUID()
    const itemId = randomUUID()
    await adminPool.db.insert(t.batch).values({
      batchId,
      tenantId,
      totalItems: 1,
      mode: 'fast',
      legalBasis: 'FRAUD_PREVENTION',
    })
    await adminPool.db.insert(t.batchItem).values({
      itemId,
      batchId,
      tenantId,
      position: 1,
      docType: 'CNPJ',
      docDigits: '12345678000195',
    })

    await batchTick({ adminDb: adminPool.db, fastPath })
    const [item] = await adminPool.db.select().from(t.batchItem).where(eq(t.batchItem.itemId, itemId))
    expect(item).toMatchObject({ status: 'failed', errorCode: 'INSUFFICIENT_WALLET_BALANCE' })
    expect(await withTenant(appPool.db, tenantId, (tx) => getWalletBalance(tx))).toBeNull()
  })
})
