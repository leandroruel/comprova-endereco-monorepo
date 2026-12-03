# Relatório de Investigação: Arquitetura de Atribuição de Planos

**Data:** 2026-12-02  
**Escopo:** Investigação SOMENTE LEITURA para validar TODA a arquitetura antes da implementação  
**Metodologia:** Confirmação de cada comportamento no código real (arquivo + linhas), não em relatórios anteriores

---

## 1. Schemas Atuais (packages/db/src/schemas/)

### 1.1 Tabelas Existentes Confirmadas

| Tabela | Arquivo | Linhas | Status |
|--------|---------|--------|--------|
| `billing_plan` | `billing.ts` | 61-101 | ✅ Completa |
| `tenant_subscription` | `billing.ts` | 110-156 | ✅ Completa |
| `tenant` | `tenancy.ts` | 6-28 | ✅ Completa |
| `billing_plan_service` | `catalog.ts` | 44-68 | ✅ Completa |
| `catalog_service` | `catalog.ts` | 18-32 | ✅ Completa |

### 1.2 `tenant_plan_assignment` — **NÃO EXISTE**

```bash
# Busca confirmada - zero resultados
grep -r "tenant_plan_assignment" packages/db/src/ apps/ --include="*.ts" --include="*.sql"
# Resultado: No matches found
```

**Conclusão:** A tabela `tenant_plan_assignment` **não existe** nem parcialmente (sem migration, sem schema Drizzle, sem serviço). É uma greenfield.

---

## 2. SubscriptionService (packages/billing-core/src/subscription.service.ts)

### 2.1 `activateBilling` (linhas 52-140)

```typescript
// Fluxo real confirmado:
async activateBilling(input: ActivateBillingInput, tx?: DbTx): Promise<t.TenantSubscription> {
  // 1. Valida plano (linha 56)
  const plan = await this.planService.getPlan(input.planId, db)
  if (!plan.isActive) throw new Error(`Plan is not active: ${input.planId}`)

  // 2. Garante customer no provider (linha 68)
  const customerResult = await this.customerService.ensureCustomer(input.tenantId, input.billingContact, db)

  // 3. Anexa payment method se fornecido (linhas 71-73)
  if (input.paymentMethodId) {
    await provider.attachPaymentMethod(customerResult.providerCustomerId, input.paymentMethodId)
  }

  // 4. Cria subscription no provider - SEMPRE allow_incomplete (linhas 76-87)
  const subscription = await provider.createSubscription({
    customerId: customerResult.providerCustomerId,
    priceId,
    trialDays: input.trialDays ?? plan.trialPeriodDays ?? undefined,
    defaultPaymentMethodId: input.paymentMethodId,
    paymentBehavior: 'allow_incomplete',  // FIXO - permite 3DS
    metadata: { comprova_tenant_id: input.tenantId, comprova_plan_id: plan.id },
    idempotencyKey: `sub-${input.tenantId}-${plan.id}`,  // CHAVE ATUAL
  })

  // 5. Salva subscription local (linhas 93-127)
  const [created] = await db.insert(t.tenantSubscription).values({
    id: randomUUID(),
    tenantId: input.tenantId,
    planId: input.planId,
    providerName: plan.providerName,
    providerCustomerId: customerResult.providerCustomerId,
    providerSubscriptionId: subscription.id,
    status: subscription.status,  // Pode ser 'incomplete', 'trialing', 'active'
    currentPeriodStart: subscription.currentPeriodStart ?? now,
    currentPeriodEnd: periodEnd,
    // ... campos de billing
    metadata: { comprova_tenant_id: input.tenantId, comprova_plan_id: plan.id },
  }).returning()

  // 6. Atualiza tenant com provider info (linhas 130-137)
  await db.update(t.tenant).set({
    providerName: plan.providerName,
    stripeCustomerId: customerResult.providerCustomerId,
    stripePaymentMethodId: input.paymentMethodId,
  }).where(eq(t.tenant.tenantId, input.tenantId))

  return created
}
```

**Observações críticas:**
- ✅ Lock implícito via transação do banco (linha 53: `tx ?? this.db`)
- ✅ Idempotency key: `sub-${tenantId}-${planId}` (linha 86)
- ✅ `paymentBehavior: 'allow_incomplete'` fixo (linha 81) — permite 3DS
- ⚠️ **Não há verificação de subscription pré-existente** — pode criar duplicatas se chamado 2x
- ⚠️ Status inicial vem do provider (`incomplete`/`trialing`/`active`)

### 2.2 `updateSubscription` (linhas 145-196)

```typescript
async updateSubscription(subscriptionId: string, input: {
  planId?: string, cancelAtPeriodEnd?: boolean, trialEnd?: Date, paymentMethodId?: string
}, tx?: DbTx): Promise<t.TenantSubscription> {
  const sub = await this.getSubscriptionOrThrow(subscriptionId, db)
  const provider = this.providerRegistry.get(sub.providerName)

  // Plan change (linhas 159-160)
  const planChange = input.planId && input.planId !== sub.planId
    ? await this.applyPlanChange(sub, input.planId, db)
    : {}

  // Cancel at period end (linhas 161-168)
  const cancelChange = input.cancelAtPeriodEnd === undefined
    ? {}
    : await this.applyCancelAtPeriodEnd(sub.providerSubscriptionId ?? '', input.cancelAtPeriodEnd, provider)

  // Trial end (linhas 169-172)
  const trialChange = input.trialEnd === undefined
    ? {}
    : await this.applyTrialEnd(sub.providerSubscriptionId ?? '', input.trialEnd, provider)

  // Payment method (linhas 173-176)
  const paymentMethodChange = input.paymentMethodId === undefined
    ? {}
    : await this.applyPaymentMethod(sub, input.paymentMethodId, provider)

  // Merge e update local (linhas 178-189)
  const updateData = { ...planChange, ...cancelChange, ...trialChange, ...paymentMethodChange }
  const [updated] = await db.update(t.tenantSubscription).set(updateData).where(...).returning()
  return updated
}
```

**applyPlanChange (linhas 201-222):**
```typescript
private async applyPlanChange(sub, planId, db) {
  const newPlan = await this.planService.getPlan(planId, db)
  if (newPlan.providerName !== sub.providerName) throw new Error('Cannot change provider...')
  const priceId = newPlan.providerPriceId ?? ''
  await this.providerRegistry.get(sub.providerName).updateSubscription(sub.providerSubscriptionId ?? '', {
    priceId,
    prorationBehavior: 'create_prorations',  // FIXO - cria prorações
  })
  return { planId }
}
```

**Observações:**
- ✅ ProrationBehavior fixo em `'create_prorations'` (linha 218)
- ✅ Valida mesmo provider (linha 207-208)
- ⚠️ Não há lock explícito além da transação
- ⚠️ `updateSubscription` do provider chamado ANTES do update local — risco de inconsistência se falhar depois

### 2.3 `handleWebhookEvent` (linhas 448-672)

```typescript
async handleWebhookEvent(event: NormalizedWebhookEvent): Promise<void> {
  const process = async (db: Db | DbTx): Promise<void> => {
    // Claim DENTRO da transação (linha 451)
    const claimed = await this.claimWebhookEvent(db, event)
    if (!claimed) return

    await this.applyTenantContext(event, db)      // Resolve tenant via customer
    await this.dispatchWebhookEvent(event, db)    // Roteia por event.type
    await this.markWebhookProcessed(db, event)    // Marca processedAt
  }

  try {
    await this.db.transaction(process)  // Transação SEMPRE aberta aqui (linha 460)
  } catch (error) {
    // Persist failure na conexão BASE (fora da tx revertida) - linha 464
    await this.markWebhookFailed(this.db, event, error)
    throw error
  }
}
```

### 2.4 `claimWebhookEvent` (linhas 476-546) — Mecanismo de Claim

