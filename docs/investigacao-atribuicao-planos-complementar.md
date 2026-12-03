# Investigação Complementar: Atribuição de Planos Comerciais a Organizações

**Data:** 2026-12-02  
**Branch:** `main` (commit `0b6f9cd`)  
**Escopo:** Leitura estrita — nenhuma alteração de código, schemas, migrations, banco de dados, configurações ou ADRs.

---

## A. Resumo Executivo

### A.1. A modelagem `tenant_plan_assignment` continua recomendada?

**Sim.** A investigação confirmou que uma tabela independente `tenant_plan_assignment` é a arquitetura correta para separar:
- **Plano atribuído** — decisão comercial do administrador (existe independentemente de Stripe)
- **Plano contratado** — registrado em `tenant_subscription`, associado à contratação no Stripe

### A.2. Problemas encontrados e decisões pendentes

| Problema | Decisão necessária |
|----------|-------------------|
| **Unicidade da atribuição vigente** | Índice único parcial `WHERE status = 'active'` em `tenant_id` garante uma atribuição ativa por tenant |
| **Histórico e estados** | Quatro estados: `active`, `superseded`, `canceled`, `scheduled` — sem campo redundante |
| **Operações de sistema** | `assigned_by_admin_id` como `text` (não FK) permite `'system-migration'`, `'system-webhook'` etc. |
| **Concorrência atribuição vs billing** | Lock em `tenant` no início de `activateBilling` + validação de versão da atribuição |
| **Webhook antes da persistência** | `provider_webhook_event` claim idempotente já resolve; `syncSubscription` faz upsert |
| **Migração de orgs existentes** | Matriz de decisão por estado de `tenant_subscription` (ver seção G) |
| **Limite de membros** | Recomendado como serviço no catálogo (`billing_plan_service` com `service_id` = 'members') |

### A.3. Decisões de negócio pendentes

1. **Preço do plano "Members"**: Qual o preço base e preço por membro adicional?
2. **Membros em trial**: O trial do plano cobre membros ou membros são à parte?
3. **Convites pendentes contam no limite?**: Sim (para evitar race condition), mas expirados não.
4. **Downgrade com membros excedentes**: Bloquear até remover excedentes ou permitir grace period?
5. **Owner conta no limite?**: Sim — `organization_member` já inclui owner.

---

## B. Modelagem Final Proposta

### B.1. Entidades

```sql
-- 1. Tabela de atribuição de planos (nova)
CREATE TABLE tenant_plan_assignment (
    assignment_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid NOT NULL REFERENCES tenant(tenant_id),
    plan_id            uuid NOT NULL REFERENCES billing_plan(id),
    assigned_by_admin_id text NOT NULL,                    -- NÃO FK; aceita 'system-migration', 'system-webhook'
    assigned_at        timestamptz NOT NULL DEFAULT now(),
    effective_from     timestamptz NOT NULL DEFAULT now(),
    effective_until    timestamptz,                        -- NULL = vigente indefinidamente
    status             text NOT NULL DEFAULT 'active'      -- active | superseded | canceled | scheduled
        CHECK (status IN ('active','superseded','canceled','scheduled')),
    change_reason      text,                               -- motivo da alteração (auditoria)
    metadata           jsonb NOT NULL DEFAULT '{}',
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now(),

    -- Constraint: apenas uma atribuição ATIVA por tenant
    CONSTRAINT uq_tenant_active_assignment
        UNIQUE (tenant_id) WHERE (status = 'active')
);

CREATE INDEX idx_tenant_plan_assignment_tenant ON tenant_plan_assignment (tenant_id);
CREATE INDEX idx_tenant_plan_assignment_effective ON tenant_plan_assignment (effective_from);
```

```sql
-- 2. Adição de limite de membros como serviço do catálogo
-- Requer service_id = 'members' em catalog_service
-- billing_plan_service já suporta included_quantity e max_usage
```

```sql
-- 3. Migração: popular tenant_plan_assignment a partir de tenant_subscription
-- Ver seção G para matriz de decisão detalhada
```

### B.2. Relacionamentos

| Entidade | Relacionamento |
|----------|----------------|
| `tenant_plan_assignment.tenant_id` | → `tenant.tenant_id` (N:1) |
| `tenant_plan_assignment.plan_id` | → `billing_plan.id` (N:1) |
| `tenant_plan_assignment.assigned_by_admin_id` | → `admin_user.id` (lógico, não FK) |

### B.3. Estados da Atribuição

| Estado | Significado | Transições Permitidas |
|--------|-------------|----------------------|
| `active` | Atribuição vigente | → `superseded` (nova atribuição), `canceled` (cancelamento), `scheduled` (agendamento futuro) |
| `superseded` | Substituída por outra atribuição | — (terminal) |
| `canceled` | Cancelada sem substituição | — (terminal) |
| `scheduled` | Agendada para futuro (`effective_from` > now) | → `active` (quando `effective_from` chega), `canceled` |

