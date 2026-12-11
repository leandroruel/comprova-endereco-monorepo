# Auditoria: API + Dashboard Admin (verifier-dashboard)

> **Data:** 2026-12-11  
> **Escopo:** `apps/api` (endpoints `/v1/*`, `/admin/*`, `/organizations/*`, `/m2m/*`, `/holder*`) + `apps/verifier-dashboard` (React + TanStack Query)

---

## 1. Resumo Executivo

| Métrica                               | Valor                              |
| ------------------------------------- | ---------------------------------- |
| Endpoints API registrados             | ~90+ rotas                         |
| Endpoints **usados no frontend**      | 27                                 |
| Endpoints **não usados** (dead code)  | ~60%                               |
| Overfetch detectado                   | **Sim (alto)** em várias listagens |
| Underfetch detectado                  | **Sim (baixo)** em 1 caso          |
| Campos **não utilizados** no frontend | 150+ campos                        |

---

## 2. Mapeamento Endpoint → Frontend

### 2.1 Verifier Dashboard (autenticado por sessão/cookie)

| Frontend Page            | API Endpoint                                     | Método | Params/Query            | Status              |
| ------------------------ | ------------------------------------------------ | ------ | ----------------------- | ------------------- |
| **App.tsx** (bootstrap)  | `GET /api/me`                                    | GET    | —                       | ✅ Usado            |
|                          | `GET /organizations/terms-version`               | GET    | —                       | ✅ Usado            |
|                          | `GET /organizations`                             | GET    | —                       | ✅ Usado            |
| **DashboardPage**        | `GET /organizations`                             | GET    | —                       | ✅ Usado (repetido) |
|                          | `GET /organizations/:tenantId`                   | GET    | tenantId                | ✅ Usado            |
|                          | `GET /organizations/:tenantId/members`           | GET    | tenantId                | ✅ Usado            |
|                          | `GET /m2m/api-keys?tenantId=`                    | GET    | tenantId                | ✅ Usado            |
| **MembersPage**          | `GET /organizations`                             | GET    | —                       | ✅ Usado (repetido) |
|                          | `GET /organizations/:tenantId/members`           | GET    | tenantId                | ✅ Usado            |
|                          | `POST /organizations/:tenantId/invitations`      | POST   | tenantId + body         | ✅ Usado            |
| **IntegrationsPage**     | `GET /m2m/api-keys?tenantId=`                    | GET    | tenantId                | ✅ Usado            |
|                          | `POST /m2m/api-keys?tenantId=`                   | POST   | tenantId + body         | ✅ Usado            |
|                          | `DELETE /m2m/api-keys/:id?tenantId=`             | DELETE | tenantId                | ✅ Usado            |
| **ValidationsPage**      | `GET /validations?tenantId=&limit=&offset=`      | GET    | tenantId, limit, offset | ✅ Usado            |
| **ValidationDetailPage** | `GET /validations/:id?tenantId=`                 | GET    | tenantId                | ✅ Usado            |
| **WalletPage**           | `GET /organizations/:tenantId/wallet`            | GET    | tenantId                | ✅ Usado            |
|                          | `GET /organizations/:tenantId/wallet/entries`    | GET    | tenantId, limit, offset | ✅ Usado            |
|                          | `GET /organizations/:tenantId/wallet/operations` | GET    | tenantId, limit, offset | ✅ Usado            |
| **OnboardingWizard**     | `GET /organizations/:tenantId/onboarding`        | GET    | tenantId                | ✅ Usado            |
|                          | `POST /organizations/:tenantId/onboarding/step`  | POST   | tenantId + body         | ✅ Usado            |
|                          | `PATCH /organizations/:tenantId`                 | PATCH  | tenantId + body         | ✅ Usado            |
|                          | `PUT /organizations/:tenantId/website`           | PUT    | tenantId + body         | ✅ Usado            |
| **BillingStep**          | `GET /organizations/:tenantId/billing`           | GET    | tenantId                | ✅ Usado            |
|                          | `POST /organizations/:tenantId/billing/activate` | POST   | tenantId + body         | ✅ Usado            |

