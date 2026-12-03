# Auditoria Técnica — Onboarding de Organizações e Ativação do Billing

**Data:** 2026-12-02  
**Branch:** `main` (commit `0b6f9cd`)  
**Escopo:** Leitura estrita — nenhuma alteração de código, migrations, schemas, banco de dados, configurações ou ADRs.

---

## 1. Arquivos, Módulos, Serviços, Endpoints e Entidades Envolvidos

### 1.1. Cadastro Administrativo e Tenant

| Componente | Path | Função |
|------------|------|--------|
| **Service (verifier)** | `apps/api/src/modules/organizations/organizations.service.ts:68-142` | `createOrganization()` — cria tenant + owner |
| **Controller (verifier)** | `apps/api/src/modules/organizations/organizations.controller.ts:72-95` | `POST /organizations` |
| **Routes (verifier)** | `apps/api/src/modules/organizations/organizations.routes.ts:50-73` | `POST /organizations` (preHandler: `requireSessionUser`) |
| **Schema (verifier)** | `apps/api/src/modules/organizations/organizations.schema.ts:4-10` | `CreateOrganizationBody` — `name`, `legalName?`, `document?`, `termsVersion`, `dataRegion?` |
| **Schema (admin)** | `apps/dashboard/src/api/client.ts:530-566` | `CreateOrganizationInput` — **não tem `planId`** |
| **Migration** | `packages/db/migrations/0049_organizations.sql:11-20` | Adiciona `type`, `onboardingStatus`, `termsVersion`, etc. ao `tenant` |

**Campos do Tenant (organization):**
- `tenantId`, `name`, `legalName`, `document`, `type` (`'organization'`), `onboardingStatus` (`'pending'` | `'completed'`), `termsVersion`, `termsAcceptedAt`, `termsAcceptedBy`, `termsDocumentHash`, `status`, `monthlyQuota`, `providerName`, `stripeCustomerId`, `stripePaymentMethodId`

### 1.2. Autenticação e Autorização

| Componente | Path | Função |
|------------|------|--------|
| **Auth Client** | `apps/verifier-dashboard/src/api/auth.ts:45-53` | Better Auth client para instância verifier |
| **Session Plugin** | `apps/api/src/plugins/session.ts:1-143` | Resolve sessão por `Origin`/`Referer`; popula `request.sessionUser` |
| **Org Access Plugin** | `apps/api/src/plugins/organization.ts:31-71` | `requireOrganizationAccess` — valida membership via `organization_member` |
| **Scope Plugin** | `apps/api/src/plugins/scope.ts:162-167` | Resolve tenant via `organization_member` |
| **Admin Guard** | `apps/api/src/modules/billing/admin-guard.ts:11-24` | `requireAdmin` — exige `role === 'admin' \| 'superadmin'` |
| **Verifier App** | `apps/verifier-dashboard/src/App.tsx:85-120` | `resolveRoute()` — decide rota baseada em `onboardingStatus` |

**Fluxo de Login (Verifier):**
1. `POST /v1/auth/verifier/sign-in/email` (Better Auth)
2. `GET /api/me` → `getMe()` retorna `{id, email, name, role}`
3. `GET /v1/organizations` → lista organizações do usuário
4. `resolveRoute()` decide rota:
   - Sem orgs → `onboarding`
   - Tem orgs mas sem `activeOrgId` → `dashboard` (seletor)
   - Org ativa com `onboardingStatus !== 'completed'` → `onboarding`
   - Org ativa com `completed` → `dashboard`

### 1.3. Onboarding (Verifier Dashboard)

| Componente | Path | Função |
|------------|------|--------|
| **Onboarding Page** | `apps/verifier-dashboard/src/pages/onboarding.tsx:53-183` | Wizard: `welcome` → `create` → `terms` → `complete` |
| **Step Create** | `onboarding.tsx:309-372` | Coleta `name`, `legalName`, `document`; chama `createOrganization()` |
| **Step Terms** | `onboarding.tsx:385-479` | Exibe termos; checkbox + `completeOnboarding()` |
| **API Client** | `apps/verifier-dashboard/src/api/client.ts:70-98` | `createOrganization()` → `POST /organizations` |
| **API Client** | `apps/verifier-dashboard/src/api/client.ts:149-165` | `completeOnboarding()` → `POST /organizations/:tenantId/onboarding/complete` |

**Estado do Onboarding (atual):**
- Apenas 2 etapas: **Dados da organização** + **Aceite dos termos**
- **Não há** etapa de site/presença digital, membros, nem billing
- `onboardingStatus` no tenant: `'pending'` → `'completed'`

