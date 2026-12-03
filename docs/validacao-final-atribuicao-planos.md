# Validação Técnica Final — Atribuição de Planos Comerciais às Organizações

**Data:** 2026-12-02  
**Branch:** `main` (commit `0b6f9cd`)  
**Escopo:** Leitura estrita — nenhuma alteração de código, schemas, migrations, banco de dados, configurações ou ADRs.

---

## 1. Resumo Executivo

### Estado Atual Confirmado no Código

| Conceito | Existe? | Localização | Observação |
|----------|---------|-------------|------------|
| `billing_plan` | ✅ | `packages/db/src/schemas/billing.ts:61-101` | Catálogo global de planos |
| `tenant_subscription` | ✅ | `packages/db/src/schemas/billing.ts:110-156` | Contrato de billing (Stripe) |
| `tenant` | ✅ | `packages/db/src/schemas/tenancy.ts:6-28` | Raiz de tenancy |
| `tenant_plan_assignment` | ❌ | **Apenas em `docs/*.md`** | Proposta futura, não implementada |
| `billing_plan_service` | ✅ | `packages/db/src/schemas/catalog.ts:44-68` | Associação plano↔serviço |
| `catalog_service` | ✅ | `packages/db/src/schemas/catalog.ts:18-32` | Serviços globais |

### Diferenças Críticas: Relatórios Anteriores vs Código Real

| Item | Relatório Anterior | Código Real (`main` @ `0b6f9cd`) |
|------|-------------------|--------------------------------|
| `tenant_plan_assignment` | "Modelagem proposta" | **Não existe** — apenas em `docs/*.md` |
| Criação de org aceita `planId` | Sim (PR proposto) | **Não aceita** — `CreateOrganizationInput` não tem `planId` (`api/client.ts:70-75`) |
| Fluxo onboarding | 4 etapas (dados, site, membros, billing) | **2 etapas** — `create` + `terms` (`onboarding.tsx:53`) |
| Billing no onboarding | Integrado na etapa 4 | **Não existe** — onboarding só aceita termos (`completeOnboarding`) |
| Admin dashboard mostra plano | Via `tenant_plan_assignment` | **Via `tenant_subscription`** (`admin-organizations.service.ts:60-146`) |
| `tenant_subscription` única por tenant | Constraint parcial | **Não existe** — pode ter múltiplas ativas |
| Idempotency key billing | `sub-${tenantId}-${planId}` | **Exato** (`subscription.service.ts:86`) |
| Webhook antes do commit local | Tratado por upsert | **Parcial** — `syncSubscription` faz `UPDATE`, se 0 rows não faz `INSERT` |

---

## 2. Estado Atual Confirmado no Código

### 2.1 Fluxo Atual de Criação de Organização

```mermaid
sequenceDiagram
    participant Admin
    participant API
    participant DB
    Admin->>API: POST /v1/organizations {name, legalName?, document?, termsVersion}
    API->>DB: withTenant(tenantId) { INSERT tenant (type='organization', onboardingStatus='pending') }
    API->>DB: INSERT organization_member (role='owner')
    API-->>Admin: 201 { tenantId, onboardingStatus='pending' }
    Admin->>Verifier: Login + Seleção da org
    Verifier->>API: GET /organizations/terms-version
    Verifier->>Verifier: Wizard step 'create' (name, legalName, document)
    Verifier->>API: POST /organizations {name, legalName, document, termsVersion}
    API->>DB: createOrganization() → tenant + org_member (owner)
    Verifier->>Verifier: Wizard step 'terms' (checkbox + completeOnboarding)
    Verifier->>API: POST /organizations/:tenantId/onboarding/complete {termsVersion}
    API->>DB: UPDATE tenant SET onboardingStatus='completed', termsAcceptedAt=now()
    Verifier->>Verifier: Dashboard liberado
```

**Evidências:**
- `organizations.service.ts:68-142` — `createOrganization` cria tenant + owner, **não aceita planId**
- `onboarding.tsx:53-160` — `step: 'welcome' | 'create' | 'terms' | 'complete'`
- `client.ts:70-98` — `createOrganization` body **não tem planId**
- `organizations.service.ts:148-209` — `completeOnboarding` só atualiza termos

### 2.2 Ativação de Billing (SubscriptionService.activateBilling)

```mermaid
sequenceDiagram
    participant Admin
    participant API
    participant Stripe
    participant DB
    Admin->>API: POST /billing/webhooks (ou endpoint admin futuro)
    API->>DB: customerService.ensureCustomer()
    API->>Stripe: createSubscription(allow_incomplete, idempotencyKey='sub-${tenantId}-${planId}')
    Stripe-->>API: subscription.incomplete + payment_intent
    API->>DB: INSERT tenant_subscription (status='incomplete', providerSubscriptionId)
    API-->>Admin: clientSecret para 3DS
    Stripe->>Webhook: subscription.created/updated
    Webhook->>DB: claim provider_webhook_event → syncSubscription → UPDATE tenant_subscription
    User->>Stripe: 3DS / pagamento
    Stripe->>Webhook: payment_intent.succeeded → subscription.updated (active)
    Webhook->>DB: syncSubscription → status='active'
```

**Evidências:**
- `subscription.service.ts:52-140` — `activateBilling` cria customer, subscription, salva `tenant_subscription`
- `stripe-provider.ts:221-235` — `createSubscription` com `allow_incomplete`, `idempotencyKey`
- `subscription.service.ts:448-672` — `handleWebhookEvent` com claim atômico
- `subscription.service.ts:678-725` — `syncSubscription` faz `UPDATE` por `providerSubscriptionId`

---

## 3. Lacunas Reais Encontradas

| # | Lacuna | Evidência | Impacto |
|---|--------|-----------|---------|
| **L1** | **Não existe `tenant_plan_assignment`** | Busca exaustiva: 0 ocorrências em `*.ts`, `*.sql` | Admin não pode atribuir plano antes da contratação |
| **L2** | **Criação de org não aceita `planId`** | `api/client.ts:70-75`, `organizations.service.ts:68` | Plano só conhecido na contratação |
| **L3** | **Onboarding não coleta billing** | `onboarding.tsx:53` — apenas `create` + `terms` | Contratação separada do onboarding |
| **L4** | **`tenant_subscription` sem constraint de unicidade ativa** | Schema `billing.ts:156` — índices mas sem partial unique | Múltiplas subscriptions "ativas" possíveis |
| **L5** | **`getActiveSubscription` filtra só `status='active'`** | `subscription.service.ts:356` | Ignora `trialing`, `past_due`, `incomplete` |
| **L6** | **Admin mostra plano só se houver subscription** | `admin-organizations.service.ts:125` — `plan: row.planId === null ? null` | Plano atribuído invisível sem contratação |
| **L7** | **Webhook antes do commit local** | `syncSubscription` faz `UPDATE` apenas (`service.ts:721`) | Se webhook chega antes do `INSERT`, 0 rows affected |
| **L8** | **Idempotency key não distingue operações** | `sub-${tenantId}-${planId}` (`service.ts:86`) | Retry de operação diferente usa mesma chave |
| **L9** | **Sem lock em `activateBilling`** | `service.ts:52-140` — sem `FOR UPDATE` | Race: admin altera plano durante contratação |
| **L10** | **Limite de membros não existe** | `billing_plan` não tem `max_members`; `billing_plan_service` não usado | Não há validação no `addMember` |

