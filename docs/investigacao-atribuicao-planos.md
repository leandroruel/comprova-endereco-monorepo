# Investigação Técnica: Atribuição de Planos Comerciais a Organizações (Antes da Contratação Stripe)

**Data:** 2026-12-02  
**Branch:** `main` (commit `0b6f9cd`)  
**Escopo:** Leitura estrita — nenhuma alteração de código, migrations, schemas ou banco de dados.

---

## A. Diagnóstico Atual

### A.1. Entidades e Relacionamentos

| Entidade | Tabela | Campos-chave | Relacionamento |
|----------|--------|--------------|----------------|
| **Tenant/Organização** | `tenant` | `tenantId`, `name`, `legalName`, `document`, `type` (`organization`), `onboardingStatus`, `status`, `monthlyQuota`, `providerName`, `stripeCustomerId`, `stripePaymentMethodId` | Raiz de tenancy; `type='organization'` identifica organizações Verifier |
| **Plano Comercial** | `billing_plan` | `plan_id` (PK), `slug`, `name`, `billing_model`, `currency`, `monthly_price_micros`, `included_validations`, `included_credentials`, `price_per_validation_micros`, `price_per_credential_micros`, `max_validations_per_month`, `max_credentials_per_month`, `max_api_keys`, `max_webhooks`, `features` (JSONB), `status` (`active`/`archived`/`deprecated`), `is_active`, `provider_name`, `provider_product_id`, `provider_price_id`, `interval`, `interval_count`, `trial_period_days`, `created_by_admin_id` | Unidade comercial global; `is_active=true` = disponível para atribuição |
| **Serviço do Catálogo** | `catalog_service` | `service_id`, `name`, `slug`, `description`, `status`, `metadata` | Capacidades globais (ex.: "Validação", "Credencial") |
| **Associação Plano↔Serviço** | `billing_plan_service` | `plan_service_id`, `plan_id` (FK), `service_id` (FK), `enabled`, `included_quantity`, `max_usage`, `config` | M:N; franquia/limite por serviço no plano |
| **Assinatura do Tenant** | `tenant_subscription` | `subscription_id` (PK), `tenant_id` (FK), `plan_id` (FK), `status` (`incomplete`/`trialing`/`active`/`past_due`/`canceled`/`unpaid`/`paused`/`incomplete_expired`), `period_start`, `period_end`, `current_period_start`, `current_period_end`, `trial_start`, `trial_end`, `canceled_at`, `cancel_at_period_end`, `paused_at`, `validations_used`, `credentials_used`, `provider_name`, `provider_customer_id`, `provider_subscription_id` (UNIQUE), `payment_method_id`, `billing_contact_*`, `metadata` | Vincula tenant a plano **via assinatura**; uma assinatura ativa por tenant (query prioriza estados não cancelados) |
| **Faturas** | `invoice` | `invoice_id`, `tenant_id`, `subscription_id` (FK nullable), `provider_invoice_id` (UNIQUE), `status`, `amount_due_micros`, `amount_paid_micros`, `period_start`, `period_end`, `due_date`, `paid_at` | Referencia assinatura opcionalmente |
| **Pagamentos** | `payment` | `payment_id`, `tenant_id`, `invoice_id` (FK nullable), `provider_payment_id` (UNIQUE), `status`, `amount_micros`, `payment_method_type`, `provider_fee_micros`, `receipt_url`, `paid_at` | Referencia fatura opcionalmente |

### A.2. Fluxo Atual de Atribuição de Plano

**Hoje não existe atribuição de plano independente de assinatura.**

1. **Criação da organização** (`POST /v1/organizations` → `organizations.service.ts:68`):
   - Cria `tenant` com `type='organization'`, `onboardingStatus='pending'`
   - Cria `organization_member` com `role='owner'`
   - **Não aceita `planId`** no payload (`CreateOrganizationInput` não tem campo de plano)

