import { and, eq, gte, isNull, lt, or, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { DbTx } from './client.js'
import * as t from './schemas/index.js'
import { findBillingPeriodAt } from './billing-periods.js'

/** Erro lançado quando a cota hard do tenant está atingida. */
export class QuotaExceededError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'QuotaExceededError'
  }
}

/** Percentual de consumo a partir do qual a cota soft é considerada atingida. */
export const SOFT_THRESHOLD_PERCENT = 80

/** Resultado da gravação de evento de uso. */
export interface UsageEventRecorded {
  readonly eventId: string | null
  readonly replayed: boolean
  /** Período de cobrança ao qual o evento foi associado (apenas faturáveis). */
  readonly billingPeriodId: string | null
}

/**
 * Chave comercial canônica da unidade faturável de uma validação
 * (ADR-0044 §3): compartilhada por TODOS os caminhos técnicos (fast, deep).
 * Usada apenas para eventos FATURÁVEIS — eventos técnicos/tentativas usam
 * chaves próprias para nunca bloquearem um faturamento legítimo posterior.
 */
export const validationBillingKey = (validationId: string): string => `validation:${validationId}`

/**
 * Insere um evento de uso dentro de uma transação existente (tx já tem
 * contexto de tenant via `withTenant`).
 *
 * Ordem de operações (concorrência segura):
 * 1. Reservar/inserir a chave de idempotência em `usage_event_idempotency`.
 * 2. Se for replay (chave já existente), retornar o evento previamente
 *    registrado SEM consumir cota novamente (`replayed: true`).
 * 3. Se o evento é FATURÁVEL e tem `validationId`, reservar a identidade
 *    comercial em `usage_billing_unit` (PK `tenant_id + validation_id`,
 *    `ON CONFLICT DO NOTHING`). Se outra execução (fast ou deep, qualquer
 *    chave) já faturou esta validação, retornar o evento dela como replay —
 *    garantia estrutural do banco: no máximo uma unidade faturável por
 *    `tenantId + validationId` (ADR-0044 §3).
 * 4. Se for uma operação nova, verificar a cota hard.
 * 5. Registrar o evento e atualizar as referências (idempotência e identidade
 *    comercial).
 * 6. Tudo permanece na mesma transação da operação de negócio.
 */