**Regra de integridade:** Apenas **uma** atribuição com `status = 'active'` por `tenant_id` (garantida por índice único parcial).

### B.3. Regras de Vigência

1. **Atribuição vigente** = linha com `status = 'active'` E `effective_from <= now()` E (`effective_until IS NULL` OR `effective_until > now()`)
2. **Consulta da atribuição vigente:**
   ```sql
   SELECT * FROM tenant_plan_assignment
   WHERE tenant_id = $1
     AND status = 'active'
     AND effective_from <= now()
     AND (effective_until IS NULL OR effective_until > now())
   LIMIT 1;
   ```
3. **Alteração imediata:** Nova linha `active` com `effective_from = now()`; anterior vira `superseded` com `effective_until = now()`.
4. **Agendamento futuro:** Nova linha `scheduled` com `effective_from` futuro; quando chegar a data, job ou trigger muda para `active` e anterior vira `superseded`.

---

## C. Máquina de Estados

### C.1. Ciclo de Vida da Atribuição de Plano

```mermaid
stateDiagram-v2
    [*] --> active: Admin atribui plano
    active --> superseded: Nova atribuição (imediata)
    active --> canceled: Admin cancela sem substituição
    active --> scheduled: Agendamento futuro
    scheduled --> active: Data effective_from atingida
    scheduled --> canceled: Cancelado antes da data
    active --> superseded: Nova atribuição imediata
    superseded --> [*]
    canceled --> [*]
```

### C.2. Ciclo de Vida da Contratação (Subscription)

```mermaid
stateDiagram-v2
    [*] --> incomplete: activateBilling() cria no Stripe
    incomplete --> trialing: trial_period_days > 0
    incomplete --> active: Pagamento confirmado
    incomplete --> incomplete_expired: Expirou sem pagamento
    trialing --> active: Trial acabou, pagamento OK
    trialing --> incomplete_expired: Pagamento falhou no fim do trial
    active --> past_due: Pagamento recorrente falhou
    past_due --> active: Pagamento recuperado
    past_due --> canceled: Não recuperou no grace period
    active --> paused: Admin pausa / pause_collection
    paused --> active: Admin retoma
    active --> canceled: Admin cancela (imediato ou fim do período)
    canceled --> [*]
    incomplete_expired --> [*]
```

### C.3. Alteração Administrativa de Plano (Upgrade/Downgrade)

```mermaid
stateDiagram-v2
    [*] --> Solicitado: Admin escolhe novo plano
    Solicitado --> Validado: Plano existe, is_active, mesmo provider
    Validado --> EmProcessamento: updateSubscription(planId)
    EmProcessamento --> AplicadoNoProvider: Stripe updateSubscription(priceId)
    AplicadoNoProvider --> AtualizadoLocal: syncSubscription (webhook ou poll)
    AtualizadoLocal --> AtribuicaoAtualizada: tenant_plan_assignment superseded + nova active
    AtribuicaoAtualizada --> [*]
    EmProcessamento --> Falha: Erro no provider
    Falha --> Solicitado: Retry ou rollback manual
```

### C.4. Sincronização Atribuição ↔ Subscription ↔ Webhook

```mermaid
sequenceDiagram
    participant Admin
    participant API
    participant Stripe
    participant Webhook
    participant DB

    Admin->>API: POST /admin/organizations/:id/assign-plan {planId}
    API->>DB: INSERT tenant_plan_assignment (active, effective_from=now)
    API->>API: UPDATE anterior SET status=superseded, effective_until=now
    API-->>Admin: 201 Created

    Note over Admin,DB: ... tempos depois ...

    Admin->>API: POST /organizations/:id/billing {planId, paymentMethodId}
    API->>API: Lock tenant (SELECT ... FOR UPDATE)
    API->>API: Valida planId === getActivePlanAssignment(tenantId)
    API->>Stripe: createSubscription(planId, paymentBehavior=allow_incomplete)
    Stripe-->>API: subscription.incomplete + latest_invoice.payment_intent
    API->>DB: INSERT tenant_subscription (status=incomplete, providerSubscriptionId)
    API-->>Admin: clientSecret para 3DS

    Stripe->>Webhook: subscription.created (incomplete)
    Webhook->>DB: claim provider_webhook_event
    Webhook->>DB: syncSubscription -> UPDATE tenant_subscription SET status=incomplete
    Webhook->>DB: markWebhookProcessed

    Note over Admin,DB: ... 3DS concluído ...

    Stripe->>Webhook: payment_intent.succeeded
    Webhook->>DB: syncPayment
    Stripe->>Webhook: subscription.updated (active)
    Webhook->>DB: syncSubscription -> UPDATE tenant_subscription SET status=active
```