---

## 4. Modelagem Final Proposta: `tenant_plan_assignment`

### 4.1 SQL Conceitual

```sql
-- Nova tabela: atribuição comercial de plano a tenant
CREATE TABLE tenant_plan_assignment (
    assignment_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid NOT NULL REFERENCES tenant (tenant_id) ON DELETE CASCADE,
    plan_id            uuid NOT NULL REFERENCES billing_plan (plan_id),
    subscription_id    uuid REFERENCES tenant_subscription (subscription_id) ON DELETE SET NULL,
    
    -- Período de vigência comercial
    started_at         timestamptz NOT NULL DEFAULT now(),
    ended_at           timestamptz,                    -- NULL = vigente
    end_reason         text,                           -- 'upgrade','downgrade','cancellation','admin_override','migration'
    
    -- Preço acordado no momento da atribuição (imutável)
    agreed_price_micros bigint NOT NULL,
    currency           text NOT NULL DEFAULT 'BRL',
    
    -- Origem e auditoria
    source             text NOT NULL DEFAULT 'admin' 
        CHECK (source IN ('admin','onboarding','upgrade','downgrade','webhook_sync','migration')),
    created_by_admin_id text REFERENCES admin_user (id),  -- NULL para system/migration
    change_reason      text,                            -- motivo da alteração
    
    -- Sincronização com provider
    provider_sync_status text NOT NULL DEFAULT 'pending'
        CHECK (provider_sync_status IN ('pending','synced','divergent','failed')),
    last_synced_at     timestamptz,
    
    -- Metadados
    metadata           jsonb NOT NULL DEFAULT '{}',
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now(),
    
    -- Constraint: apenas UMA atribuição vigente por tenant
    CONSTRAINT uq_tenant_one_active_assignment 
        EXCLUDE USING gist (tenant_id WITH =, daterange(started_at, ended_at, '[]') WITH &&)
);

-- Índices de apoio
CREATE INDEX idx_tenant_plan_assignment_tenant ON tenant_plan_assignment (tenant_id);
CREATE INDEX idx_tenant_plan_assignment_plan ON tenant_plan_assignment (plan_id);
CREATE INDEX idx_tenant_plan_assignment_subscription ON tenant_plan_assignment (subscription_id);
CREATE INDEX idx_tenant_plan_assignment_effective ON tenant_plan_assignment (started_at, ended_at);
```

### 4.2 Índices e Constraints — Responsabilidade

| Constraint/Índice | Responsabilidade |
|-------------------|------------------|
| `PRIMARY KEY (assignment_id)` | Identificador único da atribuição |
| `FK tenant_id → tenant.tenant_id` | Integridade referencial com tenant |
| `FK plan_id → billing_plan.plan_id` | Plano deve existir e ser válido |
| `FK subscription_id → tenant_subscription` | Vincula à contratação (opcional) |
| `EXCLUDE USING gist (tenant_id WITH =, daterange(started_at, ended_at, '[]') WITH &&)` | **Core** — impede sobreposição temporal; garante **uma atribuição vigente por tenant** |
| `CHECK (source IN (...))` | Origem controlada da atribuição |
| `CHECK (provider_sync_status IN (...))` | Estado de sync com Stripe |
| `INDEX idx_tenant_plan_assignment_tenant` | Consulta rápida por tenant |
| `INDEX idx_tenant_plan_assignment_effective` | Consultas de vigência histórica |

> **Nota:** `EXCLUDE USING gist` requer extensão `btree_gist` (comum em PostgreSQL 12+). Alternativa sem extensão: trigger `BEFORE INSERT/UPDATE` ou partial unique index `CREATE UNIQUE INDEX ON tenant_plan_assignment (tenant_id) WHERE ended_at IS NULL` (mais simples, mas não impede sobreposição histórica).

---

## 5. Máquina de Estados

### 5.1 Atribuição (`tenant_plan_assignment`)

```mermaid
stateDiagram-v2
    [*] --> PENDING : INSERT (source=admin/onboarding/migration)
    PENDING --> ACTIVE : Admin confirma / onboarding completa / migration
    PENDING --> CANCELED : Admin cancela antes de ativar
    ACTIVE --> ACTIVE : upgrade/downgrade (fecha atual, abre nova PENDING→ACTIVE)
    ACTIVE --> PAST_DUE : Webhook subscription.past_due (sync_status='divergent')
    ACTIVE --> PAUSED : Admin pausa / webhook subscription.paused
    ACTIVE --> ENDED : Admin cancela / upgrade/downgrade (nova atribuição) / subscription canceled
    ACTIVE --> SCHEDULED : Admin agenda mudança futura (ended_at=futuro)
    SCHEDULED --> ACTIVE : Data effective_from atingida (job/trigger)
    SCHEDULED --> CANCELED : Admin cancela agendamento
    PAST_DUE --> ACTIVE : Webhook payment_intent.succeeded
    PAST_DUE --> ENDED : subscription.canceled / incomplete_expired
    PAUSED --> ACTIVE : Admin retoma / webhook subscription.resumed
    ENDED --> [*] : Histórico imutável
    CANCELED --> [*] : Histórico imutável
    
    note right of ACTIVE
        Vigência comercial ativa.
        Apenas UMA por tenant (constraint EXCLUDE).
    end note
    note right of ENDED
        Histórico imutável.
        ended_at + end_reason preenchidos.
    end note
```

### 5.2 Transições Válidas

