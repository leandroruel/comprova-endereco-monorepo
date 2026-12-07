# Auditoria Técnica — Etapa 7: Limites Comerciais

**Repositório:** `/home/leandrorr/sideproject/comprova-endereco`  
**Data:** 06/12/2026  
**Objetivo:** Auditar o estado atual antes de implementar regras de membros, franquias de utilização e capacidades dos planos.

> **Restrição:** Nenhum código de produção, migration, schema, schema de banco ou endpoint foi alterado. Este documento é o único artefato produzido.

---

## A. Resumo executivo

### Estado geral da implementação

O repositório já possui uma base sólida de infraestrutura comercial, mas com lacunas relevantes para a Etapa 7:

- **Planos e catálogo:** Implementado. `billing_plan`, `catalog_service`, `billing_plan_service`, `tenant_plan_assignment` (com `commercialSnapshot`), `tenant_subscription` existem e são usados por serviços (`BillingPlanService`, `CatalogService`, `AssignmentService`) e rotas administrativas/Verifier.
- **Franquias e consumo:** Parcialmente implementado. Existem `monthlyQuota` em `tenant`, `usage_event` (particionada), `usage_event_idempotency`, `usage_billing_unit`, `recordUsageEventInTx` com idempotência, `QuotaExceededError`, e endpoints `/v1/usage/*`. Porém, `monthlyQuota` não é usada comercialmente, não há endpoint para alterá-la, não há renovação automática de cota mensal e não há débito automático vinculado a planos.
- **Membros:** Implementado parcialmente. Tabelas `organization_member` e `organization_invitation` existem com ciclo de vida (criar, convidar, aceitar, listar). Não existe `maxMembers` nem qualquer verificação de limite de membros.
- **Capacidades:** Parcialmente implementado. `billing_plan.features` (JSONB) e `billing_plan_service.enabled` existem, mas não há verificação centralizada de capacidade no backend antes de executar operações.
- **Autorização operacional:** Implementado (ADR-0050). `AuthorizationService.checkOperationalAccess` centraliza onboarding, atribuição, termos e assinatura, mas **não** considera franquias nem capacidades.
- **Frontend:** Painel admin (`apps/dashboard`) e Verifier (`apps/verifier-dashboard`) exibem planos, assinaturas, membros, convites e consumo. Não há tela de alteração de plano pelo cliente (conforme restrição da Etapa 7).

### Principais riscos encontrados (resumo)

| Risco                                                                                                   | Classe | Local                                                                  |
| ------------------------------------------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------- |
| Ausência de `maxMembers` — duas operações concorrentes podem criar membros além do limite contratado    | P1     | `organization_member`, `organizations.service.ts`                      |
| Nenhuma verificação de cota/franquia antes de executar validações (consumo não bloqueia operações)      | P1     | `fastpath.ts`, `deep-enrich.persistence.ts`, `AuthorizationService`    |
| `monthlyQuota` existe mas não é usada comercialmente (sem endpoint para alterar, sem renovação)         | P1     | `tenant.monthly_quota`, `usage-metering.ts`                            |
| `usage_billing_unit` garante unicidade de validação faturável, mas não há vínculo com franquia do plano | P1     | `usage-billing-unit`, `billing_plan_service`                           |
| `debitMode` (`strict`/`grace`) definido em `PlanFeatures` mas não consumido na contabilização           | P2     | `plan.service.ts`, `usage-metering.ts`                                 |
| Nenhuma verificação de capacidade (`features`) no backend antes de acessar endpoints                    | P2     | `authorization.service.ts`, rotas operacionais                         |
| Possível janela de corrida entre autorização e débito (não são atômicos)                                | P1     | `AuthorizationService` + `recordUsageEventInTx` são chamadas separadas |

### O que já pode ser reutilizado

- `tenant_plan_assignment` + `commercialSnapshot` (foto das franquias e serviços do plano).
- `billing_plan_service` (`includedQuantity`, `maxUsage`, `enabled`).
- `tenant.monthly_quota` + `usage-metering.ts` (`recordUsageEventInTx`, `QuotaExceededError`, `usage_billing_unit`, `usage_event_idempotency`).
- `AuthorizationService.checkOperationalAccess` (ponto único de decisão operacional).
- Endpoints `/v1/usage/consumption`, `/v1/usage/quota`, `/v1/usage/events`, `/v1/usage/reconcile`.
- Endpoints admin `/admin/organizations/:tenantId/usage` e `/admin/organizations/:tenantId` (detalhe com membros, uso, financeiro).

### O que precisa ser implementado (Etapa 7)

1. Limite de membros (`maxMembers`) no plano/assignment e verificação em `addMember`, `createInvitation`, `acceptInvitation`.
2. Consumo vinculado a franquia do plano (não apenas cota global de `tenant`).
3. `debitMode` (`strict`/`grace`) efetivamente aplicado no débito.
4. Renovação mensal de franquias/cotas.
5. Verificação de capacidades (`features`) no backend (ponto centralizado, possivelmente extensão de `AuthorizationService`).
6. Atualização de `tenant.monthly_quota` via endpoint administrativo (ou substituição por franquia do plano).
7. Tratamento de estornos, falhas de contabilização e idempotência sob concorrência.

### O que precisa ser corrigido antes de avançar

- `monthly_quota` sem mecanismo de alteração ou renovação.
- Nenhum vínculo entre `usage_event`/`usage_billing_unit` e `billing_plan_service.includedQuantity`/`maxUsage`.
- `debitMode` declarado mas não consumido.
- Nenhuma verificação de capacidade comercial no `AuthorizationService`.

---

## B. Inventário técnico