### 1.4. Plano Comercial e Membros

| Entidade | Path | Função |
|----------|------|--------|
| `billing_plan` | `packages/db/src/schemas/billing.ts:61-101` | Planos globais (admin) |
| `catalog_service` | `packages/db/src/schemas/catalog.ts:18-32` | Serviços globais |
| `billing_plan_service` | `packages/db/src/schemas/catalog.ts:44-68` | Associação plano↔serviço |
| `tenant_subscription` | `packages/db/src/schemas/billing.ts:110-159` | Assinatura do tenant |
| `organization_member` | `packages/db/src/schemas/organizations.ts:13-28` | Membros da org |

**Limites no Plano (`billing_plan`):**
- `max_validations_per_month`, `max_credentials_per_month`, `max_api_keys`, `max_webhooks`
- **Não existe `max_members`** (campo ausente)

**Membros (`organization_member`):**
- `role`: `'owner' | 'admin' | 'member'`
- Owner único por org (validado em `addMember`/`createInvitation`)
- Convites: `organization_invitation` com token HMAC, expiração, aceite atômico

**Limites de Uso (atual):**
- `tenant.monthlyQuota` (bigint, nullable) — quota manual, não vinculada ao plano
- `usage_event` — eventos de uso (particionado por mês)
- `getQuota()` em `usage.service.ts` usa `tenant.monthlyQuota`, **não consulta plano**

### 1.5. Billing e Stripe

| Componente | Path | Função |
|------------|------|--------|
| `CustomerService` | `packages/billing-core/src/customer.service.ts:65-117` | `ensureCustomer()` — cria/atualiza customer Stripe |
| `SubscriptionService` | `packages/billing-core/src/subscription.service.ts:52-140` | `activateBilling()` — ativa billing |
| `SubscriptionService` | `subscription.service.ts:145-196` | `updateSubscription()` — upgrade/downgrade |
| `SubscriptionService` | `subscription.service.ts:448-672` | `handleWebhookEvent()` — processa webhooks idempotentes |
| `SubscriptionService` | `subscription.service.ts:678-725` | `syncSubscription()` — sincroniza subscription do Stripe |
| `InvoiceService` | `packages/billing-core/src/invoice.service.ts:44-103` | `syncInvoice()` / `syncPayment()` |
| `StripeProvider` | `packages/billing-stripe/src/stripe-provider.ts:221-235` | `createSubscription()` com `allow_incomplete` |
| `StripeProvider` | `stripe-provider.ts:451-501` | `parseWebhookEvent()` — normaliza eventos Stripe |
| `billing.service.ts` | `apps/api/src/modules/billing/billing.service.ts:26-54` | `processStripeWebhook()` — valida assinatura + delega |
| `billing.routes.ts` | `apps/api/src/modules/billing/billing.routes.ts:18-36` | `POST /billing/webhooks` (rawBody) |

**Estados de Subscription (0094):**
```sql
status IN ('incomplete', 'trialing', 'active', 'past_due', 'canceled', 'unpaid', 'paused', 'incomplete_expired')
```

**Idempotência Webhook (`provider_webhook_event`):**
- `UNIQUE (provider_name, provider_event_id)`
- Claim atômico: `INSERT ... ON CONFLICT DO NOTHING` dentro da transação
- Retry: `retry_count` incrementado; stale claim > 5min → re-claim
- Falha: upsert na conexão base (fora da transação revertida)

### 1.6. Entidades Principais

| Entidade | Tabela | Campos-Chave |
|----------|--------|--------------|
| **Tenant** | `tenant` | `tenantId`, `type` (`'organization'`), `onboardingStatus` (`'pending'`/`'completed'`), `monthlyQuota`, `providerName`, `stripeCustomerId`, `stripePaymentMethodId` |
| **Billing Plan** | `billing_plan` | `plan_id`, `slug`, `monthlyPriceMicros`, `includedValidations`, `maxValidationsPerMonth`, `providerPriceId`, `isActive` |
| **Tenant Subscription** | `tenant_subscription` | `subscription_id`, `tenantId`, `planId`, `status`, `providerSubscriptionId`, `providerCustomerId`, `currentPeriodStart/End`, `trialStart/End` |
| **Organization Member** | `organization_member` | `tenantId`, `userId` (FK `verifier_user`), `role` (`owner`/`admin`/`member`) |
| **Organization Invitation** | `organization_invitation` | `tenantId`, `email`, `tokenHash`, `role`, `expiresAt`, `acceptedAt` |