```typescript
private async claimWebhookEvent(db, event): Promise<boolean> {
  const now = new Date()

  // 1. Tenta INSERT ON CONFLICT DO NOTHING (linhas 479-493)
  const [inserted] = await db.insert(t.providerWebhookEvent).values({
    providerName: event.providerName,
    providerEventId: event.providerEventId,
    eventType: event.type,
    payload: event.payload ?? {},
    claimedAt: now,
  }).onConflictDoNothing().returning({ id: t.providerWebhookEvent.id })

  if (inserted) return true  // Claim novo sucesso

  // 2. Evento já existe — busca (linhas 495-499)
  const [existing] = await db.select().from(t.providerWebhookEvent)
    .where(this.webhookEventWhere(event)).limit(1)

  if (!existing || existing.processedAt) return false  // Já processado

  // 3. Falhou antes (tem processingError) — retenta (linhas 505-523)
  if (existing.processingError) {
    const [retried] = await db.update(t.providerWebhookEvent).set({
      processingError: null,
      claimedAt: now,
      retryCount: sql`${t.providerWebhookEvent.retryCount} + 1`,
    }).where(and(this.webhookEventWhere(event), isNull(processedAt), isNotNull(processingError)))
      .returning({ id: t.providerWebhookEvent.id })
    return retried !== undefined
  }

  // 4. Sem erro e não processado — assume outra entrega processando
  // Só reclama se claim É STALE (> 5 min) (linhas 526-545)
  const staleBefore = new Date(now.getTime() - WEBHOOK_CLAIM_STALE_MS)  // 5 min
  const [reclaimed] = await db.update(t.providerWebhookEvent).set({
    claimedAt: now,
    retryCount: sql`${t.providerWebhookEvent.retryCount} + 1`,
  }).where(and(
    this.webhookEventWhere(event),
    isNull(processedAt), isNull(processingError),
    or(isNull(claimedAt), lt(claimedAt, staleBefore))
  )).returning({ id: t.providerWebhookEvent.id })

  return reclaimed !== undefined
}
```

**Parâmetros críticos:**
- `WEBHOOK_CLAIM_STALE_MS = 5 * 60 * 1000` (5 minutos) — linha 23
- Unique constraint: `(provider_name, provider_event_id)` — migration 0094

### 2.5 `syncSubscription` (linhas 678-725) — Upsert Behavior

```typescript
private async syncSubscription(providerSubscriptionId, providerName, db) {
  const provider = this.providerRegistry.get(providerName)
  const providerSub = await provider.getSubscription(providerSubscriptionId)

  if (!providerSub) {
    // Subscription não existe mais no provider — marca cancelada (linhas 688-692)
    await db.update(t.tenantSubscription).set({ status: 'canceled', canceledAt: new Date() })
      .where(eq(t.tenantSubscription.providerSubscriptionId, providerSubscriptionId))
    return
  }

  // Status mapping: pause_collection -> 'paused' (linhas 698-699)
  const syncStatus = providerSub.status === 'active' && providerSub.pauseCollection !== null
    ? 'paused' : providerSub.status

  // Tri-state: presente=sincroniza, null=limpa, undefined=preserva (linhas 703-719)
  const updateData = {
    status: syncStatus,
    currentPeriodStart: providerSub.currentPeriodStart,
    currentPeriodEnd: providerSub.currentPeriodEnd,
    cancelAtPeriodEnd: providerSub.cancelAtPeriodEnd,
    metadata: { ...providerSub.metadata, lastSyncedAt: new Date().toISOString() },
    // Campos opcionais só se !== undefined
    ...(providerSub.trialStart !== undefined && { trialStart: providerSub.trialStart }),
    ...(providerSub.trialEnd !== undefined && { trialEnd: providerSub.trialEnd }),
    ...(providerSub.canceledAt !== undefined && { canceledAt: providerSub.canceledAt }),
    ...(providerSub.pausedAt !== undefined && { pausedAt: providerSub.pausedAt }),
    ...(providerSub.defaultPaymentMethodId !== undefined && { paymentMethodId: providerSub.defaultPaymentMethodId }),
  }

  await db.update(t.tenantSubscription).set(updateData)
    .where(eq(t.tenantSubscription.providerSubscriptionId, providerSubscriptionId))
}
```

**Observações:**
- ⚠️ **Não é upsert** — só UPDATE. Se não existir localmente, nada acontece (silencioso)
- ✅ Mapeia `incomplete_expired` → `canceled` no provider (stripe-provider.ts:609-610)
- ✅ `pause_collection` no Stripe → status local `'paused'` (linha 699)

### 2.6 `getActiveSubscription` (linhas 346-361) — **Filtro APENAS `status='active'`**

```typescript
async getActiveSubscription(tenantId: string, tx?: DbTx): Promise<SubscriptionWithPlan | null> {
  const [sub] = await db.select({ subscription: t.tenantSubscription, plan: t.billingPlan })
    .from(t.tenantSubscription)
    .innerJoin(t.billingPlan, eq(t.tenantSubscription.planId, t.billingPlan.id))
    .where(and(eq(t.tenantSubscription.tenantId, tenantId), eq(t.tenantSubscription.status, 'active')))  // LINHA 356
    .orderBy(desc(t.tenantSubscription.createdAt))
    .limit(1)
  return sub ?? null
}
```

**Impacto:** Subscriptions em `trialing`, `incomplete`, `past_due`, `paused` **não são consideradas "ativas"** para fins de billing/limites.

---

## 3. CustomerService (packages/billing-core/src/customer.service.ts)

### 3.1 `ensureCustomer` (linhas 65-117)

```typescript
async ensureCustomer(tenantId, billingData, tx?: Db | DbTx): Promise<{providerCustomerId, providerName}> {
  const tenantRecord = await this.findTenantBilling(tenantId, db)  // Busca stripeCustomerId + providerName

  if (!tenantRecord) throw new Error(`Tenant not found: ${tenantId}`)

  const provider = this.providerRegistry.get(tenantRecord.providerName)
  const customerMetadata = { comprova_tenant_id: tenantId, comprova_cnpj: billingData.taxId }

  if (tenantRecord.stripeCustomerId) {
    // Atualiza customer existente (linhas 84-94)
    await provider.updateCustomer(tenantRecord.stripeCustomerId, { email, name, companyName, taxId, address, metadata: customerMetadata })
    return { providerCustomerId: tenantRecord.stripeCustomerId, providerName: tenantRecord.providerName }
  }

  // Cria novo customer (linhas 98-105)
  const customer = await provider.createCustomer({ email, name, companyName, taxId, address, metadata: customerMetadata })

  // Salva no tenant (linhas 108-114)
  await db.update(t.tenant).set({
    stripeCustomerId: customer.id,
    providerName: tenantRecord.providerName,
  }).where(eq(t.tenant.tenantId, tenantId))

  return { providerCustomerId: customer.id, providerName: tenantRecord.providerName }
}
```

### 3.2 `getTenantByProviderCustomerId` (linhas 156-179)

```typescript
async getTenantByProviderCustomerId(providerCustomerId, tx?: Db | DbTx): Promise<{tenantId, providerName} | null> {
  const [tenantRecord] = await db.select({ tenantId: t.tenant.tenantId, providerName: t.tenant.providerName })
    .from(t.tenant).where(eq(t.tenant.stripeCustomerId, providerCustomerId)).limit(1)

  if (!tenantRecord) return null
  return { tenantId: tenantRecord.tenantId, providerName: tenantRecord.providerName ?? 'stripe' }
}
```

**Uso crítico:** Webhook handler resolve tenant **apenas via customer ID do provider** (linha 603 em subscription.service.ts), nunca via dados enviados pelo cliente.

---

## 4. StripeProvider (packages/billing-stripe/src/stripe-provider.ts)

### 4.1 `createSubscription` (linhas 221-235)