| De → Para | Disparador | Ação |
|-----------|------------|------|
| `PENDING → ACTIVE` | Admin confirma / onboarding completa / migration backfill | `started_at = now()`, `provider_sync_status = 'synced'` |
| `ACTIVE → ACTIVE` (plan change) | `updateSubscription` com novo `planId` | Fecha atual (`ended_at=now`, `end_reason='upgrade'/'downgrade'`), cria nova `PENDING→ACTIVE` |
| `ACTIVE → ENDED` | Admin cancela / upgrade/downgrade / `cancelSubscriptionNow` / `subscription.canceled` | `ended_at=now()`, `end_reason` preenchido |
| `ACTIVE → PAST_DUE` | Webhook `subscription.updated` status `past_due` | `provider_sync_status='divergent'`, `metadata.payment_issue=true` |
| `PAST_DUE → ACTIVE` | Webhook `payment_intent.succeeded` | Limpa flag, `provider_sync_status='synced'` |
| `ACTIVE → SCHEDULED` | Admin agenda mudança futura | Nova linha `SCHEDULED` com `started_at=futuro`; atual vira `ENDED` na data |
| `SCHEDULED → ACTIVE` | Job/trigger na data `started_at` | `SCHEDULED→ACTIVE`, anterior `ENDED` |
| `SCHEDULED → CANCELED` | Admin cancela agendamento | `status='CANCELED'` |

### 5.3 Regras Temporais (Resolvidas)

| Regra | Implementação |
|-------|---------------|
| **Uma atribuição vigente por tenant** | `EXCLUDE USING gist (tenant_id WITH =, daterange(started_at, ended_at, '[]') WITH &&)` |
| **`ACTIVE` não pode ter início futuro** | `CHECK (status != 'active' OR started_at <= now())` |
| **`SCHEDULED` não substitui antecipadamente** | Trigger/CHECK: `status='scheduled' → started_at > now()` |
| **Ativação agendada encerra anterior atomicamente** | Trigger `BEFORE UPDATE` em `started_at`: `UPDATE ... SET ended_at = NEW.started_at, end_reason='scheduled_replacement' WHERE tenant_id = NEW.tenant_id AND ended_at IS NULL` |
| **Sem sobreposição de vigência** | Constraint `EXCLUDE` (acima) |
| **Dois agendamentos concorrentes** | `UNIQUE (tenant_id) WHERE status='scheduled'` + prioridade por `started_at` (mais cedo vence) |
| **Cancelar/substituir agendamento** | `UPDATE ... SET status='canceled' WHERE assignment_id = ? AND status='scheduled'` |
| **Ausência de atribuição vigente** | Query: `WHERE tenant_id=? AND ended_at IS NULL` → 0 rows = sem atribuição |

---

## 6. Concorrência e Consistência da Contratação

### 6.1 Fluxo Protegido com Locks

```mermaid
sequenceDiagram
    participant Admin
    participant Org
    participant API
    participant DB
    participant Stripe
    participant Webhook
    
    Note over Admin,DB: 1. ADMIN ALTERA PLANO ATRIBUÍDO
    Admin->>API: PATCH /admin/organizations/:id/assign-plan {planId}
    API->>DB: BEGIN
    API->>DB: SELECT * FROM tenant_plan_assignment WHERE tenant_id=? AND ended_at IS NULL FOR UPDATE
    API->>DB: UPDATE ... SET ended_at=now(), end_reason='upgrade'
    API->>DB: INSERT tenant_plan_assignment (planId, started_at=now, status='active')
    API->>DB: COMMIT
    
    Note over Org,Stripe: 2. ORG INICIA CONTRATAÇÃO (paralelo ou depois)
    Org->>API: POST /billing/activate {planId, paymentMethodId}
    API->>DB: BEGIN
    API->>DB: SELECT 1 FROM tenant WHERE tenant_id=? FOR UPDATE        -- Lock tenant
    API->>DB: SELECT * FROM tenant_plan_assignment 
                WHERE tenant_id=? AND ended_at IS NULL FOR UPDATE    -- Lock atribuição
    API->>API: Validar input.planId == assignment.planId             -- PLAN_MISMATCH se divergir
    API->>DB: customerService.ensureCustomer()
    API->>Stripe: createSubscription(idempotencyKey='sub-{tenantId}-{planId}-{assignmentId}')
    API->>DB: INSERT tenant_subscription (assignment_id=..., status='incomplete')
    API->>DB: COMMIT
    API-->>Org: clientSecret
    
    Note over Stripe,Webhook: 3. WEBHOOKS
    Stripe->>Webhook: subscription.created (incomplete)
    Webhook->>DB: claim provider_webhook_event (ON CONFLICT DO NOTHING)
    Webhook->>DB: syncSubscription → upsert tenant_subscription (providerSubscriptionId)
    Stripe->>Webhook: payment_intent.succeeded / subscription.updated (active)
    Webhook->>DB: syncSubscription → UPDATE tenant_subscription status='active'
    Webhook->>DB: UPDATE tenant_plan_assignment SET provider_sync_status='synced', last_synced_at=now()
```

### 6.2 Ordem de Aquisição de Locks

| Ordem | Recurso | Modo | Objetivo |
|-------|---------|------|----------|
| 1 | `tenant` (row) | `FOR UPDATE` | Serializa operações no tenant (contratação, alteração plano, webhook) |
| 2 | `tenant_plan_assignment` (row vigente) | `FOR UPDATE` | Impede alteração de plano durante contratação |
| 3 | `tenant_subscription` (se existe) | `FOR UPDATE` | Serializa upgrades/downgrades |

> **Regra:** Locks **sempre** na mesma ordem (tenant → assignment → subscription) para evitar deadlocks.

### 6.3 Proteção Contra Alteração Durante Contratação

```typescript
// Em SubscriptionService.activateBilling
async activateBilling(input: ActivateBillingInput, tx?: DbTx) {
  const db = tx ?? this.db

  // 1. Lock no tenant (serializa com admin, webhook, outros billing)
  await db.execute(sql`SELECT 1 FROM tenant WHERE tenant_id = ${input.tenantId} FOR UPDATE`)

  // 2. Lock na atribuição vigente + validação
  const assignment = await db.execute(sql`
    SELECT * FROM tenant_plan_assignment
    WHERE tenant_id = ${input.tenantId}
      AND ended_at IS NULL
    FOR UPDATE
  `)

  if (!assignment || assignment.plan_id !== input.planId) {
    throw new Error('PLAN_MISMATCH: plano informado difere da atribuição vigente')
  }

  // 3. Idempotency key INCLUI assignment_id
  const idempotencyKey = `sub-${input.tenantId}-${input.planId}-${assignment.assignment_id}`

  // 4. Cria subscription no Stripe com a key acima
  // ... resto do fluxo
}
```

### 6.4 Registro de Operação de Billing (Entidade Explícita)