---

## 2. Diagrama do Fluxo Atual

```mermaid
flowchart TD
    %% FASE A — CADASTRO ADMINISTRATIVO
    A1[Admin Dashboard] -->|POST /v1/organizations| A2[API: createOrganization]
    A2 -->|withTenant| A3[(tenant\nonboardingStatus=pending)]
    A3 -->|insert| A4[(organization_member\nrole=owner)]
    
    %% FASE B — ONBOARDING VERIFIER
    B1[Verifier Login\n(Better Auth)] -->|session cookie| B2[App Router\nresolveRoute()]
    B2 -->|onboardingStatus=pending| B3[OnboardingPage\nstep=create]
    B3 -->|name, legalName, document| B4[POST /organizations]
    B4 -->|service.createOrganization| B5[(tenant\nonboardingStatus=pending)]
    B5 -->|insert| B6[(organization_member\nrole=owner)]
    B3 -->|Próximo| B7[OnboardingPage\nstep=terms]
    B7 -->|GET /organizations/terms-version| B8[termsVersion, approved, documentHash]
    B7 -->|checkbox + POST /onboarding/complete| B9[completeOnboarding]
    B9 -->|UPDATE tenant| B10[(tenant\nonboardingStatus=completed\ntermsAcceptedAt/By/Version/Hash)]
    B10 -->|onComplete()| B11[Dashboard Verifier]
    
    %% FASE C — BILLING (ATUAL: MANUAL/ADMIN)
    C1[Admin Dashboard] -->|POST /billing/activate| C2[SubscriptionService.activateBilling]
    C2 -->|ensureCustomer| C3[(tenant\nstripeCustomerId)]
    C2 -->|createSubscription\nallow_incomplete| C4[Stripe\nsubscription.incomplete]
    C4 -->|Webhook\nsubscription.created| C5[syncSubscription\nstatus=incomplete]
    C4 -->|User 3DS/payment| C6[Stripe\npayment_intent.succeeded]
    C6 -->|Webhook\nsubscription.updated| C7[syncSubscription\nstatus=active]
    
    %% PROTEÇÃO DE ACESSO
    D1[Verifier App] -->|resolveRoute| D2{onboardingStatus?}
    D2 -->|pending| D3[Route: onboarding]
    D3 -->|completed| D4[Route: dashboard]
    D4 -->|requireOrganizationAccess| D5[Membership validado]
    D5 -->|requireSessionOrM2MVerify| D6[Tenant scope validado]
```

---

## 3. Gap Analysis: Fluxo Atual vs Esperado

| Etapa | Esperado | Atual | Gap |
|-------|----------|-------|-----|
| **A1** Admin cadastra org | ✅ `POST /v1/organizations` | ✅ Funciona | — |
| **A2** Credenciais temporárias | Gera senha temporária + envia e-mail | ❌ **Não existe** | Usuário cria conta via Better Auth (self-service) |
| **A3** Associa plano comercial | Admin escolhe plano no cadastro | ❌ **Não existe** `planId` no payload | `CreateOrganizationInput` não tem `planId` |
| **A4** Acesso inicial sem dashboard | Org recebe acesso ao Verifier | ✅ `onboardingStatus=pending` permite login | — |
| **B1** Dados da empresa (pré-preenchido) | Wizard exibe dados do admin editáveis | ⚠️ **Parcial** — wizard pede tudo de novo | Dados do admin não pré-preenchidos |
| **B2** Site/Presença digital | Etapa dedicada | ❌ **Não existe** | Etapa ausente |
| **B3** Membros + limite do plano | Convida membros; valida `maxMembers` do plano | ❌ **Não existe** `maxMembers` no plano; limite não validado | `billing_plan` não tem `max_members`; `addMember` não valida |
| **B4** Cobrança (Stripe) | Stripe Elements no wizard; cria Customer + Subscription | ❌ **Não integrado ao onboarding** | Billing separado (`/billing/activate` admin) |
| **C** Conclusão | Marca onboarding completo após billing confirmado | ⚠️ **Parcial** — `completeOnboarding` só valida termos | Não valida billing; `onboardingStatus=completed` sem checar subscription |
| **Retomada** | Wizard retomável com progresso salvo | ❌ **Não existe** | Estado binário (`pending`/`completed`); sem progresso parcial |
| **Acesso Dashboard** | Backend bloqueia se onboarding incompleto | ⚠️ **Frontend only** — `resolveRoute()` redireciona | Backend não valida `onboardingStatus` em rotas operacionais |