```typescript
async createSubscription(input: CreateSubscriptionInput): Promise<ProviderSubscription> {
  const subscription = await this.stripe.subscriptions.create({
    customer: input.customerId,
    items: [{ price: input.priceId, quantity: input.quantity ?? 1 }],
    trial_period_days: input.trialDays,
    default_payment_method: input.defaultPaymentMethodId,
    payment_behavior: input.paymentBehavior ?? 'allow_incomplete',  // DEFAULT allow_incomplete
    expand: ['latest_invoice.payment_intent', 'default_payment_method'],
    metadata: input.metadata,
  }, { idempotencyKey: input.idempotencyKey })  // Chave de idempotência OBRIGATÓRIA
  return this.mapSubscription(subscription)
}
```

### 4.2 `updateSubscription` (linhas 237-269)

```typescript
async updateSubscription(id: string, input: UpdateSubscriptionInput): Promise<void> {
  const updateParams: Stripe.SubscriptionUpdateParams = { metadata: input.metadata }

  if (input.priceId || input.quantity !== undefined) {
    const currentSub = await this.stripe.subscriptions.retrieve(id)
    const itemId = currentSub.items.data[0]?.id
    if (!itemId) throw new Error('Subscription has no items')
    const updateItem: Stripe.SubscriptionUpdateParams.Item = { id: itemId }
    if (input.priceId) updateItem.price = input.priceId
    if (input.quantity !== undefined) updateItem.quantity = input.quantity
    updateParams.items = [updateItem]
    updateParams.proration_behavior = input.prorationBehavior ?? 'create_prorations'  // DEFAULT
  }
  // ... trialEnd, cancelAtPeriodEnd, defaultPaymentMethodId
  await this.stripe.subscriptions.update(id, updateParams, { idempotencyKey: input.idempotencyKey })
}
```

### 4.3 `parseWebhookEvent` (linhas 451-501)

```typescript
parseWebhookEvent(event: ProviderWebhookEvent): NormalizedWebhookEvent {
  const typeMap = {
    'customer.subscription.created': 'subscription.created',
    'customer.subscription.updated': 'subscription.updated',
    'customer.subscription.paused': 'subscription.updated',
    'customer.subscription.resumed': 'subscription.updated',
    'customer.subscription.deleted': 'subscription.canceled',
    'customer.subscription.trial_will_end': 'subscription.trial_will_end',
    // ... invoice, payment_intent, payment_method, customer.updated, credit_note
  }

  const providerSubscriptionId = this.subscriptionIdForEvent(event.type, data)
  const providerCustomerId = event.type === 'customer.updated'
    ? this.extractId(data.id) ?? undefined
    : this.extractId(data.customer) ?? undefined
  const providerPaymentMethodId = event.type.startsWith('payment_method.')
    ? this.extractId(data.id) ?? undefined
    : undefined

  return {
    type: typeMap[event.type] ?? event.type,
    providerName: this.name,
    providerEventId: event.id,
    providerSubscriptionId,
    providerCustomerId,
    providerInvoiceId: event.type.startsWith('invoice.') ? this.extractId(data.id) : undefined,
    providerPaymentId: this.extractPaymentId(data, event.type),
    providerPaymentMethodId,
    payload: data,
  }
}
```

### 4.4 Status Mapping (linhas 609-610)

```typescript
private mapSubscription(sub: Stripe.Subscription): ProviderSubscription {
  // Map Stripe's incomplete_expired to canceled locally
  const status = sub.status === 'incomplete_expired' ? 'canceled' : (sub.status as ProviderSubscription['status'])
  // ...
}
```

**Estados Stripe → Local:**
| Stripe | Local |
|--------|-------|
| `incomplete` | `incomplete` |
| `trialing` | `trialing` |
| `active` | `active` |
| `past_due` | `past_due` |
| `canceled` | `canceled` |
| `unpaid` | `unpaid` |
| `paused` | `paused` |
| `incomplete_expired` | **`canceled`** (mapeamento explícito) |

---

## 5. Webhooks (provider_webhook_event)

### 5.1 Tabela (migration 0094 + 0095)

```sql
CREATE TABLE provider_webhook_event (
  id bigserial PRIMARY KEY,
  provider_name text NOT NULL,
  provider_event_id text NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  processed_at timestamptz,
  processing_error text,
  retry_count int NOT NULL DEFAULT 0,
  claimed_at timestamptz,  -- Adicionado pela 0095
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_name, provider_event_id)
);
```

### 5.2 Claim Mechanism (subscription.service.ts:476-546)

| Cenário | Ação |
|---------|------|
| Evento novo | INSERT ON CONFLICT DO NOTHING → claim sucesso |
| Evento já processado (`processed_at` não nulo) | Retorna `false` — ignora |
| Evento falhou antes (`processing_error` não nulo) | UPDATE limpa erro, incrementa `retry_count`, novo `claimed_at` → retenta |
| Evento "em processamento" (sem erro, sem processed_at) | Só reclama se `claimed_at` > 5 min (stale) → previne race condition |

### 5.3 Retry Logic

- `retry_count` incrementado no claim (linhas 512, 533)
- No `markWebhookFailed` (linhas 562-592): upsert reconta `retry_count + 1` pois rollback da transação removeu o incremento do claim
- **Não há backoff exponencial** — retry imediato na próxima entrega
- **Não há max retries** — processa indefinidamente até sucesso

### 5.4 `syncSubscription` Upsert Behavior

**NÃO É UPSERT.** Apenas `UPDATE` em `tenant_subscription` onde `provider_subscription_id` match. Se subscription local não existir (ex.: webhook chegou antes do `activateBilling` completar), **nada acontece silenciosamente**.

---

## 6. Admin Organizations (apps/api/src/modules/admin-organizations/)

### 6.1 `selectedSubscription` Query (admin-organizations.service.ts:49-58)

```sql
const selectedSubscription = (tenantId) => sql`
  SELECT DISTINCT ON (tenant_id)
    tenant_id, subscription_id AS id, plan_id, status, period_start, period_end,
    current_period_start, current_period_end, trial_start, trial_end, canceled_at, created_at
  FROM tenant_subscription
  WHERE tenant_id = ${tenantId}
  ORDER BY tenant_id,
    CASE WHEN status IN ('active', 'trialing', 'incomplete', 'past_due', 'paused', 'unpaid') THEN 0 ELSE 1 END,
    created_at DESC
`
```

**Prioridade de status (ordem):**
1. `active`, `trialing`, `incomplete`, `past_due`, `paused`, `unpaid` → prioridade 0 (ativos)
2. `canceled`, `incomplete_expired` → prioridade 1 (inativos)
3. Dentro de cada grupo: `created_at DESC` (mais recente primeiro)

### 6.2 `getSubscription` Detail (linhas 398-494)

```sql
-- JOIN billing_plan + billing_plan_service
SELECT selected.*, bp.plan_id, bp.name, bp.slug, bp.currency, bp.monthly_price_micros,
       bp.interval, bp.interval_count, bp.trial_period_days
FROM (${selectedSubscription(tenantId)}) selected
INNER JOIN billing_plan bp ON bp.plan_id = selected.plan_id
WHERE selected.tenant_id = ${tenantId}

-- Services
SELECT cs.service_id, cs.name, cs.slug, bps.enabled, bps.included_quantity, bps.max_usage
FROM billing_plan_service bps
INNER JOIN catalog_service cs ON cs.service_id = bps.service_id
WHERE bps.plan_id = ${row.planId}
ORDER BY cs.name ASC
```

---

## 7. Organizations Service (apps/api/src/modules/organizations/organizations.service.ts)

### 7.1 `createOrganization` (linhas 68-142) — **NÃO ACEITA `planId`**

```typescript
const createOrganization = async (create: CreateOrganizationRequest, userId: string): Promise<OrganizationDto> => {
  // Verifica usuário (linhas 73-80)
  // Cria tenant (linhas 86-100)
  await withTenant(db, tenantId, async (tx) => {
    const insertedTenants = await tx.insert(t.tenant).values({
      tenantId, name: create.name, legalName: create.legalName, document: create.document,
      type: 'organization', onboardingStatus: 'pending',
      termsVersion: deps.termsVersion, termsDocumentHash: deps.termsDocumentHash,
      dataRegion: create.dataRegion ?? 'sa-east-1',
    }).returning()
    // Adiciona owner (linhas 108-113)
    await tx.insert(t.organizationMember).values({ organizationMemberId: randomUUID(), tenantId, userId, role: 'owner' })
  })
  // ...
}
```