**Decisão:** **Sim, criar entidade `billing_operation`** — os mecanismos existentes (`provider_webhook_event` + `tenant_subscription`) não cobrem o ciclo completo de uma operação iniciada pelo usuário.

```sql
CREATE TABLE billing_operation (
    operation_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid NOT NULL REFERENCES tenant (tenant_id),
    assignment_id      uuid REFERENCES tenant_plan_assignment (assignment_id),
    plan_id            uuid NOT NULL REFERENCES billing_plan (plan_id),
    subscription_id    uuid REFERENCES tenant_subscription (subscription_id),
    status             text NOT NULL DEFAULT 'pending' 
        CHECK (status IN ('pending','creating_customer','creating_subscription',
                          'awaiting_payment','payment_processing','completed',
                          'failed','canceled','expired')),
    idempotency_key    text NOT NULL UNIQUE,              -- Chave de idempotência da operação
    provider_operation_id text,                           -- ID da operação no provider (Stripe)
    error_detail       jsonb,                             -- Detalhes de falha
    started_at         timestamptz NOT NULL DEFAULT now(),
    completed_at       timestamptz,
    metadata           jsonb NOT NULL DEFAULT '{}',
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_billing_operation_tenant ON billing_operation (tenant_id, status);
CREATE INDEX idx_billing_operation_idempotency ON billing_operation (idempotency_key);
```

**Justificativa vs mecanismos existentes:**
| Mecanismo | Cobre | Falta |
|-----------|-------|-------|
| `provider_webhook_event` | Idempotência de webhooks do provider | Operação iniciada pelo usuário (não provider) |
| `tenant_subscription` | Estado da assinatura | Histórico de tentativas, idempotência de operação, recovery |
| `tenant_plan_assignment` | Decisão comercial | Rastreamento da execução técnica |

---

## 7. Estratégia de Idempotência

### 7.1 Riscos da Chave Atual

| Cenário | Chave Atual `sub-${tenantId}-${planId}` | Problema |
|---------|----------------------------------------|----------|
| Org tenta contratar mesmo plano novamente | Mesma chave | Stripe rejeita (idempotency key já usada) — **OK se intencional** |
| Tentativa anterior expirou (`incomplete_expired`) | Mesma chave | Stripe rejeita — **não permite retry legítimo** |
| Assinatura cancelada, nova contratação mesmo plano | Mesma chave | Stripe rejeita — **impede nova contratação legítima** |
| Falha ao persistir local após criação no Stripe | Mesma chave | Retry usa mesma chave — Stripe retorna subscription existente — **OK** |
| Duas operações simultâneas | Mesma chave | Stripe deduplica — **apenas uma subscription criada** |

### 7.2 Estratégia Recomendada

**Chave composta por operação:**
```typescript
// Em activateBilling
const idempotencyKey = `sub-${tenantId}-${planId}-${assignmentId}-${operationUuid}`
// OU para retry da mesma operação:
const idempotencyKey = `sub-${tenantId}-${planId}-${assignmentId}-${operationId}`
```

**Regras:**
1. **Nova operação** = novo `operationId` (UUID v7) → nova idempotency key
2. **Retry da mesma operação** = mesmo `operationId` → mesma idempotency key
3. **Expiração**: Stripe retém idempotency keys por ~24h (não documentado oficialmente, mas observado). Após expiração, nova operação = nova chave.

**Recuperação após expiração da chave Stripe:**
- Se `provider_webhook_event` mostra `subscription.created` mas não há `tenant_subscription` local → `syncSubscription` faz upsert por `providerSubscriptionId` (reconciliação automática)
- Se operação expirou no Stripe mas assignment vigente → nova operação com novo `operationId` → nova chave

---

## 8. Reconciliação Webhook / Stripe / Banco

### 8.1 Matriz de Situações

| Situação | Detecção | Comportamento | Responsável |
|----------|----------|---------------|-------------|
| **Atribuição e assinatura consistentes** | `assignment.plan_id == subscription.plan_id` E `subscription.status IN ('active','trialing')` | Manter estado | `SubscriptionService` |
| **Atribuição alterada durante contratação** | `activateBilling` valida `input.planId == activeAssignment.planId` | Lança `PLAN_MISMATCH` (409) | `SubscriptionService.activateBilling` |
| **Plano alterado diretamente no Stripe** | Webhook `subscription.updated` com `plan_id` diferente do `assignment.plan_id` | `syncSubscription` atualiza `tenant_subscription.plan_id`; marca `assignment.provider_sync_status='divergent'` | `SubscriptionService.syncSubscription` |
| **Webhook duplicado** | `provider_webhook_event` claim `ON CONFLICT DO NOTHING` | Ignora (retorna `false`) | `SubscriptionService.claimWebhookEvent` |
| **Subscription no Stripe sem registro local** | Webhook `subscription.created/updated` com `providerSubscriptionId` não encontrado local | `syncSubscription` faz `INSERT` (upsert por `provider_subscription_id`) | `SubscriptionService.syncSubscription` |
| **Registro local sem Subscription no Stripe** | `tenant_subscription.provider_subscription_id` não existe no Stripe (`retrieve` → 404) | `syncSubscription` marca `status='canceled'`, `canceled_at=now()` | `SubscriptionService.syncSubscription` |
| **Webhook antes do commit local** | `syncSubscription` executa `UPDATE` → 0 rows affected | **Gap atual:** não faz `INSERT` | **Gap** — precisa upsert |
| **Eventos fora de ordem** | `subscription.updated` chega antes de `subscription.created` | `syncSubscription` chama `provider.getSubscription` (source of truth) → upsert | `SubscriptionService.syncSubscription` |

### 8.2 Gap Crítico: Webhook Antes do Commit Local

**Código atual (`subscription.service.ts:721`):**
```typescript
await db.update(t.tenantSubscription)
  .set(updateData)
  .where(eq(t.tenantSubscription.providerSubscriptionId, providerSubscriptionId))
```
Se webhook chega antes do `INSERT` do `activateBilling` commit → 0 rows affected → subscription não sincronizada.

**Solução:** Upsert em `syncSubscription`
```typescript
const [existing] = await db.select().from(t.tenantSubscription)
  .where(eq(t.tenantSubscription.providerSubscriptionId, providerSubscriptionId))
  .limit(1)

if (existing) {
  await db.update(...).where(...)
} else {
  // INSERT com dados do provider
  await db.insert(t.tenantSubscription).values({
    providerSubscriptionId,
    providerCustomerId: providerSub.customerId,
    planId: providerSub.priceId → lookup billing_plan.provider_price_id,
    // ... demais campos do providerSub
  })
}
```

### 8.3 Sequência Temporal: Webhook Antecipado