---

## 4. Funcionalidades Reutilizáveis

| Funcionalidade | Onde | Reutilização |
|----------------|------|--------------|
| Criação tenant + owner | `organizations.service.ts:68-142` | ✅ Base para Fase A |
| Listagem orgs por usuário | `organizations.service.ts:220-250` | ✅ Verifier + Admin |
| Convites com token HMAC | `organizations.service.ts:433-645` | ✅ Etapa B3 (membros) |
| Aceite de convite atômico | `organizations.service.ts:531-645` | ✅ Etapa B3 |
| `CustomerService.ensureCustomer()` | `customer.service.ts:65-117` | ✅ Fase B4 (billing) |
| `SubscriptionService.activateBilling()` | `subscription.service.ts:52-140` | ✅ Fase B4 (billing) |
| `SubscriptionService.updateSubscription()` | `subscription.service.ts:145-196` | ✅ Upgrade/downgrade |
| `SubscriptionService.handleWebhookEvent()` | `subscription.service.ts:448-672` | ✅ Webhooks idempotentes |
| `InvoiceService.syncInvoice()` | `invoice.service.ts:44-103` | ✅ Faturas |
| `SubscriptionService.getActiveSubscription()` | `subscription.service.ts:346-361` | ⚠️ Só `status='active'` (ignora `trialing`) |
| `selectedSubscription` query | `admin-organizations.service.ts:49-58` | ✅ Admin vê subscription mais relevante |
| `billing_plan` + `catalog_service` | `billing.ts` + `catalog.ts` | ✅ Catálogo comercial completo |
| `billing_plan_service` | `catalog.ts:44-68` | ✅ Limites por serviço (`includedQuantity`, `maxUsage`) |
| `tenant.monthlyQuota` | `tenancy.ts:20` | ⚠️ Quota manual, não vinculada ao plano |
| `usage_event` + `getQuota()` | `usage.service.ts` | ✅ Medição de uso (mas quota manual) |

---

## 5. Lacunas Funcionais e Técnicas

| # | Lacuna | Classificação | Evidência |
|---|--------|---------------|-----------|
| **L1** | **`tenant_plan_assignment` não existe** | P0 (Blocker) | Busca exaustiva: 0 ocorrências em `*.ts`, `*.sql` |
| **L2** | **Criação org não aceita `planId`** | P0 | `api/client.ts:530-566` — `CreateOrganizationInput` sem `planId` |
| **L3** | **Plano só conhecido via `tenant_subscription`** | P0 | `admin-organizations.service.ts:60` — `LEFT JOIN tenant_subscription` |
| **L4** | **`activateBilling` cria subscription Stripe obrigatoriamente** | P0 | `subscription.service.ts:76` — `provider.createSubscription()` obrigatório |
| **L5** | **`monthlyQuota` no tenant é solto** | P1 | `tenant.monthlyQuota` não sincroniza com `billing_plan.includedValidations` |
| **L6** | **Limite de membros não modelado** | P1 | `billing_plan` não tem `max_members`; `billing_plan_service` não usado para membros |
| **L7** | **`billing_plan_service` é M:N plano↔serviço, não atribuição** | P1 | `catalog.ts:44` — associação plano/serviço, não tenant/plano |
| **L8** | **Sem tabela de atribuição comercial independente** | P1 | Não existe `tenant_plan_assignment` |
| **L9** | **`tenant_subscription` permite múltiplas ativas** | P1 | Sem partial unique index em `tenant_id` + status ativo |
| **L10** | **Admin mostra plano só se houver subscription** | P1 | `admin-organizations.service.ts:125` — `plan: row.planId === null ? null` |
| **L11** | **Verifier não consulta plano para limites** | P1 | `monthlyQuota` direto do tenant; não consulta `billing_plan` |
| **L12** | **`tenant_subscription.status` default `incomplete`** | P1 | Migration 0094 linha 42 |
| **L13** | **Webhook antes do commit local** | P1 | `syncSubscription` faz `UPDATE` apenas (`service.ts:721`) |
| **L14** | **Idempotency key não distingue operações** | P1 | `sub-${tenantId}-${planId}` — reativações usam mesma chave |
| **L15** | **Sem credenciais temporárias** | P1 | Better Auth self-service; admin não provisiona responsável |
| **L16** | **Onboarding sem progresso parcial** | P1 | Estado binário `pending`/`completed`; sem etapa site/membros/billing |
| **L17** | **Backend não bloqueia rotas por onboarding** | P1 | `requireOrganizationAccess` não checa `onboardingStatus` |
| **L18** | **`getActiveSubscription` ignora `trialing`/`past_due`** | P2 | `subscription.service.ts:356` — só `status='active'` |
| **L19** | **`billing_plan` não tem `max_members`** | P2 | Schema `billing.ts:61-101` — campos de limite não incluem membros |
| **L20** | **`billing_plan_service` não modela membros** | P2 | `catalog.ts:44` — `includedQuantity`/`maxUsage` para serviços, não membros |