---

## D. Matriz de Consistência

| Situação | Plano Atribuído (`tenant_plan_assignment`) | Plano Contratado (`tenant_subscription`) | Operação Permitida | Responsável | Comportamento Esperado |
|----------|---------------------------------------------|------------------------------------------|-------------------|-------------|------------------------|
| **Sem assinatura** | `active` (ex.: Basic) | — | Atribuir/alterar plano, iniciar billing | Admin / Usuário | Wizard exibe plano atribuído; `activateBilling` valida match |
| **Onboarding pendente** | `active` | — | Concluir onboarding, iniciar billing | Usuário | `completeOnboarding` não exige subscription |
| **Billing em andamento** | `active` (Basic) | `incomplete` (Basic) | Aguardar 3DS/pagamento | Usuário / Stripe | Webhook `subscription.created` sincroniza; `payment_intent.succeeded` → `active` |
| **Subscription `incomplete`** | `active` (Basic) | `incomplete` (Basic) | Aguardar pagamento / cancelar | Usuário | Expira em 23h (Stripe) → `incomplete_expired` |
| **Subscription `trialing`** | `active` (Basic) | `trialing` (Basic) | Usar serviço, cancelar trial | Usuário | Limites do plano vigente; fim do trial → `active` ou `incomplete_expired` |
| **Subscription `active`** | `active` (Basic) | `active` (Basic) | Usar serviço, upgrade/downgrade | Usuário / Admin | Limites do plano vigente; invoices gerados |
| **Subscription `past_due`** | `active` (Basic) | `past_due` (Basic) | Recuperar pagamento | Usuário / Stripe | Grace period Stripe; webhook `invoice.payment_failed` → `past_due` |
| **Subscription `canceled`** | `active` (Basic) / `canceled` | `canceled` (Basic) | Reativar (nova subscription) | Admin / Usuário | Atribuição pode permanecer `active` para novo billing |
| **Subscription `paused`** | `active` (Basic) | `paused` (Basic) | Retomar | Admin | `pause_collection` no Stripe; limites preservados |
| **Upgrade pendente** | `scheduled` (Premium, futuro) | `active` (Basic) | Aguardar data / cancelar agendamento | Admin | Na data, job muda `scheduled→active` e `active→superseded` |
| **Upgrade em andamento** | `active` (Premium) | `active` (Basic) → `active` (Premium) | `updateSubscription(planId=Premium)` | Admin | Stripe `proration_behavior=create_prorations`; webhook sincroniza |
| **Downgrade fim de ciclo** | `active` (Basic) | `active` (Premium) `cancel_at_period_end=true` | `updateSubscription(cancelAtPeriodEnd=true)` | Admin | Fim do ciclo → `canceled`; novo billing com Basic |
| **Divergência (admin alterou durante billing)** | `active` (Premium) | `incomplete` (Basic) | **Bloqueado** | Sistema | `activateBilling` valida `planId === activeAssignment.planId`; erro `PLAN_MISMATCH` |

---

## E. Estratégia de Concorrência

### E.1. Duas atribuições vigentes

**Prevenção:** Índice único parcial `UNIQUE (tenant_id) WHERE (status = 'active')` — garante atomicidade no banco.

### E.2. Alteração administrativa durante `activateBilling`

```typescript
// Em SubscriptionService.activateBilling
async activateBilling(input: ActivateBillingInput, tx?: DbTx) {
  const db = tx ?? this.db

  // 1. Lock no tenant para serializar com alterações de atribuição
  await db.execute(sql`SELECT 1 FROM tenant WHERE tenant_id = ${input.tenantId} FOR UPDATE`)

  // 2. Buscar atribuição vigente COM lock (SELECT FOR UPDATE na assignment)
  const assignment = await db.execute(sql`
    SELECT * FROM tenant_plan_assignment
    WHERE tenant_id = ${input.tenantId}
      AND status = 'active'
      AND effective_from <= now()
      AND (effective_until IS NULL OR effective_until > now())
    FOR UPDATE
  `)

  // 3. Validar match
  if (!assignment || assignment.plan_id !== input.planId) {
    throw new Error('PLAN_MISMATCH: plano informado difere da atribuição vigente')
  }

  // 4. Prosseguir com criação de subscription...
}
```

### E.3. Requisições duplicadas de atribuição

- Índice único parcial prevê duplicata de `active` por tenant.
- `activateBilling` usa `idempotencyKey: sub-${tenantId}-${planId}` no Stripe.
- Webhook claim em `provider_webhook_event` (ON CONFLICT DO NOTHING + retry logic) garante processamento único.