**Body atual (organizations.schema.ts:4-10):**
```typescript
CreateOrganizationBody = z.object({
  name: z.string().min(1).max(200),
  legalName: z.string().min(1).max(200).optional(),
  document: z.string().min(1).max(20).optional(),
  termsVersion: z.string().min(1).max(100),  // Obrigatório
  dataRegion: z.string().min(1).max(10).default('sa-east-1'),
})
// ❌ SEM planId
```

### 7.2 `addMember` / `createInvitation` (linhas 283-474) — Validação de Limites

```typescript
// addMember (linhas 283-380): Verifica role do convidante, owner único, usuário existe, não é membro
// createInvitation (linhas 433-514): Mesma validação de role + owner único
// ❌ NÃO VALIDA limites de plano (max_members, etc.) — não há plano associado no tenant
```

---

## 8. Migrations Relevantes

| Migration | Arquivo | Propósito |
|-----------|---------|-----------|
| 0077 | `0077_billing_plans.sql` | Cria billing_plan, tenant_subscription, invoice, payment, credit_grant |
| 0086 | `0086_billing_plans_fixes.sql` | FKs compostas, RLS invoice_item, fix create_subscription_invoice, billing_check_limit |
| 0094 | `0094_billing_provider_abstraction.sql` | Provider fields em todas tabelas billing, provider_webhook_event, tenant provider fields |
| 0095 | `0095_provider_webhook_event_processing.sql` | Adiciona `claimed_at`, grants UPDATE em colunas específicas |
| 0097 | `0097_catalog.sql` | catalog_service, billing_plan_service, RLS global, fix billing_plan write policy |

**Organizations:**
| Migration | Propósito |
|-----------|-----------|
| 0049 | Adiciona `type`, `onboarding_status`, `terms_*` ao tenant; cria `organization_member`, `organization_invitation` |
| 0050 | RLS com `app_tenant_id()`, `app_user_id()`, `app_user_email()`; token_hash em invitation |
| 0068/0069 | FKs para `verifier_user` |

---

## 9. Verifier Onboarding (apps/verifier-dashboard/src/pages/onboarding.tsx)

### 9.1 Fluxo Atual: 2 Etapas

```
Step 1: 'welcome' → 'create' (form: name, legalName, document, termsVersion read-only)
Step 2: 'terms' → 'complete' (checkbox aceite + botão "Concluir onboarding")
```

### 9.2 `getTermsVersion` (client.ts:61-67)

```typescript
export async function getTermsVersion(): Promise<{
  version: string
  approved: boolean
  documentHash: string | null
}> {
  return apiRequest('/organizations/terms-version', { method: 'GET' })
}
```

### 9.3 Bloqueios no Frontend (onboarding.tsx:127-149)

```typescript
// handleCreate:
if (termsVersionError) { setError('Não foi possível carregar a versão dos termos...'); return }
if (!termsApproved) { setError('Conteúdo jurídico dos termos ainda não foi aprovado...'); return }
if (!termsDocumentHash) { setError('Não há documento oficial de termos disponível...'); return }
// Só então chama createOrganization
```

---

## 10. Idempotency Keys Atuais

### 10.1 Chave Atual em `activateBilling` (subscription.service.ts:86)

```typescript
idempotencyKey: `sub-${input.tenantId}-${plan.id}`
```

### 10.2 Riscos da Chave Atual

| Cenário | Risco |
|---------|-------|
| Upgrade/downgrade para mesmo plano | **Colisão** — mesma chave, Stripe rejeita como duplicata |
| Retry após falha de rede (não provider) | ✅ Funciona — mesmo tenant+plano |
| Criação concorrente (race condition) | ✅ Previne duplicata no Stripe |
| Reativação de subscription cancelada | ❌ **Falha** — chave já usada, Stripe retorna erro |

**Evidência Stripe:** Idempotency keys no Stripe expiram após 24h, mas a chave **não pode ser reutilizada para operações diferentes** no mesmo recurso.

---

## 11. Verifier Client (apps/verifier-dashboard/src/api/client.ts)

### 11.1 `getOrganization` (linhas 123-146)

```typescript
export async function getOrganization(tenantId: string): Promise<{
  tenantId: string, name: string, legalName: string | null, document: string | null,
  type: string, status: string, onboardingStatus: string, termsAcceptedAt: string | null,
  termsAcceptedBy: string | null, termsVersion: string | null, termsDocumentHash: string | null,
  dataRegion: string, rateLimitRps: number, burst: number, monthlyQuota: number | null,
  createdAt: string
} | null> {
  try {
    return await apiRequest(`/organizations/${tenantId}`, { method: 'GET' })
  } catch (err) {
    if ((err as { status?: number } | null)?.status === 404) return null
    throw err
  }
}
```

**Não retorna:** subscription, plan, limits, usage — apenas dados do tenant + onboarding.

---

## 12. Confirmações vs. Relatórios Anteriores

| Aspecto | Relatório Anterior | Código Real | Status |
|---------|-------------------|-------------|--------|
| `tenant_plan_assignment` existe? | "Parcial" | **Não existe** (zero matches) | ❌ Divergência |
| `activateBilling` usa lock? | "Sim, advisory lock" | **Transação implícita** (sem advisory lock explícito) | ⚠️ Parcial |
| Idempotency key | `sub-${tenantId}-${planId}` | **Confirmado** linha 86 | ✅ Confirmado |
| `getActiveSubscription` filtra | "status IN (...)" | **APENAS `status='active'`** linha 356 | ❌ Divergência |
| Webhook claim stale | "5 min" | **Confirmado** `WEBHOOK_CLAIM_STALE_MS = 5*60*1000` linha 23 | ✅ Confirmado |
| `syncSubscription` é upsert? | "Sim" | **NÃO** — apenas UPDATE linha 721-724 | ❌ Divergência |
| `createOrganization` aceita planId? | "Planeja aceitar" | **NÃO aceita** — schema sem planId | ❌ Divergência |
| Stripe `incomplete_expired` → | "Mantém" | **Mapeia para `canceled`** linha 609-610 | ❌ Divergência |
| Proration behavior | "Configurável" | **FIXO `'create_prorations'`** linha 218, 256 | ❌ Divergência |

---

## 13. Lacunas Reais Encontradas

| # | Lacuna | Local | Impacto |
|---|--------|-------|---------|
| 1 | **Tabela `tenant_plan_assignment` inexistente** | Schema DB | Blocker para atribuição de plano no onboarding |
| 2 | `createOrganization` **não aceita `planId`** | organizations.service.ts:68-142, schema.ts:4-10 | Não pode associar plano na criação |
| 3 | `getActiveSubscription` **ignora `trialing`, `incomplete`, `past_due`** | subscription.service.ts:356 | Limites não aplicados durante trial/pagamento pendente |
| 4 | `syncSubscription` **não faz upsert** | subscription.service.ts:721-724 | Webhook anterior ao activateBilling perde sync |
| 5 | Idempotency key **colide em plan change** | subscription.service.ts:86 | Upgrade/downgrade falha no Stripe |
| 6 | **Sem validação de limites de membros** por plano | organizations.service.ts:283-474 | Orgs podem exceder limites do plano |
| 7 | **Sem status de atribuição** (pending/active/suspended) | N/A | Não distingue "plano escolhido" de "plano provisionado" |
| 8 | `activateBilling` **não verifica subscription existente** | subscription.service.ts:52-140 | Risco de duplicata se chamado 2x |
| 9 | Webhook retry **sem backoff / max retries** | subscription.service.ts:562-592 | Loop infinito em erro permanente |
| 10 | `selectedSubscription` prioridade **não considera `incomplete_expired`** | admin-organizations.service.ts:56 | Status mapeado para `canceled` no provider mas prioridade 0 local |