2. **Admin dashboard** (`Organizations.tsx:146`):
   - Modal "Nova organização" coleta apenas `name`, `legalName`, `document`, `dataRegion`, `termsVersion`
   - **Sem select de plano**

3. **Ativação de billing** (`SubscriptionService.activateBilling()` em `subscription.service.ts:52`):
   - Recebe `ActivateBillingInput = { tenantId, planId, paymentMethodId?, trialDays?, billingContact }`
   - Valida `plan.isActive` e `plan.providerPriceId`
   - `ensureCustomer()` → cria/atualiza Customer Stripe
   - Anexa `paymentMethodId` se fornecido
   - **Cria Subscription no Stripe** com `paymentBehavior: 'allow_incomplete'` e `idempotencyKey: sub-${tenantId}-${planId}`
   - Insere `tenant_subscription` local com `status = subscription.status` (geralmente `incomplete`)
   - Atualiza `tenant` com `stripeCustomerId`, `stripePaymentMethodId`, `providerName`

3. **Listagem admin** (`admin-organizations.service.ts:60`):
   - `LEFT JOIN LATERAL` em `tenant_subscription` (pega a mais recente não cancelada)
   - `LEFT JOIN billing_plan bp ON bp.plan_id = selected.plan_id`
   - Retorna `plan: { id, name, slug }` **apenas se houver assinatura**
   - Filtro `subscriptionStatus: 'none'` = tenants sem assinatura

4. **Detalhe admin** (`getSubscription()` linha 398):
   - `INNER JOIN billing_plan bp ON bp.plan_id = selected.plan_id`
   - Busca serviços via `billing_plan_service` + `catalog_service`
   - **Só existe se houver `tenant_subscription`**

5. **Verifier dashboard** (`api/client.ts:90,114,137`):
   - `monthlyQuota` vem direto do `tenant.monthly_quota` (não do plano)
   - Não consulta plano/assinatura nas listagens de validações/organizações

### A.3. Serviços de Billing Existentes

| Serviço | Método Principal | Responsabilidade |
|---------|------------------|------------------|
| `CustomerService` | `ensureCustomer(tenantId, billingContact, tx?)` | Cria/atualiza Customer no provider; idempotente por `tenant.stripeCustomerId` |
| `SubscriptionService` | `activateBilling(input, tx?)` | Orquestra customer + payment method + subscription Stripe + insert local |
| `SubscriptionService` | `getActiveSubscription(tenantId)` | Busca assinatura ativa (`status='active'`) + join com `billing_plan` |
| `SubscriptionService` | `handleWebhookEvent()` | Idempotente via `provider_webhook_event` (claim + retry + erro persistido) |
| `InvoiceService` | `syncInvoice()`, `syncPayment()` | Upsert por `providerInvoiceId`/`providerPaymentId` |
| `BillingPlanService` | `createPlan()`, `updatePlan()`, `getPlanDetail()` | CRUD de planos + sincronização Product/Price no provider |

---

## B. Lacunas Encontradas