### E.4. Webhook chegando antes da persistência local

- `provider_webhook_event` claim usa `INSERT ... ON CONFLICT DO NOTHING` dentro da transação.
- Se webhook `subscription.created` chega antes do `INSERT tenant_subscription` commit:
  1. Webhook processa, faz `syncSubscription` → `UPDATE tenant_subscription` (0 linhas afetadas)
  2. Transação do `activateBilling` faz commit do `INSERT`
  3. Próxima entrega do webhook (retry Stripe) ou `subscription.updated` sincroniza corretamente
- `syncSubscription` faz upsert por `providerSubscriptionId` (único).

### E.5. Divergência Stripe ↔ PostgreSQL

| Cenário | Mitigação |
|---------|-----------|
| Stripe cria subscription, INSERT local falha | Rollback PG remove claim do webhook; Stripe reenvia; `syncSubscription` faz upsert |
| Webhook processado, PG crash antes de commit | Claim revertido; próxima entrega reprocessa |
| `subscription.updated` antes de `subscription.created` | `syncSubscription` usa `getSubscription` do Stripe (source of truth) e faz upsert local |
| Admin altera plano no Stripe direto | Webhook `subscription.updated` sincroniza; `tenant_plan_assignment` não é alterado automaticamente (precisa ação admin) |

---

## F. Política de Versionamento Comercial

### F.1. O que é preservado no momento da contratação

| Campo | Origem | Onde fica salvo |
|-------|--------|-----------------|
| `plan_id` | `billing_plan.id` | `tenant_subscription.plan_id` |
| `provider_price_id` | `billing_plan.provider_price_id` | `tenant_subscription.metadata.comprova_plan_price_id` (snapshot) |
| `monthly_price_micros` | `billing_plan.monthly_price_micros` | `tenant_subscription.agreed_price_micros` |
| `currency` | `billing_plan.currency` | `tenant_subscription.currency` |
| `interval` / `interval_count` | `billing_plan.interval` | `tenant_subscription.metadata.comprova_interval` |
| `trial_period_days` | `billing_plan.trial_period_days` | `tenant_subscription.trial_start` / `trial_end` |
| `included_validations` | `billing_plan.included_validations` | `tenant_subscription.metadata.comprova_included_validations` |
| `included_credentials` | `billing_plan.included_credentials` | `tenant_subscription.metadata.comprova_included_credentials` |
| `billing_model` | `billing_plan.billing_model` | `tenant_subscription.metadata.comprova_billing_model` |
| Serviços do plano | `billing_plan_service` | `tenant_subscription.metadata.comprova_services` (array de `{service_id, included_quantity, max_usage}`) |

**Regra:** Uma vez criada a `tenant_subscription`, esses valores **não mudam** automaticamente se o admin editar o `billing_plan`. Alterações requerem `updateSubscription` (upgrade/downgrade controlado).

### F.2. Histórico de alterações de plano

| Evento | Onde registrado |
|--------|-----------------|
| Atribuição comercial criada/alterada | `tenant_plan_assignment` (histórico completo com `assigned_by_admin_id`, `change_reason`, `effective_from`) |
| Subscription criada | `tenant_subscription` (snapshot comercial em `metadata` + `agreed_price_micros`) |
| Upgrade/downgrade executado | Nova linha em `tenant_subscription`? **Não** — atualiza a existente; histórico via `tenant_plan_assignment` + `tenant_subscription.updated_at` |
| Plano arquivado | `billing_plan.status = 'archived'`; `is_active = false`; assinaturas existentes continuam |
| Preço alterado no plano | Novo `provider_price_id` criado no Stripe; `billing_plan.provider_price_id` atualizado; assinaturas antigas mantêm `provider_price_id` antigo |

### F.3. Auditoria de condições comerciais

Para reconstruir as condições de um contrato em qualquer momento:

```sql
-- Condições no momento da contratação (snapshot)
SELECT 
  ts.agreed_price_micros,
  ts.currency,
  ts.metadata->>'comprova_plan_price_id' AS provider_price_id_at_signup,
  ts.metadata->>'comprova_included_validations' AS included_validations_at_signup,
  ts.metadata->>'comprova_services' AS services_at_signup
FROM tenant_subscription ts
WHERE ts.tenant_id = $1 AND ts.id = $2;

-- Histórico de atribuições comerciais
SELECT 
  tpa.plan_id,
  bp.name AS plan_name,
  tpa.status,
  tpa.assigned_by_admin_id,
  tpa.change_reason,
  tpa.effective_from,
  tpa.effective_until
FROM tenant_plan_assignment tpa
JOIN billing_plan bp ON bp.id = tpa.plan_id
WHERE tpa.tenant_id = $1
ORDER BY tpa.effective_from DESC;
```