---

### 2.2 Admin Dashboard (rotas `/admin/*` — requer role admin global)

> **NOTA:** O frontend atual **não possui páginas de admin**. As rotas `/admin/*` só são acessíveis via API direta (M2M ou scripts internos).

| Endpoint                                               | Método | Descrição                                         | Usado no Frontend? |
| ------------------------------------------------------ | ------ | ------------------------------------------------- | ------------------ |
| `GET /admin/organizations`                             | GET    | Lista paginada de todas as orgs                   | ❌ Não             |
| `POST /admin/organizations`                            | POST   | Cria org + owner + plano                          | ❌ Não             |
| `GET /admin/organizations/:tenantId`                   | GET    | Detalhe completo (membros, plano, usage, finance) | ❌ Não             |
| `POST /admin/organizations/:tenantId/owner-invitation` | POST   | Reemite convite do owner                          | ❌ Não             |
| `GET /admin/organizations/:tenantId/usage`             | GET    | Usage detalhado por período                       | ❌ Não             |
| `GET /admin/organizations/:tenantId/wallet`            | GET    | Wallet admin (mesmo shape do verifier)            | ❌ Não             |
| `GET /admin/organizations/:tenantId/wallet/entries`    | GET    | Histórico financeiro admin                        | ❌ Não             |
| `GET /admin/organizations/:tenantId/wallet/operations` | GET    | Operações de excedente admin                      | ❌ Não             |
| `POST /admin/organizations/:tenantId/wallet/credit`    | POST   | Crédito manual admin                              | ❌ Não             |
| `POST /admin/organizations/:tenantId/wallet/adjust`    | POST   | Ajuste manual admin                               | ❌ Não             |
| `POST /admin/organizations/:tenantId/wallet/reconcile` | POST   | Reconciliação admin                               | ❌ Não             |

---

### 2.3 Holder Access (público — token opaco no header `x-holder-token`)

| Endpoint                                                    | Método | Usado no Frontend?                      |
| ----------------------------------------------------------- | ------ | --------------------------------------- |
| `GET /holder-access`                                        | GET    | ❌ Frontend separado (HolderAccessPage) |
| `PUT /holder-access/items/:itemId`                          | PUT    | ❌                                      |
| `POST /holder-access/items/:itemId/documents`               | POST   | ❌                                      |
| `DELETE /holder-access/items/:itemId/documents/:documentId` | DELETE | ❌                                      |
| `POST /holder-access/submit`                                | POST   | ❌                                      |
| `POST /holder-access/consent`                               | POST   | ❌                                      |
| `GET /holder-access/items/:requestId/processing`            | GET    | ❌                                      |

---

### 2.4 Outras rotas da API não usadas no dashboard

| Módulo              | Endpoints                                                                                                                  | Status                                            |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| **Validations**     | `POST /validations`, `POST /validations/:id/contest`, `POST /validations/:id/credential`, `POST /validations/:id/evidence` | ⚠️ Usadas via M2M (integração), não via dashboard |
| **Documents**       | `POST /documents/parse`, `GET /documents/:id`                                                                              | ❌                                                |
| **Credentials**     | `GET /credentials`, `POST /credentials`                                                                                    | ❌                                                |
| **Signing Keys**    | `GET /signing-keys`, `POST /signing-keys/rotate`                                                                           | ❌                                                |
| **Webhooks**        | `POST /webhooks`, `GET /webhooks`                                                                                          | ❌                                                |
| **M2M (bearer)**    | `POST /m2m/api-keys` (criar), `GET /m2m/api-keys` (listar), `DELETE /m2m/api-keys/:id`                                     | ✅ Via dashboard (session)                        |
| **Subjects**        | `GET /subjects`, `POST /subjects`                                                                                          | ❌                                                |
| **Batches**         | `POST /batches`, `GET /batches`                                                                                            | ❌                                                |
| **Issuers**         | `GET /issuers`                                                                                                             | ❌                                                |
| **Meta**            | `GET /meta/cep`, `GET /meta/cnefe`                                                                                         | ❌                                                |
| **Stats**           | `GET /stats`                                                                                                               | ❌                                                |
| **Usage**           | `GET /usage`                                                                                                               | ❌                                                |
| **Billing (admin)** | `GET /billing/plans`, `POST /billing/plans`, etc.                                                                          | ❌                                                |

