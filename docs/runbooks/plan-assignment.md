# Atribuição administrativa de planos — contratos e operação

## 1. Modelo

### `tenant_plan_assignment`

| Campo                                            | Finalidade                                                                                  |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `assignment_id`                                  | Identidade otimista usada pelo frontend em substituições/cancelamentos                      |
| `tenant_id`, `plan_id`                           | FKs obrigatórias para organização e catálogo                                                |
| `subscription_id`                                | Vínculo opcional com a contratação; não é pré-requisito da atribuição                       |
| `started_at`, `ended_at`, `end_reason`           | Vigência e estado derivado (`active`, `superseded`, `canceled`)                             |
| `agreed_price_micros`, `currency`                | Preço efetivamente atribuído (catálogo por padrão) e moeda                                  |
| `commercial_snapshot`                            | Oferta comercial versionada (`version = 1`), incluindo o preço efetivo; sem IDs do provider |
| `source`, `created_by_admin_id`, `change_reason` | Origem, autoria e motivo; autor é `NULL` apenas em origens sistêmicas como migração         |
| `provider_sync_status`, `last_synced_at`         | Reconciliação com a contratação, separada do estado comercial                               |
| `metadata`, `created_at`, `updated_at`           | Extensibilidade e auditoria                                                                 |

Garantias estruturais:

- FKs para tenant, plano, subscription e administrador;
- índice único parcial `uq_tenant_active_assignment` para uma vigência por tenant;
- `EXCLUDE` temporal para impedir períodos sobrepostos;
- checks de vigência, motivo de encerramento, preço não negativo e snapshot JSON objeto;
- RLS por tenant para `app_user` e acesso global somente ao role administrativo de banco;
- histórico por novas linhas, nunca por sobrescrita da atribuição anterior.

### `tenant_billing_operation`

Reserva a contratação sem deixar transação aberta no Stripe. Uma operação `in_progress` bloqueia alteração administrativa. Uma operação `failed` só bloqueia enquanto `reconciled_at IS NULL` quando o resultado é `uncertain` (a criação pode ter sido processada) ou `persistence` (o provider confirmou, mas a persistência local falhou). Falhas `pre_provider` são comprovadamente anteriores à criação da assinatura, não bloqueiam a atribuição e podem ser repetidas com a mesma chave.

## 2. API administrativa

Todas as rotas exigem `admin` ou `superadmin`, validam UUIDs/payload e retornam Problem+JSON nos erros.

| Método e rota                                                   | Resultado                                                              |
| --------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `GET /v1/admin/organizations/:tenantId/plan-assignment`         | `{ assignment }`; `assignment: null` quando não existe oferta vigente  |
| `GET /v1/admin/organizations/:tenantId/plan-assignment/history` | `{ history }`, da mais recente à mais antiga                           |
| `POST /v1/admin/organizations/:tenantId/plan-assignment`        | Cria a primeira atribuição; body: `{ planId, reason? }`; retorna 201   |
| `PUT /v1/admin/organizations/:tenantId/plan-assignment`         | Substitui a vigente; body: `{ planId, expectedAssignmentId, reason? }` |

O administrador é obtido de `request.sessionUser`; não existe `adminUserId` no payload. `DELETE` não foi exposto porque o cancelamento ainda não possui um fluxo funcional no painel.

A atribuição administrativa usa o preço vigente do catálogo (`billing_plan.monthly_price_micros`). O payload não aceita `agreedPriceMicros`: não há regra comercial aprovada para preço individual por organização. O valor efetivo é gravado em `agreed_price_micros` e no `commercial_snapshot.agreedPriceMicros` para preservar o histórico.

A alteração de plano de uma assinatura existente **não** é feita por `updateSubscription`; esse caminho retorna `409 SUBSCRIPTION_PLAN_CHANGE_UNSUPPORTED`. Atualizações de cancelamento, trial e payment method continuam funcionando. A troca sincronizada de plano pertence ao fluxo futuro de upgrade/downgrade.

Erros de domínio:

| HTTP | Código                       | Situação                                                                  |
| ---- | ---------------------------- | ------------------------------------------------------------------------- |
| 404  | `ORGANIZATION_NOT_FOUND`     | Tenant inexistente                                                        |
| 404  | `PLAN_NOT_FOUND`             | Plano inexistente                                                         |
| 404  | `ASSIGNMENT_NOT_FOUND`       | Substituição sem atribuição vigente                                       |
| 409  | `PLAN_UNAVAILABLE`           | Plano arquivado/inativo                                                   |
| 409  | `ASSIGNMENT_ALREADY_EXISTS`  | Primeira atribuição quando já existe uma vigente                          |
| 409  | `ASSIGNMENT_CONFLICT`        | `expectedAssignmentId` obsoleto                                           |
| 409  | `ASSIGNMENT_LOCKED`          | Contratação efetiva, incompleta, em andamento ou aguardando reconciliação |
| 503  | `ADMIN_DATABASE_UNAVAILABLE` | `DATABASE_ADMIN_URL` ausente                                              |

## 3. Painel

A listagem usa `assignedPlan` para **Plano atribuído** e `subscriptionStatus` para **Assinatura**. O campo antigo `plan` continua representando o plano da subscription selecionada para compatibilidade.

No detalhe:

- “Plano comercial atribuído” mostra oferta, preço efetivamente atribuído, data, autor, motivo e histórico;
- “Assinatura” mostra contratação, período, trial e serviços contratados;
- ausência de plano e ausência de assinatura são estados independentes;
- ação desabilitada quando há contratação efetiva/em andamento;
- substituição exige confirmação e envia o `assignmentId` lido; conflito 409 não fecha o modal nem simula sucesso.

## 4. Backfill e reconciliação da migration 0099

Migrado automaticamente:

- exatamente uma subscription em `active`, `trialing`, `past_due`, `paused` ou `unpaid`;
- nenhuma subscription `incomplete`;
- nenhuma atribuição preexistente para o tenant.

Não migrado automaticamente:

- múltiplas subscriptions efetivas;
- qualquer contratação `incomplete`, mesmo coexistindo com uma efetiva;
- somente `canceled` ou `incomplete_expired`;
- tenant que já possui qualquer atribuição histórica (inclusive encerrada).

Consultar o relatório:

```sql
SELECT tenant_id, review_reason, subscriptions
FROM tenant_plan_assignment_backfill_review
ORDER BY review_reason, tenant_id;
```

Decisões de revisão:

1. `MULTIPLE_EFFECTIVE_SUBSCRIPTIONS`: reconciliar primeiro as subscriptions no provider e localmente; não escolher a mais recente apenas por data.
2. `CONTRACTING_INCOMPLETE`: aguardar conclusão/timeout e sincronizar o estado real; não presumir contratação.
3. `NO_EFFECTIVE_SUBSCRIPTION`: avaliar comercialmente se uma nova oferta deve ser atribuída pelo painel; não inferir vigência de uma subscription cancelada.
4. `HISTORICAL_ASSIGNMENT_REQUIRES_REVIEW`: existe assinatura efetiva única, mas o tenant só tem atribuição encerrada; decidir no painel se a oferta atual deve ser preservada, substituída ou reatribuída, sem reescrever o histórico.

Depois de corrigir a causa, executar a atribuição pela API. O backfill é idempotente e pode ser reexecutado pelo administrador do banco quando necessário:

```sql
SELECT backfill_tenant_plan_assignment_0099();
```

As funções de snapshot/backfill têm `EXECUTE` revogado de `PUBLIC`.

Antes de aplicar as novas CHECK constraints, a 0099 executa um preflight sobre `tenant_plan_assignment`. Se encontrar snapshot que não seja objeto JSON, `ended_at` anterior a `started_at`, `ended_at`/`end_reason` desemparelhados ou `agreed_price_micros` negativo, a migration **aborta** e lista até 50 `assignment_id`. Nenhum preço, período ou motivo é corrigido silenciosamente. Nesses casos, revisar o histórico com aprovação comercial/auditoria, corrigir apenas dados comprovadamente inválidos e reexecutar a migration.

## 5. Falha durante contratação

Toda operação falha registra `failure_class`:

| Classe         | Quando ocorre                                                              | Bloqueia atribuição? | Recuperação                                       |
| -------------- | -------------------------------------------------------------------------- | -------------------- | ------------------------------------------------- |
| `pre_provider` | validação, Customer ou Payment Method falharam antes de criar a assinatura | não                  | repetir com a mesma chave ou alterar a atribuição |
| `uncertain`    | criação da assinatura lançou erro/timeout; o provider pode ter processado  | sim                  | retry com a mesma chave ou reconciliação manual   |
| `persistence`  | provider confirmou a assinatura, mas a gravação local falhou               | sim                  | retry com a mesma chave ou reconciliação manual   |

A `idempotency_key` é obrigatória, tem 16–255 caracteres e é definida pelo consumidor. Ela é persistida no ledger **antes** da chamada ao provider e deve ser reutilizada exatamente como está em toda tentativa da mesma operação. O serviço não gera chave internamente. Uma chave já usada não pode ser reaproveitada para outro tenant ou plano.

Para `uncertain`/`persistence`, primeiro tentar o replay da mesma operação com a **mesma `idempotency_key`**; o provider também recebe essa chave e não deve criar outra subscription. Os termos enviados (`provider_price_id` e `provider_trial_days`) ficam congelados na reserva, então o retry não muda preço/trial mesmo que o catálogo seja editado.

Em `persistence`, o `provider_subscription_id` já fica gravado no ledger: o retry consulta essa assinatura no provider e reaproveita o ID, sem criar outra. Em `uncertain` sem ID externo, o replay só é permitido dentro de 24h — janela em que o provider ainda pode reter a chave. Depois disso, a API retorna `BILLING_RECONCILIATION_REQUIRED` e a operação precisa ser reconciliada manualmente antes de qualquer novo retry. A janela é verificada de novo logo antes de criar a assinatura, já que Customer/Payment Method podem atrasar a tentativa.

Um retry nunca transforma `uncertain` em `pre_provider`: se Customer ou Payment Method falhar durante um retry, a operação continua `failed/uncertain` e segue bloqueando a atribuição, porque a primeira tentativa pode ter criado a assinatura. Somente sucesso ou reconciliação manual encerra a incerteza.

Se o preço do catálogo mudar depois da atribuição, a contratação é recusada com `409 PLAN_PRICE_CHANGED`. Nesse caso, revisar comercialmente a oferta e fazer uma nova atribuição antes de contratar; o sistema não cobra um valor diferente de `agreed_price_micros`.

Somente após verificar provider e banco, uma reconciliação manual pode liberar a operação:

```sql
UPDATE tenant_billing_operation
SET reconciled_at = now(), updated_at = now()
WHERE operation_id = '<operation-id>'
  AND status = 'failed'
  AND reconciled_at IS NULL;
```

Nunca marcar `reconciled_at` apenas para contornar o 409. Se existir subscription no provider, registrar/sincronizar a subscription local e concluir a operação em vez de liberar uma nova atribuição.

Se o processo morreu e a operação permaneceu `in_progress`, não há liberação automática por tempo. Verificar primeiro o provider usando a `idempotency_key`/metadata da operação. Se a contratação não existir, marcar a operação como `failed` e repetir pela mesma chave; se existir ou o resultado for incerto, sincronizar/reconciliar antes de qualquer alteração da atribuição. Essa ausência de expiração automática é deliberada para não transformar uma operação lenta em dupla cobrança.

## 6. Reversão

A migration é aditiva e não possui down automático. O rollback seguro é:

1. desabilitar o código que consome os novos endpoints e o ledger;
2. preservar `tenant_plan_assignment` e `tenant_subscription` para auditoria;
3. remover `tenant_billing_operation`, a view, as funções e os objetos da 0099 somente após confirmar que não há operação em andamento;
4. tratar a remoção de `commercial_snapshot` como operação destrutiva separada, com backup; nunca apagar o histórico da 0098 como parte de um rollback operacional.

## 7. Verifier e próximas etapas

Nenhum endpoint de escrita ou seleção de plano foi adicionado ao Verifier. Quando a leitura for necessária no onboarding, o contrato proposto é:

```text
GET /v1/organizations/:tenantId/plan-assignment
200 { assignment: null | { plan, agreedPriceMicros, currency, commercialSnapshot } }
```

A rota deverá usar a sessão do Verifier, validar membership e resolver o tenant no servidor, sem aceitar IDs de outros tenants. Não deverá expor provider, customer, payment method ou dados financeiros. O wizard e a contratação continuarão fora dessa leitura até as etapas correspondentes.