---

## G. Estratégia de Migração (Backfill)

### G.1. Matriz de Decisão por Estado de `tenant_subscription`

| Estado `tenant_subscription` | Ação no Backfill | `tenant_plan_assignment` Criada? | `status` | `effective_from` | Observação |
|------------------------------|------------------|----------------------------------|----------|------------------|------------|
| `active` | Usar `plan_id` da subscription mais recente ativa | **Sim** | `active` | `subscription.created_at` | Atribuição vigente |
| `trialing` | Usar `plan_id` | **Sim** | `active` | `subscription.created_at` | Trial é contratação efetiva |
| `past_due` | Usar `plan_id` da subscription ativa | **Sim** | `active` | `subscription.created_at` | Contratação existe, apenas pagamento atrasado |
| `incomplete` | **Não criar** (ou criar `canceled`) | **Não** (ou `canceled`) | — | — | Contratação não confirmada; aguarda pagamento |
| `unpaid` | Usar `plan_id` | **Sim** | `active` | `subscription.created_at` | Contratação existe, cobrança falhou |
| `paused` | Usar `plan_id` | **Sim** | `active` | `subscription.created_at` | Contratação existe, apenas pausa de cobrança |
| `canceled` | Usar `plan_id` da **última** subscription ativa/trialing | **Sim** | `canceled` | `subscription.canceled_at` | Preserva histórico comercial |
| `incomplete_expired` | **Não criar** | **Não** | — | — | Expirou sem pagamento; não houve contratação |
| Sem assinatura | **Não criar** | **Não** | — | — | Org sem plano atribuído |
| Múltiplas assinaturas históricas | Usar a **mais recente** com status IN (`active`, `trialing`, `past_due`, `unpaid`, `paused`) ordenada por `created_at DESC` | **Sim (1)** | Conforme acima | Da subscription escolhida | Query `selectedSubscription` já prioriza corretamente |

### G.2. Requisitos da Migração

| Requisito | Como atender |
|-----------|-------------|
| **Idempotente** | `INSERT ... ON CONFLICT (tenant_id) WHERE (status = 'active') DO NOTHING` — roda múltiplas vezes sem duplicar |
| **Validação prévia** | `SELECT COUNT(*) FROM tenant_plan_assignment` antes/depois; comparar com contagem de tenants com subscription ativa |
| **Rollback** | `DELETE FROM tenant_plan_assignment WHERE assigned_by_admin_id = 'system-migration'` |
| **Não criar Customer/Subscription** | Migração só lê `tenant_subscription` e escreve `tenant_plan_assignment` |
| **Não alterar billing** | Zero escrita em `tenant_subscription`, `invoice`, `payment`, Stripe |
| **Preservar limites/quotas** | `tenant.monthly_quota` inalterado; fallback de `getQuota` para `assignedPlan` virá depois (PR separado) |

### G.3. Script de Migração (Conceitual)

```sql
-- 0098_tenant_plan_assignment_backfill.sql
WITH latest_sub AS (
  SELECT DISTINCT ON (ts.tenant_id)
    ts.tenant_id,
    ts.plan_id,
    ts.created_at,
    ts.canceled_at,
    ts.status
  FROM tenant_subscription ts
  WHERE ts.status IN ('active','trialing','past_due','unpaid','paused','canceled')
  ORDER BY ts.tenant_id, 
    CASE ts.status 
      WHEN 'active' THEN 1 WHEN 'trialing' THEN 2 WHEN 'past_due' THEN 3 
      WHEN 'unpaid' THEN 4 WHEN 'paused' THEN 5 WHEN 'canceled' THEN 6 ELSE 7 END,
    ts.created_at DESC
)
INSERT INTO tenant_plan_assignment (
  tenant_id, plan_id, assigned_by_admin_id, assigned_at, effective_from, effective_until, status, change_reason
)
SELECT 
  ls.tenant_id,
  ls.plan_id,
  'system-migration',
  ls.created_at,
  ls.created_at,
  CASE WHEN ls.status = 'canceled' THEN ls.canceled_at ELSE NULL END,
  CASE WHEN ls.status = 'canceled' THEN 'canceled' ELSE 'active' END,
  'Backfill from tenant_subscription ' || ls.status
FROM latest_sub ls
WHERE ls.status IN ('active','trialing','past_due','unpaid','paused','canceled')
ON CONFLICT (tenant_id) WHERE (status = 'active') DO NOTHING;
```

### G.3. Validação Pós-Migração