| Domínio           | Arquivo/estrutura                                                                                                         | Responsabilidade                                                                                                                                                                                                                     | Estado                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- |
| Planos            | `packages/db/src/schemas/billing.ts` — `billing_plan`                                                                     | Catálogo de planos: preço, intervalo, franquias globais (`includedValidations`, `includedCredentials`), limites (`maxValidationsPerMonth`, `maxCredentialsPerMonth`, `maxApiKeys`, `maxWebhooks`), `features` JSONB, campos provider | Implementado                      |
| Planos            | `packages/db/src/schemas/catalog.ts` — `catalog_service`                                                                  | Serviços comerciais globais (nome, slug, status, metadata)                                                                                                                                                                           | Implementado                      |
| Planos            | `packages/db/src/schemas/catalog.ts` — `billing_plan_service`                                                             | Associação plano↔serviço: `enabled`, `includedQuantity`, `maxUsage`, `config`                                                                                                                                                        | Implementado                      |
| Planos            | `packages/db/src/schemas/assignment.ts` — `tenant_plan_assignment`                                                        | Atribuição comercial vigente por tenant, com `commercialSnapshot` (franquias, serviços, preço)                                                                                                                                       | Implementado                      |
| Planos            | `packages/billing-core/src/assignment.service.ts` — `makeAssignmentService`                                               | `assignPlan`, `replaceAssignment`, `cancelAssignment`, `getActiveAssignment`, `getAssignmentBlock`, locks `FOR UPDATE`                                                                                                               | Implementado                      |
| Assinatura        | `packages/db/src/schemas/billing.ts` — `tenant_subscription`                                                              | Assinatura sincronizada com provider: status, períodos, `validationsUsed`, `credentialsUsed`                                                                                                                                         | Implementado                      |
| Assinatura        | `packages/billing-core/src/subscription.service.ts` — `SubscriptionService`                                               | `activateBilling`, webhooks, retry, idempotência de contratação                                                                                                                                                                      | Implementado                      |
| Assinatura        | `packages/billing-core/src/plan.service.ts` — `BillingPlanService`                                                        | CRUD de planos, sincronia com provider, `getPlanPricing` (deriva preço unitário)                                                                                                                                                     | Implementado                      |
| Franquias         | `packages/db/src/schemas/tenancy.ts` — `tenant.monthly_quota`                                                             | Cota global de tenant (bigint, não usada comercialmente)                                                                                                                                                                             | Parcial                           |
| Franquias         | `packages/db/src/usage-metering.ts` — `recordUsageEventInTx`                                                              | Registro idempotente de evento de uso, cota hard, lock `FOR NO KEY UPDATE`, `usage_billing_unit`                                                                                                                                     | Implementado                      |
| Franquias         | `packages/db/src/schemas/usage.ts` — `usage_event`, `usage_event_idempotency`, `usage_billing_unit`, `tenant_quota_audit` | Eventos de uso particionados, idempotência, identidade comercial, auditoria de cota                                                                                                                                                  | Implementado                      |
| Consumo           | `apps/api/src/services/fastpath.ts` (~l.734)                                                                              | Emite `usage_event` kind `fast` após criar validação                                                                                                                                                                                 | Implementado                      |
| Consumo           | `apps/worker/src/modules/deep-enrich/deep-enrich.persistence.ts` (~l.404)                                                 | Emite `usage_event` kind `deep` em `emitOutcomeEvents`                                                                                                                                                                               | Implementado                      |
| Consumo           | `apps/api/src/modules/usage/usage.service.ts`                                                                             | `getConsumption`, `getQuota`, `getEvents`, `reconcile`                                                                                                                                                                               | Implementado                      |
| Consumo           | `apps/api/src/modules/usage/usage.routes.ts`                                                                              | `GET /v1/usage/consumption`, `/quota`, `/events`, `/reconcile` (protegidos por `requireOperationalAccess`)                                                                                                                           | Implementado                      |
| Consumo           | `packages/contracts/src/usage.ts`                                                                                         | DTOs compartilhados: `UsageEventDto`, `UsageConsumptionDto`, `UsageQuotaDto`, `UsageReconciliationDto`                                                                                                                               | Implementado                      |
| Membros           | `packages/db/src/schemas/organizations.ts` — `organization_member`, `organization_invitation`                             | Membros e convites de organização                                                                                                                                                                                                    | Implementado                      |
| Membros           | `apps/api/src/modules/organizations/organizations.service.ts`                                                             | `addMember`, `listMembers`, `createInvitation`, `acceptInvitation`, `listPendingInvitations`                                                                                                                                         | Parcial (sem limite)              |
| Membros           | `apps/api/src/modules/organizations/organizations.routes.ts`                                                              | `POST/GET /organizations/:tenantId/members`, `POST/GET /invitations`, `POST /invitations/accept`                                                                                                                                     | Implementado                      |
| Membros           | `apps/api/src/modules/organizations/organizations.controller.ts`                                                          | Controlador de membros/convites                                                                                                                                                                                                      | Implementado                      |
| Membros           | `packages/contracts/src/organization.ts`                                                                                  | DTOs: `OrganizationMemberDto`, `OrganizationInvitationDto`, `CreateOrganizationMemberRequest`, `OrganizationMemberRoleSchema`                                                                                                        | Implementado                      |
| Capacidades       | `billing_plan.features` JSONB + `PlanFeatures` (`validationsIncluded`, `overagePriceMicros`, `debitMode`, `features[]`)   | Flags e capacidades do plano                                                                                                                                                                                                         | Parcial (não verificadas)         |
| Capacidades       | `billing_plan_service.enabled`                                                                                            | Habilita/desabilita serviço por plano                                                                                                                                                                                                | Parcial (não verificado no fluxo) |
| Autorização       | `apps/api/src/modules/authorization/authorization.service.ts` — `AuthorizationService`                                    | `checkOperationalAccess`: onboarding, atribuição, termos, assinatura. **Não verifica franquias nem capacidades.**                                                                                                                    | Implementado                      |
| Autorização       | `apps/api/src/modules/authorization/authorization.middleware.ts` — `requireOperationalAccess`                             | Middleware aplicado a rotas operacionais                                                                                                                                                                                             | Implementado                      |
| Frontend admin    | `apps/dashboard/src/pages/Organizations.tsx`                                                                              | Listagem de organizações com plano, assinatura, consumo                                                                                                                                                                              | Implementado                      |
| Frontend admin    | `apps/dashboard/src/pages/OrganizationDetail.tsx`                                                                         | Detalhe: membros, plano, assinatura, serviços/franquias, consumo, financeiro                                                                                                                                                         | Implementado                      |
| Frontend admin    | `apps/dashboard/src/pages/Plans.tsx`                                                                                      | CRUD de planos e serviços (franquia, limite, modo de débito)                                                                                                                                                                         | Implementado                      |
| Frontend Verifier | `apps/verifier-dashboard/src/pages/members.tsx`                                                                           | Gerenciamento de membros e convites                                                                                                                                                                                                  | Implementado                      |
| Frontend Verifier | `apps/verifier-dashboard/src/pages/invitation.tsx`                                                                        | Aceite de convite                                                                                                                                                                                                                    | Implementado                      |
| Frontend Verifier | `apps/verifier-dashboard/src/pages/onboarding/MembersStep.tsx`                                                            | Etapa de membros no onboarding                                                                                                                                                                                                       | Implementado                      |
| Frontend Verifier | `apps/api/src/modules/billing/verifier-billing.routes.ts`                                                                 | `GET /organizations/:tenantId/billing`, `POST /billing/activate`                                                                                                                                                                     | Implementado                      |

### Referências concretas

- **Campos de plano:** `billing_plan.monthly_price_micros`, `included_validations`, `included_credentials`, `price_per_validation_micros`, `price_per_credential_micros`, `max_validations_per_month`, `max_credentials_per_month`, `max_api_keys`, `max_webhooks`, `features` (JSONB), `billing_model`, `interval`, `trial_period_days`, `provider_price_id`. (`packages/db/src/schemas/billing.ts` l. 61-101)
- **Campo `maxMembers`:** **Não existe** em `billing_plan`, `tenant_plan_assignment`, `commercialSnapshot`, `organization_member`, `organization_invitation` ou qualquer serviço. Verificado por busca de texto — zero ocorrências.
- **Franquia por serviço:** `billing_plan_service.included_quantity` e `billing_plan_service.max_usage`. (`packages/db/src/schemas/catalog.ts` l. 44-68)
- **Consumo efetivo:** `usage_event` (linhas faturáveis via `billable = true`), agregado por `getQuota`/`getConsumption`. (`packages/db/src/schemas/usage.ts`, `apps/api/src/modules/usage/usage.service.ts`)
- **Identidade comercial:** `usage_billing_unit (tenant_id, validation_id)` — PK composta garante 1 unidade faturável por validação. (`packages/db/src/schemas/usage.ts` l. 65-76)
- **Idempotência de consumo:** `usage_event_idempotency (tenant_id, idempotency_key)` + `recordUsageEventInTx` ordem: reserva idempotência → verifica `usage_billing_unit` → verifica cota → insere evento. (`packages/db/src/usage-metering.ts` l. 58-282)
- **Lock de concorrência no consumo:** `SELECT ... FROM tenant WHERE tenant_id = $1 FOR NO KEY UPDATE` apenas para eventos faturáveis (`usage-metering.ts` l. 103-105).
- **Lock de atribuição:** `SELECT ... FROM tenant WHERE tenant_id = $1 FOR UPDATE` + `FOR UPDATE` na atribuição vigente (`assignment.service.ts` l. 113-118, 208-227).
- **Autorização operacional:** `checkOperationalAccess` verifica onboarding, atribuição vigente, termos, operação de billing, assinatura ativa/trialing. Não verifica cota nem capacidade. (`apps/api/src/modules/authorization/authorization.service.ts` l. 69-202)
- **Cota hard:** `consumedUnits + units > monthly_quota` → `QuotaExceededError` (HTTP 429). `monthly_quota IS NULL` = sem limite. (`usage-metering.ts` l. 192-229, `usage.service.ts` l. 139-208)
- **Cota soft:** 80% do quota, apenas alerta (`isSoftLimitReached`). (`usage-metering.ts` l. 15, `usage.service.ts` l. 185-191)

---

## C. Arquitetura atual

### C.1 Relação entre plano, organização e assinatura

O modelo comercial segue três conceitos separados (ADR-0047):

```
┌──────────────┐     ┌─────────────────────────────┐     ┌──────────────────┐
│    tenant    │────▶│   tenant_plan_assignment    │────▶│   billing_plan   │
│  (organização│     │   (atribuição comercial)    │     │  (catálogo)      │
│   / tenant)  │     │                             │     │                  │
└──────────────┘     │ - started_at / ended_at     │     │ - preço          │
                     │ - agreed_price_micros       │     │ - franquias      │
                     │ - commercial_snapshot (JSON)│     │ - features       │
                     │ - subscription_id (opcional)│     │ - billing model  │
                     └─────────────────────────────┘     └──────────────────┘
                            ▲                              ▲
                            │                              │
                            │                              │
                     ┌─────────────────────────────┐     ┌──────────────────┐
                     │   tenant_subscription       │     │ catalog_service  │
                     │   (assinatura efetiva)      │◀────┤  (serviços)      │
                     │ - status                    │     └──────────────────┘
                     │ - period_start / period_end │      ▲        ▲
                     │ - provider_subscription_id  │      │        │
                     │ - validations_used (órfão)  │      │        │
                     └─────────────────────────────┘      │        │
                           ▲                             │        │
                           │                             │        │
                     ┌─────────────────────────────┐     │        │
                     │   tenant_billing_operation  │─────┘        │
                     │   (reserva de contratação)   │              │
                     │ - idempotency_key           │              │
                     │ - status / failure_class    │              │
                     └─────────────────────────────┘              │
                                                                  │
                                                                  │
                                                   ┌─────────────────────────┐
                                                   │  billing_plan_service   │
                                                   │  (plano ↔ serviço M:N)  │
                                                   │ - enabled               │
                                                   │ - included_quantity     │
                                                   │ - max_usage             │
                                                   └─────────────────────────┘
```

**Fluxo de atribuição:**

1. Admin cria `tenant_plan_assignment` via `assignPlan` (lock `FOR UPDATE` no tenant, snapshot comercial congelado).
2. Verifier chama `activateBilling` (cria `tenantBillingOperation`, reserva, chama provider, cria `tenant_subscription`, vincula à assignment).
3. `AuthorizationService.checkOperationalAccess` valida: onboarding completed + assignment vigente + termos aceitos + nenhuma operação de billing in_progress/failed incerta + assinatura active/trialing com `provider_subscription_id`.

### C.2 Fluxo de consumo

