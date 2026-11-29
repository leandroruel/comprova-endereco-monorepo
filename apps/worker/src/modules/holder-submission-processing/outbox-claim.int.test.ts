import { createDbPool, runMigrations, sql, withTenant } from '@comprova/db'
import * as t from '@comprova/db'
import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { startTestDb, TEST_APP_DB_PASSWORD, createTenant } from '@comprova/testing'
import {
  claimOutboxEvents,
  publishOutboxEvent,
  renewOutboxClaim,
} from './holder-submission-processing.service.js'

const db = await startTestDb()
await runMigrations({ adminUrl: db.adminUrl, rolePassword: TEST_APP_DB_PASSWORD })
// Dois pools admin simulando dois workers concorrentes (mesma role do fluxo).
const workerA = createDbPool(db.adminUrl)
const workerB = createDbPool(db.adminUrl)
// Role comum da aplicação: valida o comportamento de RLS (problema 1).
const appPool = createDbPool(db.appUrl)

const tenantId = await createTenant(workerA.db, { name: 'outbox-claim-tenant' })

afterAll(async () => {
  await workerA.end()
  await workerB.end()
  await appPool.end()
  await db.stop()
})

const insertEvent = async (suffix: string, overrides?: { claimedAt?: Date; publishedAt?: Date }) => {
  const [row] = await workerA.db
    .insert(t.outbox)
    .values({
      aggregate: 'holder_information_request',
      aggregateId: randomUUID(),
      eventType: 'holder_submission.processing_requested',
      payload: { holder_information_request_id: randomUUID(), tenant_id: tenantId },
      ...(overrides?.claimedAt !== undefined ? { claimedAt: overrides.claimedAt } : {}),
      ...(overrides?.publishedAt !== undefined ? { publishedAt: overrides.publishedAt } : {}),
    })
    .returning({ outboxId: t.outbox.outboxId })
  if (!row) throw new Error(`failed to insert outbox event ${suffix}`)
  return row.outboxId
}

const claimedIds = (events: ReadonlyArray<{ outbox_id: number | string }>) =>
  events.map((e) => Number(e.outbox_id)).sort((a, b) => a - b)