```sql
-- 1. Contar tenants com subscription ativa vs atribuições criadas
SELECT 
  (SELECT COUNT(DISTINCT tenant_id) FROM tenant_subscription WHERE status IN ('active','trialing','past_due','unpaid','paused')) AS tenants_com_sub,
  (SELECT COUNT(*) FROM tenant_plan_assignment WHERE status = 'active' AND assigned_by_admin_id = 'system-migration') AS atribuicoes_criadas;

-- 2. Verificar órfãos (subscription ativa sem atribuição)
SELECT ts.tenant_id, ts.plan_id, ts.status
FROM tenant_subscription ts
LEFT JOIN tenant_plan_assignment tpa ON tpa.tenant_id = ts.tenant_id AND tpa.status = 'active'
WHERE ts.status IN ('active','trialing','past_due','unpaid','paused')
  AND tpa.assignment_id IS NULL;

-- 3. Verificar atribuições sem subscription (orgs sem subscription que ganharam atribuição indevidamente)
SELECT tpa.tenant_id, tpa.plan_id
FROM tenant_plan_assignment tpa
LEFT JOIN tenant_subscription ts ON ts.tenant_id = tpa.tenant_id AND ts.status IN ('active','trialing','past_due','unpaid','paused')
WHERE tpa.assigned_by_admin_id = 'system-migration'
  AND ts.subscription_id IS NULL;
```

---

## H. Política de Limites

### H.1. Recomendação: `max_members` como Serviço do Catálogo

**Escolha:** Opção B — serviço no catálogo (`billing_plan_service` com `service_id = 'members'`)

**Justificativa:**

| Critério | Opção A (atributo global) | Opção B (serviço catálogo) |
|----------|---------------------------|----------------------------|
| **Semântica** | Limite avulso no plano | Capacidade de um serviço ("Membros") |
| **Consistência** | Quebra padrão `billing_plan_service` | Reutiliza `included_quantity`, `max_usage`, `config` |
| **Administração** | Campo novo no `billing_plan` | Admin gerencia em "Serviços do Plano" |
| **Evolução** | Novo campo para cada limite | Novo serviço = nova linha em `catalog_service` |
| **Consulta** | `SELECT max_members FROM billing_plan` | `JOIN billing_plan_service bps ON bps.plan_id = bp.id JOIN catalog_service cs ON cs.id = bps.service_id WHERE cs.slug = 'members'` |
| **Preço por membro adicional** | Campo avulso | `config` → `{ overage_price_micros: 500000 }` |

**Implementação:**

1. `catalog_service`: `INSERT ... (id, name, slug, description) VALUES ('members', 'Membros da Organização', 'members', 'Limite de membros da organização')`
2. `billing_plan_service`: por plano, definir `included_quantity` (ex.: 5) e `max_usage` (ex.: 50) e `config = { overage_price_micros: 100000 }`
3. Consulta no `addMember`/`createInvitation`:
   ```sql
   SELECT bps.included_quantity, bps.max_usage, bps.config
   FROM billing_plan_service bps
   JOIN catalog_service cs ON cs.id = bps.service_id
   WHERE bps.plan_id = $1 AND cs.slug = 'members' AND bps.enabled = true
   ```

### H.2. Regra de Contagem de Membros

| Tipo | Conta no limite? | Justificativa |
|------|------------------|---------------|
| **Owner** | **Sim** | `organization_member` já inclui owner (role='owner') |
| **Admin** | **Sim** | Membro ativo da organização |
| **Member** | **Sim** | Membro ativo |
| **Convite pendente** | **Sim** | Evita race condition: dois convites simultâneos na última vaga |
| **Convite expirado** | **Não** | `accepted_at IS NULL AND expires_at < now()` → não conta |
| **Convite aceito** | **Sim** | Vira `organization_member` |
| **Membro removido** | **Não** | `DELETE FROM organization_member` libera vaga |

**Concorrência no `addMember` / `acceptInvitation`:**

```typescript
// Em organizations.service.ts - dentro de withTenant(tenantId, tx)
const currentCount = await tx.execute(sql`
  SELECT COUNT(*)::int AS cnt FROM organization_member
  WHERE tenant_id = ${tenantId}
`)

// Convites pendentes válidos
const pendingInvites = await tx.execute(sql`
  SELECT COUNT(*)::int AS cnt FROM organization_invitation
  WHERE tenant_id = ${tenantId}
    AND accepted_at IS NULL
    AND expires_at > now()
`)

const planLimit = await getMemberLimitForTenant(tenantId, tx) // consulta billing_plan_service

if (currentCount + pendingInvites >= planLimit.max_usage) {
  throw new Error('MEMBER_LIMIT_EXCEEDED')
}
```

---

## I. Impacto no Repositório

### I.1. Arquivos, Módulos e Funções Envolvidos