---

## 6. Riscos de Segurança, Concorrência e Consistência

| Risco | Descrição | Mitigação Atual | Gap |
|-------|-----------|-----------------|-----|
| **Dados de cartão no backend** | Se wizard enviar PAN para API | Stripe Elements não usado | **Crítico** — implementar Stripe Elements no frontend |
| **Duplicidade Customer/Subscription** | Retry de webhook + falha local | `providerWebhookEvent` claim + `idempotencyKey` | Controlado — verificar `syncSubscription` upsert |
| **Subscription criada no Stripe, falha INSERT local** | `activateBilling` cria no Stripe antes do INSERT | Transação DB inclui INSERT; rollback remove claim | **Risco**: webhook `subscription.created` pode chegar antes do commit local → `syncSubscription` faz `UPDATE` (0 rows) |
| **Concorrência de convites** | Duas requisições aceitam mesmo token | `acceptInvitation` usa `WHERE acceptedAt IS NULL` no UPDATE | Controlado |
| **Plano alterado por usuário** | Frontend envia `planId` na criação | Admin dashboard usa API Key; verifier wizard **não** envia `planId` | Garantido — `CreateOrganizationInput` não tem `planId` |
| **Acesso a rotas antes do onboarding** | APIs validações/api-keys não checam `onboardingStatus` | `requireOrganizationAccess` só valida membership | **Crítico** — org com onboarding pendente acessa operações |
| **Sessões não checam `tenant.status`** | Auth por API key rejeita `status !== 'active'` | `auth.ts:122-140` só para API keys | Sessões não validam `tenant.status` |
| **Bearer + sessão pode vazar tenant** | `requireSessionOrM2MVerify` usa `request.tenant` se já existe | `scope.ts:130-136` retorna antes de validar membership | Binding sessão/Bearer pode confundir auditoria |
| **`requireAdmin` não verifica `source`** | Verifica só `role === 'admin' | 'superadmin'` | `admin-guard.ts:18` | Conta Verifier com role admin passaria (defesa em profundidade) |

---

## 7. Estratégia de Persistência e Retomada do Wizard

### 7.1. Modelo Proposto: `tenant_plan_assignment` + `tenant.onboarding_progress` (JSONB)

```sql
-- Nova tabela: atribuição comercial independente
CREATE TABLE tenant_plan_assignment (
    assignment_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenant(tenant_id),
    plan_id uuid NOT NULL REFERENCES billing_plan(plan_id),
    subscription_id uuid REFERENCES tenant_subscription(subscription_id),
    started_at timestamptz NOT NULL DEFAULT now(),
    ended_at timestamptz,                          -- NULL = vigente
    end_reason text,                               -- 'upgrade','downgrade','cancellation','admin_override'
    agreed_price_micros bigint NOT NULL,
    currency text NOT NULL DEFAULT 'BRL',
    source text NOT NULL DEFAULT 'admin' CHECK (source IN ('admin','onboarding','upgrade','downgrade','webhook_sync','migration')),
    created_by_admin_id text REFERENCES admin_user(id),
    change_reason text,
    provider_sync_status text NOT NULL DEFAULT 'pending' CHECK (provider_sync_status IN ('pending','synced','divergent','failed')),
    last_synced_at timestamptz,
    metadata jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    
    -- Constraint: apenas UMA atribuição vigente por tenant
    CONSTRAINT uq_tenant_one_active_assignment 
        EXCLUDE USING gist (tenant_id WITH =, daterange(started_at, ended_at, '[]') WITH &&)
);
```

### 7.2. Progresso do Onboarding em `tenant.metadata` (ou coluna dedicada)

