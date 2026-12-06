# ADR-0049: Onboarding da organização no Verifier

## Status

Aceito (2026-12-04). Complementa os ADRs 0047 e 0048.

## Contexto

A organização passa a ser criada pelo administrador com owner/convite e plano atribuído. O Verifier precisa editar dados cadastrais, registrar presença digital, gerenciar membros e revisar as condições comerciais sem criar outra organização nem contratar billing. Antes não existiam atualização de tenant, presença digital, listagem de convites, leitura do plano pelo Verifier ou progresso retomável.

## Decisões

### 1. Progresso separado da liberação

`tenant.onboarding_step` registra `company`, `presence`, `members`, `review` ou `billing`; `onboarding_updated_at` registra a última alteração. `website_url` armazena a presença digital. `onboarding_status` permanece `pending` até a Etapa 5; não foi criado um novo status redundante. O passo `billing` significa apenas "pronto para contratar".

### 2. Backend valida progresso e permissões

Somente o owner altera dados, site e progresso. Avanços seguem a ordem das etapas; voltar é permitido. Nome e site são exigidos para avançar, e o passo `billing` exige atribuição vigente. Nenhuma etapa cria Customer, Subscription, Payment Method, Invoice ou cobrança.

### 3. Fonte de verdade existente

Dados empresariais continuam em `tenant`; membros e convites continuam nas tabelas já existentes. O plano é projetado a partir de `tenant_plan_assignment` e seu snapshot comercial, não do preço atual do catálogo. Não há seleção/alteração de plano pelo Verifier.

### 4. Bloqueio operacional explícito

`requireCompletedOnboarding` é aplicado somente às rotas operacionais de validações/evidências/consumo, para sessão e M2M. Não é um guard global: organização, onboarding, convites, administração, `/v1/meta` e webhooks não são afetados. No frontend, seleção e navegação para organização pendente retornam ao onboarding.

> A partir da Etapa 7, a liberação operacional foi ampliada e centralizada no
> `AuthorizationService` (`requireOperationalAccess`), incluindo termos,
> atribuição, contratação em andamento e ciclo de vida da assinatura. Ver
> ADR-0050.

### 5. Wizard retomável

O frontend lê o passo do backend e o atualiza após cada persistência. Dados, convites e plano são recarregados na retomada; o token de convite continua sendo exibido apenas na criação.

## Consequências

- A Etapa 5 pode partir de `onboarding_step = 'billing'` e, após os requisitos comerciais, concluir `onboarding_status` sem reabrir o wizard.
- O fluxo self-service de criação continua disponível, mas organizações administrativas nunca são recriadas pelo wizard.
- Fixtures de testes operacionais precisam concluir onboarding, refletindo a política de acesso agora efetiva.