| ID | Lacuna | Classificação | Evidência |
|----|--------|---------------|-----------|
| **L1** | **Não existe campo `planId` no `tenant`** | P0 (bloqueador) | `tenancy.ts:6-28` — só `providerName`, `stripeCustomerId`, `stripePaymentMethodId` |
| **L2** | **Criação de org não aceita plano** | P0 (bloqueador) | `organizations.service.ts:68`, `Organizations.tsx:146` — payload sem `planId` |
| **L3** | **Plano só conhecido via `tenant_subscription`** | P0 (bloqueador) | `admin-organizations.service.ts:60` usa `LEFT JOIN tenant_subscription`; sem assinatura → `plan=null` |
| **L4** | **`activateBilling` cria subscription Stripe imediatamente** | P0 (bloqueador) | `subscription.service.ts:76` — `provider.createSubscription()` antes de qualquer confirmação do usuário |
| **L5** | **`monthlyQuota` no tenant é solto, não vem do plano** | P1 | `tenant.monthly_quota` (linha 20) não sincronizado com `billing_plan.max_validations_per_month` |
| **L6** | **Limites de membros/serviços não modelados no plano** | P1 | `billing_plan` tem `max_api_keys`, `max_webhooks` mas **não** `max_members`; `billing_plan_service` não tem campo para membros |
| **L7** | **`billing_plan_service` é M:N plano↔serviço, não atribuição a tenant** | P1 | `catalog.ts:44` — associação plano/serviço, não tenant/plano |
| **L8** | **Sem tabela de atribuição comercial independente** | P1 | Não existe `tenant_plan_assignment` ou similar |
| **L9** | **`tenant_subscription` é 1:N (histórico), não atribuição atual única** | P1 | `idx_tenant_subscription_tenant_provider` permite múltiplas; query admin pega "mais recente não cancelada" |
| **L10** | **Dashboard admin mostra plano só se houver assinatura** | P1 | `listOrganizations()` linha 125: `plan: row.planId === null ? null : {...}` |
| **L11** | **Verifier não consulta plano para limites** | P1 | `monthlyQuota` direto do tenant; não há lookup de `billing_plan_service` para limites de membros |
| **L12** | **`tenant_subscription.status` default `incomplete`** | P2 | Migration 0094 linha 42: `status text NOT NULL DEFAULT 'incomplete'` |
| **L13** | **`provider_webhook_event` garante idempotência, mas não distingue atribuição vs contratação** | P2 | `subscription.service.ts:448` — processa `subscription.created`/`updated` igual |
| **L14** | **Sem auditoria de quem/quando atribuiu plano** | P2 | Não existe log de atribuição comercial |
| **L15** | **`monthlyQuota` no tenant não sincroniza com plano** | P2 | `tenant.monthly_quota` solto; `getUsage()` usa quota do tenant, não do plano ativo |

---

## C. Comparação das Alternativas de Modelagem

### Alternativa A: Campo Direto no Tenant (`tenant.assigned_plan_id`)

| Critério | Avaliação |
|----------|-----------|
| **Simplicidade** | ✅ Muito alta — um `ALTER TABLE` + FK |
| **Integridade referencial** | ✅ FK para `billing_plan.plan_id` |
| **Facilidade de consulta** | ✅ `SELECT assigned_plan_id FROM tenant` — O(1) |
| **Histórico de alterações** | ❌ Perde histórico — só valor atual |
| **Alteração antes da contratação** | ✅ Admin atualiza campo diretamente |
| **Compatibilidade com assinaturas** | ⚠️ Precisa validação: `assigned_plan_id` deve igualar `tenant_subscription.plan_id` quando houver assinatura ativa |
| **Comportamento onboarding** | ✅ Wizard lê `tenant.assigned_plan_id` e exibe plano |
| **Impacto orgs com assinatura** | ⚠️ Migração: popular `assigned_plan_id` de `tenant_subscription` mais recente ativa |
| **Risco de inconsistência** | Médio — dois campos (`assigned_plan_id` vs `tenant_subscription.plan_id`) podem divergir |

### Alternativa B: Tabela Independente (`tenant_plan_assignment`)

```sql
CREATE TABLE tenant_plan_assignment (
  assignment_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(tenant_id) UNIQUE,
  plan_id uuid NOT NULL REFERENCES billing_plan(plan_id),
  assigned_by_admin_id text REFERENCES admin_user(id),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  effective_from timestamptz NOT NULL DEFAULT now(),
  effective_until timestamptz,  -- NULL = vigente
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','superseded','canceled')),
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_tenant_plan_assignment_tenant ON tenant_plan_assignment (tenant_id) WHERE status='active';
```

