# Onboarding da organização no Verifier — contratos e operação

## Estados

`onboarding_status` continua `pending` até a contratação da Etapa 5. O progresso cadastral fica em `onboarding_step`:

| Passo      | Significado                                       |
| ---------- | ------------------------------------------------- |
| `company`  | Dados empresariais                                |
| `presence` | Presença digital                                  |
| `members`  | Membros e convites                                |
| `review`   | Revisão comercial                                 |
| `billing`  | Pronto para contratar; não é onboarding concluído |

## Endpoints do Verifier

| Método/rota                                        | Permissão   | Finalidade                            |
| -------------------------------------------------- | ----------- | ------------------------------------- |
| `GET /v1/organizations/:tenantId/onboarding`       | membro      | Estado completo do wizard             |
| `PATCH /v1/organizations/:tenantId`                | owner       | Atualizar nome/razão social/documento |
| `PUT /v1/organizations/:tenantId/website`          | owner       | Salvar site http/https                |
| `GET /v1/organizations/:tenantId/invitations`      | owner/admin | Listar convites pendentes, sem tokens |
| `GET /v1/organizations/:tenantId/plan-assignment`  | membro      | Ler plano/snapshot atribuído          |
| `POST /v1/organizations/:tenantId/onboarding/step` | owner       | Avançar/voltar etapa                  |

Erros relevantes: `PLAN_ASSIGNMENT_REQUIRED`, `WEBSITE_REQUIRED`, `INVALID_ONBOARDING_STEP`, `ONBOARDING_COMPLETED`, `ONBOARDING_INCOMPLETE` (rotas operacionais).

## Autorização operacional (Etapa 7)

A liberação das rotas operacionais é decidida em um único ponto:
`AuthorizationService.checkOperationalAccess`, aplicado pelo middleware
`requireOperationalAccess`. A mesma política vale para sessão de usuário e para
credencial M2M; o tenant vem sempre da credencial (`organization_member` ou API
key), nunca de `tenantId` enviado pelo frontend.

Uma organização é autorizada apenas quando **todos** os requisitos valem:

1. `tenant.onboarding_status = 'completed'`;
2. existe atribuição vigente em `tenant_plan_assignment`;
3. `tenant.terms_accepted_at` está preenchido;
4. não há `tenant_billing_operation` `in_progress` nem `failed` com resultado
   incerto aguardando reconciliação;
5. existe assinatura do plano atribuído com status `active` ou `trialing` e
   `provider_subscription_id` preenchido.

| `blockedReason`                   | HTTP | Significado                                                |
| --------------------------------- | ---- | ---------------------------------------------------------- |
| `ONBOARDING_INCOMPLETE`           | 403  | Onboarding pendente ou organização inexistente             |
| `PLAN_ASSIGNMENT_REQUIRED`        | 403  | Sem atribuição de plano vigente                            |
| `TERMS_ACCEPTANCE_REQUIRED`       | 403  | Termos não aceitos                                         |
| `CONTRACTING_IN_PROGRESS`         | 409  | Contratação em andamento ou com resultado incerto          |
| `SUBSCRIPTION_NOT_FOUND`          | 403  | Sem assinatura (ou sem vínculo `provider_subscription_id`) |
| `SUBSCRIPTION_INCOMPLETE`         | 403  | Assinatura `incomplete`                                    |
| `SUBSCRIPTION_PAST_DUE`           | 403  | Assinatura `past_due`                                      |
| `SUBSCRIPTION_PAUSED`             | 403  | Assinatura `paused`                                        |
| `SUBSCRIPTION_UNPAID`             | 403  | Assinatura `unpaid`                                        |
| `SUBSCRIPTION_CANCELED`           | 403  | Assinatura `canceled`                                      |
| `SUBSCRIPTION_INCOMPLETE_EXPIRED` | 403  | Assinatura `incomplete_expired`                            |

Rotas protegidas: validações, intake de evidências, documentos, lotes, consumo
(`/v1/usage/*`) e gestão de holders.

Rotas que continuam acessíveis durante o bloqueio: autenticação, organizações e
onboarding, billing/contratação, webhooks, administração, revogação de
credenciais, emissores públicos e holders públicos.

Todas as consultas da política rodam dentro de `withTenant`, porque `tenant`,
`tenant_plan_assignment` e `tenant_subscription` têm RLS por `app.tenant_id`.

## Garantias

- O wizard nunca cria organização nem atribuição de plano.
- Nenhuma chamada ao Stripe ou criação de assinatura/cobrança ocorre.
- Preço e condições vêm do snapshot da atribuição vigente.
- Convites continuam com token HMAC, expiração e exibição única na criação.
- Operações de validação/evidência/consumo exigem a política operacional completa
  (onboarding, termos, plano e assinatura efetiva) tanto para sessão quanto para
  API key.