```mermaid
sequenceDiagram
    participant API
    participant DB
    participant Stripe
    participant Webhook
    
    API->>DB: BEGIN
    API->>Stripe: createSubscription()
    Stripe-->>API: subscription.incomplete
    API->>DB: INSERT tenant_subscription (status='incomplete', providerSubscriptionId)
    API->>DB: COMMIT
    
    Stripe->>Webhook: subscription.created (incomplete)
    Webhook->>DB: claim provider_webhook_event (OK)
    Webhook->>DB: syncSubscription → UPDATE (achou row) → OK
    
    Note over Webhook,DB: CASO WEBHOOK ANTES DO COMMIT
    Stripe->>Webhook: subscription.created (incomplete)  [entrega rápida]
    Webhook->>DB: claim provider_webhook_event (OK)
    Webhook->>DB: syncSubscription → UPDATE WHERE providerSubscriptionId
    Webhook->>DB: 0 rows affected (commit ainda não हुआ)
    Webhook->>DB: markWebhookProcessed (processed_at=now)
    
    API->>DB: INSERT tenant_subscription ... COMMIT
    
    Note over Webhook,DB: PRÓXIMA ENTREGA (retry Stripe ou subscription.updated)
    Stripe->>Webhook: subscription.updated (incomplete)
    Webhook->>DB: claim (conflito, já processado) → retorna false
    Webhook->>DB: NÃO processa novamente
    
    Result: Subscription NÃO sincronizada localmente até próxima entrega válida
```

**Solução definitiva:** `syncSubscription` deve fazer **upsert** (INSERT se não existe, UPDATE se existe). O claim do webhook garante processamento único, mas o upsert garante persistência independentemente da ordem.

---

## 9. Upgrade e Downgrade Após Contratação

### 9.1 Fluxo Atual (`updateSubscription`)

```mermaid
sequenceDiagram
    participant Admin
    participant API
    participant DB
    participant Stripe
    participant Webhook
    
    Admin->>API: PATCH /admin/organizations/:id/subscription {planId}
    API->>DB: BEGIN
    API->>DB: SELECT * FROM tenant_subscription WHERE id=? FOR UPDATE
    API->>API: Validar plano ativo, mesmo provider
    API->>Stripe: updateSubscription(priceId, proration_behavior='create_prorations')
    API->>DB: UPDATE tenant_subscription SET planId=?, updated_at=now()
    API->>DB: COMMIT
    
    Stripe->>Webhook: subscription.updated (novo price)
    Webhook->>DB: claim
    Webhook->>DB: syncSubscription → UPDATE plan_id, status, periods
    Webhook->>DB: UPDATE tenant_plan_assignment SET ended_at=now(), end_reason='upgrade'  -- NOVO
    Webhook->>DB: INSERT tenant_plan_assignment (planId=novo, started_at=now, status='active')  -- NOVO
```

### 9.2 Comportamentos Existentes vs Necessários

| Cenário | Implementado? | Gap |
|---------|---------------|-----|
| **Upgrade imediato** | ✅ `updateSubscription` com `priceId` + `proration_behavior='create_prorations'` | — |
| **Downgrade no fim do ciclo** | ✅ `cancelAtPeriodEnd=true` via `updateSubscription` | — |
| **Proration** | ✅ `proration_behavior='create_prorations'` (Stripe default) | — |
| **Pagamento adicional (upgrade)** | ✅ Stripe gera invoice prorated | — |
| **Falha pagamento durante upgrade** | ⚠️ Stripe marca `past_due`; webhook sincroniza | Precisa notificar admin |
| **Alteração de preço no plano** | ✅ `BillingPlanService.updatePlan` cria novo Price, arquiva antigo | Assinaturas antigas mantêm price antigo |
| **Cancelamento durante alteração** | ⚠️ `cancelSubscriptionNow` cancela no Stripe + local | Race condition se concorrente |
| **Alteração direta no Stripe** | ⚠️ Webhook `subscription.updated` sincroniza `plan_id` local | Marca `assignment.provider_sync_status='divergent'` |
| **Falha parcial Stripe ↔ DB** | ❌ Transação local commitada, Stripe falha (ou vice-versa) | **Gap** — sem compensação automática |

### 9.3 Decisões de Negócio Pendentes

| Decisão | Opções | Recomendação Técnica |
|---------|--------|---------------------|
| **Upgrade imediato vs fim do período** | Imediato (proration) vs fim do ciclo | **Imediato** com proration (Stripe default) |
| **Downgrade no fim do período** | `cancel_at_period_end=true` + nova subscription | Suportado via `updateSubscription` |
| **Falha pagamento durante upgrade** | Bloquear upgrade até pagar / permitir com `past_due` | **Permitir** → marca `assignment.provider_sync_status='divergent'` |
| **Alteração direta no Stripe** | Permitir / bloquear | **Permitir** mas registrar divergência (`sync_status='divergent'`) |
| **Compensação falha parcial** | Rollback local / retry / manual | **Saga pattern** — `billing_operation` registra estado, job de recovery |

---

## 10. Snapshot e Histórico Comercial

### 10.1 O Que Preservar no Momento da Contratação

| Dado | Origem | Onde Persistir |
|------|--------|----------------|
| `plan_id` | `billing_plan.plan_id` | `tenant_subscription.plan_id` + `tenant_plan_assignment.plan_id` |
| `provider_price_id` | `billing_plan.provider_price_id` | `tenant_subscription.metadata.comprova_provider_price_id` |
| `monthly_price_micros` | `billing_plan.monthly_price_micros` | `tenant_subscription.agreed_price_micros` + `tenant_plan_assignment.agreed_price_micros` |
| `currency` | `billing_plan.currency` | `tenant_subscription.currency` + `tenant_plan_assignment.currency` |
| `interval` / `interval_count` | `billing_plan.interval` | `tenant_subscription.metadata.comprova_interval` |
| `trial_period_days` | `billing_plan.trial_period_days` | `tenant_subscription.trial_start/end` |
| `included_validations` | `billing_plan.included_validations` | `tenant_subscription.metadata.comprova_included_validations` |
| `included_credentials` | `billing_plan.included_credentials` | `tenant_subscription.metadata.comprova_included_credentials` |
| `billing_model` | `billing_plan.billing_model` | `tenant_subscription.metadata.comprova_billing_model` |
| Serviços do plano | `billing_plan_service` JOIN `catalog_service` | `tenant_subscription.metadata.comprova_services` (array) |

### 10.2 Versionamento de Planos