---

## 14. Modelagem Final: `tenant_plan_assignment` (SQL)

```sql
-- Migration: 0098_tenant_plan_assignment.sql
SET lock_timeout = '5s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '30s';
SET application_name = 'comprova-migrations';

-- ============================================================================
-- tenant_plan_assignment — Atribuição de plano a tenant (separada da subscription)
-- ============================================================================
-- Permite: escolher plano no onboarding → atribuir → provisionar (async)
-- Estados: 'pending' (escolhido, aguardando provisionamento) | 'active' (provisionado) | 'suspended' (bloqueado) | 'replaced' (substituído por outro)
-- ============================================================================

CREATE TABLE IF NOT EXISTS tenant_plan_assignment (
  assignment_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant (tenant_id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES billing_plan (plan_id) ON DELETE RESTRICT,

  -- Estado da atribuição (independente do status da subscription no provider)
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'suspended', 'replaced')),

  -- Período de vigência da atribuição (para histórico e transições)
  period_start timestamptz NOT NULL DEFAULT now(),
  period_end timestamptz,  -- NULL = vigente até substituição

  -- Contexto de billing
  agreed_price_micros bigint NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'BRL',
  billing_cycle_anchor timestamptz NOT NULL DEFAULT now(),

  -- Subscription vinculada (quando provisionada) — 1:1 opcional
  subscription_id uuid REFERENCES tenant_subscription (subscription_id) ON DELETE SET NULL,

  -- Metadados (ex.: idempotency key usada, admin que atribuiu, motivo suspensão)
  metadata jsonb NOT NULL DEFAULT '{}',

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  -- Uma atribuição ativa/suspended por tenant por vez
  CONSTRAINT tenant_plan_assignment_one_active CHECK (
    status NOT IN ('active', 'suspended') OR
    NOT EXISTS (
      SELECT 1 FROM tenant_plan_assignment tpa2
      WHERE tpa2.tenant_id = tenant_plan_assignment.tenant_id
        AND tpa2.assignment_id <> tenant_plan_assignment.assignment_id
        AND tpa2.status IN ('active', 'suspended')
    )
  )
);

-- Índices
CREATE INDEX IF NOT EXISTS idx_tenant_plan_assignment_tenant ON tenant_plan_assignment (tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenant_plan_assignment_plan ON tenant_plan_assignment (plan_id);
CREATE INDEX IF NOT EXISTS idx_tenant_plan_assignment_status ON tenant_plan_assignment (status) WHERE status IN ('pending', 'active', 'suspended');
CREATE INDEX IF NOT EXISTS idx_tenant_plan_assignment_subscription ON tenant_plan_assignment (subscription_id) WHERE subscription_id IS NOT NULL;

-- Unique parcial: apenas uma atribuição 'pending'/'active'/'suspended' por tenant
CREATE UNIQUE INDEX IF NOT EXISTS uq_tenant_plan_assignment_tenant_active
  ON tenant_plan_assignment (tenant_id)
  WHERE status IN ('pending', 'active', 'suspended');

-- RLS
ALTER TABLE tenant_plan_assignment ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_plan_assignment FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_plan_assignment_isolation ON tenant_plan_assignment;
CREATE POLICY tenant_plan_assignment_isolation ON tenant_plan_assignment
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

-- Admin pode ler/escrever todas (política permissiva OR com a acima)
DROP POLICY IF EXISTS tenant_plan_assignment_admin_all ON tenant_plan_assignment;
CREATE POLICY tenant_plan_assignment_admin_all ON tenant_plan_assignment
  FOR ALL TO app_user
  USING (current_setting('app.is_admin', true) = 'true')
  WITH CHECK (current_setting('app.is_admin', true) = 'true');

GRANT SELECT, INSERT, UPDATE ON tenant_plan_assignment TO app_user;
```

### Drizzle Schema (packages/db/src/schemas/billing.ts — adicionar)

```typescript
export const tenantPlanAssignmentStatusEnum = pgEnum('tenant_plan_assignment_status', [
  'pending', 'active', 'suspended', 'replaced'
])

export const tenantPlanAssignment = pgTable(
  'tenant_plan_assignment',
  {
    id: uuid('assignment_id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenant.tenantId, { onDelete: 'cascade' }),
    planId: uuid('plan_id')
      .notNull()
      .references(() => billingPlan.id, { onDelete: 'restrict' }),
    status: tenantPlanAssignmentStatusEnum('status').notNull().default('pending'),
    periodStart: timestamp('period_start', { withTimezone: true }).notNull().defaultNow(),
    periodEnd: timestamp('period_end', { withTimezone: true }),
    agreedPriceMicros: bigint('agreed_price_micros', { mode: 'number' }).notNull().default(0),
    currency: text('currency').notNull().default('BRL'),
    billingCycleAnchor: timestamp('billing_cycle_anchor', { withTimezone: true }).notNull().defaultNow(),
    subscriptionId: uuid('subscription_id').references(() => tenantSubscription.id, { onDelete: 'set null' }),
    metadata: jsonb('metadata').notNull().default('{}'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_tenant_plan_assignment_tenant').on(t.tenantId),
    index('idx_tenant_plan_assignment_plan').on(t.planId),
    index('idx_tenant_plan_assignment_status').on(t.status).where(sql`status IN ('pending', 'active', 'suspended')`),
    index('idx_tenant_plan_assignment_subscription').on(t.subscriptionId).where(sql`subscription_id IS NOT NULL`),
    unique('uq_tenant_plan_assignment_tenant_active').on(t.tenantId).where(sql`status IN ('pending', 'active', 'suspended')`),
  ],
)

export type TenantPlanAssignment = typeof tenantPlanAssignment.$inferSelect
export type NewTenantPlanAssignment = typeof tenantPlanAssignment.$inferInsert
```

---

## 15. Máquina de Estados: Atribuição + Contração

```
┌─────────────┐     createOrganization(planId)      ┌──────────────┐
│   NONE      │ ──────────────────────────────────► │   PENDING    │
│ (sem plano) │     INSERT tenant_plan_assignment    │ (escolhido,  │
└─────────────┘    status='pending'                  │ aguardando   │
                            │                        │ provisionar) │
                            ▼                        └──────┬───────┘
                   ┌──────────────────┐                   │
                   │  Webhook         │                   │ activateBilling()
                   │  subscription.   │                   │ (async, admin ou
                   │  created         │                   │  auto pós-pagamento)
                   └────────┬─────────┘                   ▼
                            │                    ┌──────────────┐
                            │  syncSubscription  │   ACTIVE     │
                            │  encontra          │ (provisionado│
                            │  assignment        │  + subsc.    │
                            │  pending →         │  ativa no    │
                            │  atualiza          │  provider)   │
                            │  status='active',  └──────┬───────┘
                            │  subscription_id       │
                            ▼                        │
                   ┌──────────────────┐  cancel/      │ upgrade/downgrade
                   │  assignment      │  expire       │ (nova atribuição)
                   │  status='replaced'│◄─────────────┘
                   └──────────────────┘
                            │
                            ▼
                   ┌──────────────────┐
                   │  SUSPENDED       │  (falha pagamento,
                   │  (bloqueado,     │   admin action)
                   │   mantém subsc.) │
                   └──────────────────┘
```

### Transições Válidas