| Critério | Avaliação |
|----------|-----------|
| **Simplicidade** | ⚠️ Nova tabela, migração, RLS, grants |
| **Integridade referencial** | ✅ FKs para tenant + plan |
| **Facilidade de consulta** | ✅ `WHERE tenant_id = $1 AND status = 'active' ORDER BY effective_from DESC LIMIT 1` |
| **Histórico de alterações** | ✅ Completo — cada linha = uma atribuição |
| **Alteração antes da contratação** | ✅ Admin insere nova linha com `status='active'`; anterior vira `superseded` |
| **Compatibilidade com assinaturas** | ✅ `tenant_subscription.plan_id` deve igualar atribuição ativa no momento da criação |
| **Comportamento onboarding** | ✅ Wizard busca atribuição ativa |
| **Impacto orgs com assinatura** | ✅ Migração: criar linha por tenant com assinatura ativa |
| **Auditoria nativa** | ✅ `assigned_by_admin_id`, `assigned_at`, `effective_from` |
| **Risco de inconsistência** | Baixo — fonte única de verdade para atribuição comercial |

### Alternativa C: Reutilizar `tenant_subscription` com Status Especial

| Critério | Avaliação |
|----------|-----------|
| **Simplicidade** | ✅ Tabela já existe |
| **Problema** | `tenant_subscription` modela **assinatura técnica** (ciclo de vida Stripe: `incomplete`→`active`→`canceled`), não atribuição comercial. Status como `incomplete`/`past_due`/`paused` são estados de cobrança, não de decisão comercial. |
| **Conflito semântico** | ❌ "Plano atribuído" ≠ "Subscription ativa". Uma org pode ter plano atribuído mas subscription `incomplete` (aguardando pagamento) ou sem subscription nenhuma. |
| **Risco** | Confunde domínio comercial com domínio de cobrança técnica. |

### Alternativa D: `tenant.metadata` (JSONB) para Atribuição Temporária

| Critério | Avaliação |
|----------|-----------|
| **Simplicidade** | ✅ Campo já existe (adicionado na migration 0094 para provider fields) |
| **Problema** | ❌ JSONB não tem FK, não tem constraint, não tem index eficiente para consulta, não tem auditoria, não tem atomicidade transacional para "atribuição única por tenant". |
| **Uso adequado** | Apenas para progresso transitório do wizard (`onboarding_metadata`), não para atribuição comercial definitiva. |

---

## D. Recomendação Arquitetural

### Escolha: **Alternativa B — Tabela Independente `tenant_plan_assignment`**

**Justificativa:**

1. **Separação de conceitos**: Atribuição comercial (decisão de negócio) ≠ Assinatura técnica (ciclo de vida Stripe). O domínio comercial merece sua própria entidade.

2. **Auditoria nativa**: `assigned_by_admin_id`, `assigned_at`, `effective_from`, `status` — responde "quem atribuiu, quando, por quê" sem tabelas auxiliares.

3. **Histórico imutável**: Cada alteração = nova linha; anterior vira `superseded`. Essencial para compliance e disputas comerciais.

4. **Validação no onboarding**: Wizard busca atribuição ativa (`status='active'`) e exibe plano. Se admin alterar durante onboarding, nova linha com `effective_from=now()`; wizard recarrega e mostra novo plano.

4. **Consistência com subscription**: Na criação da `tenant_subscription` (em `activateBilling`), validar que `planId` = atribuição ativa do tenant. Se divergir, erro ou sobrescrever atribuição (decisão de produto).

5. **Migração segura**: Para orgs existentes com assinatura ativa, criar linha `tenant_plan_assignment` com `plan_id = tenant_subscription.plan_id`, `assigned_by_admin_id = 'system-migration'`, `effective_from = tenant_subscription.created_at`.

6. **Extensibilidade futura**: Permite agendamento (`effective_from` futuro), expiração (`effective_until`), atribuições condicionais, trial comercial separado do trial Stripe.

### Trade-offs Aceitos

| Trade-off | Mitigação |
|-----------|-----------|
| Nova tabela + migração + RLS | Esforço único; padrão já estabelecido no repo (ex.: `provider_webhook_event`, `credit_grant`) |
| Consulta extra no hot path | Index `(tenant_id, status)` + `LIMIT 1`; cacheável por tenant |
| Dois pontos de verdade (atribuição + subscription) | Regra de negócio: `subscription.plan_id` **deve** igualar atribuição ativa no momento da criação; validação em `activateBilling` |