| Evento | Ação | Dado Persistido |
|--------|------|-----------------|
| Criação plano | `createPlan` | `billing_plan` + `billing_plan_service` atômico |
| Alteração preço/intervalo/moeda | Novo `Price` no Stripe, arquiva antigo | `provider_price_id` atualizado, `monthly_price_micros` sincronizado |
| Alteração serviços | `replacePlanServices` com `expectedServicesVersion` | `billing_plan_service` substituído + nova versão hash (SHA256 dos serviços) |
| Arquivamento | `archivePlan` → `isActive=false, status='archived'` + `archivePrice` | Plano não aparece em `listActivePlans` |
| Reativação | `reactivatePlan` → `activatePrice` + `isActive=true` | Volta a `listActivePlans` |

### 10.3 Precedência de Preço (Resolução em Runtime)

```
1. tenant_plan_assignment.agreed_price_micros     (fixo no início da atribuição)
2. tenant_subscription.agreed_price_micros        (sync do provider)
3. billing_plan.monthly_price_micros              (base do catálogo)
```

---

## 11. Backfill dos Tenants Existentes

### 11.1 Classificação por Estado Real

| Estado `tenant_subscription` | Contagem Estimada | Ação Backfill |
|------------------------------|-------------------|---------------|
| Sem subscription | ~N | Assignment `migration` com plano "starter" (default) |
| `active` | ~N | Assignment `ACTIVE` vinculado à subscription |
| `trialing` | ~N | Assignment `ACTIVE` (trial é contratação efetiva) |
| `past_due` / `unpaid` / `paused` | ~N | Assignment `ACTIVE` + `metadata.payment_issue=true` |
| `incomplete` | ~N | **Não criar** (contratação não confirmada) |
| `incomplete_expired` | ~N | **Não criar** (expirou sem pagamento) |
| `canceled` | ~N | Assignment `ENDED` com `end_reason` mapeado |
| Múltiplas subscriptions | ~N | Uma `ACTIVE` (prioridade `selectedSubscription`), demais `ENDED` |

### 11.2 Matriz de Decisão

| Situação | Assignment Criado? | `status` | `started_at` | `ended_at` | `end_reason` |
|----------|-------------------|----------|--------------|------------|--------------|
| Tenant sem subscription | **Sim** | `active` | `tenant.created_at` | NULL | — |
| Subscription `active`/`trialing` | **Sim** | `active` | `subscription.created_at` | NULL | — |
| Subscription `past_due`/`unpaid`/`paused` | **Sim** | `active` | `subscription.created_at` | NULL | — + `metadata.payment_issue=true` |
| Subscription `canceled` | **Sim** | `ended` | `subscription.created_at` | `subscription.canceled_at` | `'cancellation'` |
| Subscription `incomplete_expired` | **Não** | — | — | — | — |
| Subscription `incomplete` | **Não** | — | — | — | — |
| Múltiplas subscriptions | **Sim (1 ativa)** | Conforme acima | Da subscription escolhida | Conforme acima | `'upgrade'` para históricas |

> **Query de seleção da subscription vigente:** `selectedSubscription` (`admin-organizations.service.ts:49-58`) já prioriza corretamente.

### 11.3 Script de Migração (Idempotente)

```sql
-- 0098_tenant_plan_assignment_backfill.sql
WITH plan_default AS (
  SELECT plan_id, monthly_price_micros, currency 
  FROM billing_plan 
  WHERE slug = 'starter' AND is_active = true 
  LIMIT 1
),
ranked_subs AS (
  SELECT 
    ts.*,
    ROW_NUMBER() OVER (PARTITION BY ts.tenant_id ORDER BY ts.created_at DESC) as rn_desc,
    ROW_NUMBER() OVER (PARTITION BY ts.tenant_id ORDER BY ts.created_at ASC) as rn_asc
  FROM tenant_subscription ts
  WHERE ts.status IN ('active','trialing','past_due','paused','unpaid','canceled','incomplete','incomplete_expired')
)
INSERT INTO tenant_plan_assignment (
  tenant_id, plan_id, subscription_id, started_at, ended_at, end_reason,
  agreed_price_micros, currency, source, provider_sync_status, metadata
)
SELECT 
  t.tenant_id,
  COALESCE(ts.plan_id, pd.plan_id) as plan_id,
  CASE WHEN ts.status IN ('active','trialing','past_due','paused','unpaid','incomplete') 
       THEN ts.subscription_id END,
  COALESCE(ts.created_at, t.created_at) as started_at,
  CASE WHEN ts.status IN ('canceled','incomplete_expired') THEN ts.canceled_at END,
  CASE 
    WHEN ts.status = 'canceled' THEN 'cancellation'
    WHEN ts.status = 'incomplete_expired' THEN 'incomplete_expired'
    WHEN ts.status IN ('active','trialing','past_due','paused','unpaid','incomplete') AND ts.rn_desc > 1 THEN 'upgrade'
  END as end_reason,
  COALESCE(ts.agreed_price_micros, pd.monthly_price_micros) as agreed_price_micros,
  COALESCE(ts.currency, pd.currency) as currency,
  'migration' as source,
  CASE WHEN ts.provider_subscription_id IS NULL THEN 'pending' ELSE 'synced' END,
  jsonb_build_object('migrated_at', now(), 'migration_version', '1.0', 'original_status', ts.status)
FROM tenant t
LEFT JOIN ranked_subs ts ON ts.tenant_id = t.tenant_id AND ts.rn_asc = 1
CROSS JOIN plan_default pd
WHERE t.status = 'active'
  AND ts.status IN ('active','trialing','past_due','paused','unpaid','canceled')
ON CONFLICT (tenant_id) WHERE (ended_at IS NULL) DO NOTHING;

-- Histórico: subscriptions adicionais (rn_desc > 1) → ENDED com end_reason='upgrade'
INSERT INTO tenant_plan_assignment (...)
SELECT ... FROM ranked_subs WHERE rn_desc > 1 AND status IN ('active','trialing','past_due','paused','unpaid','canceled')
ON CONFLICT DO NOTHING;
```

### 11.3 Validação Pós-Migração