| De → Para | Trigger | Ação |
|-----------|---------|------|
| `NONE` → `PENDING` | `createOrganization(planId)` ou `assignPlan(tenantId, planId)` | INSERT assignment |
| `PENDING` → `ACTIVE` | `activateBilling` sucesso + webhook `subscription.created` | UPDATE assignment + link subscription_id |
| `PENDING` → `REPLACED` | Nova atribuição antes de provisionar | UPDATE old status='replaced', INSERT new |
| `ACTIVE` → `SUSPENDED` | `invoice.payment_failed` recorrente / admin | UPDATE status='suspended' |
| `SUSPENDED` → `ACTIVE` | Pagamento recuperado / admin | UPDATE status='active' |
| `ACTIVE` → `REPLACED` | Upgrade/downgrade (nova atribuição) | UPDATE old='replaced', INSERT new='pending' → flow |
| `ACTIVE` → `REPLACED` | Cancelamento no fim do período | UPDATE status='replaced' no period_end |

---

## 16. Fluxo de Contração com Locks (Mermaid)

```mermaid
sequenceDiagram
    participant User as Verifier Owner
    participant FE as verifier-dashboard
    participant API as API (organizations)
    participant DB as PostgreSQL
    participant Billing as billing-core
    participant Stripe as Stripe

    Note over User,Stripe: 1. ONBOARDING COM PLANO

    User->>FE: Preenche dados + escolhe plano
    FE->>API: POST /organizations {name, planId, termsVersion}
    API->>DB: BEGIN TRANSACTION
    API->>DB: INSERT tenant (type='organization', onboarding='pending')
    API->>DB: INSERT organization_member (role='owner')
    API->>DB: INSERT tenant_plan_assignment (tenant_id, plan_id, status='pending')
    API->>DB: COMMIT
    API-->>FE: 201 {tenantId, onboardingStatus='pending', planId}

    Note over User,Stripe: 2. ACEITE TERMOS

    User->>FE: Clica "Aceito os termos"
    FE->>API: POST /organizations/:tenantId/onboarding/complete {termsVersion}
    API->>DB: BEGIN TRANSACTION
    API->>DB: UPDATE tenant SET onboarding_status='completed', terms_accepted_at=now()
    API->>DB: COMMIT
    API-->>FE: 200 {onboardingStatus='completed'}

    Note over User,Stripe: 3. PROVISIONAMENTO BILLING (async, admin ou auto)

    alt A: Admin ativa via painel admin
        Admin->>API: POST /admin/organizations/:tenantId/activate-billing {planId}
    else B: Auto após onboarding (job)
        Job->>Billing: activateBilling(tenantId, planId)
    end

    Billing->>DB: BEGIN TRANSACTION (isolation: repeatable read)
    Billing->>DB: SELECT * FROM tenant_plan_assignment WHERE tenant_id=? AND status='pending' FOR UPDATE
    Billing->>DB: SELECT * FROM billing_plan WHERE plan_id=? AND is_active=true FOR SHARE
    Billing->>Stripe: createSubscription(idempotencyKey=`sub-${tenantId}-${planId}-${assignmentId}`)
    Stripe-->>Billing: subscription (status: incomplete|trialing|active)
    Billing->>DB: INSERT tenant_subscription (provider_subscription_id, status, ...)
    Billing->>DB: UPDATE tenant_plan_assignment SET status='active', subscription_id=..., period_start=now()
    Billing->>DB: UPDATE tenant SET provider_name='stripe', stripe_customer_id=...
    Billing->>DB: COMMIT

    Note over User,Stripe: 4. WEBHOOK CONFIRMAÇÃO (idempotente)

    Stripe->>API: POST /webhooks/stripe (subscription.created)
    API->>Billing: handleWebhookEvent(event)
    Billing->>DB: BEGIN TRANSACTION
    Billing->>DB: INSERT provider_webhook_event ON CONFLICT DO NOTHING (claim)
    Billing->>DB: SELECT tenant_id FROM tenant WHERE stripe_customer_id=event.customer
    Billing->>DB: UPDATE tenant_subscription SET status=provider_status, current_period_*=...
    Billing->>DB: UPDATE provider_webhook_event SET processed_at=now()
    Billing->>DB: COMMIT

    Note over User,Stripe: 5. UPGRADE/DOWNGRADE

    Admin->>API: POST /admin/organizations/:tenantId/change-plan {newPlanId}
    API->>Billing: updateSubscription(subscriptionId, {planId: newPlanId})
    Billing->>DB: BEGIN TRANSACTION
    Billing->>DB: SELECT * FROM tenant_plan_assignment WHERE tenant_id=? AND status='active' FOR UPDATE
    Billing->>DB: INSERT tenant_plan_assignment (tenant_id, plan_id=newPlanId, status='pending', period_start=now())
    Billing->>DB: UPDATE tenant_plan_assignment SET status='replaced', period_end=now() WHERE assignment_id=old
    Billing->>Stripe: updateSubscription(providerSubId, {priceId: newPriceId, proration_behavior='create_prorations'})
    Billing->>DB: COMMIT
    (Webhook subscription.updated → syncSubscription → status ativo no novo plano)
```

---

## 17. Estratégia de Idempotência (Riscos da Chave Atual)

### 17.1 Chave Atual: `sub-${tenantId}-${planId}`

**Problemas:**
1. **Colisão em plan change**: Upgrade para plano B usa mesma chave se voltar para plano A
2. **Não cobre reativação**: Subscription cancelada → reativar mesmo plano = erro "key already used"
3. **Não distingue assignments**: Múltiplas tentativas de provisionar a mesma atribuição

### 17.2 Chave Recomendada: `sub-${tenantId}-${planId}-${assignmentId}-${attempt}`

```typescript
// Em activateBilling:
const assignment = await getPendingAssignment(tenantId, planId) // ou criar assignmentId
const idempotencyKey = `sub-${tenantId}-${planId}-${assignment.assignmentId}-${Date.now()}`

// Ou melhor: usar assignmentId como base determinística
const idempotencyKey = `sub-${tenantId}-${planId}-${assignment.assignmentId}`
```

### 17.3 Estratégia Completa

| Operação | Idempotency Key | TTL | Escopo |
|----------|-----------------|-----|--------|
| `createSubscription` | `sub-create-${tenantId}-${planId}-${assignmentId}` | 24h | Stripe |
| `updateSubscription` (plan change) | `sub-update-${tenantId}-${oldPlanId}-${newPlanId}-${assignmentId}` | 24h | Stripe |
| `cancelSubscription` | `sub-cancel-${providerSubscriptionId}` | 24h | Stripe |
| Webhook processing | `wh-${provider}-${providerEventId}` (já existe na tabela) | ∞ | DB (provider_webhook_event) |
| Invoice generation | `inv-${subscriptionId}-${periodStart}-${periodEnd}` | 24h | Stripe/DB |

### 17.4 Guarda no Código

```typescript
// Antes de criar subscription, verifica assignment pendente
const existingAssignment = await db.query.tenantPlanAssignment.findFirst({
  where: and(
    eq(tenantPlanAssignment.tenantId, tenantId),
    eq(tenantPlanAssignment.planId, planId),
    eq(tenantPlanAssignment.status, 'pending')
  )
})
if (existingAssignment?.subscriptionId) {
  // Já provisionado — retorna subscription existente
  return existingAssignment.subscriptionId
}
```

---

## 18. Reconciliação Webhook / Stripe / Banco

### 18.1 Fluxo de Estados

```
Stripe Webhook          provider_webhook_event        tenant_subscription (local)     tenant_plan_assignment
─────────────          ─────────────────────        ─────────────────────────────     ──────────────────────
subscription.created  INSERT claim (pending)       INSERT/UPDATE status=incomplete   UPDATE status='active',
                                                                       subscription_id=xxx
                      UPDATE processed_at
─────────────
subscription.updated  INSERT claim                 UPDATE status, periods,           (sem mudança)
                      UPDATE processed_at          cancel_at_period_end, trial_end
─────────────
subscription.deleted  INSERT claim                 UPDATE status='canceled',         UPDATE status='replaced'
                      UPDATE processed_at          canceled_at=now()                 period_end=now()
─────────────
invoice.paid          INSERT claim                 (via InvoiceService)              (sem mudança)
                      UPDATE processed_at
```

### 18.2 Pontos de Falha e Mitigação