```
┌─────────────┐     ┌──────────────────┐     ┌─────────────────────┐
│ Requisição  │────▶│  runFastPath /   │────▶│  Cria validation +  │
│ (validação) │     │  emitOutcomeEvent│     │  claim/evidence/signal│
└─────────────┘     │  (deep)          │     └─────────────────────┘
                    └──────────────────┘                  │
                                                          │
                                                          ▼
                    ┌─────────────────────────────────────────────┐
                    │  recordUsageEventInTx (tx, tenant lock)     │
                    │  1. FOR NO KEY UPDATE tenant (se billable)  │
                    │  2. Reserva idempotency_key                 │
                    │  3. Reserva usage_billing_unit (tenant+val) │
                    │  4. Verifica cota hard (monthly_quota)      │
                    │  5. Insere usage_event (occurred_at)        │
                    │  6. Atualiza idempotency + billing_unit     │
                    │  7. debitWalletForValidation (best-effort)  │
                    └─────────────────────────────────────────────┘
                                                          │
                                                          ▼
                    ┌─────────────────────────────────────────────┐
                    │  Resultado: evento registrado ou            │
                    │  replayed:true (idempotência) ou            │
                    │  QuotaExceededError (HTTP 429)              │
                    └─────────────────────────────────────────────┘
```

**Pontos de controle:**

- Idempotência: `usage_event_idempotency (tenant_id, idempotency_key)` + `usage_billing_unit (tenant_id, validation_id)`.
- Cota: apenas `tenant.monthly_quota` (não os campos de `billing_plan`).
- Lock: `FOR NO KEY UPDATE` no tenant, fora do savepoint, serializa execuções concorrentes.
- Falha de cota: `ROLLBACK TO SAVEPOINT`, lança `QuotaExceededError`.
- Débito da wallet: `debitWalletForValidation` é best-effort (pode divergir do evento faturável).

### C.3 Fluxo de gerenciamento de membros

```
┌─────────────┐     ┌─────────────────────┐     ┌─────────────────┐
│ Criar org   │────▶│  organization_member│────▶│   Membro ativo  │
│ (owner)     │     │  (role='owner')     │     │   (ativo imediato)│
└─────────────┘     └─────────────────────┘     └─────────────────┘
                                                   │
                                                   │
              ┌────────────────────────────────────┘
              │
              ▼
     ┌─────────────────────┐     ┌─────────────────────┐
     │ Criar convite       │────▶│  organization_invitation│
     │ (owner/admin)       │     │  (tokenHash, expiresAt) │
     └─────────────────────┘     └─────────────────────┘
                                                   │
                                                   │ (email externo)
                                                   ▼
                                          ┌─────────────────┐
                                          │  Aceite convite │
                                          │  (token)        │
                                          └─────────────────┘
                                                   │
                                                   ▼
                                          ┌─────────────────┐
                                          │  organization_member│
                                          │  (role do convite)  │
                                          └─────────────────┘
```

**Pontos de controle:**

- `addMember` (direto): verifica inviter é owner/admin, impede múltiplos owners, usuário deve existir. Não verifica limite de membros.
- `createInvitation`: mesma validação de papel. Gera token, envia notificação. Não verifica limite.
- `acceptInvitation`: `WHERE acceptedAt IS NULL` no UPDATE (uso único atômico). Verifica expiração e email. Não verifica limite de membros.
- Não existem endpoints de `removeMember` nem `updateMemberRole`.

### C.4 Fluxo de autorização operacional

```
┌─────────────────────────────────────────────────────────────────┐
│  Rota operacional (validações, evidências, documentos, lotes,   │
│  consumo, gestão de holders)                                     │
└─────────────────────────────────────────────────────────────────┘
                            │
                            ▼
                    ┌───────────────┐
                    │ requireOperationalAccess │
                    └───────────────┘
                            │
                            ▼
              ┌──────────────────────────────────┐
              │  AuthorizationService.checkOperationalAccess(tenantId) │
              └──────────────────────────────────┘
                            │
        ┌───────────────────┼───────────────────┐
        │                   │                   │
        ▼                   ▼                   ▼
   ┌──────────┐      ┌──────────┐      ┌──────────┐
   │ onboarding│     │ assignment│     │ subscription│
   │ completed │     │ vigente   │     │ active/trialing│
   └──────────┘      └──────────┘      └──────────┘
        │                   │                   │
        └───────────────┬───┘                   │
                        │                       ▼
                        │           ┌──────────────────┐
                        │           │ termos aceitos   │
                        │           └──────────────────┘
                        │                       │
                        └───────────┬───────────┘
                                    │
                                    ▼
                          ┌──────────────────┐
                          │  Nenhuma operação│
                          │  de billing      │
                          │  in_progress/failed│
                          │  incerto         │
                          └──────────────────┘
                                    │
                                    ▼
                          ┌──────────────────┐
                          │  AUTORIZADO (403 se bloqueado)│
                          └──────────────────┘
```

**O que NÃO é verificado:** cota/franquia, `debitMode`, capacidades (`features`), limite de membros.

---

## D. Problemas e riscos

### Classificação

- **P0:** problema crítico de segurança, integridade ou cobrança.
- **P1:** bloqueador para implementar limites comerciais corretamente.
- **P2:** melhoria importante, mas que não impede a implementação.
- **P3:** melhoria futura.

### D1 — Ausência de `maxMembers` (P1)

**Descrição:** Não existe campo `maxMembers` nem equivalente em `billing_plan`, `tenant_plan_assignment`, `commercialSnapshot`, `organization_member`, `organization_invitation` ou qualquer serviço. Não há verificação de limite de membros em `addMember`, `createInvitation` ou `acceptInvitation`.

**Evidência:** Busca de texto por `maxMembers`, `memberLimit`, "member limit" — zero ocorrências em todo o repositório. Confirmado pelos subagentes 1 e 3.

**Impacto:** Uma organização pode criar/aceitar membros ilimitados, independentemente do plano contratado. A Etapa 7 não pode impor limites de membros sem essa estrutura.

**Recomendação:** Adicionar campo de limite de membros ao plano/assignment (ou `commercialSnapshot`) e verificar em `addMember`, `createInvitation` e `acceptInvitation`, com lock concorrente para impedir ultrapassagem por operações simultâneas.

**Arquivos envolvidos:** `packages/db/src/schemas/billing.ts`, `packages/db/src/schemas/assignment.ts`, `packages/db/src/schemas/organizations.ts`, `apps/api/src/modules/organizations/organizations.service.ts`, `packages/billing-core/src/assignment.service.ts`.

### D2 — Nenhuma verificação de cota/franquia antes de executar operações (P1)

**Descrição:** O consumo é registrado em `usage_event` após a operação (fastpath após criar validação, deep após concluir enriquecimento). Não há verificação de que a organização tem franquia disponível ANTES de executar a validação. A `QuotaExceededError` só ocorre dentro de `recordUsageEventInTx`, já após a operação de negócio.

**Evidência:** `fastpath.ts` cria a validação primeiro (linhas ~735-839) e só então chama `recordUsageEventInTx` (linha ~874). `deep-enrich.persistence.ts` emite evento após concluir. O `AuthorizationService.checkOperationalAccess` não consulta `monthly_quota` nem `billing_plan_service.includedQuantity`.

**Impacto:** Operações podem ser executadas sem franquia, gerando consumo não autorizado. O bloqueio ocorre tarde demais (após a execução).

**Recomendação:** Estender `AuthorizationService` ou criar um middleware de cobrança prévia que verifique saldo de franquia antes de liberar operações faturáveis, e integre com o fluxo de débito de forma atômica.

**Arquivos envolvidos:** `apps/api/src/modules/authorization/authorization.service.ts`, `apps/api/src/services/fastpath.ts`, `apps/worker/src/modules/deep-enrich/deep-enrich.persistence.ts`, `packages/db/src/usage-metering.ts`.

### D3 — `monthly_quota` não gerenciada comercialmente (P1)

