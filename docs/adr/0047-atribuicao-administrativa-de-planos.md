# ADR-0047: Atribuição administrativa de planos e concorrência com a contratação

## Status

Aceito (2026-12-03). Complementa o ADR-0044 sem decidir sua unidade de cobrança.

## Contexto

`tenant_subscription` representa a contratação efetiva sincronizada com o provider. Usá-la como única fonte do plano impede que uma organização sem assinatura tenha uma oferta comercial definida pelo administrador. A migration 0098 introduziu `tenant_plan_assignment`, mas ainda faltavam regras de alteração, API, snapshot, integração com o painel e proteção contra a corrida entre uma troca administrativa e `activateBilling`.

Precisamos separar três conceitos:

- **Plano comercial (`billing_plan`)**: oferta versionada no catálogo.
- **Atribuição (`tenant_plan_assignment`)**: decisão administrativa vigente e seu histórico, sem efeito financeiro.
- **Assinatura (`tenant_subscription`)**: contratação real, com estado e sincronização próprios.

## Decisões

### 1. Vigência e estados

A atribuição continua temporal (`started_at`/`ended_at`), sem uma segunda coluna de estado que possa divergir da vigência:

| Estado apresentado | Condição                                                                             |
| ------------------ | ------------------------------------------------------------------------------------ |
| `active`           | `ended_at IS NULL`                                                                   |
| `superseded`       | encerrada por substituição (`admin_override`, `upgrade`, `downgrade` ou `migration`) |
| `canceled`         | encerrada com `end_reason = 'cancellation'`                                          |

Agendamento (`scheduled`) não faz parte desta versão. A restrição `EXCLUDE` com `tstzrange(started_at, ended_at, '[)')` impede sobreposição e permite intervalos adjacentes. O índice único parcial `uq_tenant_active_assignment` reforça a invariante de uma única atribuição vigente por tenant.

### 2. Snapshot comercial

Cada atribuição guarda `commercial_snapshot` com `version = 1`, contendo nome/slug, modelo, moeda, preço de catálogo, franquias, preços adicionais, limites, features, intervalo, trial e serviços vinculados com suas configurações. `agreed_price_micros` permanece em coluna própria e registra o preço negociado.

Não copiamos IDs do provider, status de sincronização, metadata operacional ou timestamps do plano. Não interpretamos franquia como unidade definitiva de cobrança; essa decisão continua vinculada ao ADR-0044. Uma versão futura do snapshot deverá ser aditiva e explicitamente versionada.

### 3. Regras de alteração

- Primeira atribuição: `assignPlan`; exige tenant, plano ativo e administrador autenticado. Não cria customer, subscription ou pagamento.
- Substituição: `replaceAssignment`; exige `expectedAssignmentId`, encerra a anterior e cria outra linha na mesma transação.
- Cancelamento: disponível apenas no serviço, com `expectedAssignmentId`; não há endpoint HTTP nesta versão.
- `incomplete` e operações de contratação em andamento bloqueiam alterações.
- `active`, `trialing`, `past_due`, `paused` e `unpaid` são contratação efetiva e bloqueiam alteração isolada. Upgrade/downgrade será um fluxo posterior sincronizado com o provider.
- `canceled` e `incomplete_expired` são históricos e não bloqueiam uma nova atribuição.
- Falha de operação com resultado externo incerto permanece bloqueante até retry idempotente ou `reconciled_at` registrado por reconciliação administrativa.

### 4. Concorrência e idempotência

Toda mutação da atribuição executa, nesta ordem:

1. `SELECT ... FROM tenant ... FOR UPDATE`;
2. validação de operação/contratação;
3. lock e validação da atribuição vigente;
4. encerramento, insert e auditoria na mesma transação.

`activateBilling` usa o mesmo lock do tenant em duas transações curtas. Entre elas persiste `tenant_billing_operation(status = 'in_progress')`, que bloqueia a alteração administrativa enquanto o provider é chamado. Nenhuma transação PostgreSQL fica aberta durante chamada externa.

Cada tentativa lógica possui `idempotency_key` própria, usada também no provider; não se reutiliza a antiga chave derivada apenas de tenant e plano. O par `(expectedAssignmentId, banco transacional)` evita sobrescrita silenciosa. O índice único parcial e a constraint de exclusão são a garantia final mesmo diante de um consumidor que não respeite o protocolo de lock.

### 5. Backfill

A migration 0099 atribui automaticamente somente quando há exatamente uma subscription efetiva e nenhuma `incomplete` no tenant. Preserva preço, moeda e subscription vinculada; `created_by_admin_id` permanece `NULL` e `source = 'migration'`.

Não escolhe entre múltiplas candidatas, não presume plano vigente de canceladas/expiradas e não altera dados financeiros ou onboarding. A view `tenant_plan_assignment_backfill_review` lista conflitos e casos não migrados. O procedimento está em `docs/runbooks/plan-assignment.md`.

### 6. API e Verifier

Os endpoints administrativos usam `requireAdmin`, sessão Better Auth do dashboard e `adminDb`. O frontend nunca envia o ID do administrador. O painel apresenta atribuição e assinatura em seções separadas e envia `expectedAssignmentId` nas substituições.

O Verifier não recebe endpoint de alteração nem etapa de escolha de plano. Uma futura leitura deverá ser somente `GET /v1/organizations/:tenantId/plan-assignment`, protegida por sessão e membership, com tenant validado no servidor. Esse contrato está documentado, mas não implementado nesta etapa.

## Consequências

- Organizações podem existir sem plano, customer, assinatura ou pagamento; também podem ter plano atribuído sem contratação.
- Mudanças no catálogo não reescrevem a explicação comercial das atribuições históricas.
- Uma alteração após contratação exige fluxo dedicado; esta etapa deliberadamente retorna `409 ASSIGNMENT_LOCKED`.
- Operações falhas podem exigir intervenção manual. Essa indisponibilidade é preferível a criar uma contratação para um plano que o administrador substituiu durante um timeout.
- A política operacional de liberação da Etapa 1 e o comportamento financeiro de invoices/webhooks não foram alterados.