| Cenário | Risco | Mitigação Atual | Gap |
|---------|-------|-----------------|-----|
| Webhook chega antes do `activateBilling` commit | `syncSubscription` não encontra subscription local | Nada (silencioso) | **Gap #4** — precisa upsert ou criar placeholder |
| `activateBilling` falha após Stripe criar sub | Subscription órfã no Stripe | Idempotency key previne duplicata, mas órfã permanece | Precisa cleanup job |
| Webhook processado 2x (race) | Double-processing | Claim mechanism (unique + stale 5min) | ✅ Coberto |
| Stripe `incomplete_expired` → local `canceled` | Mapeamento correto | `mapSubscription` linha 609-610 | ✅ Coberto |
| Assignment `pending` sem webhook (pagamento falhou) | Assignment travado em `pending` | Nada | Precisa timeout job (ex.: 24h → `suspended`) |

### 18.3 Job de Reconciliação Recomendado

```sql
-- Executar a cada 15 min
-- 1. Assignments 'pending' > 24h sem subscription → 'suspended'
UPDATE tenant_plan_assignment
SET status = 'suspended', metadata = jsonb_set(metadata, '{suspension_reason}', '"provision_timeout"')
WHERE status = 'pending' AND created_at < now() - interval '24 hours';

-- 2. Subscriptions locais sem provider_subscription_id → tentar sync
-- (via aplicação, não SQL direto)

-- 3. provider_webhook_event não processados > 1h com retry_count > 5 → alerta
SELECT * FROM provider_webhook_event
WHERE processed_at IS NULL AND retry_count > 5 AND created_at < now() - interval '1 hour';
```

---

## 19. Matriz de Backfill por Estado Real

| Estado Atual (tenant_subscription) | Ação Backfill `tenant_plan_assignment` | Prioridade |
|-----------------------------------|----------------------------------------|------------|
| `status='active'` + `provider_subscription_id` existe | INSERT assignment `status='active'` com `subscription_id`, `period_start=current_period_start` | **P0** |
| `status='trialing'` | INSERT assignment `status='active'` (trial é ativo para billing) | **P0** |
| `status='past_due'` | INSERT assignment `status='active'` (ainda vinculado) | **P0** |
| `status='paused'` | INSERT assignment `status='suspended'` | **P1** |
| `status='canceled'` / `incomplete_expired` | INSERT assignment `status='replaced'` com `period_end=canceled_at` | **P1** |
| `status='incomplete'` sem `provider_subscription_id` | **Não criar assignment** — aguardar provisionamento | — |
| Tenant sem subscription | **Não criar** — assignment só na escolha de plano | — |

**Script de backfill (exemplo):**

```sql
INSERT INTO tenant_plan_assignment (tenant_id, plan_id, status, subscription_id, period_start, period_end, agreed_price_micros, currency, billing_cycle_anchor, metadata)
SELECT
  ts.tenant_id,
  ts.plan_id,
  CASE
    WHEN ts.status IN ('active', 'trialing', 'past_due') THEN 'active'
    WHEN ts.status = 'paused' THEN 'suspended'
    ELSE 'replaced'
  END,
  ts.subscription_id,
  ts.current_period_start,
  CASE WHEN ts.canceled_at IS NOT NULL THEN ts.canceled_at ELSE ts.current_period_end END,
  ts.agreed_price_micros,
  ts.currency,
  ts.billing_cycle_anchor,
  jsonb_build_object('backfilled_at', now(), 'source_status', ts.status)
FROM tenant_subscription ts
WHERE ts.provider_subscription_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM tenant_plan_assignment tpa
    WHERE tpa.tenant_id = ts.tenant_id AND tpa.subscription_id = ts.subscription_id
  )
ON CONFLICT (tenant_id) WHERE status IN ('pending', 'active', 'suspended') DO NOTHING;
```

---

## 20. Limite de Membros (Recomendação Concreta)

### 20.1 Estado Atual

- **Zero validação** de limite de membros em `addMember` / `createInvitation`
- `billing_plan` tem `max_api_keys`, `max_webhooks` mas **não tem `max_members`**
- `tenant` tem `monthly_quota` (validações) mas não membros

### 20.2 Recomendação

**Adicionar ao `billing_plan` (migration):**
```sql
ALTER TABLE billing_plan ADD COLUMN IF NOT EXISTS max_members integer;
-- NULL = ilimitado
```

**Adicionar ao `catalog_service` (opcional):**
```sql
-- Se membros for um "serviço" do catálogo
INSERT INTO catalog_service (name, slug, description) VALUES ('Team Members', 'team_members', 'Número de membros na organização');
-- billing_plan_service.included_quantity = membros inclusos
-- billing_plan_service.max_usage = limite hard
```

**Validação em `organizations.service.ts`:**

```typescript
// Em addMember e createInvitation, ANTES de inserir:
const checkMemberLimit = async (tenantId: string, tx: DbTx) => {
  // 1. Busca assignment ativo
  const assignment = await tx.query.tenantPlanAssignment.findFirst({
    where: and(eq(tenantPlanAssignment.tenantId, tenantId), eq(tenantPlanAssignment.status, 'active'))
  })
  if (!assignment) return // Sem plano = sem limite (ou bloquear?)

  // 2. Busca plano com max_members
  const plan = await tx.query.billingPlan.findFirst({ where: eq(billingPlan.id, assignment.planId) })
  if (!plan?.max_members) return // Ilimitado

  // 3. Conta membros atuais
  const count = await tx.$count(organizationMember, eq(organizationMember.tenantId, tenantId))
  if (count >= plan.max_members) {
    throw new Error(`Limite de membros atingido (${plan.max_members}). Upgrade o plano.`)
  }
}
```

### 20.3 Defaults Sugeridos por Plano

| Plano | `max_members` | `included_members` (billing_plan_service) |
|-------|---------------|-------------------------------------------|
| Starter | 5 | 3 |
| Professional | 20 | 10 |
| Enterprise | NULL (ilimitado) | 50 |

---

## 21. PRs Sequenciais com Dependências

```mermaid
graph TD
    A[PR-1: Migration tenant_plan_assignment] --> B[PR-2: Schema Drizzle + Types]
    B --> C[PR-3: PlanAssignmentService (CRUD + state machine)]
    C --> D[PR-4: Integrate createOrganization + planId]
    D --> E[PR-5: activateBilling usa assignmentId na idempotency key]
    E --> F[PR-6: Webhook syncSubscription faz upsert + link assignment]
    F --> G[PR-7: Admin activate-billing endpoint]
    G --> H[PR-8: Member limit validation]
    H --> I[PR-9: Upgrade/downgrade flow (nova assignment)]
    I --> J[PR-10: Reconciliation jobs + backfill]
    J --> K[PR-11: Frontend onboarding com seleção de plano]
    K --> L[PR-12: Admin org detail mostra assignment + subscription]
```

### Detalhamento por PR

| PR | Título | Arquivos Principais | Dependência |
|----|--------|---------------------|-------------|
| 1 | `feat(db): tenant_plan_assignment table` | `packages/db/migrations/0098_tenant_plan_assignment.sql` | — |
| 2 | `feat(db): drizzle schema tenant_plan_assignment` | `packages/db/src/schemas/billing.ts` | PR-1 |
| 3 | `feat(billing-core): PlanAssignmentService` | `packages/billing-core/src/plan-assignment.service.ts` (novo) | PR-2 |
| 4 | `feat(orgs): createOrganization aceita planId` | `apps/api/src/modules/organizations/organizations.service.ts`, `.schema.ts`, `.routes.ts` | PR-3 |
| 5 | `feat(billing): activateBilling usa assignmentId` | `packages/billing-core/src/subscription.service.ts` | PR-3, PR-4 |
| 6 | `feat(billing): syncSubscription upsert + link` | `packages/billing-core/src/subscription.service.ts` | PR-3 |
| 7 | `feat(admin): POST /admin/organizations/:id/activate-billing` | `apps/api/src/modules/admin-organizations/` | PR-5 |
| 8 | `feat(orgs): member limit validation` | `apps/api/src/modules/organizations/organizations.service.ts` | PR-3, PR-1 (max_members) |
| 9 | `feat(billing): plan change via new assignment` | `packages/billing-core/src/subscription.service.ts`, `plan-assignment.service.ts` | PR-3, PR-5 |
| 10 | `chore(jobs): reconciliation + backfill` | `packages/db/src/scripts/` (novo) | PR-1, PR-6 |
| 11 | `feat(verifier): onboarding com seleção plano` | `apps/verifier-dashboard/src/pages/onboarding.tsx`, `api/client.ts` | PR-4 |
| 12 | `feat(admin): detail mostra assignment state` | `apps/api/src/modules/admin-organizations/admin-organizations.service.ts` | PR-1, PR-6 |