---

## E. Regras de Negócio Propostas

### E.1. Atribuição de Plano

| Regra | Descrição |
|-------|-----------|
| **R1** | Admin atribui plano via endpoint `POST /admin/organizations/:tenantId/plan` (novo) ou campo no `POST /admin/organizations` (estendido). |
| **R2** | Atribuição cria linha em `tenant_plan_assignment` com `status='active'`, `effective_from=now()`. |
| **R3** | Se já existir atribuição ativa, anterior vira `status='superseded'`, `effective_until=now()`. |
| **R4** | Só planos `is_active=true` e `status='active'` podem ser atribuídos. |
| **R5** | Atribuição **não** cria Customer/Subscription Stripe. |

### E.2. Alteração de Plano

| Cenário | Comportamento |
|---------|---------------|
| **Antes do onboarding** (org recém-criada, sem subscription) | Admin altera livremente → nova atribuição supersede anterior. |
| **Durante onboarding** (org com `onboardingStatus='pending'`, sem subscription) | Admin altera → nova atribuição; wizard recarrega e mostra novo plano na próxima etapa. |
| **Durante ativação billing** (usuário em `activateBilling`) | `activateBilling` valida: `input.planId` **deve** igualar atribuição ativa. Se divergir → erro `PLAN_MISMATCH` (ou auto-correção: usa atribuição ativa). |
| **Após subscription ativa** | Admin altera atribuição comercial → nova linha `superseded`; **não** altera subscription Stripe automaticamente. Upgrade/downgrade real requer fluxo separado (`updateSubscription` com `planId`). |

### E.3. Onboarding

| Etapa | Uso do Plano Atribuído |
|-------|------------------------|
| **1. Dados da empresa** | Exibe `billing_plan.name`, `slug`, `monthly_price_micros`, `features` |
| **2. Site/presença digital** | Igual |
| **3. Membros** | **Valida `max_members` do plano** (novo campo em `billing_plan` ou `billing_plan_service` para serviço "Membros"). Conta `organization_member` (inclui owner). Impede convite se `count >= max_members`. |
| **4. Billing** | `activateBilling` recebe `planId` da atribuição ativa; cria subscription correspondente. |
| **5. Conclusão** | `completeOnboarding` verifica: (a) terms aceitos, (b) subscription status IN (`active`,`trialing`) OU `payment_intent.succeeded` para `incomplete` → `active`. |

### E.4. Distinção: Plano Atribuído vs. Plano Contratado

| Conceito | Origem | Uso |
|----------|--------|-----|
| **Plano Atribuído** (`tenant_plan_assignment`) | Decisão comercial do admin | Exibição no wizard, validação de limites (membros, serviços), `activateBilling` input |
| **Plano Contratado** (`tenant_subscription.plan_id`) | Subscription Stripe ativa | Faturamento, limites de uso (validações/credenciais), reconciliação, relatórios financeiros |
| **Regra de Ouro** | No momento da criação da subscription, **devem ser iguais**. Após, podem divergir (ex.: admin atribuiu plano superior, mas subscription ainda no plano antigo até upgrade efetivo). |

---

## F. Impacto Técnico

### F.1. Módulos/Serviços Afetados