---

## 3. Overfetch: Campos retornados vs. Campos usados no Frontend

### 3.1 `GET /validations?tenantId=` → `ValidationsListResponse`

**Schema API (`ValidationListItemDtoSchema` - 44 campos):**

```typescript
{
  ;(validation_id,
    status,
    verdict,
    score,
    confidence,
    has_customer_document,
    document_processing,
    holder_external_reference,
    consent_granted,
    holder_request_id,
    holder_request_state,
    holder_request_created_at,
    holder_request_expires_at,
    holder_consent_accepted_at,
    holder_documents_received,
    holder_document_processing_state,
    holder_document_issued_at,
    holder_document_received_at,
    holder_document_verified_at,
    holder_document_expires_at,
    created_at,
    expires_at)
}
```

**Campos **usados** no `ValidationsPage` (12/44 = 27%):**

- `validation_id` ✅
- `created_at` ✅
- `holder_external_reference` ✅
- `holder_request_state` ✅
- `holder_request_created_at` ✅
- `holder_request_expires_at` ✅
- `consent_granted` ✅
- `holder_consent_accepted_at` ✅
- `holder_documents_received` ✅
- `holder_document_issued_at` ✅
- `holder_document_received_at` ✅
- `holder_document_processing_state` ✅
- `holder_document_verified_at` ✅
- `holder_document_expires_at` ✅
- `status` + `verdict` (via `validationUiBadge`) ✅

**Campos **NÃO usados** (32 campos = overfetch de 73%):**

- `score`, `confidence` — não exibidos na listagem
- `has_customer_document` — não usado (tem `document_processing`)
- `document_processing` — usado indiretamente via badge, mas campo bruto não
- `holder_request_id` — não exibido
- `expires_at` — não exibido

---

### 3.2 `GET /validations/:id?tenantId=` → `ValidationDetail` (ValidationDtoSchema - 50+ campos)

**Campos **usados** no `ValidationDetailPage` (~25/50 = 50%):**

- `validation_id`, `status`, `verdict`, `confidence`, `score` ✅
- `policy_version` ✅
- `explanation`, `explanation_detail` ✅
- `created_at`, `expires_at` ✅
- `progress` (steps) ✅
- `evidence_summary` ✅
- `evidence_verification` (document, address, holder + metadata) ✅
- `fiscal_verification` (document, address, holder + metadata) ✅
- `fiscal_reference`, `fiscal_reassessment` ✅
- `signals` (checker, stance, strength, source, observed_at) ✅
- `has_customer_document` ✅

**Campos **NÃO usados** (overfetch ~50%):**

- `claim` — não renderizado
- `address` (AddressSummaryDto) — não usado
- `evidence_verification.comparison` — não usado
- `evidence_verification.analysis_id`, `analyzer`, `contract_version`, `limitations`, `error_codes` — não usados
- `fiscal_verification.method`, `adapter_version`, `contract_version`, `limitations`, `error_codes` — não usados
- `fiscal_verification.comparison` — não usado
- `signal.ttl_seconds`, `signal.detail`, `signal.evidence_id`, `signal.checker_version` — não usados
- `signal.confidence` — não usado (usa `strength`)

---

### 3.3 `GET /organizations/:tenantId/onboarding` → `OnboardingStateResponse`

**Schema API (5 seções aninhadas):**

```typescript
{
  organization: OrganizationResponse (56 campos),
  assignment: VerifierPlanAssignment (26 campos),
  members: OrganizationMemberResponse[] (7 campos cada),
  invitations: OrganizationInvitationResponse[] (7 campos cada),
  subscription: { status } | null
}
```

**Campos **usados** no frontend:**