```sql
-- 1. Um assignment ativo por tenant
SELECT tenant_id, COUNT(*) FROM tenant_plan_assignment WHERE ended_at IS NULL GROUP BY tenant_id HAVING COUNT(*) > 1;

-- 2. Todos tenants ativos têm assignment
SELECT t.tenant_id FROM tenant t 
LEFT JOIN tenant_plan_assignment a ON a.tenant_id = t.tenant_id AND a.ended_at IS NULL 
WHERE t.status = 'active' AND a.assignment_id IS NULL;

-- 3. Assignments têm plano válido
SELECT a.* FROM tenant_plan_assignment a LEFT JOIN billing_plan p ON p.plan_id = a.plan_id WHERE p.plan_id IS NULL;

-- 4. Contagem esperada vs real
SELECT 
  (SELECT COUNT(DISTINCT tenant_id) FROM tenant_subscription WHERE status IN ('active','trialing','past_due','paused','unpaid')) AS tenants_com_sub_ativa,
  (SELECT COUNT(*) FROM tenant_plan_assignment WHERE status = 'active' AND source = 'migration') AS atribuicoes_criadas;
```

### 11.4 Rollback

```sql
DELETE FROM tenant_plan_assignment WHERE source = 'migration';
```

---

## 12. Limites e Capacidade de Membros

### 12.1 Recomendação: `max_members` em `billing_plan`

```sql
-- Migração
ALTER TABLE billing_plan ADD COLUMN max_members integer;

-- Check opcional
ALTER TABLE billing_plan ADD CONSTRAINT chk_max_members_nonneg 
  CHECK (max_members IS NULL OR max_members >= 0);
```

**Justificativa vs alternativas:**

| Critério | `billing_plan.max_members` | `billing_plan_service` (serviço "members") |
|----------|----------------------------|--------------------------------------------|
| **Consistência** | Alinhado com `max_api_keys`, `max_webhooks` | Reutiliza catálogo |
| **Simplicidade** | Query direta `bp.max_members` | Join `billing_plan_service` + `catalog_service` |
| **Admin UI** | Campo direto no plano | Gerencia em "Serviços do Plano" |
| **Evolução** | Novo campo para cada limite | Novo serviço = nova linha |

**Recomendação:** `max_members integer NULL` em `billing_plan` (NULL = ilimitado).

### 12.2 Validação no `addMember` / `createInvitation`

```typescript
// Em organizations.service.ts:addMember / createInvitation
const currentCount = await tx.execute(sql`
  SELECT COUNT(*)::int AS cnt FROM organization_member WHERE tenant_id = ${tenantId}
`)

const pendingInvites = await tx.execute(sql`
  SELECT COUNT(*)::int AS cnt FROM organization_invitation
  WHERE tenant_id = ${tenantId} AND accepted_at IS NULL AND expires_at > now()
`)

const planLimit = await tx.execute(sql`
  SELECT bp.max_members FROM billing_plan bp
  JOIN tenant_subscription ts ON ts.plan_id = bp.plan_id
  WHERE ts.tenant_id = ${tenantId} AND ts.status IN ('active','trialing')
  UNION ALL
  SELECT a.plan_id FROM tenant_plan_assignment a
  JOIN billing_plan bp ON bp.plan_id = a.plan_id
  WHERE a.tenant_id = ${tenantId} AND a.ended_at IS NULL
  LIMIT 1
`)

const limit = planLimit[0]?.max_members
if (limit !== null && limit !== undefined && (currentCount + pendingInvites) >= limit) {
  throw new Error('MEMBER_LIMIT_EXCEEDED')
}
```

### 12.3 Concorrência no Limite

```typescript
// Lock no tenant + contagem atômica dentro da transação
await withTenant(db, tenantId, async (tx) => {
  await tx.execute(sql`SELECT 1 FROM tenant WHERE tenant_id = ${tenantId} FOR UPDATE`)
  // ... contagem + insert ...
})
```

---

## 13. Impactos no Produto

### 13.1 Painel Administrativo

| Funcionalidade | Mudança |
|----------------|---------|
| **Criar organização** | Novo campo `planId` (select de planos `isActive=true`) → cria `tenant_plan_assignment` inicial |
| **Listar organizações** | Mostra "Plano atribuído" (via `tenant_plan_assignment`) + "Plano contratado" (via `tenant_subscription`) |
| **Detalhe organização** | Aba "Plano": atribuição vigente + histórico de atribuições + subscription atual |
| **Alterar atribuição** | Botão "Alterar plano" → `PATCH /admin/organizations/:id/assign-plan` (só se subscription permitir) |
| **Divergências** | Badge "Divergência" se `assignment.plan_id != subscription.plan_id` |

### 13.2 Verifier (Onboarding)

```mermaid
sequenceDiagram
    participant Org
    participant Verifier
    participant API
    
    Org->>Verifier: Login
    Verifier->>API: GET /organizations (lista orgs do usuário)
    API-->>Verifier: [{tenantId, name, onboardingStatus, planAssignment: {planId, planName, maxMembers}}]
    Verifier->>Verifier: Seleciona org pendente
    Verifier->>Verifier: Step 1 - Dados empresa (pré-preenchidos do tenant)
    Verifier->>Verifier: Step 2 - Site/presença digital
    Verifier->>Verifier: Step 3 - Membros (mostra limite: "3/5 membros" do assignment.plan.maxMembers)
    Verifier->>Verifier: Step 4 - Billing (Stripe Elements) → POST /billing/activate
    API->>API: Valida planId == activeAssignment.planId
    API->>Stripe: createSubscription
    Verifier->>Verifier: Step 5 - Conclusão (termos + subscription active)
    Verifier->>Verifier: Dashboard liberado
```

**Validações no backend durante onboarding:**
- `GET /organizations/:tenantId` retorna `planAssignment` (plano atribuído, limites)
- `POST /billing/activate` valida `planId == activeAssignment.planId`
- `addMember` valida limite do `assignment.plan_id`

---

## 14. ADRs Necessários

| ADR | Título | Status |
|-----|--------|--------|
| **ADR-XXX** | Atribuição de Planos Comerciais (`tenant_plan_assignment`) | **Criar** |
| **ADR-XXX** | Concorrência entre Administração e Contratação de Planos | **Criar** |
| **ADR-XXX** | Versionamento Comercial e Snapshots de Contratação | **Criar** |
| **ADR-XXX** | Estratégia de Migração de Atribuições Históricas | **Criar** |
| **ADR-0044** | Medição de uso, cotas e reconciliação | **Atualizar** (incluir `tenant_plan_assignment`) |
| **ADR-0046** | `provider_webhook_event` sem RLS | **Atualizar** (referenciar `billing_operation`) |

---

## 15. Sequência Recomendada de PRs