---

## 22. Decisões Pendentes de Negócio

| # | Decisão | Opções | Recomendação |
|---|---------|--------|--------------|
| 1 | **Plano gratuito/trial no onboarding?** | A) Sempre trial de X dias / B) Plano "Free" permanente / C) Sem trial, cobra direto | **B** — Plano "Free" com `max_members=3`, `included_validations=100` facilita onboarding |
| 2 | **Quem provisiona billing?** | A) Auto no `completeOnboarding` / B) Admin manual / C) Job assíncrono pós-onboarding | **C** — Job assíncrono (resiliente, separa concerns, permite retry) |
| 3 | **Assignment `pending` expira?** | A) 24h / B) 72h / C) Nunca (admin resolve) | **A** — 24h com notificação ao admin |
| 4 | **Upgrade imediato ou no fim do período?** | A) Imediato (proration) / B) Fim do período / C) Configurável por plano | **A** — Imediato com proration (padrão Stripe, já implementado) |
| 5 | **Downgrade permitido a qualquer momento?** | A) Sim / B) Só no fim do período / C) Com taxa | **B** — Só no fim do período (evita abuso, simplifica billing) |
| 6 | **Suspensão por não-pagamento → reativação automática?** | A) Sim, webhook `invoice.paid` reativa / B) Só admin / C) Após 2º pagamento | **A** — Automático via webhook (já há `payment_intent.succeeded` handler) |
| 7 | **Membros contam para limite do plano?** | A) Sim, hard limit / B) Soft limit (avisa) / C) Não conta | **A** — Hard limit via `max_members` no plano |
| 8 | **Plano "custom" para enterprise?** | A) Sim, `billing_plan` com `is_active=false` + admin cria / B) Não | **A** — Suporte a planos custom via admin |

---

## 23. Bloqueadores Reais para Implementação

| # | Bloqueador | Descrição | Resolução |
|---|------------|-----------|-----------|
| 1 | **`tenant_plan_assignment` não existe** | Tabela, schema, service, migration — tudo greenfield | PR-1, PR-2, PR-3 (base) |
| 2 | **`createOrganization` não aceita `planId`** | Schema, service, controller, routes, frontend — toda a cadeia | PR-4 (depende PR-3) |
| 3 | **`getActiveSubscription` filtra só `active`** | Quebra limites durante trial/past_due | Fix em `subscription.service.ts:356` (PR-3 ou hotfix) |
| 4 | **`syncSubscription` não faz upsert** | Webhook antes do activateBilling perde sync | Fix em `subscription.service.ts:721` (PR-6) |
| 5 | **Idempotency key colide em plan change** | Upgrade/downgrade falha no Stripe | Nova chave com `assignmentId` (PR-5) |
| 6 | **Sem `max_members` no plano** | Validação de membro impossível | Migration `ALTER TABLE billing_plan ADD max_members` (PR-8) |
| 7 | **Frontend onboarding não tem step de plano** | UX não suporta seleção | PR-11 (depende PR-4) |
| 8 | **Admin não tem endpoint activate-billing** | Provisionamento manual impossível | PR-7 (depende PR-5) |
| 9 | **Backfill de assignments existentes** | Dados históricos sem assignment | PR-10 (pode rodar após PR-1) |
| 10 | **Job de reconciliação não existe** | Assignments `pending` órfãos, webhooks perdidos | PR-10 |

---

## 24. Evidências Consolidadas (Arquivo + Linhas)

| Comportamento | Arquivo | Linhas |
|---------------|---------|--------|
| `activateBilling` flow | `packages/billing-core/src/subscription.service.ts` | 52-140 |
| Idempotency key atual | `packages/billing-core/src/subscription.service.ts` | 86 |
| `updateSubscription` + proration | `packages/billing-core/src/subscription.service.ts` | 145-222 |
| `handleWebhookEvent` + claim | `packages/billing-core/src/subscription.service.ts` | 448-546 |
| `syncSubscription` (UPDATE only) | `packages/billing-core/src/subscription.service.ts` | 678-725 |
| `getActiveSubscription` (só active) | `packages/billing-core/src/subscription.service.ts` | 346-361 |
| `ensureCustomer` | `packages/billing-core/src/customer.service.ts` | 65-117 |
| `getTenantByProviderCustomerId` | `packages/billing-core/src/customer.service.ts` | 156-179 |
| Stripe `createSubscription` | `packages/billing-stripe/src/stripe-provider.ts` | 221-235 |
| Stripe `updateSubscription` | `packages/billing-stripe/src/stripe-provider.ts` | 237-269 |
| Stripe `parseWebhookEvent` | `packages/billing-stripe/src/stripe-provider.ts` | 451-501 |
| Stripe status mapping | `packages/billing-stripe/src/stripe-provider.ts` | 609-610 |
| `selectedSubscription` priority | `apps/api/src/modules/admin-organizations/admin-organizations.service.ts` | 49-58 |
| `getSubscription` detail + JOIN | `apps/api/src/modules/admin-organizations/admin-organizations.service.ts` | 398-494 |
| `createOrganization` (sem planId) | `apps/api/src/modules/organizations/organizations.service.ts` | 68-142 |
| `addMember` / `createInvitation` | `apps/api/src/modules/organizations/organizations.service.ts` | 283-474 |
| Verifier onboarding flow | `apps/verifier-dashboard/src/pages/onboarding.tsx` | 1-548 |
| `getTermsVersion` client | `apps/verifier-dashboard/src/api/client.ts` | 61-67 |
| `getOrganization` client | `apps/verifier-dashboard/src/api/client.ts` | 123-146 |
| Migration 0077 (billing base) | `packages/db/migrations/0077_billing_plans.sql` | 1-510 |
| Migration 0094 (provider abstraction) | `packages/db/migrations/0094_billing_provider_abstraction.sql` | 1-173 |
| Migration 0095 (webhook claim) | `packages/db/migrations/0095_provider_webhook_event_processing.sql` | 1-35 |
| Migration 0097 (catalog) | `packages/db/migrations/0097_catalog.sql` | 1-103 |
| Migration 0049 (organizations) | `packages/db/migrations/0049_organizations.sql` | 1-88 |
| Migration 0050 (orgs RLS) | `packages/db/migrations/0050_organizations_rls.sql` | 1-58 |

---

## 25. Próximos Passos Imediatos

1. **Aprovar decisões de negócio** (Seção 22) — necessárias para PR-1 spec final
2. **Criar migration 0098** — `tenant_plan_assignment` (PR-1)
3. **Adicionar `max_members` em `billing_plan`** — pode ir na mesma migration ou 0099
4. **Implementar `PlanAssignmentService`** — core da máquina de estados (PR-3)
5. **Hotfix `getActiveSubscription`** — incluir `trialing`, `past_due` (pode ser PR à parte, urgente)
6. **Hotfix `syncSubscription` upsert** — evitar perda de webhook (PR-6)

---

**Fim do Relatório**  
*Todas as afirmações baseadas em leitura direta do código (arquivo + linhas). Nenhuma suposição de relatórios anteriores.*