```json
{
  "onboarding_progress": {
    "currentStep": 2,
    "steps": {
      "1_company": { "completedAt": "2026-12-02T10:00:00Z", "data": { "name": "...", "legalName": "...", "document": "...", "website": "..." } },
      "2_site": { "completedAt": null, "data": { "website": "https://..." } },
      "3_members": { "completedAt": null, "data": { "invitationsSent": ["a@b.com"] } },
      "4_billing": { "completedAt": null, "data": { "stripeCustomerId": "cus_...", "subscriptionId": "sub_...", "paymentBehavior": "allow_incomplete" } }
    },
    "startedAt": "2026-12-01T15:00:00Z"
  }
}
```

### 7.3. Fluxo de Retomada

1. Login → `resolveRoute()` busca organizações do usuário
2. Se `activeOrg.onboardingStatus === 'pending'`:
   - Lê `tenant.metadata.onboarding_progress.currentStep`
   - Redireciona para etapa correspondente
   - Pré-preenche formulários com `steps[N].data`
2. Cada etapa salva progresso via `PATCH /organizations/:tenantId/onboarding/progress`
3. Etapa 4 (billing) só marca `completedAt` quando webhook confirma `subscription.status IN ('active','trialing')`
3. `completeOnboarding` exige: (a) terms aceitos, (b) `metadata.onboarding_progress.steps.4_billing.completedAt` não-nulo

---

## 8. Estratégia de Ativação e Recuperação do Billing

### 8.1. Fluxo Recomendado (Etapa 4 do Wizard)

1. **Frontend (Stripe Elements)**: Coleta payment method → retorna `paymentMethodId`
2. **POST `/organizations/:tenantId/onboarding/billing`**:
   - Valida membership + owner
   - Busca `activeAssignment = getActivePlanAssignment(tenantId)`
   - Valida `input.planId === activeAssignment.planId`
   - Chama `SubscriptionService.activateBilling({ tenantId, planId, paymentMethodId, billingContact, trialDays })`
   - Salva `assignment.metadata.billing_operation_id = operationId`
   - Retorna `clientSecret` do PaymentIntent (para 3DS)
2. **Frontend**: Se `paymentIntent.status === 'requires_action'` → `stripe.confirmPayment(clientSecret)`
3. **Webhook** (`subscription.created` / `payment_intent.succeeded`):
   - `syncSubscription` → atualiza `tenant_subscription.status`
   - Se `status IN ('active','trialing')`: `UPDATE tenant_plan_assignment SET metadata = jsonb_set(metadata, '{steps,4_billing,completedAt}', now())`
4. **Conclusão**: `completeOnboarding` verifica `metadata.onboarding_progress.steps.4_billing.completedAt` não-nulo

### 8.2. Idempotência e Recuperação

| Mecanismo | Implementação |
|-----------|---------------|
| **Idempotency Key** | `sub-${tenantId}-${planId}-${assignmentId}-${operationUuid}` — nova operação = nova chave |
| **Webhook Claim** | `provider_webhook_event` — `INSERT ... ON CONFLICT DO NOTHING` atômico com processamento |
| **Retry Stripe** | `idempotencyKey` determinística por operação; retry = mesma chave |
| **Webhook antes do commit** | `syncSubscription` faz **upsert** por `providerSubscriptionId` (INSERT se não existe) |
| **Falha INSERT local pós-Stripe** | Rollback PG remove claim; Stripe reenvia; `syncSubscription` faz upsert |
| **Recuperação pós-expiração chave Stripe** | `syncSubscription` usa `providerSubscriptionId` para upsert; `billing_operation` registra estado |

### 8.3. Entidade `billing_operation` (Recovery)

```sql
CREATE TABLE billing_operation (
    operation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenant(tenant_id),
    assignment_id uuid REFERENCES tenant_plan_assignment(assignment_id),
    plan_id uuid NOT NULL REFERENCES billing_plan(plan_id),
    subscription_id uuid REFERENCES tenant_subscription(subscription_id),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','creating_customer','creating_subscription','awaiting_payment','payment_processing','completed','failed','canceled','expired')),
    idempotency_key text NOT NULL UNIQUE,
    provider_operation_id text,
    error_detail jsonb,
    started_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    metadata jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
```

---

## 9. Estratégia de Controle de Acesso ao Dashboard

### 9.1. Princípio

**Nenhuma rota de operação do Verifier deve responder se `tenant.onboardingStatus !== 'completed'`** — exceto rotas do próprio onboarding.

### 9.2. Implementação