| Arquivo | Mudança | Linhas Referência |
|---------|---------|-------------------|
| `packages/db/migrations/XXX_tenant_plan_assignment.sql` | **Nova migration** — tabela, índices, constraint parcial | — |
| `packages/db/src/schemas/billing.ts` | Novo schema `tenantPlanAssignment` + types | Após linha 301 |
| `packages/db/src/schemas/index.ts` | Export do novo schema | Linha 33 |
| `packages/db/src/schemas/catalog.ts` | Novo `catalog_service` 'members' (seed) | Após linha 71 |
| `packages/billing-core/src/plan-assignment.service.ts` | **Novo serviço** — CRUD atribuição, getActive, validação | Novo arquivo |
| `packages/billing-core/src/subscription.service.ts` | `activateBilling`: lock tenant + validação `planId === activeAssignment.planId` | Linhas 52-140 |
| `packages/billing-core/src/subscription.service.ts` | `updateSubscription`: atualiza `tenant_plan_assignment` no upgrade/downgrade | Linhas 145-222 |
| `packages/billing-core/src/plan.service.ts` | `getPlanDetail`: incluir limites de membros via `billing_plan_service` | Linhas 529-537 |
| `apps/api/src/modules/admin-organizations/admin-organizations.service.ts` | Novo método `assignPlan`, `getPlanAssignment`, queries incluem `tenant_plan_assignment` | Linhas 60-146, 398-494 |
| `apps/api/src/modules/admin-organizations/admin-organizations.controller.ts` | Endpoint `PATCH /admin/organizations/:tenantId/assign-plan` | Linhas 25-45 |
| `apps/api/src/modules/admin-organizations/admin-organizations.routes.ts` | Nova rota + schema Zod | Linhas 23-64 |
| `apps/api/src/modules/admin-organizations/admin-organizations.schema.ts` | `AssignPlanBody`, `PlanAssignmentResponse` | Linhas 1-98 |
| `apps/api/src/modules/organizations/organizations.service.ts` | `createOrganization` aceita `planId?` → cria atribuição inicial | Linhas 68-142 |
| `apps/api/src/modules/organizations/organizations.routes.ts` | Schema `CreateOrganizationBody` + `planId` opcional | Linhas 1-33 |
| `apps/api/src/modules/organizations/organizations.service.ts` | `addMember`/`createInvitation`: validar limite de membros via `billing_plan_service` | Linhas 283-474 |
| `apps/api/src/modules/billing/billing.service.ts` | `processStripeWebhook`: `syncSubscription` pode atualizar assignment se plano mudou no Stripe | Linhas 26-54 |
| `apps/verifier-dashboard/src/pages/onboarding.tsx` | Wizard etapa 1: exibe plano atribuído (lê `getOrganization` que agora inclui assignment) | Linhas 309-382 |
| `apps/verifier-dashboard/src/api/client.ts` | `getOrganization` agora retorna `planAssignment` | Linhas 123-146 |
| `apps/dashboard/src/pages/Organizations.tsx` | Modal "Nova organização": select de planos ativos (`getPlans` filtrando `isActive`) | Linhas 99-167 |
| `apps/dashboard/src/pages/OrganizationDetail.tsx` | Mostra "Plano atribuído" vs "Plano contratado" | Linhas 260-350 |
| `apps/dashboard/src/api/client.ts` | Novos tipos/endpoints para atribuição | Linhas 700-888 |

### I.2. Migrations e ADRs

| Item | Ação |
|------|------|
| `packages/db/migrations/XXX_tenant_plan_assignment.sql` | Nova migration (tabela, índices, constraint parcial, RLS) |
| `packages/db/migrations/YYY_tenant_plan_assignment_backfill.sql` | Backfill a partir de `tenant_subscription` |
| `packages/db/migrations/ZZZ_catalog_service_members.sql` | Seed `catalog_service` 'members' + `billing_plan_service` para planos existentes |
| ADR novo ou atualização | Documentar separação atribuição/contratação, histórico, concorrência |

---

## J. Plano de Implementação (PRs Sequenciais)