| Arquivo | Mudança |
|---------|---------|
| `packages/db/migrations/XXX_tenant_plan_assignment.sql` | **Nova migration** — cria tabela, índices, RLS, grants |
| `packages/db/src/schemas/billing.ts` | **Novo schema** `tenantPlanAssignment` + types |
| `packages/db/src/schemas/index.ts` | Export do novo schema |
| `apps/api/src/modules/admin-organizations/admin-organizations.service.ts` | Novo método `assignPlan(tenantId, planId, adminId)` + `getPlanAssignment(tenantId)` |
| `apps/api/src/modules/admin-organizations/admin-organizations.controller.ts` | Novo endpoint `POST /admin/organizations/:tenantId/plan` |
| `apps/api/src/modules/admin-organizations/admin-organizations.routes.ts` | Rota nova + schema Zod |
| `apps/api/src/modules/admin-organizations/admin-organizations.schema.ts` | `AssignPlanBody`, `PlanAssignmentResponse` |
| `apps/api/src/modules/organizations/organizations.service.ts` | `createOrganization` aceita `planId?` opcional → cria atribuição inicial |
| `apps/api/src/modules/organizations/organizations.routes.ts` | Schema `CreateOrganizationBody` + `planId` opcional |
| `apps/api/src/modules/billing/subscription.service.ts` | `activateBilling`: validar `input.planId === getActivePlanAssignment(tenantId).plan_id` |
| `apps/verifier-dashboard/src/pages/onboarding.tsx` | Busca atribuição ativa (`GET /organizations/:tenantId/plan-assignment` ou incluído no `getOrganization`) |
| `apps/dashboard/src/pages/Organizations.tsx` | Modal "Nova organização" + select de plano ativo (`getPlans` filtrando `isActive`) |
| `apps/dashboard/src/pages/OrganizationDetail.tsx` | Mostra "Plano atribuído" (atribuição) + "Plano contratado" (subscription) |
| `apps/dashboard/src/api/client.ts` | Novos tipos/endpoints para atribuição |

### F.2. Schemas/Banco

| Objeto | Ação |
|--------|------|
| `tenant_plan_assignment` | Nova tabela (ver Alternativa B) |
| `billing_plan` | **Adicionar** `max_members integer` (P1 — L6) |
| `billing_plan_service` | Avaliar se serviço "Membros" usa `included_quantity`/`max_usage` ou novo campo dedicado |
| `tenant` | **Opcional** remover `monthly_quota` solto (L5) ou migrar para lookup no plano ativo |

### F.3. Endpoints Novos/Alterados

| Método | Path | Descrição |
|--------|------|-----------|
| `POST` | `/admin/organizations/:tenantId/plan` | Atribui/altera plano (admin) |
| `GET` | `/admin/organizations/:tenantId/plan-assignment` | Consulta atribuição ativa + histórico |
| `POST` | `/v1/organizations` | `planId` opcional no body (criação com plano) |
| `GET` | `/organizations/:tenantId/plan-assignment` | Verifier consulta plano atribuído no onboarding |

---

## G. Estratégia de Implementação (PRs Sequenciais)

| PR | Título | Escopo | Dependência |
|----|--------|--------|-------------|
| **1** | `feat(db): tenant_plan_assignment table` | Migration + schema + RLS + grants | — |
| **2** | `feat(api): admin plan assignment CRUD` | `assignPlan`, `getPlanAssignment`, endpoints admin | PR 1 |
| **3** | `feat(api): createOrganization accepts planId` | `organizations.service.ts` cria atribuição inicial | PR 1 |
| **4** | `feat(dashboard): admin org creation with plan select` | Modal + select de planos ativos | PR 2, 3 |
| **5** | `feat(billing): max_members in billing_plan` | Schema + migration + validação no convite | PR 1 |
| **6** | `feat(verifier): onboarding reads plan assignment` | Wizard etapa 1–3 exibem plano, validam membros | PR 2 |
| **7** | `feat(billing): activateBilling validates plan assignment` | Erro se `planId` divergir da atribuição ativa | PR 2, 6 |
| **8** | `feat(admin): org detail shows assigned vs contracted plan` | UI distinguindo atribuição comercial vs subscription | PR 2 |
| **9** | `feat(db): migrate existing orgs with active subscription` | Backfill `tenant_plan_assignment` para orgs com subscription ativa | PR 1 |
| **10** | `test: unit/integration plan assignment + onboarding + billing` | Cobertura completa | PRs 1-9 |

> **Ordem recomendada:** 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → 10  
> PRs 1-3 independentes entre si; 4 precisa de 2-3; 5 independente; 6-7 em sequência; 8 depois de 2; 9 depois de 1; 10 por último.

---