```typescript
// Novo plugin: requireOnboardingComplete
export const requireOnboardingComplete = (db: Db) => async (request, reply) => {
  await requireOrganizationAccess(db)(request, reply)
  if (reply.sent) return
  
  const tenantId = request.organization?.tenantId
  if (!tenantId) return
  
  const [tenant] = await db.select({ onboardingStatus: t.tenant.onboardingStatus })
    .from(t.tenant).where(eq(t.tenant.tenantId, tenantId)).limit(1)
  
  if (tenant?.onboardingStatus !== 'completed') {
    return reply.code(403).type(PROBLEM_CONTENT_TYPE).send(
      problem(403, 'ORGANIZATION_NOT_OPERATIONAL', 'Onboarding não concluído', 'Complete o onboarding antes de acessar esta operação')
    )
  }
}
```

### 9.3. Rotas Protegidas

| Rota | Proteção |
|------|----------|
| `/v1/validations*` | `requireOnboardingComplete` |
| `/v1/m2m/api-keys*` | `requireOnboardingComplete` |
| `/v1/batches*` | `requireOnboardingComplete` |
| `/v1/debug/*` | `requireOnboardingComplete` |

### 9.4. Rotas Livres (Allowlist)

| Rota | Motivo |
|------|--------|
| `/organizations` (criar, listar, get) | Necessário para onboarding |
| `/organizations/:tenantId/onboarding/*` | Próprio fluxo de onboarding |
| `/organizations/:tenantId/members` | Convites fazem parte do onboarding |
| `/organizations/invitations/accept` | Aceite de convite |
| `/v1/auth/*` | Login/sessão |
| `/api/me` | Dados da sessão |
| Rotas admin globais | Contexto administrativo separado |
| Fluxo público Holder | Autenticação própria por token |

---

## 10. Plano de Implementação (PRs Pequenos e Independentes)

| PR | Título | Objetivo | Dependência |
|----|--------|----------|-------------|
| **1** | `feat(db): tenant_plan_assignment table` | Migration + schema Drizzle + EXCLUDE constraint + RLS + grants | — |
| **2** | `feat(db): billing_plan.max_members` | Coluna + check + migração default NULL | PR 1 |
| **3** | `feat(billing): AssignmentService (state machine)` | CRUD + `getActive` + transições + concorrência | PR 1 |
| **4** | `feat(billing): activateBilling valida assignment` | Lock tenant + assignment + validação `planId` | PR 3 |
| **5** | `feat(billing): updateSubscription atualiza Assignment` | Upgrade/downgrade → fecha assignment atual + cria nova | PR 3, 4 |
| **6** | `feat(billing): BillingOperation entity` | Registro de operação + recovery | PR 4 |
| **7** | `feat(api): admin assignments CRUD` | Endpoints admin (list, detail, create, update, history) | PR 3 |
| **8** | `feat(api): createOrganization aceita planId` | Cria assignment inicial no cadastro admin | PR 3, 7 |
| **9** | `feat(verifier): onboarding lê assignedPlan` | Wizard etapa 1–3 exibem plano, validam limites membros | PR 3, 4 |
| **10** | `feat(billing): syncSubscription upsert + webhook antecipado` | Upsert em `syncSubscription`; trata webhook antecipado | PR 4 |
| **11** | `feat(db): backfill tenant_plan_assignment` | Migração histórica idempotente | PR 1 |
| **12** | `feat(verifier): onboarding 4 etapas` | Wizard 4 etapas + validação limites + Stripe Elements | PR 3, 9 |
| **13** | `feat(api): requireOnboardingComplete plugin` | Bloqueia rotas operacionais se onboarding incompleto | PR 3 |
| **14** | `test: unit/integration/e2e completo` | Cobertura matriz de consistência | PRs 1-13 |

---

## 11. Testes Necessários

| Camada | Cenários | Arquivos Sugeridos |
|--------|----------|-------------------|
| **Unit** | `AssignmentService` state machine; `activateBilling` PLAN_MISMATCH; `syncSubscription` upsert; `claimWebhookEvent` retry/stale | `packages/billing-core/src/assignment.service.test.ts`, `subscription.service.test.ts` |
| **Integration** | Admin atribui plano → verifier onboarding exibe plano → convida membros até limite → `activateBilling` com plano correto → subscription criada com mesmo `planId` | `apps/api/tests/plan-assignment.int.test.ts`, `apps/verifier-dashboard/src/pages/onboarding.test.tsx` |
| **Concurrency** | Duas `activateBilling` concorrentes; admin altera plano durante billing; webhook `subscription.created` antes do commit local | `apps/api/tests/plan-assignment-concurrency.int.test.ts` |
| **Migração** | Backfill: orgs com subscription ativa ganham assignment correspondente; orgs sem subscription ficam sem atribuição | `apps/api/tests/plan-assignment-migration.int.test.ts` |
| **E2E (Playwright)** | 1. Admin cria org + plano → 2. Responsável login → 3. Wizard mostra plano → 4. Etapa membros valida `max_members` → 5. Etapa billing cria subscription → 6. Conclusão libera dashboard | `apps/verifier-dashboard/src/pages/onboarding.e2e.test.ts` |
| **Segurança** | Org sem atribuição não inicia billing; org com onboarding pending não acessa `/validations`; M2M com tenant suspended → 403 | `apps/api/tests/onboarding-guard.int.test.ts` |