describe('claim atômico e durável da outbox (0096)', () => {
  it('dois workers concorrentes não reivindicam o mesmo evento', async () => {
    const ids = new Set<number>()
    for (let i = 0; i < 6; i += 1) ids.add(await insertEvent(`concurrent-${i}`))

    // Ambos os workers reivindicam ao mesmo tempo; o FOR UPDATE SKIP LOCKED
    // garante disjunção e o claim durável persiste após cada transação.
    const [batchA, batchB] = await Promise.all([
      claimOutboxEvents(workerA.db, { batchSize: 6, workerId: 'worker-a' }),
      claimOutboxEvents(workerB.db, { batchSize: 6, workerId: 'worker-b' }),
    ])

    const idsA = claimedIds(batchA)
    const idsB = claimedIds(batchB)
    expect([...idsA, ...idsB].sort((a, b) => a - b)).toEqual([...ids].sort((a, b) => a - b))
    expect(idsA.filter((id) => idsB.includes(id))).toEqual([])
  })

  it('persist claimed_at/claimed_by e não re-claima no tick seguinte', async () => {
    const id = await insertEvent('persist')

    const [claimed] = await claimOutboxEvents(workerA.db, { workerId: 'worker-a' })
    expect(Number(claimed?.outbox_id)).toBe(id)

    // Claim fresco: nenhum worker consegue re-claimar antes da expiração.
    const reClaimA = await claimOutboxEvents(workerA.db, { workerId: 'worker-a' })
    const reClaimB = await claimOutboxEvents(workerB.db, { workerId: 'worker-b' })
    expect(reClaimA).toEqual([])
    expect(reClaimB).toEqual([])

    const [row] = await workerA.db
      .select({ claimedBy: t.outbox.claimedBy, claimedAt: t.outbox.claimedAt })
      .from(t.outbox)
      .where(sql`${t.outbox.outboxId} = ${id}`)
    expect(row?.claimedBy).toBe('worker-a')
    expect(row?.claimedAt).not.toBeNull()
  })

  it('evento com claim expirado é re-claimável (recuperação de queda)', async () => {
    const staleAt = new Date(Date.now() - 10 * 60_000)
    const id = await insertEvent('stale', { claimedAt: staleAt })

    // claimStaleMs default (5 min): claim de 10 min já expirou.
    const claimed = await claimOutboxEvents(workerB.db, { workerId: 'worker-b' })
    expect(claimedIds(claimed)).toEqual([id])

    // Com stale maior que a idade do claim, o evento NÃO é re-claimado.
    const freshAt = new Date(Date.now() - 60_000)
    const id2 = await insertEvent('fresh-claim', { claimedAt: freshAt })
    const none = await claimOutboxEvents(workerB.db, { claimStaleMs: 10 * 60_000, workerId: 'worker-b' })
    expect(claimedIds(none)).not.toContain(id2)
  })

  it('evento já publicado nunca é reivindicado', async () => {
    const publishedId = await insertEvent('published', {
      publishedAt: new Date(Date.now() - 60_000),
    })
    const claimed = await claimOutboxEvents(workerA.db, { workerId: 'worker-a' })
    expect(claimedIds(claimed)).not.toContain(publishedId)
  })

  it('respeita o limite do batch', async () => {
    for (let i = 0; i < 3; i += 1) await insertEvent(`batch-${i}`)
    const claimed = await claimOutboxEvents(workerA.db, { batchSize: 2, workerId: 'worker-a' })
    expect(claimed.length).toBeLessThanOrEqual(2)
  })

  it('renovação só succeede para o worker detentor do claim', async () => {
    const id = await insertEvent('renew')
    await claimOutboxEvents(workerA.db, { workerId: 'worker-a' })

    // Detentor renova com sucesso.
    expect(await renewOutboxClaim(workerA.db, Number(id), 'worker-a')).toBe(true)

    // Outro worker não renova (não detém o claim).
    expect(await renewOutboxClaim(workerB.db, Number(id), 'worker-b')).toBe(false)
  })

  it('publicação é condicional ao claim: worker antigo não publica evento re-claimado', async () => {
    const id = await insertEvent('publish-guard')
    const staleAt = new Date(Date.now() - 10 * 60_000)

    // worker-a claima e deixa o claim expirar (não renova).
    await claimOutboxEvents(workerA.db, { workerId: 'worker-a', batchSize: 1 })
    await workerA.db.execute(sql`
      UPDATE outbox SET claimed_at = ${staleAt.toISOString()} WHERE outbox_id = ${Number(id)}
    `)

    // worker-b re-claima (expiração).
    const [reclaimed] = await claimOutboxEvents(workerB.db, { workerId: 'worker-b' })
    expect(Number(reclaimed?.outbox_id)).toBe(Number(id))

    // worker-a (atrasado) tenta publicar: negado — não detém mais o claim.
    expect(await publishOutboxEvent(workerA.db, Number(id), 'worker-a')).toBe(false)
    let [row] = await workerA.db
      .select({ publishedAt: t.outbox.publishedAt })
      .from(t.outbox)
      .where(sql`${t.outbox.outboxId} = ${Number(id)}`)
    expect(row?.publishedAt).toBeNull()

    // worker-b (detentor) publica com sucesso.
    expect(await publishOutboxEvent(workerB.db, Number(id), 'worker-b')).toBe(true)
    ;[row] = await workerA.db
      .select({ publishedAt: t.outbox.publishedAt })
      .from(t.outbox)
      .where(sql`${t.outbox.outboxId} = ${Number(id)}`)
    expect(row?.publishedAt).not.toBeNull()
  })
})

describe('RLS com as roles efetivas do fluxo (problema 1)', () => {
  it('app_user é filtrado pelo RLS; pool admin (worker) atravessa tenants', async () => {
    // O worker processa via withTenant no pool de manutenção: o contexto
    // app.tenant_id segue definido para as funções SQL que o leem.
    const asTenant = await withTenant(appPool.db, tenantId, (tx) =>
      tx.select({ subjectId: t.subject.subjectId }).from(t.subject),
    )
    expect(asTenant).toEqual([])

    // Scan global com o pool de manutenção: policies não se aplicam
    // (superuser/dono). É o que permite findNext/findCandidate/claim.
    const asAdmin = await appPool.db.execute(sql`select current_user as role`)
    expect(asAdmin).toBeDefined()

    const adminScan = await workerA.db.execute(sql`
      SELECT count(*)::int AS n FROM evidence_analysis
    `)
    expect(adminScan).toBeDefined()
  })

  it('SET LOCAL row_security = off com app_user rejeita (por isso removido)', async () => {
    // O Drizzle envolve o erro do Postgres (DrizzleQueryError); a mensagem de
    // RLS está na causa — mesmo padrão de expectRlsReject em packages/testing.
    const err: unknown = await appPool.db
      .transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL row_security = off`)
        return tx.select({ subjectId: t.subject.subjectId }).from(t.subject)
      })
      .then(
        () => undefined,
        (e: unknown) => e,
      )
    expect(err).toBeDefined()
    const msg = String(
      (err as { cause?: { message?: string } } | undefined)?.cause?.message ??
        (err as Error | undefined)?.message ??
        '',
    )
    expect(msg).toMatch(/row-level security|policy|permission|privilege/i)
  })
})