**Descrição:** `tenant.monthly_quota` existe mas não tem endpoint para definição/alteração. `tenant_quota_audit` existe mas nunca é preenchida por qualquer endpoint (ADR-0044 item 4, correção PR #63). Não há renovação automática mensal da cota (reset implícito apenas por `date_trunc('month')` na consulta).

**Evidência:** `apps/api/src/modules/usage/usage.service.ts` `getQuota` lê `tenant.monthly_quota` mas não há rota para gravá-la. `admin-organizations.service.ts` `getUsage` recebe `monthlyQuota` como parâmetro (lido do tenant) mas não a altera.

**Impacto:** Não é possível definir quotas diferentes por organização via API. A cota global de `tenant` não está vinculada ao plano contratado.

**Recomendação:** Criar endpoint administrativo para definir `tenant.monthly_quota` (ou substituir pela franquia do plano via `billing_plan_service.includedQuantity`). Implementar mecanismo de renovação mensal.

**Arquivos envolvidos:** `packages/db/src/schemas/tenancy.ts`, `packages/db/src/schemas/usage.ts`, `apps/api/src/modules/usage/usage.service.ts`, `apps/api/src/modules/usage/usage.routes.ts`, `packages/db/src/usage-metering.ts`.

### D4 — Janela de corrida entre autorização e débito (P1)

**Descrição:** `AuthorizationService.checkOperationalAccess` (autorização) e `recordUsageEventInTx` (débito/contabilização) são chamadas separadas, não atômicas. Não há garantia de que a operação autorizada será debitada, nem que o débito só ocorre se autorizado.

**Evidência:** `fastpath.ts` executa a validação de negócio primeiro, depois registra consumo. `AuthorizationService` é um middleware separado (`requireOperationalAccess`) que não interage com o serviço de uso.

**Impacto:** Janela de corrida: operação pode ser executada sem contabilização, ou contabilizada sem autorização prévia clara.

**Recomendação:** Integrar verificação de franquia e débito dentro do mesmo ponto de decisão (extensão do `AuthorizationService` ou novo middleware de cobrança), garantindo consistência atômica.

**Arquivos envolvidos:** `apps/api/src/modules/authorization/authorization.service.ts`, `apps/api/src/modules/authorization/authorization.middleware.ts`, `packages/db/src/usage-metering.ts`.

### D5 — `debitMode` declarado mas não consumido (P2)

**Descrição:** `PlanFeatures.debitMode` (`strict` | `grace`) é definido e validado em `plan.service.ts` (l. 66, 120-122) e `billing-plan.schema.ts` (l. 19), mas não há conexão com o mecanismo de uso metering. A cota hard é sempre aplicada da mesma forma, independentemente do modo.

**Evidência:** `usage-metering.ts` não lê `debitMode` de lugar algum. `recordUsageEventInTx` aplica `QuotaExceededError` sempre que `consumido + unidades > monthly_quota`, sem distinção de modo.

**Impacto:** O modo `grace` (permitir saldo negativo) e `strict` (bloquear sem saldo) não têm efeito operacional.

**Recomendação:** Conectar `debitMode` ao `recordUsageEventInTx`: `strict` bloqueia quando não há saldo; `grace` permite exceder (registrando débito negativo ou permitindo consumo além do limite).

**Arquivos envolvidos:** `packages/billing-core/src/plan.service.ts`, `packages/db/src/usage-metering.ts`, `packages/db/src/schemas/billing.ts`.

### D6 — Campos órfãos `validationsUsed` / `credentialsUsed` (P2)

**Descrição:** `tenant_subscription.validations_used` e `credentials_used` existem no schema (billing.ts l. 127-128) com default 0, mas não são lidos nem escritos por nenhum serviço ou controller. Zero matches no código.

**Evidência:** Busca exaustiva em `apps/api/src`, `packages/billing-core/src` — nenhuma referência.

**Impacto:** Campos mortos no schema. Podem ser removidos ou implementados para rastrear consumo por assinatura.

**Recomendação:** Remover ou implementar uso desses campos para contabilizar consumo vinculado à assinatura.

**Arquivos envolvidos:** `packages/db/src/schemas/billing.ts`.

### D7 — Nenhuma verificação de capacidade (`features`) no backend (P2)

**Descrição:** `billing_plan.features` (JSONB) e `billing_plan_service.enabled` existem, mas não há middleware ou serviço que rejeite uma operação porque o plano não habilita certo recurso/serviço.

**Evidência:** `authorization.service.ts` não consulta `features` nem `enabled`. Rotas operacionais não verificam se o serviço solicitado está habilitado no plano.

**Impacto:** Funcionalidades podem ser acessadas diretamente pela API mesmo quando desabilitadas no plano.

**Recomendação:** Estender `AuthorizationService` ou criar serviço de capacidades que verifique `features` e `enabled` antes de operações específicas.

**Arquivos envolvidos:** `apps/api/src/modules/authorization/authorization.service.ts`, `packages/db/src/schemas/billing.ts`, `packages/db/src/schemas/catalog.ts`.

### D8 — Débito da wallet best-effort (P2)

**Descrição:** `debitWalletForValidation` é best-effort: se não há wallet ou saldo insuficiente, retorna `skipped` e não aborta a transação. O evento de uso fica como `billable = true` mas o débito no ledger não ocorreu.

**Evidência:** `packages/db/src/wallet.ts` l. 11-18 (confirmado pelo subagente 2).

**Impacto:** Divergência entre uso medido (faturável) e cobrança efetiva no ledger.

**Recomendação:** Tornar o débito atômico com o evento de uso, ou tratar explicitamente a divergência em processo de reconciliação.

**Arquivos envolvidos:** `packages/db/src/wallet.ts`, `apps/api/src/services/fastpath.ts`, `apps/worker/src/modules/deep-enrich/deep-enrich.persistence.ts`.

### D9 — `createAssignment` deprecated ainda exposto (P3)

**Descrição:** `makeAssignmentService` expõe `createAssignment` marcado como `@deprecated` (assignment.service.ts l. 513-538).

**Impacto:** Baixo. Código morto que pode confundir desenvolvedores.

**Recomendação:** Remover ou manter apenas para compatibilidade, documentando claramente.

**Arquivos envolvidos:** `packages/billing-core/src/assignment.service.ts`.

---

## E. Proposta de arquitetura

A proposta prioriza o reaproveitamento das estruturas existentes, sem criar novas tabelas, serviços ou abstrações a menos que as atuais não atendam à necessidade.

### E.1 Membros

**Problema:** Não existe `maxMembers` nem verificação de limite. `addMember`, `createInvitation` e `acceptInvitation` não contam membros.

**Proposta (reaproveitando estruturas existentes):**

- Adicionar campo `max_members` (integer, nullable) à tabela `billing_plan` e replicá-lo no `commercialSnapshot` do `tenant_plan_assignment` (já contém franquias e serviços).
- Alternativamente, se o limite de membros for uma franquia de serviço, associá-lo via `billing_plan_service` com um serviço membro (ex.: `catalog_service` slug `members`). Isso reutiliza a estrutura de `included_quantity`/`max_usage` já existente.
- Em `addMember` e `acceptInvitation`: antes de inserir em `organization_member`, contar membros existentes (`SELECT count(*) FROM organization_member WHERE tenant_id = $1`) dentro de `withTenant` com `FOR UPDATE` no tenant, e rejeitar se `count >= max_members`.
- Em `createInvitation`: não bloquear na criação do convite (convites são reservas, não membros ativos), mas bloquear no `acceptInvitation` (momento em que o membro se torna ativo). Isso evita rejeitar convites que podem expirar sem serem aceitos.
- Concorrência: usar `SELECT ... FROM tenant WHERE tenant_id = $1 FOR UPDATE` dentro da transação de `acceptInvitation` para serializar aceites simultâneos. O `WHERE acceptedAt IS NULL` já protege contra double-accept do mesmo convite, mas não contra dois convites diferentes sendo aceitos simultaneamente quando resta apenas uma vaga.

**Por que não criar nova tabela:** `organization_member` já armazena todos os membros; basta contar linhas existentes. `billing_plan` já tem campos de limite numéricos (`max_validations_per_month`, etc.).

### E.2 Franquias

**Problema:** `monthly_quota` existe mas não é gerenciada comercialmente; não está vinculada ao plano; os campos `includedValidations`/`maxValidationsPerMonth` de `billing_plan` não são usados para limitar consumo.

**Proposta (reaproveitando estruturas existentes):**

- Usar `billing_plan_service.included_quantity` como a franquia contratada por serviço (já existe no schema e no snapshot).
- Manter `tenant.monthly_quota` como cota global de fallback, ou derivá-la do plano na atribuição (escrever no snapshot e sincronizar para `tenant.monthly_quota` na criação/atualização da assignment).
- No `recordUsageEventInTx`: a verificação de cota já existe (`consumed + units > monthly_quota`). O que falta é garantir que `monthly_quota` reflita a franquia do plano vigente.
- Renovaçao mensal: o reset já ocorre implicitamente por `date_trunc('month', transaction_timestamp())` na consulta de cota. Não é necessário job separado; o período de referência é o mês civil corrente.
- Quando a organização troca de plano (upgrade/downgrade): recalcular `tenant.monthly_quota` com base no novo plano, dentro da mesma transação da `replaceAssignment`.

**Por que não criar nova tabela:** `tenant.monthly_quota` + `usage_event` + `usage_billing_unit` já formam um mecanismo completo de cota. Basta popular `monthly_quota` com o valor do plano.

### E.3 Capacidades

**Problema:** `billing_plan.features` (JSONB) e `billing_plan_service.enabled` existem, mas não são verificados antes de executar operações.

**Proposta (reaproveitando estruturas existentes):**

- Estender `AuthorizationService.checkOperationalAccess` (ou criar um método separado `checkPlanCapability`) para verificar:
  - `features.features[]` (flags do plano) para funcionalidades globais.
  - `billing_plan_service.enabled` para serviços específicos.
- Expor como middleware `requirePlanCapability(feature)` ou `requirePlanService(serviceId)` a ser aplicado em rotas que precisam de capacidade específica.
- Não criar novo serviço de capacidades: o `AuthorizationService` já é o ponto único de decisão operacional (ADR-0050).

**Por que não criar nova abstração:** `AuthorizationService` já centraliza a decisão operacional e tem acesso ao `tenant_plan_assignment` + `commercialSnapshot`.

### E.4 Consumo

**Problema:** O consumo é registrado após a operação; não há verificação prévia de franquia; `debitMode` não é consumido; débito da wallet é best-effort.

**Proposta (reaproveitando estruturas existentes):**

- Mover a verificação de cota para ANTES da execução da operação de validação (middleware de cobrança prévia), usando `recordUsageEventInTx` com reserva de unidade (ou apenas verificação sem inserção, se a operação ainda não ocorreu).
- Conectar `debitMode` ao `recordUsageEventInTx`: `strict` → bloqueia quando `consumed >= quota`; `grace` → permite exceder (registra, mas sem erro).
- Tornar o débito da wallet atômico com o evento de uso: se `debitWalletForValidation` falhar, fazer rollback do evento de uso (ou vice-versa), dentro da mesma transação.
- Manter a dupla camada de idempotência (`usage_event_idempotency` + `usage_billing_unit`) que já evita duplicação.

**Por que não criar nova tabela:** O mecanismo de uso metering já é robusto; faltam apenas ajustes de integração.

### E.5 Integração com autorização centralizada

**Problema:** `AuthorizationService.checkOperationalAccess` não considera franquias nem capacidades.

**Proposta (extensão, não substituição):**

- Adicionar ao `OperationalAuthorizationResult` campos `quotaOk` e `capabilitiesOk` (ou um `blockedReason` específico para cota/capacidade).
- Criar `requireOperationalAccessWithQuota` ou estender `requireOperationalAccess` para também verificar cota e capacidade antes de liberar rotas operacionais.
- Manter a separação: `requireOperationalAccess` continua verificando estado comercial (onboarding, assignment, termos, assinatura); a verificação de cota/capacidade é uma camada adicional.

**Por que não substituir:** ADR-0050 estabelece `AuthorizationService` como ponto único de decisão. Estendê-lo é consistente com a arquitetura existente.

---

## F. Plano de implementação

A Etapa 7 será dividida em PRs pequenos e independentes, respeitando dependências técnicas. A sequência evita implementar o frontend antes de estabilizar os contratos e regras de domínio.

### PR 1 — Limite de membros (modelo e serviço)

**Objetivo:** Adicionar suporte a `maxMembers` e verificar antes de criar/aceitar membros.

**Escopo:**

- Adicionar `max_members` a `billing_plan` (coluna integer nullable) e replicar em `commercialSnapshot` de `tenant_plan_assignment`.
- Em `addMember` e `acceptInvitation`: contar membros existentes com lock `FOR UPDATE` no tenant; rejeitar se `count >= max_members`.
- Não bloquear em `createInvitation` (convites não são membros ativos).

**Arquivos envolvidos:**

- `packages/db/src/schemas/billing.ts`
- `packages/db/src/schemas/assignment.ts` (tipo `CommercialPlanSnapshotV1`)
- `packages/billing-core/src/assignment.service.ts` (`buildCommercialSnapshot`)
- `apps/api/src/modules/organizations/organizations.service.ts` (`addMember`, `acceptInvitation`)
- `packages/contracts/src/organization.ts` (DTOs, se necessário)

**Alterações de banco:** Nova coluna `max_members` em `billing_plan` (nullable). Não há migration nesta tarefa de auditoria (apenas proposta).

**APIs afetadas:** `POST /organizations/:tenantId/members`, `POST /organizations/invitations/accept`.

**Testes necessários:**

- Teste de unidade: contagem de membros e rejeição quando atinge `max_members`.
- Teste de concorrência: dois `acceptInvitation` simultâneos com uma vaga restante.
- Teste de integração: fluxo completo criar → convidar → aceitar com limite.

**Critérios de aceite:**

- Organização não pode exceder `max_members` por operações concorrentes.
- Convites pendentes não contam como membros até o aceite.
- `acceptInvitation` rejeita quando não há vaga.

**Dependências:** Nenhuma.

### PR 2 — Franquia vinculada ao plano e cota gerenciada

**Objetivo:** Vincular `tenant.monthly_quota` à franquia do plano e criar endpoint administrativo para gerenciar cota.

**Escopo:**

- Na criação/atualização de `tenant_plan_assignment`, escrever `monthly_quota` no tenant com base no `included_validations` do plano (ou somar `included_quantity` dos serviços vinculados).
- Criar endpoint administrativo `PATCH /admin/organizations/:tenantId/quota` para definir `tenant.monthly_quota` (com auditoria em `tenant_quota_audit`).
- Implementar renovação mensal: o reset é implícito por `date_trunc('month')` na consulta; não é necessário job separado, mas documentar o comportamento.

**Arquivos envolvidos:**

- `packages/db/src/schemas/tenancy.ts` (já tem `monthly_quota`)
- `packages/db/src/schemas/usage.ts` (`tenant_quota_audit` já existe)
- `packages/billing-core/src/assignment.service.ts` (`insertAssignment` — gravar quota)
- `apps/api/src/modules/admin-organizations/admin-organizations.service.ts` (novo método para definir quota)
- `apps/api/src/modules/admin-organizations/admin-organizations.routes.ts` (nova rota)
- `apps/api/src/modules/admin-organizations/admin-organizations.schema.ts` (schema da requisição)

**Alterações de banco:** Nenhuma (colunas e tabelas já existem). Apenas popular `tenant_quota_audit` via endpoint.

**APIs afetadas:** Nova rota admin de quota.

**Testes necessários:**

- Teste de unidade: sincronização de quota na criação da assignment.
- Teste de integração: endpoint admin define quota e `getQuota` reflete o valor.
- Teste de auditoria: `tenant_quota_audit` preenchido ao alterar quota.

**Critérios de aceite:**

- `tenant.monthly_quota` reflete a franquia do plano atribuído.
- Endpoint admin pode alterar quota com registro de auditoria.
- `getQuota` retorna `remainingUnits` correto.

**Dependências:** PR 1 (opcional, mas recomendado para consistência).

### PR 3 — Verificação de cota antes da execução (middleware de cobrança)

**Objetivo:** Verificar franquia disponível ANTES de executar operações faturáveis.

**Escopo:**

- Criar middleware de cobrança prévia que consulte `tenant.monthly_quota` e consumo corrente antes de liberar rotas de validação.
- Integrar com `AuthorizationService` ou como middleware separado aplicado após `requireOperationalAccess`.
- Reservar unidade de forma atômica (ou apenas verificar, se o débito ocorrer após).

**Arquivos envolvidos:**

- `apps/api/src/modules/authorization/authorization.service.ts` (extensão ou novo método)
- `apps/api/src/modules/authorization/authorization.middleware.ts` (novo middleware)
- `packages/db/src/usage-metering.ts` (`recordUsageEventInTx` — já existe, pode ser reutilizado)
- `apps/api/src/services/fastpath.ts` (ajuste para usar a verificação prévia)
- `apps/worker/src/modules/deep-enrich/deep-enrich.persistence.ts` (ajuste para deep)

**Alterações de banco:** Nenhuma.

**APIs afetadas:** Rotas operacionais (validações, documentos, etc.).

**Testes necessários:**

- Teste de unidade: middleware rejeita quando cota esgotada.
- Teste de integração: operação bloqueada quando `monthly_quota` atingida.
- Teste de concorrência: duas operações simultâneas com uma unidade restante.

**Critérios de aceite:**

- Operação faturável só executa se houver franquia disponível.
- `QuotaExceededError` (HTTP 429) retornado antes da execução quando cota esgotada.
- Duas operações concorrentes com uma unidade: apenas uma consegue.

**Dependências:** PR 2 (quota deve estar populada).

### PR 4 — `debitMode` efetivo no consumo

**Objetivo:** Conectar `debitMode` (`strict`/`grace`) ao mecanismo de uso metering.

**Escopo:**

- Em `recordUsageEventInTx`: ler `debitMode` do plano do tenant (via `tenant_plan_assignment` ou `commercialSnapshot`).
- `strict`: bloqueia quando `consumed >= quota` (comportamento atual da cota hard).
- `grace`: permite exceder a cota (registra evento, permite saldo negativo, não lança `QuotaExceededError`).

**Arquivos envolvidos:**

- `packages/db/src/usage-metering.ts` (`recordUsageEventInTx`)
- `packages/billing-core/src/plan.service.ts` (já valida `debitMode`)
- `packages/db/src/schemas/billing.ts` (já tem `features` com `debitMode`)

**Alterações de banco:** Nenhuma.

**APIs afetadas:** `/v1/usage/*`, rotas de validação.

**Testes necessários:**

- Teste de unidade: `strict` bloqueia, `grace` permite exceder.
- Teste de integração: plano com `grace` permite consumo além do quota.

**Critérios de aceite:**

- `debitMode = 'strict'` bloqueia quando cota esgotada.
- `debitMode = 'grace'` permite exceder a cota.

**Dependências:** PR 2 (precisa do plano/assignment para ler o modo).

### PR 5 — Verificação de capacidades no backend

**Objetivo:** Verificar `features` e `enabled` antes de executar operações específicas.

**Escopo:**

- Estender `AuthorizationService` com método `checkPlanCapability(tenantId, feature)` e `checkPlanService(tenantId, serviceId)`.
- Criar middlewares `requirePlanCapability(feature)` e `requirePlanService(serviceId)`.
- Aplicar em rotas que exigem capacidades específicas do plano.

**Arquivos envolvidos:**

- `apps/api/src/modules/authorization/authorization.service.ts`
- `apps/api/src/modules/authorization/authorization.middleware.ts`
- `packages/db/src/schemas/billing.ts` (`features`)
- `packages/db/src/schemas/catalog.ts` (`billing_plan_service.enabled`)

**Alterações de banco:** Nenhuma.

**APIs afetadas:** Rotas operacionais que dependem de capacidades específicas.

**Testes necessários:**

- Teste de unidade: `checkPlanCapability` retorna false quando flag ausente.
- Teste de integração: rota rejeitada (403) quando plano não tem a capability.

**Critérios de aceite:**

- Funcionalidade desabilitada no plano não pode ser acessada pela API.
- Middleware retorna 403 com código estável quando capacidade ausente.

**Dependências:** PR 3 (autorização centralizada já estendida).

### PR 6 — Débito atômico e tratamento de falhas

**Objetivo:** Tornar o débito da wallet atômico com o evento de uso.

**Escopo:**

- Em `recordUsageEventInTx` ou no chamador (`fastpath.ts`, `deep-enrich.persistence.ts`): se `debitWalletForValidation` falhar, fazer rollback do evento de uso (ou vice-versa).
- Garantir que não haja divergência entre `billable = true` e débito efetuado.

**Arquivos envolvidos:**

- `packages/db/src/wallet.ts` (`debitWalletForValidation`)
- `packages/db/src/usage-metering.ts`
- `apps/api/src/services/fastpath.ts`
- `apps/worker/src/modules/deep-enrich/deep-enrich.persistence.ts`

**Alterações de banco:** Nenhuma.

**APIs afetadas:** Nenhuma diretamente (mudança interna de consistência).

**Testes necessários:**

- Teste de unidade: falha no débito → rollback do evento de uso.
- Teste de integração: débito bem-sucedido → evento de uso persistido.

**Critérios de aceite:**

- Não há evento `billable = true` sem débito correspondente.
- Falha de débito não deixa evento órfão.

**Dependências:** PR 3 (consumo já vinculado a cota).

---

## G. Matriz de testes

| Área                    | Tipo de teste | Cenário                                             | Critério de aceite                           |
| ----------------------- | ------------- | --------------------------------------------------- | -------------------------------------------- |
| Limites de membros      | Unitário      | `addMember` com `max_members` atingido              | Rejeita com erro                             |
| Limites de membros      | Unitário      | `acceptInvitation` com `max_members` atingido       | Rejeita com erro                             |
| Limites de membros      | Concorrência  | Dois `acceptInvitation` simultâneos, uma vaga       | Apenas um sucesso                            |
| Limites de membros      | Integração    | Criar → convidar → aceitar com limite               | Fluxo completo respeita limite               |
| Franquias               | Unitário      | `getQuota` com `monthly_quota` populado             | `remainingUnits` correto                     |
| Franquias               | Unitário      | `recordUsageEventInTx` com cota esgotada            | `QuotaExceededError`                         |
| Franquias               | Concorrência  | Duas operações simultâneas, uma unidade             | Uma sucesso, uma replay/bloqueio             |
| Franquias               | Integração    | Troca de plano com franquia menor                   | Quota recalculada                            |
| Idempotência            | Unitário      | `recordUsageEventInTx` com mesma chave duas vezes   | `replayed: true`, sem duplicar               |
| Idempotência            | Unitário      | `usage_billing_unit` conflito (fast vs deep)        | Uma unidade faturável por validação          |
| Concorrência            | Concorrência  | Duas validações simultâneas, cota hard              | Não ultrapassa o limite                      |
| Troca de plano          | Integração    | `replaceAssignment` durante período                 | Nova assignment vigente, snapshot atualizado |
| Renovação de franquias  | Unitário      | Consumo no mês corrente vs anterior                 | `date_trunc('month')` isola períodos         |
| Capacidades             | Unitário      | `checkPlanCapability` com flag ausente              | Retorna false                                |
| Capacidades             | Integração    | Rota com `requirePlanCapability` sem flag           | HTTP 403                                     |
| Autorização             | Integração    | `requireOperationalAccess` com assinatura past_due  | HTTP 403 `SUBSCRIPTION_PAST_DUE`             |
| Autorização             | Integração    | `requireOperationalAccess` com operação in_progress | HTTP 409 `CONTRACTING_IN_PROGRESS`           |
| Compatibilidade billing | Integração    | `activateBilling` com plano atribuído               | Cria subscription e vincula assignment       |
| Compatibilidade billing | Integração    | Webhook Stripe atualiza subscription                | Status local sincronizado                    |

### Testes obrigatórios adicionais

- **RLS:** Executar consultas com role `app_user` para garantir isolamento por tenant (ADR-0044 item 8).
- **Savepoint:** Verificar que `ROLLBACK TO SAVEPOINT` em `recordUsageEventInTx` não desfaz o lock do tenant.
- **Replay:** Verificar que replay de idempotência não consome cota novamente (ADR-0044 item 5a).
- **Reconciliação:** Verificar que `reconcile` reporta divergências sem corrigir silenciosamente.

---

## H. Decisões pendentes

As seguintes decisões não podem ser tomadas apenas com base no código e exigem definição comercial:

1. **Quantidade real de membros por plano:** Não existe `maxMembers` em nenhum plano cadastrado. É necessário definir quantos membros cada plano comercial permite.

2. **Franquias comerciais de cada serviço:** `billing_plan_service.included_quantity` e `max_usage` existem no schema mas não há dados populados para planos específicos. É necessário definir as franquias por serviço de cada plano.

3. **Política de excedentes:** Quando a cota é esgotada, o que acontece? (bloquear, permitir com cobrança adicional, permitir com aviso). `debitMode` (`strict`/`grace`) existe mas não está conectado.

4. **Comportamento ao reduzir um plano abaixo do consumo atual:** Se uma organização consome 100 validações e muda para um plano com 50 incluídas, o que acontece com o excedente? (cobrar, bloquear, permitir com aviso).

5. **Recursos exclusivos de cada plano:** `billing_plan.features` (JSONB) existe mas não há definição de quais flags pertencem a cada plano. É necessário catalogar as capabilities de cada plano.

6. **Fonte de verdade da cota:** `tenant.monthly_quota` vs `billing_plan.included_validations` vs `billing_plan_service.included_quantity`. Qual deles determina o limite efetivo?

7. **Período de renovação:** Mensal (calendário) ou a partir da data da assinatura (`period_start`/`period_end`)? Atualmente o código usa `date_trunc('month')` (mês civil).

8. **Tratamento de assinatura inadimplente:** Quando a assinatura fica `past_due`/`unpaid`, as operações são bloqueadas pelo `AuthorizationService`, mas o consumo já registrado é mantido ou estornado?

---

## I. Configuração e cobrança de uso excedente

Esta seção complementa a auditoria da Etapa 7, investigando como implementar uma política de uso excedente configurável pelo cliente no dashboard do Verifier.

---

### I.1 Resumo executivo

O uso excedente **não está implementado como política configurável** no sistema atual. Os campos e mecanismos relacionados existem (`overagePriceMicros`, `debitMode`, `price_per_validation_micros`), mas são declarados sem consumo no fluxo de execução. O débito da wallet usa um valor fixo de 1.000.000 micros por validação, ignorando completamente o preço de excedente do plano. Não existe configuração por organização, não existe limite adicional configurável pelo cliente, e não existe separação entre consumo incluído e excedente.

---

### I.2 Diagnóstico do comportamento atual

#### I.2.1 `debitMode` — declarado, não consumido

**Arquivo:** `packages/billing-core/src/provider.ts` (linhas 71-78)

```ts
export interface PlanFeatures {
  readonly validationsIncluded: number
  readonly overagePriceMicros: number
  readonly debitMode: 'strict' | 'grace'
  readonly currency: Currency
  readonly trialDays?: number
  readonly features: readonly string[]
}
```

**Validação:** `packages/billing-core/src/plan.service.ts` (linhas 112-141) — `normalizePlanFeatures` valida que `debitMode` é `'strict'` ou `'grace'`, mas **não faz nada com o valor além de retornar**.

**Consumo no fluxo:** Zero. `recordUsageEventInTx` (`packages/db/src/usage-metering.ts`) não lê `debitMode`. O `fastpath.ts` (linha 890) e o `deep-enrich.persistence.ts` (linha 496) usam `debitWalletForValidation(tx, 1_000_000, ...)` com valor fixo, sem consultar o modo do plano.

**Conclusão:** `debitMode` existe como tipo e validação, mas **não afeta nenhuma decisão de execução**.

#### I.2.2 `overagePriceMicros` / `price_per_validation_micros` — declarado, não usado no débito

**Schema:** `packages/db/src/schemas/billing.ts` (linha 75)

```ts
pricePerValidationMicros: bigint('price_per_validation_micros', { mode: 'number' }).notNull().default(0),
```

**Zod:** `packages/api/src/modules/billing/billing-plan.schema.ts` (linha 18)

```ts
overagePriceMicros: z.number().int().nonnegative(),
```

**Persistência:** `packages/billing-core/src/plan.service.ts` (linhas 239, 380) — `pricePerValidationMicros: features.overagePriceMicros` é gravado em `billing_plan`.

**Derivação de preço:** `packages/billing-core/src/plan.service.ts` (linhas 580-602) — `getPlanPricing` retorna `overagePriceMicros: features.overagePriceMicros` mas **não é consumido por nenhum chamador** no fluxo de uso.

**Débito real:** `apps/api/src/services/fastpath.ts` (linha 890)

```ts
await debitWalletForValidation(tx, 1_000_000, validationId, idempotencyKey)
```

O valor é **fixo em 1.000.000 micros** (1 real), ignorando completamente `overagePriceMicros` e `price_per_validation_micros`.

**Conclusão:** O preço de excedente existe no schema e nos planos de teste (ex: `apps/api/tests/admin-organizations.int.test.ts` linhas 52-53), mas **não é usado no fluxo de débito**.

#### I.2.3 `tenant.monthly_quota` — cota global, não vinculada ao plano

**Schema:** `packages/db/src/schemas/tenancy.ts` (linha 24)

```ts
monthlyQuota: bigint('monthly_quota', { mode: 'number' }),
```

**Uso:** `apps/api/src/modules/usage/usage.service.ts` `getQuota` (linhas 139-208) — lê `tenant.monthly_quota` e calcula `remainingUnits`. Não há endpoint para definição. Não há vinculação ao plano contratado.

**Verificação de cota:** `packages/db/src/usage-metering.ts` (linhas 192-228) — apenas `consumedUnits + units > monthly_quota` → `QuotaExceededError`. Não considera `billing_plan_service.included_quantity` nem `max_usage`.

#### I.2.4 `usage_billing_unit` — identidade comercial, garante unicidade

**Schema:** `packages/db/src/schemas/usage.ts` (linhas 65-76)

```ts
export const usageBillingUnit = pgTable(
  'usage_billing_unit',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenant.tenantId),
    validationId: uuid('validation_id').notNull(),
    eventId: uuid('event_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.validationId] })],
)
```

Garante que no máximo uma unidade faturável existe por `tenant_id + validation_id`, independente do caminho técnico (fast ou deep).

#### I.2.5 O que acontece quando a franquia é esgotada?

**Fast path** (`apps/api/src/services/fastpath.ts` linhas 872-891):

- `recordUsageEventInTx` é chamado. Se `monthly_quota` for excedido, lança `QuotaExceededError`.
- O erro sobe para o error handler global em `apps/api/src/app.ts` (linhas 369-374) → HTTP 429 `QUOTA_EXCEEDED`.
- A validação já foi criada antes do registro de uso (linhas ~735-839), então a operação de negócio já ocorreu quando o erro é lançado.

**Deep path** (`apps/worker/src/modules/deep-enrich/deep-enrich.persistence.ts` linhas 498-548):

- `QuotaExceededError` é capturado internamente.
- A validação recebe `status = 'blocked_quota'`, `completedAt = null`.
- Evento `validation.blocked_quota` é publicado na outbox.
- O erro NÃO é relançado; o worker decide o fluxo de retry.

#### I.2.6 O que acontece quando o consumo ultrapassa a franquia?

Não acontece nada de diferente além do `QuotaExceededError` (fast path) ou `blocked_quota` (deep path). Não há cobrança adicional, não há débito de excedente, não há limite adicional configurável.

#### I.2.7 Existe cobrança financeira efetiva pelo excedente?

**Não.** O débito da wallet (`debitWalletForValidation`) é sempre de 1.000.000 micros fixos por validação faturável, sem distinguir se está dentro ou fora da franquia. Não existe mecanismo de cobrança adicional por excedente.

#### I.2.8 O `grace` permite realmente exceder?

**Não.** `debitMode` não é consultado em nenhum ponto do fluxo de uso. Tanto `strict` quanto `grace` se comportam identicamente: bloqueiam quando `consumed + units > monthly_quota`.

#### I.2.9 Risco de consumo ilimitado involuntariamente?

**Sim.** Como `debitMode` não é consumido e não há verificação prévia de franquia antes da execução da operação de negócio, uma organização pode executar validações além da franquia sem que haja qualquer bloqueio preventivo. O `QuotaExceededError` só ocorre no registro de uso (após a execução), e no deep path é capturado internamente sem bloquear a execução anterior.

---

### I.3 Fluxo técnico atual de consumo

```
┌─────────────────────────────────────────────────────────────────────────┐
│  FAST PATH (apps/api/src/services/fastpath.ts)                          │
├─────────────────────────────────────────────────────────────────────────┤
│  1. Cria validation + claim + evidence + signal (tx)                    │
│  2. Determina billable = !externalUnavailability                        │
│  3. recordUsageEventInTx (usage_event, usage_billing_unit, cota hard)   │
│     - Se QuotaExceededError → HTTP 429 (operação já executada)          │
│  4. Se billable: debitWalletForValidation(tx, 1_000_000, ...)           │
│     - Valor FIXO, ignora overagePriceMicros do plano                    │
│     - Best-effort: skipped se saldo insuficiente, NÃO aborta            │
└─────────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────────┐
│  DEEP PATH (apps/worker/src/modules/deep-enrich/deep-enrich.persistence) │
├─────────────────────────────────────────────────────────────────────────┤
│  1. Conclui enriquecimento                                              │
│  2. recordUsageEventInTx                                                │
│     - Se QuotaExceededError → status='blocked_quota', erro NÃO relançado │
│  3. Se billable: debitWalletForValidation(tx, 1_000_000, ...)           │
│     - Valor FIXO, ignora overagePriceMicros do plano                    │
└─────────────────────────────────────────────────────────────────────────┘
```

**Pontos de decisão de uso excedente:** Nenhum. Não existe código que decida se exceder a franquia é permitido, qual é o limite máximo, ou qual preço cobrar.

---

### I.4 Modelo de dados atual

| Entidade                                    | Campo                         | Tipo                | Usado para excedente?      |
| ------------------------------------------- | ----------------------------- | ------------------- | -------------------------- |
| `billing_plan`                              | `overagePriceMicros`          | bigint, default 0   | ❌ Não (apenas armazenado) |
| `billing_plan`                              | `price_per_validation_micros` | bigint, default 0   | ❌ Não (apenas armazenado) |
| `billing_plan.features`                     | `debitMode`                   | 'strict' \| 'grace' | ❌ Não (apenas validado)   |
| `billing_plan.features`                     | `overagePriceMicros`          | number              | ❌ Não (apenas validado)   |
| `billing_plan`                              | `maxValidationsPerMonth`      | integer, nullable   | ❌ Não                     |
| `tenant_plan_assignment.commercialSnapshot` | `pricePerValidationMicros`    | number              | ❌ Não (apenas snapshot)   |
| `tenant_plan_assignment.commercialSnapshot` | `maxValidationsPerMonth`      | number \| null      | ❌ Não                     |
| `tenant.monthly_quota`                      | `monthly_quota`               | bigint, nullable    | ⚠️ Cota global apenas      |
| `usage_event`                               | `billable`                    | boolean             | ⚠️ Marca faturável         |
| `usage_billing_unit`                        | `(tenant_id, validation_id)`  | PK composta         | ⚠️ Unicidade comercial     |

**Não existe:**

- Tabela de configurações de excedente por organização (`tenant_billing_settings` ou equivalente).
- Campo de limite máximo de excedente por plano ou por organização.
- Campo de preço unitário de excedente vinculado ao débito real.
- Separação entre consumo incluído e consumo excedente.

---

### I.5 Modelo de dados proposto (sem nova tabela, se possível)

**Reutilização de estruturas existentes:**

1. **Condições comerciais do plano:** `billing_plan` já tem `overagePriceMicros`, `price_per_validation_micros`, `features.debitMode`, `maxValidationsPerMonth`. O `commercialSnapshot` do `tenant_plan_assignment` já congela `pricePerValidationMicros` e `maxValidationsPerMonth`. **Não é necessário criar nova tabela para o plano.**

2. **Preferências configuradas pelo cliente:** Não existe estrutura adequada. Seria necessária uma entidade para armazenar:
   - `tenant_id` (FK)
   - `overage_enabled` (boolean)
   - `overage_limit_additional` (integer — limite adicional mensal configurado pelo cliente)
   - `overage_limit_max_allowed` (integer — máximo permitido pelo plano, derivado do commercialSnapshot)
   - `updated_at`, `updated_by`

   **Candidato:** nova tabela `tenant_billing_settings` (ou reutilizar `tenant` com colunas adicionais, mas isso polui a tabela de tenancy).

3. **Consumo efetuado e excedente:** `usage_event` com `billable = true` já registra o consumo. A separação entre incluído e excedente pode ser feita por consulta (consumido ≤ included = incluído; consumido > included = excedente), sem nova tabela.

4. **Valor financeiro devido pelo excedente:** Não existe. Seria calculado: `(consumido - included) × overagePriceMicros`.

**Recomendação:** Criar `tenant_billing_settings` para preferências do cliente, mantendo `billing_plan` + `commercialSnapshot` como fonte de verdade das condições comerciais do plano, e `usage_event` como fonte de consumo efetuado.

---

### I.6 Regras de negócio recomendadas

| Situação                                                           | Comportamento esperado                                    |
| ------------------------------------------------------------------ | --------------------------------------------------------- |
| Franquia disponível                                                | Permitir operação (comportamento atual)                   |
| Franquia esgotada, excedente desabilitado                          | Bloquear (`QuotaExceededError` / `blocked_quota`)         |
| Franquia esgotada, excedente habilitado                            | Permitir até `included + overage_limit_additional`        |
| Limite excedente atingido                                          | Bloquear                                                  |
| Plano não permite excedente (`maxValidationsPerMonth` = null ou 0) | Impedir habilitação                                       |
| Cliente reduz limite abaixo do consumo atual                       | Bloquear novas operações até consumo ≤ limite             |
| Cliente desabilita excedente durante o período                     | Bloquear novas operações excedentes, manter já realizadas |
| Cliente aumenta limite durante o período                           | Permitir novas operações até o novo limite                |

**Fonte de verdade para cada informação:**

1. Condições comerciais do plano → `billing_plan` + `commercialSnapshot`
2. Preferências do cliente → `tenant_billing_settings` (nova)
3. Consumo efetuado → `usage_event` (billable = true)
4. Consumo excedente → `usage_event` filtrado (consumido > included)
5. Valor financeiro devido → cálculo derivado, não armazenado

---

### I.7 Integração com Stripe e wallet

**Estado atual da wallet:**

- `packages/db/src/wallet.ts` — `debitWalletForValidation` é **best-effort**: se wallet ausente ou saldo insuficiente, retorna `skipped` e NÃO aborta a transação. O ledger nunca fica negativo.
- O débito é sempre de 1.000.000 micros fixos por validação.

**Stripe:**

- `packages/billing-core/src/provider.ts` — `reportUsage` existe na interface `BillingProvider` (linhas 455-460) para usage metering, mas não há evidência de uso no fluxo de excedente.
- `tenant_subscription` tem `provider_subscription_id` para sincronização com Stripe.
- Invoices e pagamentos são sincronizados via webhooks (`apps/api/src/modules/billing/billing.service.ts`).

**Decisões pendentes (não deduzir do código):**

- Se o excedente é cobrado via Stripe (pós-pago) ou debitado da wallet (pré-pago).
- Se `debitWalletForValidation` deve continuar best-effort ou se falha de débito deve abortar a operação quando excedente está envolvido.
- Como reconciliar consumo excedente registrado localmente com valores cobrados pelo Stripe.

**Risco:** Não propor débito automático na wallet sem comprovar que essa é a regra comercial desejada e compatível com a arquitetura existente.

---

### I.8 Impactos no dashboard do Verifier

**Rotas frontend existentes:**

- `apps/verifier-dashboard/src/pages/dashboard.tsx` — exibe organização, membros, API keys.
- `apps/verifier-dashboard/src/pages/members.tsx` — gerenciamento de membros.
- `apps/verifier-dashboard/src/pages/onboarding/BillingStep.tsx` — etapa de billing no onboarding.
- `apps/verifier-dashboard/src/App.tsx` — roteamento.

**Endpoints backend existentes:**

- `GET /organizations/:tenantId/billing` (`verifier-billing.routes.ts`) — retorna `BillingState` com assignment, operation, subscription, paymentIntent, accessAuthorized, blockedReason. **Não retorna consumo, cota ou excedente.**
- `GET /v1/usage/consumption`, `/quota`, `/events`, `/reconcile` — protegidos por `requireOperationalAccess`. Retornam consumo e cota.

**O que falta no dashboard do Verifier:**

- Nenhuma página/secao de "configurações de cobrança" ou "uso excedente" existe (busca por "excedente", "overage", "quota", "billing settings" retornou zero resultados em `apps/verifier-dashboard/src` e `apps/dashboard/src`).

**Novos endpoints necessários:**

- `GET /organizations/:tenantId/billing-settings` — ler configurações de excedente.
- `PATCH /organizations/:tenantId/billing-settings` — atualizar (habilitar/desabilitar, limite adicional).
- Validação obrigatória no backend: cliente não pode exceder `maxValidationsPerMonth` do plano.

**Permissões:** Owner/admin da organização (mesmo padrão de `requireOrganizationAccess` + `requireAdminOrOwner`).

---

### I.9 Riscos de concorrência e integridade

| Risco                                         | Descrição                                             | Mitigação existente                                     | Mitigação necessária                                       |
| --------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------- |
| Duas operações simultâneas, última unidade    | Duas requisições consomem a última unidade disponível | `FOR NO KEY UPDATE` no tenant em `recordUsageEventInTx` | Manter e estender para incluir limite excedente            |
| Duas requisições ultrapassam limite excedente | Consumo excedente além do configurado                 | Nenhuma                                                 | Lock no tenant + verificação de `included + overage_limit` |
| Alteração de limite durante operações         | Limite mudado enquanto consumo está em andamento      | Nenhuma                                                 | Transação com lock no tenant para leitura e gravação       |
| Retry de operações                            | Débito duplicado                                      | `usage_billing_unit` + `usage_event_idempotency`        | Manter idempotência                                        |
| Falha entre negócio e consumo                 | Validação criada, consumo não registrado              | `QuotaExceededError` lança após criação                 | Transação atômica ou reconciliação                         |
| Falha de comunicação com Stripe               | Cobrança excedente não confirmada                     | Webhooks com idempotência (`provider_webhook_event`)    | Processamento idempotente de webhooks                      |

**Critério crítico:** O sistema não pode permitir que requisições concorrentes ultrapassem `included + overage_limit_additional`. O lock `FOR NO KEY UPDATE` no tenant já existe para cota hard; deve ser estendido para incluir o limite excedente configurado.

---

### I.10 Compatibilidade com organizações existentes

**Comportamento atual identificado:**

- Todas as organizações usam `tenant.monthly_quota` (se definida) como cota global.
- `debitMode` é `'grace'` nos planos de teste, mas não tem efeito.
- Não existe configuração de excedente por organização.

**Valor atribuído a organizações existentes:**

- Não há base para inferir qual deveria ser o comportamento. Não presumir que todas devam continuar com excedente habilitado ou desabilitado.

**Comportamento para novas organizações:**

- Recomendação inicial: não receber autorização implícita para uso excedente. `overage_enabled = false` por padrão.

**Estratégia de migration:**

- Qualquer mudança nas condições comerciais existentes deve ser explícita e fundamentada.
- Não alterar silenciosamente o comportamento de organizações existentes.

**Risco:** Alterar `monthly_quota` ou adicionar configurações de excedente sem migration explícita pode mudar silenciosamente as condições comerciais de organizações já em operação.

---

### I.11 Sequência recomendada de PRs

| PR  | Objetivo                                                                                                                                        | Dependências             | Alterações de banco                   | APIs afetadas                               |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ------------------------------------- | ------------------------------------------- |
| 1   | Estrutura comercial do plano: vincular `maxValidationsPerMonth` ao `commercialSnapshot` e validar que excedente só é possível se plano permitir | PR de membros (opcional) | Nenhuma (campos existem)              | `/plans/*`, admin assignment                |
| 2   | Configurações de excedente por organização: tabela `tenant_billing_settings`                                                                    | PR 1                     | Nova tabela `tenant_billing_settings` | `/organizations/:tenantId/billing-settings` |
| 3   | Motor de reserva/confirmação/liberação de consumo com limite excedente                                                                          | PR 2                     | Nenhuma                               | `/v1/usage/*`, fastpath, deep-enrich        |
| 4   | Política de autorização: verificar excedente no `AuthorizationService`                                                                          | PR 3                     | Nenhuma                               | Middleware `requireOperationalAccess`       |
| 5   | Cobrança financeira: integrar excedente com Stripe/wallet                                                                                       | PR 4                     | Nenhuma                               | Webhooks, wallet                            |
| 6   | Interface no Verifier: configuração e acompanhamento de excedente                                                                               | PR 2                     | Nenhuma                               | Frontend Verifier                           |
| 7   | Indicadores administrativos e reconciliação                                                                                                     | PR 5                     | Nenhuma                               | Admin dashboard                             |

---

### I.12 Decisões comerciais pendentes

As seguintes decisões **não podem ser tomadas apenas com base no código** e exigem confirmação comercial:

1. **O uso excedente é pré-pago (wallet) ou pós-pago (Stripe)?** Não assumir que wallet e consumo excedente são a mesma coisa.
2. **Qual é o valor padrão de `maxValidationsPerMonth` para planos que permitem excedente?** Não inventar valores comerciais.
3. **O `debitMode='grace'` deve permitir exceder a franquia com cobrança, ou apenas evitar bloqueio?** O código não define essa semântica.
4. **Organizações existentes devem começar com excedente habilitado ou desabilitado?** Recomendação inicial: desabilitado, mas requer decisão comercial.
5. **Falha de débito na wallet deve abortar a operação quando excedente está envolvido?** Hoje é best-effort (não aborta).
6. **Como reconciliar consumo excedente local com valores cobrados pelo Stripe?** Não existe mecanismo atual.

---

## Validação final

1. ✅ O relatório cobre todos os pontos obrigatórios (4.1 a 4.6, seções A a H, e seção I sobre uso excedente).
2. ✅ Referências aos arquivos e símbolos citados são concretas (números de linha e caminhos absolutos).
3. ✅ Fatos comprovados (evidências de código) estão diferenciados de recomendações (propostas de arquitetura).
4. ✅ Nenhum código de produção, migration, schema, schema de banco ou endpoint foi modificado.
5. ✅ O único arquivo criado/modificado é `docs/audits/commercial-limits-audit.md`.

### Resumo executivo para decisão

O sistema atual possui **todos os campos declarados** para uso excedente (`overagePriceMicros`, `debitMode`, `price_per_validation_micros`, `maxValidationsPerMonth`) mas **nenhum mecanismo de execução**. O débito da wallet usa valor fixo (1.000.000 micros), `debitMode` não é consumido, não existe configuração por organização, e não existe separação entre consumo incluído e excedente. A implementação do uso excedente requer: (1) nova tabela de configurações por organização, (2) extensão do motor de consumo para considerar o limite excedente, (3) política de autorização, (4) integração financeira, e (5) interface no dashboard do Verifier. Antes de iniciar, são necessárias pelo menos 6 decisões comerciais que não podem ser deduzidas do código.

---