---

## 12. Respostas aos Critérios de Conclusão

| # | Pergunta | Resposta |
|---|----------|----------|
| **1** | Como o tenant é criado hoje? | `POST /v1/organizations` → `organizations.service.ts:createOrganization()` → `withTenant` insere `tenant(type='organization', onboardingStatus='pending')` + `organizationMember(role='owner')` |
| **2** | Como os dados pré-cadastrados serão apresentados no wizard? | Hoje **não são** — wizard pede tudo. Recomendação: `GET /organizations/:tenantId` no mount do `OnboardingPage` pré-preenche `name`, `legalName`, `document`; permite edição; salva via `PATCH /onboarding/progress` |
| **3** | Como o progresso será salvo e retomado? | `tenant.metadata.onboarding_progress` (JSONB) com `currentStep` + `steps[N].{completedAt,data}`; `resolveRoute()` lê `currentStep` e redireciona |
| **4** | Como os limites de membros serão aplicados? | Adicionar `max_members` em `billing_plan`; `addMember`/`createInvitation` contam `organizationMember` (inclui owner) + convites pendentes válidos vs `plan.max_members` |
| **5** | Como o Customer e a Subscription serão criados sem duplicidade? | `CustomerService.ensureCustomer` checa `stripeCustomerId`; `activateBilling` usa `idempotencyKey: sub-${tenantId}-${planId}-${assignmentId}-${operationUuid}`; webhook claim único `(provider_name, provider_event_id)` |
| **6** | Como o sistema reconhecerá que o onboarding foi concluído? | `completeOnboarding` exige: (a) terms aceitos, (b) `metadata.onboarding_progress.steps.4_billing.completedAt` não-nulo (webhook seta quando `subscription.status IN ('active','trialing')`) |
| **7** | Como o backend garantirá que somente organizações autorizadas acessem o dashboard? | Novo plugin `requireOnboardingComplete` em rotas operacionais; checa `tenant.onboardingStatus === 'completed'` após `requireOrganizationAccess` |
| **8** | Quais mudanças são realmente necessárias e em qual ordem? | Ver **Seção 10** — 14 PRs sequenciais, do schema base (PR 1) até testes E2E (PR 14) |

---

## 13. Recomendação de Arquitetura e Sequência Final

### Arquitetura
- **Separação clara**: `tenant_plan_assignment` (decisão comercial) ≠ `tenant_subscription` (contrato de cobrança)
- **Atribuição comercial** existe independentemente do Stripe; **assinatura** é consequência técnica
- **Histórico imutável**: cada mudança de plano = novo assignment; anterior vira `ENDED`
- **Provider é fonte da verdade para status de pagamento**; assignment sincroniza via webhook

### Sequência Mínima Viável (MVP)

1. **PR 1-3**: Schema + AssignmentService + integração no `activateBilling` (fundação)
2. **PR 4-5**: Admin cria org com plano + validação no billing (fluxo admin→billing)
3. **PR 6-9**: Wizard verifier com 4 etapas + limites de membros + Stripe Elements (fluxo verifier)
4. **PR 10**: Hardening webhook (upsert, webhook antecipado)
5. **PR 11**: Backfill dados existentes
6. **PR 12**: Guard backend em rotas operacionais
7. **PR 13**: Testes automatizados completos

---

## 14. Aprovação

> **Esta auditoria é exclusivamente de leitura.** Nenhuma implementação deve ser iniciada sem aprovação explícita do plano acima.

**Próximo passo:** Revisar decisões de negócio pendentes (trial conta como ativo? upgrade imediato? plano default para migração?) e iniciar **PR 1** (schema + migration `tenant_plan_assignment`).

---

*Relatório gerado em 2026-12-02 a partir do commit `0b6f9cd` (main). Todas as referências de arquivo/linha conferidas no monorepo `comprova-endereco-monorepo`.*