export const recordUsageEventInTx = async (
  tx: DbTx,
  input: {
    readonly tenantId: string
    readonly eventType: string
    readonly kind: string
    readonly units?: number
    readonly costMicros?: number | null
    readonly validationId?: string | null
    readonly idempotencyKey?: string | null
    readonly billable?: boolean
    readonly source?: string | null
    /** Período original da reserva (opcional). Quando fornecido, preserva o
     * ciclo de cobrança da operação original em vez de resolver pelo
     * timestamp atual. Usado para manter o evento associado ao ciclo P1
     * quando a confirmação ocorre no ciclo P2. */
    readonly billingPeriodId?: string | null
  },
): Promise<UsageEventRecorded> => {
  const {
    tenantId,
    eventType,
    kind,
    units = 1,
    costMicros = null,
    validationId = null,
    idempotencyKey = null,
    billable = false,
    source = null,
    billingPeriodId: providedBillingPeriodId = null,
  } = input

  const key = idempotencyKey ?? randomUUID()
  const eventId = randomUUID()

  // Validar unidades: deve ser inteiro seguro e estritamente positivo para
  // eventos faturáveis. Rejeita negativos, fracionários, zero, NaN, Infinity
  // e valores fora do intervalo seguro de inteiros (Number.isSafeInteger).
  // Operações não-faturáveis (units = 0) mantêm o comportamento existente.
  if (billable && (!Number.isSafeInteger(units) || units <= 0)) {
    throw new Error(`Invalid units value: ${units}. Units must be a positive integer.`)
  }

  // Concorrência segura: bloqueia a linha do tenant apenas para eventos
  // faturáveis, impedindo que duas requisições simultâneas ultrapassem
  // silenciosamente um limite hard. Eventos não-faturáveis não consomem cota
  // e podem pular o lock. O lock é obtido FORA do savepoint para que persista
  // mesmo após rollback de savepoint, evitando que duas requisições
  // concorrentes ambas decidam que há cota disponível. FOR NO KEY UPDATE é
  // suficiente (não modifica a chave primária) e evita promoção desnecessária
  // de KEY SHARE para FOR UPDATE, reduzindo risco de deadlock.
  if (billable) {
    // Ordem de locks uniforme com o motor de consumo: primeiro o advisory lock
    // transacional do tenant, depois a linha do tenant. Inverter essa ordem
    // entre Fast Path e Deep Enrich permitiria deadlock entre validações
    // distintas do mesmo tenant.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId}::text, 0))`)
    await tx.execute(sql`SELECT 1 FROM tenant WHERE tenant_id = ${tenantId} FOR NO KEY UPDATE`)
  }

  // Cria um savepoint para que, em caso de excedimento de cota hard, possamos
  // desfazer todas as alterações de idempotência e unidade comercial sem
  // desfazer o lock do tenant nem a transação externa.
  await tx.execute(sql`SAVEPOINT usage_event_metering`)

  try {
    // 1. Reservar/inserir a chave de idempotência (única por tenant+chave).
    const idemRows = await tx
      .insert(t.usageEventIdempotency)
      .values({
        tenantId,
        idempotencyKey: key,
        eventId: null,
      })
      .onConflictDoNothing()
      .returning({ idempotencyKey: t.usageEventIdempotency.idempotencyKey })

    // 2. Replay: outra transação (ou execução prévia) já registrou esta chave.
    if (idemRows.length === 0) {
      const existing = await tx
        .select({ eventId: t.usageEventIdempotency.eventId })
        .from(t.usageEventIdempotency)
        .where(
          and(
            eq(t.usageEventIdempotency.tenantId, tenantId),
            eq(t.usageEventIdempotency.idempotencyKey, key),
          ),
        )
        .limit(1)
      // Se já existe um evento gravado, retorna replay imediatamente.
      if (existing[0]?.eventId !== null) {
        await tx.execute(sql`RELEASE SAVEPOINT usage_event_metering`)
        return {
          eventId: existing[0]!.eventId,
          replayed: true,
          billingPeriodId: null,
        }
      }
      // Se eventId é null (chave reservada mas evento não gravado), prossegue
      // para verificar cota e gravar o evento.
    }

    // 3. Evento faturável com validação: reservar a identidade comercial
    //    (garantia no BANCO de uma única unidade faturável por
    //    tenant + validation, independente da chave de idempotência usada).
    let billingUnitClaimed = false
    if (billable && validationId !== null) {
      const claimed = await tx
        .insert(t.usageBillingUnit)
        .values({ tenantId, validationId, eventId: null })
        .onConflictDoNothing()
        .returning({ validationId: t.usageBillingUnit.validationId })

      if (claimed.length === 0) {
        // Outra execução (fast ou deep, com qualquer chave) já faturou esta
        // validação. Retornar o evento dela SEM consumir cota nem duplicar
        // evento. O lock do tenant (FOR UPDATE acima) serializa as duas
        // transações, então o `event_id` já foi preenchido pela vencedora.
        const existingUnit = await tx
          .select({ eventId: t.usageBillingUnit.eventId })
          .from(t.usageBillingUnit)
          .where(
            and(eq(t.usageBillingUnit.tenantId, tenantId), eq(t.usageBillingUnit.validationId, validationId)),
          )
          .limit(1)
        // Mapeia também a chave reservada neste fluxo para o evento vencedor,
        // para que retries com esta chave sejam reconhecidos como replay.
        const winnerEventId = existingUnit[0]?.eventId ?? null
        if (winnerEventId !== null) {
          await tx
            .update(t.usageEventIdempotency)
            .set({ eventId: winnerEventId })
            .where(
              and(
                eq(t.usageEventIdempotency.tenantId, tenantId),
                eq(t.usageEventIdempotency.idempotencyKey, key),
              ),
            )
        }
        await tx.execute(sql`RELEASE SAVEPOINT usage_event_metering`)
        return { eventId: winnerEventId, replayed: true, billingPeriodId: null }
      }
      billingUnitClaimed = true
    }

    // 4. Operação nova: resolver o período de cobrança vigente e verificar a
    // cota hard ANTES de gravar o evento faturável.
    //
    // O período vem da assinatura persistida localmente (tenant_billing_period),
    // nunca do mês-calendário. Quando não há período vigente, o evento é
    // gravado com billing_period_id NULL e a cota não é avaliada: sem janela
    // contratual não há como apurar consumo, e inventar uma (ex.:
    // date_trunc('month')) atribuiria o consumo ao ciclo errado.
    //
    // Se um `billingPeriodId` foi fornecido (da reserva original), usa esse
    // período em vez de resolver pelo timestamp atual. Isso preserva o ciclo
    // original da operação quando a confirmação ocorre em um ciclo diferente
    // da reserva (ex.: reserva no P1, confirmação no P2).
    let billingPeriodId: string | null = providedBillingPeriodId
    let period: Awaited<ReturnType<typeof findBillingPeriodAt> | null> = null
    if (billable) {
      if (billingPeriodId === null) {
        // Usa transaction_timestamp() do Postgres — a mesma referência do
        // occurred_at — para escolher o período e delimitar a cota.
        const [clock] = await tx.execute<{ readonly now: Date | string }>(
          sql`SELECT transaction_timestamp() AS now`,
        )
        const rawNow = clock!.now
        const now = rawNow instanceof Date ? rawNow : new Date(rawNow)
        // `findBillingPeriodAt` aceita períodos já encerrados: uma renovação
        // concorrente pode completar o ciclo entre o início da transação e esta
        // consulta, e o evento (ocorrido no ciclo antigo) ainda pertence a ele.
        period = await findBillingPeriodAt(tx, tenantId, now)
        billingPeriodId = period?.id ?? null
      } else {
        // Se um período foi fornecido, precisamos buscá-lo para obter os
        // bounds (periodStart/periodEnd) usados na verificação de cota.
        const [found] = await tx
          .select()
          .from(t.tenantBillingPeriod)
          .where(eq(t.tenantBillingPeriod.id, billingPeriodId))
          .limit(1)
        period = found ?? null
      }

      const tenantRow = await tx
        .select({ monthlyQuota: t.tenant.monthlyQuota })
        .from(t.tenant)
        .where(eq(t.tenant.tenantId, tenantId))
        .limit(1)

      if (
        period !== null &&
        tenantRow[0]?.monthlyQuota !== null &&
        tenantRow[0]?.monthlyQuota !== undefined
      ) {
        const quota = Number(tenantRow[0].monthlyQuota)
        const consumed = await tx
          .select({
            total: sql<number>`COALESCE(sum(units), 0)::int`,
          })
          .from(t.usageEvent)
          .where(
            and(
              eq(t.usageEvent.tenantId, tenantId),
              eq(t.usageEvent.billable, true),
              // Filtra por período atribuído (billing_period_id), não por
              // occurred_at bounds. Eventos pertencem ao período da reserva
              // original, não ao timestamp de gravação.
              //
              // Eventos legados (anteriores à 0106) têm billing_period_id NULL;
              // para não deixá-los fora da cota, contamos os não atribuídos
              // cujo occurred_at cai nos limites do período corrente.
              or(
                eq(t.usageEvent.billingPeriodId, period.id),
                and(
                  isNull(t.usageEvent.billingPeriodId),
                  gte(t.usageEvent.occurredAt, period.periodStart),
                  lt(t.usageEvent.occurredAt, period.periodEnd),
                ),
              ),
            ),
          )
        const consumedUnits = Number(consumed[0]?.total ?? 0)
        if (consumedUnits + units > quota) {
          // Desfaz todas as alterações dentro do savepoint (idempotência e
          // unidade comercial) sem desfazer o lock do tenant nem a transação
          // externa. A transação externa pode continuar e persistir o estado
          // blocked_quota.
          await tx.execute(sql`ROLLBACK TO SAVEPOINT usage_event_metering`)
          throw new QuotaExceededError(
            `Cota hard atingida: consumido ${consumedUnits}/${quota} unidades no período.`,
          )
        }
      }
    }

    // 5. O evento é gravado com o billing_period_id resolvido acima.
    //
    // occurred_at usa transaction_timestamp() do PostgreSQL, a mesma referência
    // temporal usada para escolher o período e delimitar a cota — uma única
    // fonte de tempo para gravação, associação e verificação de cota.
    const inserted = await tx
      .insert(t.usageEvent)
      .values({
        eventId,
        tenantId,
        eventType,
        kind,
        units,
        costMicros: costMicros ?? null,
        validationId: validationId ?? null,
        idempotencyKey: key,
        billable,
        source: source ?? null,
        billingPeriodId,
        occurredAt: sql`transaction_timestamp()`,
      })
      .returning()

    const persistedEventId = inserted[0]?.eventId ?? null
    if (persistedEventId !== null) {
      await tx
        .update(t.usageEventIdempotency)
        .set({ eventId: persistedEventId })
        .where(
          and(
            eq(t.usageEventIdempotency.tenantId, tenantId),
            eq(t.usageEventIdempotency.idempotencyKey, key),
          ),
        )
      if (billingUnitClaimed) {
        await tx
          .update(t.usageBillingUnit)
          .set({ eventId: persistedEventId })
          .where(
            and(
              eq(t.usageBillingUnit.tenantId, tenantId),
              eq(t.usageBillingUnit.validationId, validationId!),
            ),
          )
      }
    }

    await tx.execute(sql`RELEASE SAVEPOINT usage_event_metering`)
    return { eventId: persistedEventId, replayed: false, billingPeriodId }
  } catch (err) {
    // Garante rollback do savepoint mesmo que o erro não seja QuotaExceededError,
    // evitando reservas incompletas de idempotência ou unidade comercial.
    await tx.execute(sql`ROLLBACK TO SAVEPOINT usage_event_metering`)
    throw err
  }
}