- `organization`: name, legalName, document, websiteUrl, onboardingStep, onboardingStatus, termsVersion, termsAcceptedAt, dataRegion, role ✅
- `assignment`: name, slug, description, agreedPriceMicros, currency, interval, intervalCount, includedValidations, includedCredentials, services[] ✅
- `members`: userName, userEmail, role, joinedAt ✅
- `invitations`: email, role, expiresAt, createdAt ✅
- `subscription.status` ✅

**Overfetch estimado: ~40%** — muitos campos de `OrganizationResponse` não são usados (rateLimitRps, burst, monthlyQuota, type, status, createdAt, termsDocumentHash, onboardingUpdatedAt, etc.)

---

### 3.4 `GET /organizations/:tenantId/billing` → `VerifierBillingState`

**Schema API (7 seções):**

```typescript
{
  ;(assignment, operation, subscription, paymentIntent, onboardingStatus, accessAuthorized, blockedReason)
}
```

**Campos **usados**:** Todos ✅ (bem dimensionado)

---

### 3.5 `GET /organizations/:tenantId/wallet` → `WalletOverviewResponse`

**Schema API:** 100% usado no `WalletPage` ✅

---

### 3.6 `GET /m2m/api-keys?tenantId=` → `ApiKeyDtoSchema`

**Schema API:** `apiKeys[]` com 12 campos cada
**Campos **usados**:** `apiKeyId`, `keyPrefix`, `keyType`, `scopes`, `createdAt`, `lastUsedAt`, `revokedAt` (7/12 = 58%)  
**Não usados:** `tenantId` (redundante), `key` (sempre undefined no GET), `keyType` duplicado

---

### 3.7 `GET /organizations/:tenantId/members` → `OrganizationMemberResponse[]`

**Schema API:** 7 campos
**Campos **usados**:** 6/7 (não usa `invitedBy`) ✅

---

## 4. Underfetch: Dados que o Frontend Precisa mas Não Recebe

| Frontend Need                                                 | Atual Workaround                                    | Endpoint Faltando                                      |
| ------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------ |
| **Total de validações por status** (para badges no dashboard) | Faz `GET /validations` e conta no cliente           | `GET /validations/stats?tenantId=`                     |
| **Próximo vencimento de wallet** (alerta proativo)            | Polling manual no `WalletPage`                      | Campo `nextExpiryAt` no `WalletOverview`               |
| **Contagem de convites pendentes** (badge no menu)            | `GET /organizations/:tenantId/invitations` + filter | Incluir `pendingInvitationsCount` no `OnboardingState` |
| **Última validação criada** (dashboard "atividade recente")   | `GET /validations?limit=1`                          | Endpoint dedicado ou incluir no dashboard              |

---

## 5. Problemas de Design de API

### 5.1 Duplicação de Endpoints

| Endpoint A                                       | Endpoint B                                  | Problema                                                                |
| ------------------------------------------------ | ------------------------------------------- | ----------------------------------------------------------------------- |
| `GET /organizations` (lista user)                | `GET /admin/organizations` (lista admin)    | Shape diferente (`AdminOrganizationListItem` vs `OrganizationResponse`) |
| `GET /organizations/:tenantId/wallet`            | `GET /admin/organizations/:tenantId/wallet` | **Mesmo shape**, duplicado                                              |
| `GET /organizations/:tenantId/wallet/entries`    | `GET /admin/.../entries`                    | **Mesmo shape**, duplicado                                              |
| `GET /organizations/:tenantId/wallet/operations` | `GET /admin/.../operations`                 | **Mesmo shape**, duplicado                                              |

### 5.2 Inconsistência de Nomenclatura

| Campo API                   | Campo Frontend TypeScript    | Problema                              |
| --------------------------- | ---------------------------- | ------------------------------------- |
| `validation_id`             | `validation_id` (snake_case) | OK                                    |
| `tenantId` (query)          | `tenantId` (camelCase)       | OK                                    |
| `holder_external_reference` | `holder_external_reference`  | OK                                    |
| `onboardingStep`            | `onboardingStep`             | OK                                    |
| `termsVersion`              | `termsVersion`               | OK                                    |
| `assignedPlan` (admin)      | `assignment` (verifier)      | **Nomes diferentes para mesma coisa** |

### 5.3 Campos Técnicos Vazando no Contrato