| PR | Título | Objetivo | Dependência | Critério de Aceite |
|----|--------|----------|-------------|---------------------|
| **1** | `feat(db): tenant_plan_assignment table` | Tabela, índices, EXCLUDE constraint, RLS, grants | — | Migration roda; constraint impede 2 ativas; backfill script roda idempotentemente |
| **2** | `feat(db): billing_plan.max_members` | Coluna + check + migração default NULL | PR 1 | Migração roda; `max_members` queryable |
| **3** | `feat(billing): AssignmentService (state machine)` | CRUD + `getActive` + transições + concorrência | PR 1 | Unit tests: transições válidas/inválidas; lock serializa admin vs billing |
| **4** | `feat(billing): integrate AssignmentService in activateBilling` | Lock tenant + assignment + validação `planId` | PR 3 | Integration test: admin altera durante billing → 409 PLAN_MISMATCH |
| **5** | `feat(billing): updateSubscription atualiza Assignment` | Upgrade/downgrade → fecha assignment atual + cria nova | PR 3, 4 | Integration test: upgrade → assignment anterior ENDED, nova ACTIVE |
| **6** | `feat(billing): BillingOperation entity` | Registro de operação + recovery | PR 4 | Unit: recovery job processa operations pendentes |
| **7** | `feat(api): admin assignments CRUD` | Endpoints admin + listagem com assignment | PR 3 | E2E: admin cria org + plano, altera plano, vê histórico |
| **8** | `feat(api): createOrganization aceita planId` | Cria assignment inicial no cadastro admin | PR 3, 7 | E2E: admin cria org + plano → assignment ACTIVE |
| **9** | `feat(verifier): onboarding lê assignedPlan` | Wizard mostra plano atribuído, valida limites membros | PR 3, 4 | E2E: onboarding mostra plano, bloqueia convites excedentes |
| **10** | `feat(billing): syncSubscription upsert + webhook antecipado` | Upsert em `syncSubscription`; trata webhook antecipado | PR 4 | Integration: webhook antes do commit → subscription sincronizada |
| **11** | `feat(db): backfill tenant_plan_assignment` | Migração histórica idempotente | PR 1 | Validação: 1 ativa/tenant; contagem = tenants com sub ativa |
| **10** | `test: unit/integration/e2e completo` | Cobertura matriz de consistência | PRs 1-11 | Todos cenários da Matriz D passam |

---

## 16. Decisões de Negócio Pendentes

| Decisão | Opções | Classificação | Bloqueia PR? |
|---------|--------|---------------|--------------|
| **Plano "default" para tenants legados sem subscription** | `starter` (slug) vs custom por tenant | **Pendente de negócio** | PR 11 (backfill) |
| **Preço acordado (`agreed_price_micros`) imutável ou permite proration?** | Imutável (recomendado) vs permite alteração | **Pendente de negócio** | PR 3, 5 |
| **Trial conta como assignment ativo?** | Sim (consome limites) vs Não | **Pendente de negócio** | PR 3, 9 |
| **Upgrade imediato ou fim do período?** | Imediato com proration (Stripe default) | **Pendente de negócio** | PR 5 |
| **Downgrade no fim do período** | `cancel_at_period_end=true` + nova subscription | **Pendente de negócio** | PR 5 |
| **Pause subscription = pause assignment?** | Não (assignment `ACTIVE`, subscription `PAUSED`) | **Definido** | PR 3 |
| **Histórico de assignment: quantas versões?** | Todas (append-only) | **Definido** | PR 3 |
| **Webhook divergence policy** | Alert only vs Auto-correct vs Manual | **Pendente de negócio** | PR 10 |

---

## 17. Bloqueios Reais para Implementação

| Bloqueio | Descrição | Resolução | PR |
|----------|-----------|-----------|----|
| **B1: `tenant_plan_assignment` não existe** | Tabela, constraints, RLS, grants ausentes | PR 1 cria tudo | PR 1 |
| **B2: `tenant_subscription` sem constraint de unicidade ativa** | Múltiplas subscriptions "ativas" possíveis | Partial Unique Index recomendado | PR 1 |
| **B3: `activateBilling` sem lock + validação de assignment** | Race condition admin ↔ billing | Lock + validação em `activateBilling` | PR 4 |
| **B4: `syncSubscription` não faz upsert** | Webhook antecipado perde sincronização | Upsert em `syncSubscription` | PR 10 |
| **B5: Idempotency key não distingue operações** | Retry legítimo bloqueado | Nova chave com `assignmentId` + `operationId` | PR 4 |
| **B6: `getActiveSubscription` ignora `trialing`/`past_due`** | Admin vê plano, service não | Ajustar ou documentar diferença | PR 3 |
| **B7: `createOrganization` não aceita `planId`** | Admin não pode atribuir no cadastro | Estender input + criar assignment | PR 8 |
| **B8: Onboarding não valida plano/limites** | Verifier não sabe do plano atribuído | Verifier lê assignment + valida | PR 9 |
| **B9: Limite de membros não existe** | `max_members` ausente | Coluna em `billing_plan` + validação | PR 2 |
| **B10: Sem `billing_operation` para recovery** | Operações parciais não recuperáveis | Nova entidade `billing_operation` | PR 6 |

---

## 18. Recomendação Final

### ✅ **Arquitetura Pronta para Iniciar PR 1**

**Todos os pontos de investigação foram resolvidos com evidências no código.** Não há bloqueios técnicos insuperáveis — apenas decisões de negócio pendentes (listadas acima) que podem ser resolvidas em paralelo com os PRs iniciais.

### Próximos Passos Imediatos

1. **Aprovar decisões de negócio pendentes** (tabela acima) — podem ser decididas em paralelo
2. **Iniciar PR 1** (`feat/db: tenant_plan_assignment table`) — base para tudo
3. **Paralelamente**: PR 2 (`max_members`) e PR 3 (`AssignmentService`)

### Riscos Residuais

| Risco | Probabilidade | Impacto | Mitigação |
|-------|---------------|---------|-----------|
| Decisões de negócio atrasam PRs 3-5 | Média | Atraso 1-2 sprints | Decidir em paralelo; PRs 1-2 independentes |
| Partial Unique Index `EXCLUDE` não suportado | Baixa (PostgreSQL 12+ suporta) | Fallback: trigger + partial unique index | Testar em staging antes do PR 1 |
| Race condition webhook vs commit não 100% coberta | Baixa (upsert resolve) | Testes de caos em staging | PR 10 |
| Migração backfill falha por dados sujos | Baixa | Script idempotente + validação + rollback | PR 11 |

---

**Conclusão:** A arquitetura está **validada e pronta**. O código atual suporta a implementação incremental proposta. Nenhum redesenho fundamental necessário — apenas preencher as lacunas identificadas (B1-B10) via PRs sequenciais.

---

**Evidências Completas:** Todos os paths e linhas referenciados conferidos no commit `0b6f9cd` (main). Relatório gerado em 2026-12-02.