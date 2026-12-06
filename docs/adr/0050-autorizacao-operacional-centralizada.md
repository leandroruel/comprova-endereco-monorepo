# ADR-0050: Autorização operacional centralizada das organizações

## Status

Aceito (2026-12-05). Substitui o guard `requireCompletedOnboarding` do ADR-0049
como política de liberação das rotas operacionais.

## Contexto

O ADR-0049 liberava as rotas operacionais apenas com
`onboarding_status = 'completed'`. Isso não cobria os demais estados comerciais
que a Etapa 5 passou a persistir: termos aceitos, atribuição de plano,
contratação em andamento/incerta e o ciclo de vida da assinatura. Cada rota
repetia checagens parciais e a API M2M podia divergir da sessão de usuário.

## Decisões

### 1. Um único ponto de decisão

`AuthorizationService.checkOperationalAccess(tenantId)` concentra a política e
é aplicado por `requireOperationalAccess`, exportado por
`apps/api/src/plugins/organization.ts`. As rotas operacionais declaram o
middleware no `preHandler`, depois da resolução do tenant. A mesma função é
usada por sessão de usuário e por credencial M2M; não há cópia da regra.

### 2. Requisitos cumulativos

A organização só é autorizada quando:

1. `tenant.onboarding_status = 'completed'`;
2. existe atribuição vigente em `tenant_plan_assignment`;
3. `tenant.terms_accepted_at` está preenchido;
4. não existe `tenant_billing_operation` `in_progress` nem `failed` com
   resultado incerto pendente de reconciliação;
5. existe assinatura do plano atribuído com status `active` ou `trialing` e
   `provider_subscription_id` preenchido.

Os estados `incomplete`, `past_due`, `paused`, `unpaid`, `canceled` e
`incomplete_expired` bloqueiam com um código próprio. Uma assinatura efetiva
sem `provider_subscription_id` também não libera a operação.

### 3. Reutilização do billing existente

A política reutiliza `makeAssignmentService` (`getActiveAssignment`,
`getAssignmentBlock`) e as tabelas já existentes. Não cria onboarding, billing,
tabelas ou migrations novas e não consulta o Stripe por requisição. O código
`SUBSCRIPTION_EFFECTIVE` do `AssignmentService` serve para impedir troca de
plano e não é tratado como bloqueio operacional; a assinatura é avaliada
separadamente, sempre filtrada pelo plano da atribuição vigente.

### 4. RLS respeitada

`tenant`, `tenant_plan_assignment` e `tenant_subscription` têm RLS por
`app.tenant_id`. Toda a avaliação roda dentro de `withTenant`, inclusive quando
chamada de dentro de uma transação já escopada
(`checkOperationalAccessInTx`). Sem esse contexto o `app_user` não enxerga as
linhas e a política bloquearia organizações válidas.

### 5. Escopo do bloqueio

Apenas rotas operacionais são protegidas: validações, intake de evidências,
documentos, lotes, consumo (`/v1/usage/*`) e gestão de holders. Continuam
acessíveis autenticação, organizações/onboarding, billing/contratação,
webhooks, administração, revogação de credenciais, emissores públicos e holders
públicos.

### 6. Contrato HTTP

Bloqueios de estado comercial respondem `403` com `code` estável; contratação
em andamento ou incerta responde `409 CONTRACTING_IN_PROGRESS`. Os detalhes
(`onboardingStatus`, `hasAssignment`, `hasSubscription`, `subscriptionStatus`,
`operationStatus`) vão no corpo para diagnóstico. O frontend apresenta o estado
devolvido pelo backend e não reimplementa a regra.

## Consequências

- A política pode evoluir em um único arquivo, com testes de matriz de estados.
- Sessão e M2M passam a ter comportamento idêntico para o mesmo tenant.
- `tenantId` enviado pelo cliente não concede acesso: o tenant vem da
  credencial e o isolamento continua garantido por RLS.
- Fixtures de teste que exercitam rotas operacionais precisam criar o estado
  comercial completo (`makeTenantOperational`).