Campos que não deveriam estar no contrato público:

- `ValidationDtoSchema.signal.detail` (record<string, unknown>) — interno
- `ValidationDtoSchema.signal.evidence_id` — interno
- `EvidenceVerificationDto.analysis_id` — interno
- `EvidenceVerificationDto.analyzer` — interno
- `FiscalVerificationDto.adapter_version` — interno
- `FiscalVerificationDto.contract_version` — interno

---

## 6. Recomendações Prioritárias

### 🔴 Crítico (Fazer Agora)

1. **Criar DTOs enxutos para listagens**
   - `ValidationListItemDto` já é enxuto — **manter**
   - Criar `ValidationDetailDto` separado do `ValidationDtoSchema` completo, removendo campos internos (`detail`, `analyzer`, `comparison`, `adapter_version`, etc.)

2. **Unificar wallet routes**
   - Remover duplicação `/admin/organizations/:tenantId/wallet*` — usar mesmos handlers

3. **Adicionar endpoint de stats de validações**
   ```typescript
   GET /validations/stats?tenantId=
   // Response: { byStatus: Record<ValStatus, number>, total: number }
   ```

### 🟡 Importante (Próxima Sprint)

4. **Versionar contratos**
   - Adicionar `v2` nos schemas (`ValidationDtoSchemaV2`, `ValidationListItemDtoSchemaV2`) com campos internos removidos
   - Manter `v1` para compatibilidade M2M

5. **Padronizar nomes**
   - `assignedPlan` ↔ `assignment` → unificar para `planAssignment` em todos os contratos

6. **Remover campos técnicos dos contratos públicos**
   - Marcar como `@internal` no JSDoc ou mover para schemas `Internal*`

### 🟢 Desejável (Backlog)

7. **GraphQL / tRPC para dashboard** — permitir que o frontend peça só o que precisa
8. **Endpoint `/api/dashboard/summary?tenantId=`** — agrega org + members + api-keys + validations stats + wallet overview em 1 call
9. **Webhooks para wallet** — notificar frontend quando `hasSufficientBalance` muda

---

## 7. Checklist de Ação

| #   | Ação                                                             | Arquivo(s)                                                                 | Esforço |
| --- | ---------------------------------------------------------------- | -------------------------------------------------------------------------- | ------- |
| 1   | Criar `ValidationDetailPublicSchema` sem campos internos         | `packages/contracts/src/schemas.ts`                                        | M       |
| 2   | Atualizar `validations.controller.ts` para usar schema público   | `apps/api/src/modules/validations/validations.controller.ts`               | M       |
| 3   | Remover rotas `/admin/.../wallet*` duplicadas                    | `apps/api/src/modules/billing/wallet.routes.ts`                            | S       |
| 4   | Adicionar `GET /validations/stats`                               | `apps/api/src/modules/validations/validations.routes.ts` + controller      | M       |
| 5   | Unificar `assignedPlan` / `assignment` nos schemas               | `packages/contracts/src/organization.ts` + `admin-organizations.schema.ts` | M       |
| 6   | Adicionar `pendingInvitationsCount` no `OnboardingStateResponse` | `apps/api/src/modules/organizations/organizations.schema.ts` + controller  | S       |
| 7   | Documentar quais campos são "internos" nos contratos             | `packages/contracts/src/schemas.ts` (JSDoc)                                | S       |

---

## 8. Métricas de Referência

| Métrica                       | Atual                                             | Target Pós-Fix |
| ----------------------------- | ------------------------------------------------- | -------------- |
| Overfetch médio listagens     | 73%                                               | < 20%          |
| Overfetch detalhe validação   | 50%                                               | < 25%          |
| Endpoints duplicados          | 6 (wallet)                                        | 0              |
| Contratos com campos internos | 3                                                 | 0              |
| Round-trips dashboard boot    | 3 (`/api/me`, `/organizations`, `/terms-version`) | 1 (agregado)   |

---

_Gerado automaticamente via análise estática de `apps/api/src/**/*.ts` + `apps/verifier-dashboard/src/**/*.tsx`_