| PR | Título | Objetivo | Escopo | Dependências | Arquivos Prováveis | Testes Obrigatórios |
|----|--------|----------|--------|--------------|-------------------|---------------------|
| **1** | `feat(db): tenant_plan_assignment table` | Tabela + índices + constraint parcial + RLS | Migration + schema Drizzle | — | Migration, `billing.ts`, `index.ts` | Unit: constraint única, status transitions |
| **2** | `feat(db): catalog service 'members'` | Seed service + associação em planos | Migration + seed | PR 1 | Migration, `catalog.ts` | Unit: `included_quantity`, `max_usage` |
| **3** | `feat(api): plan assignment service` | CRUD atribuição, `getActive`, validação | Service + endpoints admin | PR 1 | `plan-assignment.service.ts`, controller, routes, schema | Unit: create supersede, getActive, status transitions; Integration: admin atribui/altera |
| **4** | `feat(api): createOrganization accepts planId` | Atribuição inicial no cadastro | `organizations.service.ts` | PR 3 | `organizations.service.ts`, routes, schema | Integration: admin cria org + plano |
| **5** | `feat(billing): activateBilling valida assignment` | Lock tenant + `planId === activeAssignment.planId` | `SubscriptionService.activateBilling` | PR 3 | `subscription.service.ts` | Unit: PLAN_MISMATCH, lock serializa; Integration: admin altera durante billing → erro |
| **6** | `feat(billing): updateSubscription atualiza assignment` | Upgrade/downgrade → supersede + nova active | `SubscriptionService.updateSubscription` | PR 3, 5 | `subscription.service.ts` | Integration: admin upgrade → assignment atualizada |
| **7** | `feat(usage): getQuota fallback assignedPlan` | Se `monthlyQuota` null, usa `assignedPlan.included_validations` | `UsageService.getQuota` | PR 3 | `usage.service.ts` | Unit: fallback funciona; Integration: org sem quota usa plano |
| **8** | `feat(admin): org queries incluem assignment` | Listagem/detalhe mostram plano atribuído mesmo sem subscription | `admin-organizations.service.ts` | PR 3 | `admin-organizations.service.ts` | Integration: admin vê plano atribuído sem subscription |
| **9** | `feat(orgs): member limit validation` | `addMember`/`createInvitation` consultam `billing_plan_service` 'members' | `organizations.service.ts` | PR 2 | `organizations.service.ts` | Unit: limite respeitado; Concurrency: dois convites simultâneos na última vaga |
| **10** | `feat(verifier): onboarding lê assignedPlan` | Wizard exibe plano atribuído, valida limites de membros | `onboarding.tsx`, `api/client.ts` | PR 3, 9 | `onboarding.tsx`, `client.ts` | E2E: wizard mostra plano, bloqueia convites excedentes |
| **11** | `feat(dashboard): admin org creation com plan select` | Modal com dropdown de planos ativos | `Organizations.tsx` | PR 3, 4 | `Organizations.tsx`, `api/client.ts` | E2E: admin cria org + plano |
| **12** | `feat(db): backfill tenant_plan_assignment` | Migração de dados para orgs existentes | Migration + validação | PR 1 | Migration backfill, script validação | Integration: contagem atribuições = tenants com sub ativa; rollback funciona |
| **13** | `feat(db): catalog service members seed` | Seed 'members' service + associação em planos | Migration | PR 2 | Migration seed | Unit: planos têm limite de membros configurável |
| **14** | `test: unit/integration/e2e completo` | Cobertura cenários 1-6 da matriz de consistência | Testes | PRs 1-13 | `*.test.ts`, `*.test.tsx`, `*.int.test.ts` | Todos os cenários da Matriz D passam |

> **Ordem recomendada:** 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → 10 → 11 → 12 → 13 → 14  
> PRs 1-3 independentes; 4 precisa de 3; 5-6 em sequência; 7-8 independentes depois de 3; 9 precisa de 2; 10-11 depois de 3,9; 12 depois de 1; 13 depois de 2; 14 por último.

---

## K. Decisões Pendentes de Negócio

| Decisão | Contexto | Opções | Recomendação Técnica |
|---------|----------|--------|---------------------|
| **Preço do serviço "Members"** | Quanto custa membro adicional? | Valor fixo / por faixa / incluso no plano | Definir `overage_price_micros` no `config` do `billing_plan_service` |
| **Membros em trial** | Trial do plano cobre membros? | Sim / Não / Parcial | Recomendo: trial inclui membros (simplifica) |
| **Convites pendentes contam no limite?** | Race condition na última vaga | Sim / Não | **Sim** — evita dois convites na última vaga |
| **Downgrade com membros excedentes** | Cliente tem 10 membros, baixa para plano de 5 | Bloquear / Grace period / Auto-remover | **Bloquear** até remover excedentes (mais seguro) |
| **Owner conta no limite?** | `organization_member` já inclui owner | Sim / Não | **Sim** — já é membro ativo |
| **Agendamento de mudança de plano** | Admin agenda upgrade para dia 1º do mês | Sim / Não | **Sim** — `scheduled` status suporta nativamente |
| **Notificação ao usuário** | Admin altera plano durante onboarding | Email / In-app / Nenhuma | Recomendo in-app (wizard recarrega) |

---

*Relatório gerado em 2026-12-02 a partir do commit `0b6f9cd` (main). Todas as referências de arquivo/linha conferidas no monorepo `comprova-endereco-monorepo`.*