## H. Testes Necessários

| Camada | Cenários | Arquivos Sugeridos |
|--------|----------|-------------------|
| **Unit** | `tenant_plan_assignment` CRUD (create supersede, get active, history); `assignPlan` valida `is_active`; `activateBilling` rejeita `planId` divergente | `packages/billing-core/src/plan-assignment.test.ts` (novo), `apps/api/src/modules/admin-organizations/admin-organizations.service.test.ts` |
| **Integration** | Admin atribui plano → verifier onboarding exibe plano → convida membros até limite → `activateBilling` com plano correto → subscription criada com mesmo `planId` | `apps/api/tests/plan-assignment.int.test.ts`, `apps/verifier-dashboard/src/pages/onboarding.test.tsx` |
| **Concorrência** | Duas atribuições simultâneas (última vence, anterior superseded); `activateBilling` concorrente com mudança de atribuição | `apps/api/tests/plan-assignment-concurrency.int.test.ts` |
| **Migração** | Backfill: orgs com subscription ativa ganham atribuição correspondente; orgs sem subscription ficam sem atribuição | `apps/api/tests/plan-assignment-migration.int.test.ts` |
| **E2E (Playwright)** | 1. Admin cria org + plano → 2. Responsável login → 3. Wizard mostra plano → 4. Etapa membros valida `max_members` → 5. Etapa billing cria subscription → 6. Conclusão libera dashboard | `apps/verifier-dashboard/src/pages/onboarding.e2e.test.ts` |
| **Regressão** | Org sem atribuição não pode iniciar billing; org com atribuição mas sem subscription aparece corretamente no admin | `apps/api/tests/admin-organizations.int.test.ts` |

---

## I. Respostas aos Critérios de Conclusão

| # | Pergunta | Resposta |
|---|----------|----------|
| **1** | Como uma organização poderá receber um plano sem possuir uma Subscription? | Via tabela `tenant_plan_assignment` (Alternativa B) — atribuição comercial independente, criada por admin, consultada no onboarding e validada no `activateBilling`. |
| **2** | Qual entidade será responsável por armazenar essa atribuição? | `tenant_plan_assignment` — tabela dedicada com histórico, auditoria, `assigned_by_admin_id`, `effective_from`, `status`. |
| **3** | Como o sistema distinguirá plano atribuído de plano contratado? | **Plano Atribuído** = `tenant_plan_assignment` (decisão comercial). **Plano Contratado** = `tenant_subscription.plan_id` (subscription Stripe ativa). Regra: no momento do `activateBilling`, devem ser iguais. |
| **4** | Como os serviços existentes consultarão o plano antes e depois da contratação? | **Antes**: `getActivePlanAssignment(tenantId)` → `tenant_plan_assignment` (admin dashboard, wizard onboarding, validação de membros). **Depois**: `getActiveSubscription(tenantId)` → `tenant_subscription` + join `billing_plan` (faturamento, limites de uso, relatórios). |
| **5** | Como serão evitadas alterações inconsistentes durante onboarding e billing? | - Onboarding lê atribuição ativa a cada etapa (reativo a mudança do admin).<br>- `activateBilling` valida `input.planId === getActivePlanAssignment(tenantId).plan_id` (erro `PLAN_MISMATCH` se divergir).<br>- Alteração de plano pós-contratação requer fluxo separado de upgrade/downgrade (`updateSubscription`), não apenas nova atribuição. |
| **6** | Qual é a sequência mais segura de implementação? | Ver **Seção G** — 10 PRs sequenciais, do schema base (PR 1) até testes E2E (PR 10), com migração de dados existentes (PR 9) antes de habilitar validações estritas. |

---

## J. Aprovação

> **Esta investigação é exclusivamente de leitura.** Nenhuma implementação deve ser iniciada sem aprovação explícita do plano acima.

**Próximo passo:** Revisar a recomendação (Alternativa B + regras de negócio) com a equipe, validar trade-offs e priorizar PRs 1-3 (fundação) para iniciar implementação.