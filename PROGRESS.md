# PROGRESS.md

Estado: **F3.3 (medição de uso, idempotência, cotas e reconciliação) entregue (PR #63) + Vertical slice end-to-end testável pelo dashboard (F3) + força de evidência fiscal na policy (F3.1) + integração da evidência fiscal ao assessment (F2.2b) + consulta NF3e real SVRS/RS+SP (F2.2b) + extração física do QR (F2.2b) + normalização da referência fiscal (F2.2a) + contrato fiscal e materialização (F2.1) + verificação do documento enviado (F1.3) + intake/análise do comprovante (F1.1/F1.2) + guarda de fetch externo (F0.2) + artefato tenant-scoped (F0.1) + credencial com KMS + roadmap canônico sincronizado + OpenAPI com summaries e descrições em português para o Scalar + fluxo do titular F4.1/F4.2/F4.3 (link/token público, consentimento, upload, processamento, vínculo à Validation) entregue + P0 de prontidão para produção concluído** (2026-11-20)

## Últimas entregas integradas

## Onboarding da organização no Verifier — etapa 4 (2026-12-04)

- Wizard retomável em quatro etapas cadastrais (empresa, presença digital, membros e revisão) mais o encaminhamento para contratação. `tenant.website_url`, `onboarding_step` e `onboarding_updated_at` persistem progresso sem duplicar dados; `onboarding_status` permanece `pending` até a Etapa 5.
- Novos endpoints Verifier para estado do onboarding, edição owner-only de dados/site, convites pendentes, plano atribuído e transição de etapas. O plano é projetado do snapshot da atribuição, somente leitura.
- Convites reutilizam o mecanismo existente (HMAC, expiração e token exibido uma vez). Nenhuma assinatura, Customer ou cobrança é criada.
- `requireCompletedOnboarding` protege validações/evidências/consumo para sessão e M2M; seleção/navegação do Verifier retorna organizações pendentes ao onboarding.
- Documentação: ADR-0049 e `docs/runbooks/verifier-onboarding.md`. Migration 0100 adiciona presença digital e progresso.
- Verificação: 11 testes de integração do wizard, regressões de organizações/convites/uso e testes browser do wizard e do Verifier.

## Cadastro administrativo de organizações — etapa 3 (2026-12-04)

- Novo `POST /v1/admin/organizations` cadastra empresa, responsável e plano em uma única transação. `assignPlan` aceita transação externa, preservando histórico, snapshot, locks e auditoria do PR #99; falha de plano/validação reverte tudo.
- Owner existente é localizado por e-mail normalizado em `verifier_user` e vinculado como `owner`. Owner inexistente recebe `organization_invitation(role = 'owner')` com token HMAC e validade de 7 dias, exibido uma única vez ao admin; o responsável escolhe sua senha no signup e aceita o convite. Não há senha temporária nem envio de e-mail.
- Organização nasce `type = 'organization'`, `status = 'active'`, `onboarding_status = 'pending'`; nenhuma assinatura ou Customer é criado. Versão/hash dos termos vêm do servidor.
- Modal administrativo em três etapas (dados → revisão → resultado), com seleção de plano ativo, erros Problem+JSON, estado do acesso e exibição única do token. O painel não chama mais o endpoint self-service do Verifier.
- Documentação: ADR-0048 e `docs/runbooks/organization-registration.md`.
- Verificação: 22 testes de integração em `admin-organizations.int.test.ts` (cadastro, owner existente/inexistente, validações, rollback, autorização e ausência de assinatura) e 10 testes de dashboard em `Organizations.test.tsx`.

## Gestão administrativa de organizações — etapas 2.1 e 2.2 (2026-12-01)

### Listagem administrativa global

- Novo módulo `admin-organizations`, separado do onboarding/membership. `GET /v1/admin/organizations` exige `admin`/`superadmin` e usa o pool administrativo (`adminDb`), sem exigir que o administrador seja membro dos tenants.
- Busca no backend por nome, nome legal, documento e `tenantId`, com debounce no frontend. Filtros independentes por status da organização, status do onboarding, plano atual e situação real da assinatura (`incomplete`, `trialing`, `active`, `past_due`, `canceled`, `unpaid`, `paused`, `incomplete_expired` e ausência de assinatura).
- Paginação real com `page`/`pageSize`, total, ordenação estável `created_at DESC, tenant_id ASC` e filtros preservados. Não há filtragem ou paginação simulada no frontend.
- A listagem mostra status, plano atual, assinatura, data de criação e consumo faturável do mês. Um CTE com `DISTINCT ON (tenant_id)` escolhe a assinatura vigente priorizando estados não cancelados e depois `created_at DESC`, sem N+1.
- A criação de organizações continua usando o endpoint existente e invalida a nova listagem após o sucesso.

### Detalhes da organização

- `GET /v1/admin/organizations/:tenantId` reúne dados cadastrais, membros, assinatura vigente, serviços/franquias do plano, consumo e financeiro. `GET /v1/admin/organizations/:tenantId/usage` permite consultar outro período com `periodStart`/`periodEnd`; o detalhe oferece seleção entre mês atual e anterior, com loading, erro e retry próprios.
- Visão geral apresenta documento, status, onboarding, região, cota, rate limit e membros. A seção de plano mostra preço, intervalo, trial, início, renovação, cancelamento, serviços e limites por vínculo. Ausência de assinatura é explícita.
- Consumo por período: eventos totais, unidades faturáveis, agrupamento por `source`, histórico mensal e últimos 20 eventos. `hasUsageData` diferencia ausência de dados de zero real. Limites `[início, fim)` e buckets usam `timestamptz` em UTC mesmo em sessões com outro fuso. Não há estimativas nem cobrança de excedentes.
- Indicadores de cota global da organização: `monthlyQuota`, percentual utilizado, restante, soft 80% e hard 100%. A UI separa essa cota das franquias (`includedQuantity`) e limites (`maxUsage`) específicos de cada serviço. Cota soft continua sendo apenas indicador; não há administração auditada de cotas.
- Financeiro usa invoices/payments locais: total faturado, pago, pendente cobrável, invoices abertas/vencidas e últimas 20 invoices com pagamentos, separados por moeda. Invoices `void` permanecem no histórico, mas não entram nos totais; organizações sem invoices retornam coleções e contadores vazios. Não há emissão, reconciliação nova ou chamadas ao Stripe para montar a visão.
- Sem `DATABASE_ADMIN_URL`, as rotas administrativas de organizações permanecem registradas e protegidas por `requireAdmin`, mas respondem `503 ADMIN_DATABASE_UNAVAILABLE`; o boot registra aviso e não há fallback para o pool tenant-scoped.
- Detalhe navega pela URL `/organizations/:tenantId`, com estados de loading/erro/vazio e retorno à listagem. Organizações passa a ser uma rota administrativa também no menu/frontend.

### Verificação

- Backend com PostgreSQL real: **17 testes** cobrindo acesso global, 401/403, busca, filtros independentes, paginação, assinatura vigente, consumo atual/histórico, limites UTC fora de sessão UTC, ausência de dados, financeiro e indisponibilidade explícita do pool administrativo.
- Dashboard: **14 testes** cobrindo listagem, debounce, filtros, paginação, detalhes, distinção entre cota global e franquias de serviço, consumo atual/anterior, retry, ausência de assinatura/eventos, financeiro, erro e criação.
- Suites relacionadas: **71 testes de API** e **112 testes de dashboard** passando; typechecks, lint, Prettier, `db:fence` e build de produção do dashboard concluídos.
- **Fora de escopo:** contratação, alteração, cancelamento, pausa/retomada, checkout, portal do cliente, cobrança de excedentes e novos gateways permanecem para etapas posteriores.

## Billing, Stripe e Catálogo Comercial — PRs #85 a #91 (2026-11-28 a 2026-12-01)

### [PR #85 — Provider Abstraction Layer e modelo financeiro inicial](https://github.com/leandroruel/comprova-endereco-monorepo/pull/85) (2026-11-28)

- `BillingProvider` e `ProviderRegistry` desacoplam o domínio do Stripe: Products, Prices, Customers, Subscriptions, Invoices, Payments, uso/créditos e webhooks usam contratos do provider (`packages/billing-core/src/provider.ts`, `provider-registry.ts`).
- `PlanService`, `CustomerService`, `SubscriptionService` e `InvoiceService` passam a existir no domínio. `CustomerService.ensureCustomer()` reutiliza/atualiza o Customer do tenant, e `SubscriptionService.activateBilling()` valida plano ativo, garante Customer, cria a Subscription no provider e persiste a assinatura local (`packages/billing-core/src/customer.service.ts`, `subscription.service.ts`).
- `tenant.stripeCustomerId` identifica o Customer externo sem criar uma entidade Customer duplicada no domínio (`packages/db/src/schemas/tenancy.ts`). `tenantSubscription.tenantId` liga a assinatura à organização (`packages/db/src/schemas/billing.ts`).
- `invoice`, `payment` e `provider_webhook_event` persistem dados financeiros e idempotência de webhooks. Isso é infraestrutura financeira, não um ledger/reconciliação financeira completa.
- Limitação: esses serviços não foram conectados, por si só, a um fluxo administrativo de contratação. A ativação de billing por organização continua exigindo API, UI, RLS correto, idempotência e regras de duplicidade.

### [PR #86 — Endpoint e processamento inicial do Stripe Webhook](https://github.com/leandroruel/comprova-endereco-monorepo/pull/86) (2026-11-28)

- Novo `POST /v1/billing/webhooks`, registrado quando o provider está configurado. O endpoint recebe o corpo raw exigido pela verificação de assinatura e não depende de sessão de usuário (`apps/api/src/modules/billing/billing.routes.ts`, `apps/api/src/app.ts`).
- `constructEvent` valida a assinatura com o segredo do webhook; payload inválido/ausente e assinatura ausente/inválida retornam 400. Falhas de processamento retornam 500 para permitir retry (`apps/api/src/modules/billing/billing.controller.ts`, `billing.service.ts`).
- O processamento normalizado cobre apenas os handlers existentes: `subscription.created/updated/canceled/trial_will_end`, `invoice.created/finalized/paid/payment_failed`, `payment_intent.succeeded/payment_failed` e `payment_method.attached` (`packages/billing-core/src/subscription.service.ts`). Não há suporte genérico para todos os eventos Stripe.
- Idempotência por `(provider_name, provider_event_id)` com claim transacional, marcação de processado/erro, retry e recuperação de claims antigos. O tenant é resolvido pelo Customer do provider, não por tenant informado no payload (`provider_webhook_event`, ADR-0046).
- Subscriptions são ressincronizadas do provider; invoices e payments são inseridos/atualizados localmente, incluindo itens de invoice, status e dados de pagamento (`packages/billing-core/src/invoice.service.ts`).

### [PR #87 — Correções no cadastro de planos e RLS dos workers](https://github.com/leandroruel/comprova-endereco-monorepo/pull/87) (2026-11-29)

- Criação de planos passa a preencher defaults de `PlanFeatures`, validar nome vazio antes do slug e usar idempotency key única por requisição, evitando falhas de `currency.toLowerCase()` e reutilização incorreta de chaves no Stripe.
- No dashboard, o preço em reais é convertido para micros, a listagem usa corretamente `data`/`getRowId` e o submit ganha loading/estados de erro. Também foram corrigidos proxy `/api`, ícone e props do botão.
- Loops de manutenção global dos workers passam a executar scans com `row_security = off` em transação (`evidence-verification`, `fiscal-verification` e `holder-submission-processing`), evitando falhas do RLS em consultas que não pertencem a um tenant específico. Essa exceção é restrita aos workers; não habilita contratação por organizações.
- A criação local de plano foi validada com preço R$ 149,99 convertido para `unit_amount: 14999`; a suíte do worker registrou 105 testes.

### PRs #88 e #89 — Manutenção (2026-11-30)

- **[#88](https://github.com/leandroruel/comprova-endereco-monorepo/pull/88):** remove o serviço legado `apps/ingestor` e adiciona `compose:up:essentials` para PostgreSQL, Redis e object storage. Schemas de referência continuam no banco. Não é uma entrega comercial.
- **[#89](https://github.com/leandroruel/comprova-endereco-monorepo/pull/89):** corrige formatação Prettier em arquivos de billing e estabiliza o CI. A entrega funcional do catálogo é consolidada em #91; não se atribui uma funcionalidade comercial separada a esta manutenção.

### [PR #90 — Ciclo de vida de Stripe Prices](https://github.com/leandroruel/comprova-endereco-monorepo/pull/90) (2026-11-30)

- Testes comprovam `activatePrice` chamando `prices.update(id, { active: true })` e `archivePrice` chamando `prices.update(id, { active: false })`.
- O teste de arquivamento também garante que nenhum novo Price é criado (`packages/billing-stripe/src/stripe-provider.test.ts`).
- Arquivar um Price altera apenas seu ciclo de vida comercial no provider; **não cancela uma Subscription**.

### [PR #91 — Administração do Catálogo Comercial](https://github.com/leandroruel/comprova-endereco-monorepo/pull/91) (2026-12-01)

- Serviços: listagem com busca/filtro, criação, edição, detalhes, arquivamento e reativação (`apps/dashboard/src/pages/Services.tsx`, `apps/api/src/modules/billing/catalog.routes.ts`).
- Planos: criação, edição, detalhes, arquivamento e reativação, com nome, descrição, preço por período, moeda (`BRL`/`USD`/`EUR`), intervalo mensal/anual, `intervalCount`, trial, validações incluídas, preço do excedente, `debitMode` e flags (`apps/dashboard/src/pages/Plans.tsx`).
- Associação N:N `billing_plan_service`: serviços podem ser incluídos/removidos do plano, com `enabled`, `includedQuantity` e `maxUsage` por vínculo. Serviços arquivados não entram em novas associações, mas permanecem nos vínculos existentes (`packages/db/src/schemas/catalog.ts`, `packages/billing-core/src/catalog.service.ts`).
- Alterações de preço/moeda/intervalo criam um novo Price e arquivam o anterior, sem alterar assinaturas existentes. Atualizações concorrentes usam fingerprint das associações, lock do plano e compensação de Product/Price em falhas tardias.
- Rotas administrativas protegidas no backend por `requireAdmin` (401 sem sessão, 403 sem `admin`/`superadmin`) e no frontend por `ADMIN_PAGES`/`resolveAuthorizedPage`, incluindo acesso direto pela URL.
- Testes de domínio, API e browser cobrem CRUD, autorização, associações, validações, arquivamento, reativação e erros. Na validação local final: 98 testes de dashboard e 157 testes de Billing/API passando.
- `metadata` do serviço e `config` do vínculo permanecem preservados ao editar outros campos; a edição avançada de JSON não faz parte desta etapa.
- **Limite explícito:** catálogo administrável não é contratação. Não foram adicionados Customer local, assinatura, invoice/payment ou fluxo de contratação por organização neste PR.

### Estado consolidado de Billing

| Área                                 | Situação                                      | Evidência                                                                                                                                                                                                         |
| ------------------------------------ | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Catálogo comercial                   | **Implementado**                              | Serviços, planos e associação N:N administráveis na API e no dashboard, com autorização e testes (PR #91).                                                                                                        |
| Integração inicial com Stripe        | **Parcialmente implementado**                 | Provider, Products/Prices e webhook específico funcionam; não existe cobertura genérica para todos os eventos nem todo o ciclo comercial conectado.                                                               |
| Customer e assinaturas               | **Parcialmente implementado**                 | `ensureCustomer` e `activateBilling` existem no domínio, mas não são chamados por API/admin e ainda exigem RLS correto, duplicidade, compensação e testes de ativação.                                            |
| Invoices e Payments                  | **Parcialmente implementado**                 | Persistência e sincronização por eventos específicos existem; consultas do domínio não formam uma gestão financeira administrativa completa.                                                                      |
| Gestão financeira no admin           | **Pendente**                                  | Não há telas administrativas de assinaturas, invoices, payments ou reconciliação financeira.                                                                                                                      |
| Medição de uso                       | **Implementado, com limitações operacionais** | `usage_event`, idempotência, cota hard e reconciliação estão entregues (PR #63/ADR-0044). O threshold soft de 80% é exposto na consulta, mas não emite alerta; administração auditada de cotas continua pendente. |
| Cobrança financeira                  | **Parcialmente implementado**                 | Stripe e persistência inicial existem; contratação, cobrança recorrente e reconciliação completa continuam abertas.                                                                                               |
| Contratação administrativa de planos | **Pendente de integração completa**           | Não há listagem administrativa global de organizações nem API/UI para ativar billing em uma organização existente.                                                                                                |

### Próxima etapa recomendada

**Contratação administrativa de planos por organizações existentes:** descoberta global de organizações por administrador (não por membership), escolha de plano ativo, contato de cobrança, ativação via `ensureCustomer()` + `activateBilling()`, proteção contra duplicidade, idempotência/compensação e exibição do estado real da assinatura. O próximo PR também precisa garantir contexto RLS do tenant e snapshot explícito de preço/moeda contratados.

### OpenAPI com descrições para o Scalar (2026-11-19)

- `scalar/openapi.json` e `apps/api/tests/fixtures/openapi_api_main.json` sincronizados: summaries e descriptions em português adicionados a **todas as 84 operações** (64 paths), substituindo o genérico "Default Response"
- Novos endpoints de auth documentados: `POST /v1/auth/login` (email + senha), `POST /v1/auth/signup` (email + senha + nome), `POST /v1/auth/logout`
- Security scheme `bearerAuth` (JWT) adicionado ao OpenAPI

### P0 — Prontidão mínima para produção (2026-11-19)

| Item                     | Estado                                                | Resultado                          |
| ------------------------ | ----------------------------------------------------- | ---------------------------------- |
| Isolamento de artefatos  | Implementado (F0.1/ADR-0035) + testes cross-tenant    | Concluído                          |
| Retenção/LGPD            | Implementado + docs alinhados (docs/lgpd/retencao.md) | Concluído                          |
| Backup/restore           | Runbook `docs/runbooks/restore-backup.md`             | Concluído (RPO/RTO como alvo)      |
| Configuração de produção | `.env.example` completo; segredos fora do git         | Concluído (VITE_API_KEY = item F6) |
| Observabilidade mínima   | Métricas Prometheus + redação de PII                  | Concluído                          |

### Fluxo do titular F4 (2026-11-20)

- **F4.2/F4.3 já entregues:** `holder-information-request` (criação/listagem/cancelamento), `holder-access` (token opaco `hlt_`, view, saveItem, uploadDocument, deleteDocument, submit), `holder-token` (geração/hash com pepper), `holder-submission-processing` (worker que vincula ao pipeline F1.1/F1.2/F1.3), migrations `0057`/`0062`/`0066`/`0067`
- **F4.1 totalmente entregue (PR #83):**
  - Interface pública do Holder em `/holder/:token` no `apps/verifier-dashboard`: rota independente do shell autenticado, captura e remoção do token da URL, `X-Holder-Token` apenas em memória, `no-store`/`no-referrer`, sem `localStorage`/`sessionStorage`
  - Consentimento validado server-side: `POST /v1/holder-access/consent` compara `termsVersion` contra `TERMS_VERSION`/`TERMS_APPROVED`/`TERMS_DOCUMENT_HASH`; versão divergente, conteúdo não aprovado ou hash SHA-256 divergente rejeitados com erro de domínio (`HOLDER_TERMS_VERSION_MISMATCH`, `HOLDER_TERMS_NOT_APPROVED`, `HOLDER_TERMS_HASH_INVALID`); versão e hash persistidos são sempre os do servidor
  - O backend calcula SHA-256 de `TERMS_DOCUMENT_CONTENT` (UTF-8) e compara com `TERMS_DOCUMENT_HASH` no boot e no momento do aceite; se houver divergência, os termos são considerados indisponíveis
  - O consentimento persistido registra `termsHash` (SHA-256 do conteúdo aceito) para rastreabilidade; idempotência preservada (segundo aceite retorna o registro original sem alterar versão nem hash)
  - Upload de documentos apenas após consentimento válido; pipeline existente (F1.1/F1.2/F1.3) reutilizado sem alterações
  - Acompanhamento de processamento via polling no endpoint existente (`/v1/holder-access/items/:requestId/processing`)
  - Dashboard do Verifier exibe dados reais de `holder_information_request` na listagem de validações: estado, criação, expiração, consentimento, documentos recebidos e estado do processamento; sem token/hash/segredos
  - Testes: API Node (consentimento, listagem, acesso, rate limit, integridade de hash), browser (página pública do Holder), node (estado da solicitação no dashboard)
  - **Dependência de produto:** o aceite só é liberado quando o conteúdo jurídico dos termos estiver aprovado e cadastrado (`content` não nulo e `hashValid` true). Enquanto o conteúdo ou hash não estiverem configurados corretamente, o consentimento permanece bloqueado e o fluxo não está operacionalmente habilitado. Não há segunda fonte de configuração; reutiliza `TERMS_VERSION`/`TERMS_APPROVED`/`TERMS_DOCUMENT_HASH`/`TERMS_DOCUMENT_CONTENT` existentes.

## Entrega do resultado ao Verifier (PR #74) (2026-11-15)

- O dashboard do Verifier passa a listar e detalhar validações da sua
  organização, fechando o ciclo: Holder submete → pipeline F1.1/F1.2/F1.3 →
  Verifier acompanha e consulta o resultado do assessment.
- **Novo endpoint `GET /v1/validations`** (único endpoint novo): paginação
  `limit`/`offset` + `total` (convenção usage), ordenação estável por
  `created_at desc` + id, `has_customer_document` via EXISTS sobre o recibo
  `customer_submitted_document` (sem N+1). Auth idêntica às demais rotas de
  consumo: sessão (tenantId no query validado por membership em
  `organization_member` com RLS) ou M2M (`verify:m2m`) + `validate:read` +
  `requireTenantMatch`. O `tenantId` do browser é contexto, nunca autoridade.
- **Novo contrato** `ValidationListItemDtoSchema`/`ValidationsListDtoSchema`
  (`packages/contracts`): item deliberadamente enxuto — id, status, veredito,
  score, confiança, `has_customer_document`, timestamps. Sem endereço, signals,
  detail de evidências, hashes ou ids internos.
- **Detalhe reutiliza `GET /v1/validations/:id` intacto** (ValidationDtoSchema):
  veredito, score/confiança, explicação (+detail), evidências consideradas
  (`evidence_summary`, signals com origem), dimensões documento/endereço/titular
  (`evidence_verification`), consulta fiscal (`fiscal_verification`,
  `fiscal_reference`, `fiscal_reassessment`) e `progress` (estágios F1.2→F1.3→F2).
- **Estados de interface** (`validations-state.ts`, puro e testado):
  aguardando documento / documento recebido / em processamento / concluído /
  inconclusivo / falha / expirada. Taxonomia preservada: `inconclusive`,
  `unavailable`, `unsupported`, `not_extracted` e `not_found` têm variantes
  neutras — nunca reprovados ou fraude; o documento recebido não é aprovação.
  Reavaliação fiscal pendente mantém o resultado em processamento (nunca
  definitivo antecipado).
- **Polling** reutiliza react-query (`refetchInterval`) apenas enquanto há
  processamento/reavaliação pendente (3s), sem loops desnecessários.
- Troca de organização invalida a seleção (o detalhe pertence à organização
  anterior). `tenantId` via query param validado por membership — sem IDOR
  (testes de 404 com id de outro tenant, sessão e M2M).
- Correção lateral: `useCallback` sem import em `dashboard.tsx` do
  verifier-dashboard quebrava o `tsc -b` do app (pré-existente; o CI não
  typechecka esse app — corrigido para viabilizar a validação local).
- Testes: `apps/api/tests/validations-list.int.test.ts` (listagem própria com
  M2M e sessão, paginação, `tenantId` divergente → 403, limit inválido → 400,
  IDOR 404 no detalhe e isolamento da listagem, chaves exatas do DTO e
  ausência de PII/hashes internos, regressão do detalhe) e
  `apps/verifier-dashboard/src/pages/validations-state.test.ts` (estados
  intermediários/finais, inconclusivo ≠ reprovação, reavaliação pendente).
- Novos testes de autenticação do Verifier Dashboard:
  `apps/api/tests/auth-verifier-validations.int.test.ts` (7 testes): sessão
  válida + Origin do verifier → 403 (membership não resolvida, ver falha
  abaixo); sessão ausente → 401; usuário autenticado sem vínculo com a org
  solicitada → 403; validação de outra organização → 403; Origin ausente e
  Origin não permitido → fallback legado resolve a sessão do verifier mas
  membership falha (403). Nenhum teste duplicado com
  `auth-cookie-prefix.int.test.ts` (que cobre /api/me e /v1/auth/*).
- Falha de autenticação identificada: o middleware
  `requireSessionOrM2MVerify` valida membership em `organization_member` usando
  `sessionUser.id`. Para sessões do Verifier, esse id vem de `verifier_user`,
  mas a FK `organization_member_user_id_fkey` referencia a tabela `user` do
  admin. Como os ids são de tabelas distintas, nenhuma membership é encontrada
  e sessões do Verifier não conseguem acessar rotas de validação (403). Isso
  impede o fluxo do dashboard do Verifier e precisa de correção de produção
  (avaliar se a membership deve referenciar `verifier_user` ou se há uma
  tabela de usuários unificada).
- Sem OCR novo, VLM/LLM, holder auth, SSI/wallet, mudança de scoring/policy ou
  expansão multi-documento.

## Refinamento da identidade do Verifier (PR #75) (2026-11-15)

- **Eliminada a tabela legada `user` como fonte de identidade para memberships
  de organização.** A FK `organization_member.user_id` agora referencia
  `verifier_user.id` (migração `0068`), não mais `user.id` (migração `0019`).
  Isso corrige a falha identificada na PR #74 onde sessões do Verifier não
  conseguiam ser membro de organização (403 em todas rotas protegidas).
- **Migration 0069:** Documenta que `organization_invitation.accepted_by`
  armazena IDs de `verifier_user` (sem FK direta, por ser multi-tenant).
- **Migration 0070:** Altera FK `batch.user_id` de `user.id` para
  `verifier_user.id`.
- **`packages/db/src/schemas/organizations.ts`:** FK de `userId` referencia
  `verifierAuthUser` em vez de `authUser`.
- **`apps/api/src/modules/organizations/organizations.service.ts`:** Todas as
  consultas `t.authUser` → `t.verifierAuthUser`.
- **Testes:** `apps/api/tests/auth-verifier-organization.int.test.ts` (8
  testes): criar organização como owner, listar organizações, acessar
  organização própria, usuário sem membership recebe null, isolamento entre
  tenants, criar e aceitar convites com a nova identidade.
- A tabela `user` (legado) ainda existe no banco mas não é mais usada como
  fonte de identidade para memberships. Pode ser removida em uma etapa futura
  após verificar que nenhuma outra dependência restante.
- As tabelas `admin_user` (dashboard admin) e `verifier_user` (dashboard
  verifier) continuam separadas por design (isolamento de sessões).

## Documento do Holder no pipeline de evidências (PR #73) (2026-11-14)

- Um documento enviado pelo Holder em uma `holder_information_request` vinculada
  a uma Validation passa a participar do pipeline F1.1/F1.2/F1.3 existente. Não
  há fila, worker ou pipeline paralelo; o worker F4.3 continua consumindo o
  outbox `holder_submission.processing_requested`.
- O `evidence_artifact` do Holder permanece pertencendo à solicitação
  (`holder_information_request_id`, `claim_evidence_id = NULL`). A regra de
  fonte exclusiva e o write-once do ADR-0035 não mudam e nenhum byte é copiado.
- Nova tabela aditiva `evidence_artifact_claim_evidence` (migration `0066`)
  associa o artefato ao recibo `customer_submitted_document` com cardinalidade
  1:1 garantida no banco: PK em `artifact_id` e `UNIQUE (claim_evidence_id)`.
  FKs compostas com `tenant_id`, RLS FORCE e `ON DELETE CASCADE`.
- O recibo reutiliza as mesmas regras da F1.1: `source =
customer_submitted_document`, `checker = customer_document_intake`,
  `stance = unknown`, `strength = 0`, `confidence = 0`,
  `detail.verification.status = pending`. `detail.origin` guarda apenas ids
  técnicos. A identidade do Holder não é comparada com `subject.docHmac` e não
  há aprovação automática de identidade/residência.
- Revisão: a Claim de endereço é resolvida pelo domínio — `subject.docType`
  (CNPJ → `business_registered_address`/`organization`; demais →
  `address_exists`/`person`) via `addressClaimForSubjectDocType`, no worker e
  no F1.1. Outras Claims da Validation nunca são candidatas; duas Claims da
  mesma finalidade são inconsistência (worker loga e pula o recibo; F1.1 falha
  fechado) e recibo em finalidade errada nunca é reutilizado.
- Revisão: cardinalidade 1:1 Validation ↔ documento imposta no banco pela nova
  tabela `validation_customer_document` (migration `0067`): `validation_id` é
  PK, `claim_evidence_id` é UNIQUE, FK composta com `claim_evidence`
  (mesmo tenant), RLS FORCE, sem UPDATE e `ON DELETE CASCADE`; backfill
  determinístico prefere o recibo da Claim canônica. F1.1 e worker gravam o
  vínculo na mesma transação do recibo; conflito vira `409
EVIDENCE_ALREADY_EXISTS` (F1.1) ou inconsistência logada com rollback em
  savepoint (worker). O índice por Claim
  `idx_claim_evidence_customer_document_uq` é preservado. Somente o primeiro
  documento ativo da solicitação é associado; documentos adicionais continuam
  apenas no domínio do Holder. Uma segunda solicitação reutiliza o recibo e
  não cria segundo vínculo.
- F1.3 passou a resolver o candidato por `COALESCE(art.claim_evidence_id,
art_link.claim_evidence_id)`, unificando upload direto e documento do Holder
  sem alterar a materialização `uploaded_document`, o índice de idempotência ou
  o backoff.
- Concorrência: a Validation é travada com `FOR UPDATE` antes de criar
  claim/recibo, serializando com a F1.1. Claim, recibo, artefato e vínculo usam
  `ON CONFLICT DO NOTHING` + releitura; replay de outbox, retry e execuções
  concorrentes não duplicam nada. A unicidade é imposta pelo banco.
- Solicitação sem `validation_id`, Validation inexistente ou evento com tenant
  divergente não materializa claim/recibo/vínculo; o documento segue apenas como
  documento do Holder.
- Sem mudança de score: a linha F1.3 continua sem `signal`; `score`,
  `confidence`, `weightedScore` e veredito permanecem inalterados.
- Decisão em
  [ADR-0045](docs/adr/0045-documento-do-holder-no-pipeline-de-evidencias.md) e
  em
  [`docs/arquitetura-evidencias.md`](docs/arquitetura-evidencias.md#541-documento-do-holder-no-pipeline-de-evidências-f43--f12f13-implementado).
- Revisão: retenção coerente — com Validation, o artefato do Holder nasce com
  `retention_until = validation.expires_at` e é removido por
  `validationRetentionTick` junto com o grafo (objeto antes da linha),
  inclusive os vinculados apenas por associação/vínculo explícito. Artefatos de
  solicitações sem Validation ficam com 30 dias e não têm job dedicado por
  `retention_until` — limitação documentada em `docs/lgpd/retencao.md` com
  recomendação de estender o tick existente de `evidence` (decisão futura
  própria).
- Revisão 2: a descoberta da retenção inclui artefatos do Holder ainda **sem**
  associação, por `evidence_artifact.holder_information_request_id →
holder_information_request.validation_id` com filtro de tenant (ex.: segunda
  submissão quando o recibo já tem artefato direto do F1.1). Ao remover a
  validation, `holder_information_request.validation_id` é limpado (mesmo
  padrão da erasure do subject).
- Revisão 2: protocolo único de lock — F1.1 (API), worker F4.3, API
  `processDocuments` e `validationRetentionTick` adquirem o mesmo `FOR UPDATE`
  na linha da validation (validation primeiro, sem inversão) e verificam
  `expires_at`. Validation expirada não recebe novo artefato, recibo nem
  associação: upload F1.1 responde `404` (expired ≡ inexistente, inclusive
  replay), worker e API não materializam. A retenção executa descoberta,
  exclusão no storage e exclusão de linhas numa única transação que segura o
  lock até o commit; falha em qualquer delete de objeto desfaz tudo e o tick
  seguinte repete (idempotente). `evidence-verification` (F1.3) não cria
  artefato/associação; na pior hipótese provoca falha de FK na retenção, retomada
  no tick seguinte.
- Testes: `apps/api/tests/holder-evidence-integration.int.test.ts` cobre fluxo
  principal com F1.2/F1.3, cardinalidade, replay/retry, concorrência, separação
  Holder × Subject, solicitação sem vínculo, Validation inexistente, tenant
  divergente, RLS e unicidade no banco; a revisão agregou múltiplas Claims
  (recibo só na canônica), recibo em finalidade errada (não reutilizado, sem
  segundo recibo/vínculo), adoção de recibo legado, rejeição no banco sem
  registros parciais, F1.1 gravando o vínculo, `409` após recibo do Holder,
  worker sem segundo vínculo com artefato direto e retenção do artefato
  Holder-linked. `apps/worker/src/modules/retention/retention.int.test.ts`
  cobre artefato Holder sem associação (isolamento por validation/tenant) e os
  cenários de lock: retenção × worker (serialização, sem órfãos), retenção ×
  upload F1.1 (rejeitado com `404`) e submissão/upload em Validation expirada
  (nada persistido). `packages/core/src/claim.test.ts` cobre o helper de Claim.
  Migrações `0066`/`0067` validadas em PostgreSQL 16 (duplicidade, cross-tenant,
  cascade e backfill determinístico).
- Limitações: sem OCR, sem autenticação oficial do documento e sem expansão
  multi-documento. Artefato do Holder sem Validation não tem job de remoção por
  `retention_until` (ver retenção acima).
- Revisão 3: a retenção cobre também o documento ORIGINAL do Holder
  (`holder_information_request_document`) ainda sem `evidence_artifact` —
  objeto sai do storage e a linha recebe o tombstone `deleted_at` (mesmo
  mecanismo da remoção pelo Holder); chaves artefato × documento são
  deduplicadas e o audit `validation.expired` registra `documents_removed`.
  Falha de storage desfaz a transação e o tick seguinte redescobre (documento
  permanece ativo até concluir).
- Revisão 3: corrida leitura do vínculo × lock — Validation inexistente ou
  removida concorrentemente (request tinha `validation_id` e o lock não encontra
  a linha) falha fechado: nenhum artefato/análise/associação e estado `failed`
  com `lastError = 'HOLDER_VALIDATION_REMOVED'`, nunca convertido em "nunca
  vinculada" (emenda E7 do ADR-0045; substitui o §7 para esses casos). Request
  criada sem `validation_id` preserva o fluxo F4.3 com retenção de 30 dias.
- Revisão 3: o relógio da comparação de expiração é relido com o clock
  injetável imediatamente depois de adquirir o lock da validation (a espera
  pode consumir o prazo); na API a comparação acontece após o `FOR UPDATE`.
- Revisão 3: corrige flake preexistente (não introduzido por esta PR) no CI:
  `usage-backfill.migration.int.test.ts` inseria o mesmo `validationId` em dois
  tenants com `created_at = new Date()` — PK `(validation_id, created_at)`
  colidia quando as inserções caíam no mesmo milissegundo;
  `created_at` agora é monotônico por inserção.
- Testes: `apps/api/tests/holder-evidence-integration.int.test.ts` cobre fluxo
  principal com F1.2/F1.3, cardinalidade, replay/retry, concorrência, separação
  Holder × Subject, solicitação sem vínculo, Validation inexistente (falha
  fechada), tenant divergente, RLS e unicidade no banco; a revisão agregou
  múltiplas Claims (recibo só na canônica), recibo em finalidade errada (não
  reutilizado, sem segundo recibo/vínculo), adoção de recibo legado, rejeição
  no banco sem registros parciais, F1.1 gravando o vínculo, `409` após recibo
  do Holder, worker sem segundo vínculo com artefato direto e retenção do
  artefato Holder-linked.
  `apps/worker/src/modules/retention/retention.int.test.ts` cobre artefato
  Holder sem associação (isolamento por validation/tenant), documento original
  sem `evidence_artifact` (removido + tombstone, dedupe, retry após falha de
  storage) e os cenários de lock: retenção × worker (serialização, sem
  órfãos), retenção × upload F1.1 (rejeitado com `404`), submissão/upload em
  Validation expirada (nada persistido), validation removida antes do lock
  (worker e API falham sem criar nada), request originalmente sem validation
  (F4.3 com 30 dias) e relógio avançando durante a espera do lock.
  `packages/core/src/claim.test.ts` cobre o helper de Claim. Migrações
  `0066`/`0067` validadas em PostgreSQL 16 (duplicidade, cross-tenant, cascade
  e backfill determinístico).
- Limitações: sem OCR, sem autenticação oficial do documento e sem expansão
  multi-documento. Artefato do Holder sem Validation não tem job de remoção por
  `retention_until` (ver retenção acima).
- Execução de testes e gates — **executados localmente** (Docker disponível;
  testcontainers reais): suíte completa `vitest run --project node` (122
  arquivos, incluindo toda a integração — F1.1/F1.2/F1.3, holder-evidence,
  retention, concorrência), `pnpm typecheck`, `pnpm lint` (exit 0, apenas
  warnings preexistentes), `pnpm format` (arquivos da PR) e `pnpm db:fence`.
  **No CI**: a PR possui workflows ativos (`ci`, `security`, `CodeRabbit`); o
  job `ci` falhou em `pnpm test` no commit anterior por causa do flake
  descrito acima — corrigido nesta rodada, e o resultado da reexecução fica
  registrado nos checks da PR. Em rodadas anteriores (sem Docker local), a
  integração foi exercitada contra PostgreSQL 16 local; essas execuções foram
  substituídas pela suíte completa. Nenhum teste foi pulado nem asserção
  enfraquecida para acomodar a implementação; o teste de Validation inexistente
  foi atualizado para o novo contrato da emenda E7 (falha fechada).

## F3.3 — medição de uso, idempotência, cotas e reconciliação (2026-11-06)

- Serviço transacional único (`packages/db/src/usage-metering.ts`) para fast e deep,
  com ordem idempotência → identidade comercial → cota hard → evento, tudo na
  mesma transação da operação de negócio.
- **Identidade comercial no banco**: `usage_billing_unit (tenant_id, validation_id)`
  garante no máximo uma unidade faturável por validação, independente do caminho
  técnico ou da chave de idempotência (ADR-0044 §3a).
- Política provisória de faturabilidade: timeout de checker, fonte externa
  indisponível e falha interna tornam a conclusão NÃO faturável
  (`hasExternalUnavailability` em `@comprova/core`, ADR-0044 §3b).
- Cotas soft/hard por tenant com `SELECT ... FOR UPDATE`; `QuotaExceededError`
  mapeado para 429 `QUOTA_EXCEEDED`.
- Endpoints `/v1/usage/{consumption,quota,events,reconcile}` com sessão (tenant
  validado contra a associação do usuário) e M2M (tenant da API key,
  `requireTenantMatch`).
- Contrato canônico em `@comprova/contracts` reutilizado pela resposta HTTP.
- Migração `0053` com backfill histórico deduplicado e RLS nas tabelas novas.
- Testes: PostgreSQL real (idempotência, cotas, concorrência fast/deep,
  reconciliação, sessão/M2M, backfill de migration, RLS com `app_user`).

## Sincronização do roadmap (2026-10-28)

- A correção do QR HTTP legado da EDP foi publicada: só é aceito para host/caminho
  SVRS conhecido e chave NF3-e válida, com normalização para HTTPS.
- O dashboard passou a contar com autocomplete de CEP com fallback BrasilAPI/ViaCEP;
  observabilidade fiscal e logs persistidos também foram incorporados ao `main`.
- `docs/roadmap.md`, `docs/architecture.md` e `docs/arquitetura-evidencias.md`
  agora distinguem entregas concluídas, cobertura limitada a SVRS/RS+SP e lacunas
  futuras. O próximo passo comercial é F4: fluxo do titular com link/token seguro
  para submissão de documentos.

## Validação do pipeline de documentos para o MVP (próxima etapa do plano) (2026-11-17)

Auditoria completa do fluxo de comprovação de residência por documentos (F1.1 →
F1.2 → F1.3 → F3) e validação de lacunas. Nenhuma nova funcionalidade de produto
foi introduzida (sem SSI, DID, wallets, VLM/LLM, RAG, embeddings, Temporal ou
novas dependências de API paga).

**Fluxo rastreado e validado:**

1. `POST /v1/validations/:id/evidence` (intake F1.1): upload multipart, magic bytes,
   SHA-256 no servidor, storage privado tenant-scoped, `claim_evidence`
   `customer_submitted_document` com `stance = unknown`, `detail.verification.status =
pending`, idempotência por SHA-256 + índice único parcial.
2. `evidence_analysis` (`pending`) enfileirado na mesma transação do artefato.
3. Worker consome com `FOR UPDATE SKIP LOCKED`, confere tamanho/SHA-256, executa o
   `DocumentAnalyzer` (unpdf camada local + Marker como fallback explícito via
   `DOCUMENT_INTELLIGENCE_URL`).
4. Resultado terminal persistido em `evidence_analysis.result` (append-only,
   imutável por trigger, schema + identidade do analisador validados).
5. `verifyEvidenceTick` (F1.3) consome análises terminais e materializa
   `claim_evidence` (`uploaded_document`, `document_upload_verification`) com as
   três dimensões independentes (`document`, `address`, `holder`), `stance =
unknown`, sem `signal` (não altera score).
6. Reavaliação via `deepEnrich` (F3) consome as observações e produz assessment.

**Problemas identificados e correções aplicadas:**

- Lacuna de teste: falha durante a persistência dos resultados não era coberta.
  Adicionado teste em
  `apps/api/tests/evidence-analysis.int.test.ts` que simula erro de DB em
  `persistResult` e verifica que a análise fica em `analyzing` para retry e
  chega ao terminal `completed` na tentativa seguinte (sem perda de job).

**Cobertura de teste (integração, PostgreSQL real via testcontainers):**

- Documento válido e legível: extração de endereço/titular/datas, CPF/CNPJ não
  persistidos (PII), observação pending preservada.
- Documento ilegível/inválido: `inconclusive`/`invalid`, sem `address = differs`
  automático.
- Documento sem endereço/titular: `not_extracted`, não falha.
- Documento com endereço/titular divergente: `FIELD_CONFLICT_*` / `differs`,
  sem aprovação automática.
- Falha do serviço Document Intelligence: `unavailable`/`timeout`/`busy` mapeados
  para códigos estáveis, fallback local com limitação observável.
- Reprocessamento/replay: não duplica nem reescreve resultado terminal.
- Upload duplicado: replay idempotente `200` + `Idempotent-Replayed: true`.
- Falha de leitura do objeto: fica em `analyzing` para retry, terminaliza após
  esgotar tentativas.
- Isolamento entre tenants: RLS FORCE, FK composta, 404 cross-tenant.
- Retenção: análise removida em cascata com o artefato.

**Limitações documentadas:**

- Integração real com o serviço Marker validada com serviço ao vivo
  (`apps/api/tests/evidence-analysis-marker-real.int.test.ts`):
  PDF textual, PDF digitalizado (OCR real), PDF multipágina, replay e upload
  com conteúdo diferente (409).
- `kind` do documento permanece `unknown` (ADR-0038: não há lista de
  concessionárias; adaptadores de fonte fiscal podem preencher futuramente).
- Artefato do Holder sem Validation não tem job dedicado de remoção por
  `retention_until` (documentado em `docs/lgpd/retencao.md`).

**Verificações executadas:** `pnpm test` (133 arquivos / 1536 testes, node),
`pnpm typecheck` (12/12), `pnpm lint` (exit 0, apenas warnings preexistentes),
`pnpm format` (OK), `pnpm db:fence` (exit 0). Sem regressões.

Sem migrations adicionadas (nenhuma alteração de schema foi necessária).

## Validação ponta a ponta com Marker real (serviço Document Intelligence ao vivo) (2026-11-17)

O serviço Document Intelligence (apps/document-intelligence, FastAPI + Marker 2.x)
foi executado ao vivo (perfil `document-intelligence` do Docker Compose) e a
integração com o pipeline TypeScript foi validada ponta a ponta.

**Serviço validado:**

- Inicialização, carregamento de modelos do Marker e warmup concluídos com
  sucesso (`/ready` → 200).
- Timeout e tratamento de indisponibilidade mapeados para códigos estáveis
  (`MARKER_UNAVAILABLE`, `MARKER_TIMEOUT`, `MARKER_BUSY`, `MARKER_PARSING_FAILED`,
  `OCR_NO_USABLE_TEXT`).
- Nenhum dado bruto do Marker persistido; apenas metadados mínimos de
  proveniência (`provider`, `markerVersion`, `pages`, `processingTimeMs`, `fallback`,
  `fields`).

**Integração real validada (6 testes de integração, PostgreSQL real):**

- PDF textual: camada local suficiente, Marker não chamado, titular/endereço/CEP
  extraídos, CPF/CNPJ não persistidos (PII).
- PDF digitalizado (imagem sem camada de texto): OCR real via Marker/Surya VLM,
  extrai titular/endereço/CEP, `provenance.provider = 'marker'`.
- PDF multipágina: texto extraído de todas as páginas.
- Fluxo completo: upload → análise → verificação materializa `claim_evidence`
  (`uploaded_document`, `stance = unknown`, sem `signal`, sem score alterado).
- Replay do upload: não cria segunda análise nem reexecuta o Marker.
- Upload com conteúdo diferente na mesma validation: `409` (sem duplicar).
- Sem PII bruta nos logs nem no detalhe da verificação.

**Recomendação sobre OCR de imagens isoladas (JPEG/PNG):**

- O Marker processa apenas PDFs; imagens isoladas retornam
  `unsupported`/`OCR_NOT_IMPLEMENTED`. Não implementado nesta etapa.
- Alternativa sem novas dependências: converter a imagem para PDF com PIL (já
  disponível no ambiente) e enviar ao Marker — o OCR de imagem embutida em PDF
  foi validado com sucesso.
- Se OCR direto de imagens isoladas for necessário no futuro: Tesseract é a
  recomendação (open source Apache 2.0, suporte a português, leve, binário do
  sistema), mas requer instalação de pacote do sistema e não foi avaliado em
  profundidade neste ambiente (sem privilégios de root para `apt`).

**Bloqueador de segurança do MVP — VLM no serviço Marker:**
O serviço Document Intelligence usa o Marker 2.1.0, que emprega o Surya OCR
servido como um modelo VLM via `llama.cpp` em CPU, mesmo com `use_llm=False`
(esta opção apenas desativa o LLM opcional de aprimoramento, não o VLM do OCR).
Isso conflita diretamente com a restrição do MVP de "não utilizar LLM, VLM,
RAG ou embeddings". Não há como desativar o VLM no Marker sem substituir o
serviço inteiro.

**Verificações executadas:** `pnpm vitest run --project node` (133 arquivos /
1536 testes, node), `pnpm typecheck` (12/12), `pnpm lint` (exit 0, apenas
warnings preexistentes), `pnpm format` (OK), `pnpm db:fence` (exit 0). Sem
regressões.

Sem migrations adicionadas (nenhuma alteração de schema foi necessária).

## Vertical slice end-to-end pelo dashboard (F3) (2026-10-26)

O fluxo completo do produto passa a ser executável pela interface, sem
comando interno para "conseguir" o resultado:

```text
Dashboard → POST /v1/validations → POST /v1/validations/:id/evidence
  → worker: análise (F1.2) → verificação (F1.3) → tick fiscal (F2.2b,
    consulta NF3e pela referência do QR) → reavaliação (deep path)
  → GET /v1/validations/:id (polling) → verdict + evidências no dashboard
```

- **Nenhum endpoint novo.** Reutilizados: `POST /v1/validations`,
  `POST /v1/validations/:id/evidence` (multipart já existente) e
  `GET /v1/validations/:id`, que agora expõe `fiscal_verification`
  (`FiscalVerificationDtoSchema` em `@comprova/contracts`) — a leitura corrente
  da consulta fiscal, sem hash da referência, IP, digest da resposta ou URL —
  e `fiscal_reference` (`FiscalReferenceStatusSchema`), status da referência
  fiscal extraída da análise corrente: sinal de que uma consulta fiscal é
  esperada (usado pelo polling do dashboard) — e `fiscal_reassessment`
  (`FiscalReassessmentStateSchema`), o estado durável da reavaliação
  (`pending`/`completed`, coluna da validation, migration 0045). O tick grava
  `pending` ANTES de materializar a evidência fiscal e `completed` só depois do
  `deepEnrich`: entre as duas transações o GET mostra a evidência fiscal com o
  veredito ANTERIOR, e o dashboard espera o `completed` em vez de encerrar com
  o assessment antigo.
  A referência NF3e não é digitada no dashboard: o backend extrai do QR do
  próprio comprovante (F2.2b), e o browser nunca envia dados fiscais.
- **Worker:** novo `verifyFiscalTick`
  (`apps/worker/src/modules/fiscal-verification/fiscal-verification.tick.ts`)
  - loop `startFiscalVerificationLoop` (2s). O tick consome análises com
    `fiscalReference` encontrada cuja verificação F1.3 já materializou, consulta
    pelo adapter NF3e existente (`makeNf3eFiscalAdapter`, allowlist/SVRS/RS+SP) e
    reavalia o claim com o `deepEnrich` — a evidência fiscal entra
    no assessment pela integração do PR #49/#50. Idempotente por
    claim+fonte+documento+versão; retry de reavaliação via
    `evidence_verification_attempt` (mesma tabela/padrão do F1.3), sem comando
    manual. `unavailable`/`inconclusive`/`unsupported` continuam observações
    neutras — o dashboard comunica "a consulta fiscal não pôde ser concluída",
    nunca "endereço falso".
- **Dashboard:** `E2eRunner` (form CNPJ + comprovante; cria com mode `fast`
  porque `auto`/`deep` exigem `VLM_ENABLED` — e a reavaliação do tick fiscal
  roda o deep enrichment de qualquer forma; polling com regra de parada única:
  evidências chegaram + leitura inalterada + reavaliação fiscal concluída
  quando esperada — `fiscal_reference = found` exige
  `fiscal_reassessment = completed`, o estado durável que o GET expõe; assim o
  watch não para entre a materialização fiscal e o `deepEnrich`, nem com retry
  agendado, e comprovantes sem QR concluem normalmente) e `EvidenceSections`
  (comprovante + consulta fiscal no `ValidationResult`), com a taxonomia do
  backend preservada. A `VITE_API_KEY` existente continua sendo facilidade de
  dev (documentada no client); nenhuma credencial nova no bundle.
- **Testes:** `apps/api/tests/fiscal-tick.int.test.ts` (7 casos: ordem F1.3→tick,
  fluxo completo com reavaliação real, idempotência, taxonomia, retry de
  reavaliação com estado `pending`→`completed`, GET sem PII/auditoria, dois
  tenants independentes + isolamento 404) e dashboard (`e2e-runner.test.tsx`: submissão/processando/concluído com
  evidências/erro; `validation-result.test.tsx`: seções de comprovante e
  consulta fiscal, taxonomia, ausência de PII, sem seção quando não há
  evidências).

### Como testar manualmente

```bash
cp .env.example .env        # DATABASE_ADMIN_URL ligam os loops do worker
pnpm install && pnpm compose:up && pnpm db:migrate && pnpm db:seed
# cole a chave impressa pelo seed em VITE_API_KEY (e API_KEY se aplicável)
pnpm dev                    # API (3000) + worker (loops) + dashboard (5173)
```

1. Abra `http://localhost:5173`, faça login.
2. Em **Validação completa — comprovante + NF3e**, informe o CNPJ e escolha o
   comprovante (PDF/imagem; fixture com QR NF3e:
   `packages/providers/src/fiscal/__fixtures__/nf3e-qr.pdf`; para consulta
   real, um PDF de NF3e **do RS** com QR).
3. **Iniciar validação** → o painel mostra "Processando…".
4. Em ~10s o resultado aparece sozinho: verdict, score, **Comprovante enviado**
   e **Consulta fiscal NF3e** (fonte/autenticidade/endereço/titular/limitações).

Limitações do slice: a fixture de QR é SVRS/SP (fora da cobertura RS atual) —
o fluxo é comprovado com a consulta materializada como `unsupported`; a
consulta REAL ao portal exige comprovante NF3e de emissor do RS. Sem Temporal,
a reavaliação do tick fiscal ainda produz o assessment (o deep workflow é
redundante aqui, não obrigatório).

## Força de evidência fiscal na policy (F3.1 — primeiro slice) (2026-10-25)

A NF3e autenticada passa a poder contribuir para o assessment existente com uma
regra explícita, conservadora e versionada. Decisão em
[ADR-0042](docs/adr/0042-forca-de-evidencia-na-policy.md).

- `PolicySchema` ganhou `evidence_checkers` (opcional, default `{}`), um mapa
  `checkerId → { strength, confidence }`. Policies já publicadas continuam
  parseando e o `policy_hash` (hash dos bytes do YAML) não muda; só uma versão
  nova ativa a regra.
- `evaluateClaim` (via `applyPolicyEvidenceStrength` em
  `packages/core/src/assessment.ts`) substitui `strength`/`confidence` da
  observação pelos valores da policy **somente quando `stance = supports`** e o
  checker está configurado. `differs`/`contradicts`, `not_extracted`, `neutral`,
  `inconclusive`, `unavailable` e `unsupported` permanecem sem força: não viram
  evidência negativa nem hard rule.
- Sem dupla contagem: a evidência é **uma** observação por fonte/checker;
  `document`/`address`/`holder` já colapsam em um único `stance`
  (`stanceForDimensions`). Um NF3e com as três dimensões soma uma só vez.
- Primeira regra de produção em `policies/2026.14.1.yaml`:
  `nf3e_verification: { strength: 0.4, confidence: 0.8 }` = 0.32, abaixo de
  `confirmed_threshold` (0.35) e de `conflict_threshold` (0.45). A NF3e sozinha
  não confirma nem cria conflito; contribui junto das demais evidências. A
  policy default passa a `2026.14.1` (`.env.example` incluído).
- **Limitações:** `holder.matches` isolado (sem `address.matches`) segue
  `unknown` porque `stanceForDimensions` exige endereço — mudar isso alteraria
  F1.3 e fica para depois; com a resposta pública atual da SVRS (apenas
  `Município`) o endereço fica `not_extracted` e a força tende a não se aplicar;
  o simulador de policy lê `signal`, não `claim_evidence`, e ainda não simula
  esta força. Versões do adapter para o mesmo documento fiscal contribuem no
  máximo uma vez ao scoring (`canonicalStandaloneEvidence`: só a observação
  mais recente de cada `document_ref_hash` entra em `evaluateClaim`, restrita a
  `fiscal_nf3e`/`nf3e_verification`; a mais recente prevalece mesmo com mudança
  de stance); linhas históricas são preservadas para auditoria e evidências não
  fiscais seguem inalteradas.
- Sem tabela/migration, sem `signal` novo, sem mudança de RLS/idempotência /
  versionamento e sem backfill. Assessments antigos mantêm
  `policy_version`/`policy_hash`.
- Testes: schema (`evidence_checkers` opcional/default/limites), unidade da
  força (`supports` só; no-op sem config; contribuição única 0.4 × 0.8) e
  integração (NF3e `authentic`+`address.matches` soma 0.32; `not_found`,
  `invalid`, `inconclusive`, `unavailable`, `unsupported` e `differs` não mudam
  score/veredito; 1/2/3 versões do mesmo documento somam 0.32 uma única vez;
  dois documentos diferentes no mesmo claim somam 0.32 cada; histórico
  permanece em `claim_evidence`; versão mais recente `inconclusive` substitui a
  `supports` antiga sem força positiva; evidências não fiscais não são
  deduplicadas — unidade de `canonicalStandaloneEvidence`).

## Consulta NF3e real SVRS/RS+SP (F2.2b — primeira fatia) (2026-10-25)

A segunda metade da F2.2b habilita a primeira consulta fiscal real: **NF3e do
autorizador SVRS, UFs RS e SP, ambiente produção**, pelo formulário público de
consulta por QR. O escopo é deliberadamente pequeno; não há cobertura nacional.

- Endpoint na allowlist:
  `https://dfe-portal.svrs.rs.gov.br/nf3e/qrCode`
  (`NF3E_SVRS_PRODUCTION_QR_ENDPOINT`), indexado por
  `(nf3e, SVRS, production)`. A URL do QR nunca é destino: ela só confirma que a
  referência é do autorizador suportado. `safeFetchFiscalEndpoint` →
  `safeExternalFetch` (HTTPS, DNS/IP fixado, sem redirect, timeout de 5 s,
  corpo máximo de 128 KiB e `content-type: text/html`).
- `makeNf3eFiscalAdapter` em
  `packages/providers/src/fiscal/nf3e-fiscal-adapter.ts` aceita
  `source=nf3e`, `issuer=SVRS`, `uf=RS|SP`, chave de 44 dígitos com cUF `43|35`
  correspondente e modelo `66`, e QR SVRS (ou ausente). O POST envia
  `pesq.Sistema=Nf3e`, `pesq.tpAmb=1|2`, `pesq.chBpe`, `pesq.chCte` e
  `pesq.chMdfe`. O `tpAmb` vem do ambiente server-side, nunca do QR.
- Resposta: HTML encontrado (`id="nf3eQrCode"`) → `document=authentic`; `205` →
  `not_found`; `201`–`204` → `invalid`; 200 não reconhecido →
  `inconclusive`/`ADAPTER_ERROR`; não-200, falha de fetch ou endpoint fora da
  allowlist → `unavailable`. Timeout vira `SEFAZ_TIMEOUT`; nunca `invalid`.
- Parser pequeno e específico da seção `destinatario`: reutiliza
  `compareAddress`/`compareHolder`; não parseia emitente, eventos ou
  cancelamento. **Limitação observada:** a resposta pública do portal expõe
  apenas `Município`, então endereço/titular ficam `not_extracted` nessa fonte.
  A fixture com endereço/titular completos é sintética e só prova o caminho de
  comparação caso esses campos passem a existir.
- O endpoint foi sondado manualmente em homologação: `found` com apenas
  `Município`, `205` para ausência e `201`/`203` para chave inválida. Não foi
  localizada chave de produção com endereço/titular completos; o default da
  allowlist continua produção.
- Sem tabela/migration, sem scoring/`signal`, sem cache/rate limit, sem
  descoberta de autorizador e sem NFAg-e. O materializador continua persistindo
  apenas outcomes, `document_ref_hash`, versões, limitações e auditoria mínima.
- Testes: 20 no adapter (escopo, SP, allowlist, POST, timeout/HTTP/content-type/
  oversized, found/minimal/not_found/invalid/inconclusive, ausência de
  PII/scoring), 32 na referência (inclui `chNF3e`), 10 na allowlist/schema e 23
  de integração (servidor HTTP local via guarda, idempotência, versionamento,
  cross-tenant e fixture estendida). O CI não chama o portal SVRS.

## Integração da evidência fiscal ao assessment (F2.2b) (2026-10-25)

A observação fiscal já materializada em `claim_evidence` agora entra na
avaliação existente, sem criar um segundo pipeline nem alterar a policy.

- `deepEnrich` lê, na mesma transação, as observações do claim com
  `signal_id IS NULL` (recibo de intake F1.1, verificação do documento F1.3 e
  consulta fiscal F2) e as passa para `evaluateClaim` junto dos signals. As
  linhas ligadas a `signal` continuam vindo da tabela `signal`, preservando a
  fidelidade de `neutral` do ADR-0016 e evitando dupla contagem.
- Os produtores atuais gravam `strength = 0` e `confidence = 0`; por isso
  `weightedScore`, veredito e confiança de produção não mudam. A F3 continua
  responsável por peso, força e hard rule da fonte fiscal.
- `inconclusive`, `unavailable` e `unsupported` seguem `unknown`; `not_found` e
  `invalid` também não viram `contradicts` nesta política conservadora.
- Sem tabela/migration, sem novo `signal`, sem mudança de RLS, idempotência ou
  versionamento. O detalhe fiscal continua restrito a outcomes, hashes e
  metadados, sem resposta bruta, URL arbitrária ou PII.
- Testes: matriz completa de `stance` para endereço/titular, unidade do mapper
  de observações e integração provando que a evidência fiscal participa do
  assessment (cobertura) sem alterar score nem veredito.

## Extração física do QR a partir do artefato (F2.2b — parte física) (2026-10-24)

A parte física da F2.2b liga o **artefato real** (o comprovante já guardado em
`evidence_artifact`) ao `FiscalReference`/`FiscalLookupInput` da F2.2a. Ela
decodifica o QR localmente e **não consulta** SEFAZ/autorizador: a resolução
server-side do endpoint, a allowlist preenchida e o parsing da resposta foram
entregues na segunda metade da F2.2b (seção acima). O pedido original chamava
esta etapa de "F2.2a"; no roadmap canônico a F2.2a é a normalização.

- `extractFiscalReferenceFromArtifact` em
  `packages/providers/src/fiscal/reference.ts` aceita
  `{ data: Uint8Array, contentType }` e cobre PNG, JPEG e PDF. O payload
  decodificado passa pelo mesmo `extractFiscalReference` da F2.2a, então não há
  normalizador paralelo.
- Decoder `zxing-wasm@3.1.6` (`reader`), com o WASM carregado do pacote local
  via `createRequire(...).resolve('zxing-wasm/reader/zxing_reader.wasm')` e
  `prepareZXingModule({ overrides: { wasmBinary } })`. **Sem CDN e sem fetch**;
  um teste com `fetch` instrumentado comprova. `image-size@2.0.4` faz a
  pré-checagem de dimensões (sem decodificar a imagem).
- Limites: 16 MP e borda de 10.000 px por imagem, 8 símbolos QR, 50 páginas e
  64 imagens por PDF. O decoder lê `maxSymbols + 1` apenas para detectar
  truncamento; exatamente `maxSymbols` referências legíveis ainda passam pela
  política de múltiplos QR (não viram `QR_TOO_MANY_SYMBOLS`). Estouro vira
  `inconclusive` (`IMAGE_TOO_LARGE`, `PDF_TOO_MANY_PAGES`,
  `PDF_TOO_MANY_IMAGES`, `QR_TOO_MANY_SYMBOLS`), nunca `found` incompleto.
- PDF usa `unpdf.extractImages` + `getDocumentProxy({ maxImageSize })` e só lê
  **raster embutido**. QR vetorial/desenhado não é renderizado: retorna
  `inconclusive`/`PDF_QR_VECTOR_UNSUPPORTED`, tanto quando não há raster quanto
  quando o raster inspecionado não contém QR (não é possível afirmar ausência
  absoluta). Nenhuma dependência nativa/canvas foi adicionada; o limite de
  páginas é validado antes de qualquer decodificação de QR ou extração de texto.
- Política determinística para múltiplos QR
  (`extractFiscalReferenceFromPayloads`): payloads duplicados/mesmo fingerprint
  → `found`; referências fiscais distintas → `unsupported`/`AMBIGUOUS_REFERENCE`
  (nunca escolhe o primeiro QR); QR fiscal único + QR não fiscal → `found` com
  `MULTIPLE_QR_CODES`. QR ilegível detectado (`returnErrors`) →
  `inconclusive`/`QR_NOT_READABLE`.
- `FiscalReference` ganhou `status = inconclusive` e os reason codes físicos
  (`QR_*`, `IMAGE_*`, `PDF_*`, `UNSUPPORTED_ARTIFACT_TYPE`, `MULTIPLE_QR_CODES`);
  `FISCAL_REFERENCE_CONTRACT_VERSION` subiu para `2`.
- Integração no `DocumentAnalyzer`: `DocumentAnalysisResult` ganhou
  `fiscalReference` (`DOCUMENT_ANALYSIS_CONTRACT_VERSION = '3'`,
  `text_document@1.2.0`). A referência é anexada a PDFs (inclusive sem camada
  textual) e a imagens (que continuam `unsupported` quanto a OCR, mas já trazem
  o QR). `redactFiscalReference` remove a URL **antes** de persistir; o schema
  do resultado exige `url = null` e valida os enums/reason codes.
- Sem tabela/migration nova (`evidence_analysis.result` é JSONB), sem consulta
  fiscal, sem alteração de scoring, `FiscalVerificationResult` ou allowlist.
  Um teste de integração sobe um PDF com QR, roda o tick, confirma que a
  referência persistida não contém a URL e que `toFiscalLookupInput` usa
  tenant/claim/artefato do **contexto confiável**.
- Dependências novas: `zxing-wasm@3.1.6` (MIT; `@types/emscripten`, `type-fest`)
  e `image-size@2.0.4` (MIT; sem dependências). Ambas diretas em
  `@comprova/providers`.
- Limitações deliberadas: QR vetorial em PDF fica para uma etapa futura (se
  houver canvas com limite de tempo/memória); artefatos antigos só ganham a
  nova análise em replay/backfill (nova versão do analyzer); não há timeout
  cooperativo no decoder WASM — o risco é limitado pelos tetos de pixels e
  símbolos. O hardening futuro deve isolar o decoder (worker/limite de tempo)
  antes de aumentar esses tetos; isso permanece no backlog operacional, não
  neste PR.
- Correções da revisão: o estado do decoder agora é resetado quando a
  inicialização do WASM falha, então a chamada seguinte tenta de novo em vez de
  ficar presa em `QR_DECODER_UNAVAILABLE` (regressão em
  `reference-artifact.retry.test.ts`); `maxSymbols` ganhou piso 2, pois
  `maxSymbols = 1` rejeitava um único QR como `QR_TOO_MANY_SYMBOLS`. O decoder
  agora lê `maxSymbols + 1` e conta apenas referências legíveis: exatamente
  `maxSymbols` QRs ainda passam pela política (dois iguais → `found`, dois
  distintos → `AMBIGUOUS_REFERENCE`), com testes específicos em
  `maxSymbols = 2`. PDF com raster inspecionado sem QR passou de `not_found`
  para `inconclusive`/`PDF_QR_VECTOR_UNSUPPORTED`; o limite de páginas é
  validado antes de decodificar QR/texto (teste com `unpdf` mockado). O
  fingerprint não recalculável após a redaction ganhou teste explícito. Os
  testes de URL maliciosa passaram a usar QR real (a matriz loopback/localhost/
  metadata/RFC1918 fica em `reference-artifact.network.test.ts`, com `fetch`
  envenenado); a integração cobre cross-tenant e replay do fingerprint; os
  limites de pixels/páginas foram exportados e reutilizados pelo analyzer, sem
  duplicar constantes.

## Referência fiscal/QR: extração e normalização (F2.2a) (2026-10-23)

A F2.2a faz a ponte entre o documento enviado e o `FiscalAdapter` sem nenhuma
consulta fiscal real. Ela recebe uma referência **já extraída** (payload de QR,
URL, chave de acesso ou texto) e devolve um `FiscalReference` normalizado; a
extração física do QR (decodificar imagem) foi entregue na F2.2b.

- Contrato puro em `packages/core/src/fiscal-reference.ts`:
  `FiscalReference` (`status`, `source`, `issuer`, `uf`, `url`, `documentId`,
  `method`, `limitations`, `errorCodes`, `fingerprint`). Não há score,
  confiança, aprovação, autenticidade nem resultado de consulta.
- `status` distingue `found` / `not_found` / `inconclusive` / `unsupported`
  (contrato `2`; `inconclusive` foi acrescentado na F2.2b). Ausência de QR vira
  `not_found`, nunca documento inválido. `unsupported` cobre referência
  encontrada que não se consegue reconhecer com segurança; `inconclusive` cobre
  artefato que não foi possível analisar.
- `toFiscalLookupInput(reference, context)` recebe tenant/claim/artefato do
  **contexto confiável** do pipeline e só produz `FiscalLookupInput` quando
  `status = found` e há fonte. A referência não pode alterar tenant/claim/
  artefato.
- Extractor em `packages/providers/src/fiscal/reference.ts`. Reutiliza
  `isSafeExternalUrl` (F0.2) para rejeitar literalmente loopback/RFC1918/
  link-local/metadata, IPv6 privado, credenciais embutidas e `http`. Não faz
  fetch, HEAD, DNS lookup nem segue redirect.
- NF3e é reconhecida por padrão estrutural: host de autorizador documentado com
  o caminho esperado do endpoint de QR (`SVRS`/`SC`/`MG`/`MT`) **e/ou** chave de
  acesso de 44 dígitos estritamente numérica com UF válida, modelo `66` e DV
  módulo 11. Chave isolada válida produz `source = nf3e`, `uf` da chave e
  `issuer = null` (`UNKNOWN_ISSUER`). Parâmetros de chave duplicados/conflitantes
  retornam `AMBIGUOUS_REFERENCE`; valor não estrito retorna
  `INVALID_DOCUMENT_ID`.
- A allowlist server-side (F2.1/F2.2b) é quem autoriza o endpoint; o extractor
  não autoriza nem busca nada. Domínio ou caminho desconhecido não vira
  autorizador: no máximo `issuer = null` quando há chave válida. NFAg-e é marcada
  `unsupported` (`SOURCE_NOT_SUPPORTED`).
- `limitations` registra condições informativas de uma referência `found`
  (`UNKNOWN_ISSUER`, `DOCUMENT_ID_MISSING`); `errorCodes` fica vazio em `found` e
  só recebe códigos em `unsupported`.
- Normalização determinística de URL: host minúsculo, sem fragmento, query
  ordenada. A mesma referência normalizada produz o mesmo `fingerprint` e o
  mesmo `FiscalLookupInput`; a idempotência final continua em
  `(claim_id, source, checker, checker_version)` (F2.1).
- Nenhuma dependência nova. Testes: 5 no core, 31 em providers e 3 de
  integração atravessando referência extraída → `FiscalLookupInput` →
  `FakeFiscalAdapter` → `claim_evidence`, com tenant isolation e sem rede.

## Contrato fiscal e materialização da observação (F2.1) (2026-10-23)

A F2.1 preparou a primeira fonte fiscal **sem executar nenhuma consulta real**.
Ela entregou o contrato `FiscalAdapter`, a normalização do resultado e a
materialização em `claim_evidence`; a primeira consulta real NF3e/SVRS/RS+SP foi
entregue na F2.2b (seção acima). Decisão em
[ADR-0041](docs/adr/0041-contrato-fiscal-adapter.md) e detalhes em
[`docs/arquitetura-evidencias.md`](docs/arquitetura-evidencias.md#55-contrato-fiscal-e-materialização-f21-implementado).

- Contrato puro em `packages/core/src/fiscal-verification.ts`: `FiscalAdapter`
  (`source`, `version`, `supports`, `verify`), `FiscalLookupInput` e
  `FiscalVerificationResult`. A entrada cobre `source` (`nf3e`/`nfag-e`),
  tenant, claim, chave/documento, QR (referência **não confiável**), autorizador,
  UF e artefato; **não** expõe endpoint, cookie, credencial HTTP ou fetch.
- Resultado separa `document`/fonte, `address` e `holder`. Reutiliza a taxonomia
  existente: `authentic` é o estado “verified” da fonte; não há valor paralelo.
  Timeout/indisponibilidade é `unavailable`, nunca `invalid`;
  `unavailable`/`inconclusive`/`unsupported` nunca viram `contradicts`.
- Materialização em `apps/worker/src/modules/fiscal-verification/fiscal-verification.service.ts`:
  uma linha em `claim_evidence` (`source = fiscal_nf3e`/`fiscal_nfag`) com as três
  dimensões em `detail.verification`, `strength = 0`, `confidence = 0` e **sem
  `signal`**. O score/veredito não mudam; a F3 decide peso e hard rules.
- O schema de saída remove `trust_score`, `final_score`, `approved` e `rejected`
  emitidos por um adapter. Nenhuma resposta bruta é persistida: só outcomes,
  `document_ref_hash`, versões, limitações, `uf`/`qr_present`, IP resolvido,
  status HTTP, hash do corpo e hash da URL pedida. A chave/URL crua não é
  copiada; logs usam apenas ids/status/reason codes.
- Idempotência e versão: chave `(claim_id, source, checker, checker_version)`,
  com
  `checker_version = <adapter_version>+a<adapter_source>+d<document_ref_hash>+c<contrato>[+o<transient_outcome>]`.
  Replay não duplica; `unavailable`/`inconclusive`/`unsupported` não bloqueiam
  um resultado terminal posterior; documentos diferentes no mesmo claim não
  colidem; nova versão preserva a anterior. Migração
  `0044_fiscal_evidence.sql` cria os índices parciais.
- Integridade: resultado de adapter com `documentId` divergente do input vira
  `unavailable` (`ADAPTER_RESULT_DOCUMENT_MISMATCH`); `limitations`/`errorCodes`
  usam allowlist finita e valores desconhecidos viram `ADAPTER_ERROR`.
- Tenant/RLS: leitura do claim/validation/endereço/titular e escrita usam
  `withTenant`; input de tenant A com claim de tenant B retorna `skipped` sem
  materializar. O loader de contexto foi extraído da F1.3 para
  `apps/worker/src/modules/evidence-verification/claim-context.ts`.
- SSRF: `packages/providers/src/fiscal/endpoint.ts` tem allowlist server-side
  por `(source, issuer, environment)`, com somente SVRS/produção habilitado na
  F2.2b, e delega a chamada para a guarda única `safeExternalFetch` (ADR-0036).
  Endpoint fora da allowlist
  nem chega ao fetch; metadata/RFC1918 continuam bloqueados pela guarda. A URL
  do QR nunca é usada como destino.
- `FakeFiscalAdapter` determinístico (`packages/providers/src/fiscal/`) exercita
  o pipeline sem I/O. Testes: 9 no core, 10 em providers e 16 de integração
  (todos os status, endereço/titular independentes, SSRF/allowlist, timeout como
  `unavailable`, remoção de scoring, documento divergente, sanitização de
  reason codes, idempotência/transição para terminal, versionamento e
  cross-tenant).
- Fora de escopo (F2.2): parsing de QR NF3e, autorizadores/UF reais, HTTP/SOAP,
  certificado, cache/rate limit por fonte, descoberta de autorizador, detalhe
  fiscal no `GET` e NFAg-e.

## Intake de comprovante do cliente (F1.1) (2026-10-22)

`POST /v1/validations/:id/evidence` recebe um comprovante em multipart e grava
a observação pendente + o artefato, sem afirmar autenticidade ou endereço. O
contrato está em [ADR-0037](docs/adr/0037-intake-de-comprovante-do-cliente.md) e
em [`docs/arquitetura-evidencias.md`](docs/arquitetura-evidencias.md).

- Autenticação por API key existente (`validate:write`), tenant só da key;
  validação de outro tenant responde `404` (não `403`).
- Um arquivo por requisição; campos de texto e múltiplos arquivos são
  rejeitados. Limite default de 50 MiB (`EVIDENCE_MAX_BYTES` pode reduzir),
  aplicado no streaming + pré-checagem de `Content-Length`.
- Tipo por magic bytes: PDF, JPEG, PNG. `filename`, extensão e `Content-Type`
  declarado não definem o tipo; mismatch retorna `422`, tipo não suportado `415`.
- ObjectStore privado existente em
  `tenants/<tenant>/evidence/<artifact-id>`; SHA-256 calculado no servidor e
  conferido com o retorno do storage. Nenhuma URL pública/presigned.
- Cadeia `validation → claim → claim_evidence → evidence_artifact` em uma
  transação. Claim ausente em validation legada é criada com tipo derivado de
  `subject.doc_type`. `source = customer_submitted_document`, `stance = unknown`,
  `strength = 0`, `confidence = 0` (sem avaliação de verificação; campo
  `NOT NULL`), `detail.verification.status = "pending"`.
- Um documento do cliente por claim (índice único parcial). O SHA-256 é a chave
  natural: mesmos bytes são replay; bytes diferentes retornam `409`.
  `Idempotency-Key` identifica a tentativa do cliente, não a evidência:
  mesma key + mesmo conteúdo = replay; mesma key + conteúdo diferente = `422`;
  key nova + mesmo conteúdo = replay (alias), sem nova evidência.
- Lock da validation + índice único serializam uploads concorrentes; um semáforo
  por processo (`EVIDENCE_MAX_CONCURRENCY`, default 4) limita arquivos
  bufferizados em voo. Falha de DB/claim/artifact após o storage apaga o objeto;
  replay também apaga o objeto redundante. Falha do delete de compensação é
  logada com ids técnicos, sem filename/conteúdo/API key.
- `retention_until`/`expires_at` derivam de `validation.expires_at`; o job de
  retenção existente remove objeto e grafo. A resposta expõe só
  `evidence_id`, `artifact_id` e `status`; replay usa `200` +
  `Idempotent-Replayed: true`.
- Testes: `apps/api/tests/evidence-intake.int.test.ts` (17 casos, incluindo
  auth/scope, cross-tenant, traversal, MIME spoofing, vazio/ausente/limite,
  confiança neutra, idempotência por conteúdo/key, limite de uploads em voo,
  falha de storage/DB/claim, compensação sem PII e retenção). Migração
  `0040_evidence_intake.sql`.

O matching de documento/endereço/titular e o detalhe no `GET` foram entregues
na F1.3. Ainda faltam OCR de imagem e fontes fiscais (F2); a F1.1 continua sendo
o recibo imutável do upload.

## Análise do comprovante do cliente (F1.2) (2026-10-22)

O intake F1.1 passou a enfileirar `evidence_analysis` (`pending`) na mesma
transação do artefato; o worker extrai uma observação não confiável do PDF e
grava o resultado terminal. Upload, análise e verificação continuam etapas
distintas: a F1.2 **não** autentica o documento, **não** compara com o endereço
do claim e **não** altera `claim_evidence` nem o score. Contrato e decisão em
[ADR-0038](docs/adr/0038-analise-de-documento-do-cliente.md) e em
[`docs/arquitetura-evidencias.md`](docs/arquitetura-evidencias.md#53-análise-do-documento-do-cliente-f12-implementado).

> **Refatoração (2026-10-23, [ADR-0039](docs/adr/0039-extracao-de-pdf-com-unpdf.md)):**
> o parser PDF artesanal foi removido em favor de `unpdf`/PDF.js; a extração de
> campos passou a aceitar apenas rótulos explícitos; `kind` fica `unknown` e
> CPF/CNPJ não são persistidos. O contrato subiu para `2` e o analyzer para
> `1.1.0`. Idempotência, versionamento, append-only, worker, RLS e retenção não
> mudaram.

- Contrato `DocumentAnalysisResult` separa `document`, `address` e `holder`.
  Documento: `analyzed | invalid | inconclusive | unsupported | unavailable`;
  endereço/titular: `extracted | not_extracted | unknown`; análise:
  `completed | inconclusive | unsupported | unavailable | failed`.
  `authentic`, `matches` e `differs` são reservados ao verificador.
- Endereço extraído e normalizado (`logradouro`, `numero`, `complemento`,
  `bairro`, `cidade`, `uf`, `cep`) com `raw` mínimo da região para auditoria.
  Ausência de endereço é `not_extracted`, não falha.
- O nome do titular só é extraído quando rotulado; **CPF/CNPJ não são
  persistidos nesta etapa** (minimização de PII). Um identificador na mesma
  linha do nome é descartado. Não se infere CPF/CNPJ, relação familiar,
  propriedade ou residência.
- `kind` fica `unknown`; não há lista de concessionárias. `issuedAt` é uma
  observação de `Emissão`/`Competência` com data completa, não uma regra de
  validade.
- MVP sem OCR/VLM externo: o parsing de PDF fica com `unpdf`/PDF.js (streams,
  fontes, encoding, compressão) e o worker só orquestra e aplica limites (50
  páginas, 1.000.000 caracteres). Imagem retorna
  `unsupported`/`OCR_NOT_IMPLEMENTED`; PDFs escaneados/fontes sem `ToUnicode`
  retornam `inconclusive`/`NO_TEXT_LAYER`.
- Idempotência por `artifact_id`, `analyzer`, `analyzer_version` e
  `contract_version`: replay do upload não duplica; retry não reescreve
  resultado terminal; nova versão preserva a anterior. Concorrência usa
  `FOR UPDATE SKIP LOCKED` + chave única, sem Redis/Temporal/endpoint novo.
- `evidence_analysis` é append-only, tenant-scoped com RLS FORCE, FK composta
  `(artifact_id, tenant_id)` e `ON DELETE CASCADE` na retenção. O worker lê o
  objeto pelo `storage_key` opaco, confere tamanho/SHA-256 e nunca usa URL.
  Logs contêm apenas ids e razões técnicas; `result`/PII não são logados.
- `unavailable`, `inconclusive` e `unsupported` nunca viram `address=differs`
  nem `stance=contradicts`; desde a F1.3, o `GET /v1/validations/:id` expõe
  `evidence_verification` (ver seção F1.3).
- Testes: `apps/api/tests/evidence-analysis.int.test.ts` (15 casos: suporte,
  ausências, PDF inválido/sem texto, unsupported, unavailable, saída inválida do
  analisador, retry, replay, concorrência, cross-tenant, PII, retenção) e
  `packages/providers/src/document-analyzer.test.ts` (12 casos de contrato:
  PDF válido/comprimido, rótulos explícitos/ambíguos, ausências, PII, data,
  inválido, sem camada textual e imagem). Migração
  `0041_evidence_analysis.sql`. Gates da refatoração: `pnpm test` (79 arquivos,
  755 testes), `pnpm typecheck`, `pnpm lint`, `pnpm format` e `pnpm db:fence`
  (exit 0; warnings de lock/analisador dinâmico). `pnpm why unpdf` mostra uma
  única dependência direta em `@comprova/providers`.

## Verificação do documento enviado (F1.3) (2026-10-23)

O resultado da análise F1.2 agora é consumido e materializado como uma
observação de verificação em `claim_evidence`, sem alterar o score. O contrato
puro está em `packages/core/src/evidence-verification.ts`; a materialização
roda no worker (`apps/worker/src/modules/evidence-verification/`). Decisão em
[ADR-0040](docs/adr/0040-verificacao-do-documento-enviado.md) e em
[`docs/arquitetura-evidencias.md`](docs/arquitetura-evidencias.md#54-verificação-do-documento-enviado-f13-implementado).

- A linha F1.1 (`source = customer_submitted_document`,
  `checker = customer_document_intake`, `detail.verification.status = pending`)
  permanece **imutável** como recibo do intake. A F1.3 cria uma linha distinta
  com `source = uploaded_document`,
  `checker = document_upload_verification`, `stance = unknown`,
  `strength = 0`, `confidence = 0`, `evidence_sha256` do artefato e as três
  dimensões em `detail.verification`.
- `document` fica `inconclusive` quando a extração termina (um PDF legível não
  prova autenticidade); `invalid`, `unsupported` e `unavailable` são
  preservados. `address`/`holder` são `matches`, `differs` ou `not_extracted`.
  A política F1.3 mantém `stance = unknown`; `unavailable`, `inconclusive` e
  `unsupported` nunca viram `contradicts`.
- Endereço: CEP/UF/logradouro/número são fortes; bairro/cidade/complemento são
  de apoio. Igualdade exata após normalização, sem substring. Sem campo forte
  comparável ou sem `canonical_address`, `not_extracted`.
- Titular: igualdade exata após normalização e remoção de sufixos societários;
  sem nome extraído ou sem referência, `not_extracted`. Com razão social, nome
  diferente vira `differs`; com apenas nome fantasia, vira `not_extracted`
  (`HOLDER_REFERENCE_WEAK`), pois pode ser a razão social ausente. Não há
  inferência de sócio nem CPF/CNPJ.
- **Sem `signal`:** `weightedScore`, `score`, `confidence` e veredito da
  validation não mudam. A F3 decide se um match de conteúdo pode virar
  `supports`; a F2 traz `document = authentic` de fonte oficial.
- Idempotência por `(claim_id, checker, checker_version)` parcial para
  `source = uploaded_document`; `checker_version` inclui política +
  `analyzer_version` + `contract_version`. Replay não duplica; nova versão cria
  outra linha e preserva a anterior. A leitura corrente no `GET` é a verificação
  com `observed_at` mais recente (desempate `created_at`).
- Falha/skip não bloqueia outros tenants: o candidato é excluído do restante do
  tick e recebe backoff exponencial persistente (60 s → 1 h) em
  `evidence_verification_attempt` (`analysis_id`, tenant, tentativas e próxima
  tentativa; sem PII, admin-only). Sucesso remove a tentativa; a retenção apaga
  a análise e a tentativa em cascata.
- `GET /v1/validations/:id` passou a expor `evidence_verification` (objeto ou
  `null`) com status, método, fonte, `document`, `address`, `holder`,
  `analysis_id`, analisador/contrato, `observed_at`, limitações, erros e códigos
  de comparação. Não expõe nome, endereço, CEP, CPF/CNPJ nem `storage_key`.
- Tenant/RLS: a fila atravessa tenants com o pool admin, mas a leitura/escrita
  do claim usa `withTenant`; o candidato exige igualdade de tenant entre
  análise, artefato, intake e claim. Logs usam ids/status/razões; `detail` não
  copia PII.
- Testes: `packages/core/src/evidence-verification.test.ts` (21 casos de
  comparadores/mapeamento) e
  `apps/api/tests/evidence-verification.int.test.ts` (8 casos: matches,
  differs de endereço/titular, titular ausente, PDF sem texto, documento
  inválido, replay/nova versão, cross-tenant/RLS e PII, e skip/backoff sem
  bloquear outro tenant). Migrações `0042_evidence_verification.sql` e
  `0043_evidence_verification_attempt.sql`.
- Limitações: sem OCR de imagem (permanece `unsupported`), sem autenticação
  oficial do upload e sem retry de resultado terminal antigo. A F1.3 não
  implementa NF3e/NFAg-e, billing, link do titular nem wallet.
- Gates: `pnpm test` (81 arquivos, 784 testes), `pnpm typecheck`, `pnpm lint`,
  `pnpm format` e `pnpm db:fence` (exit 0; `0042_evidence_verification.sql`
  SAFE; `0043_evidence_verification_attempt.sql` MEDIUM por policy/lock de
  criação, dentro do limite; warnings legados de lock/analisador dinâmico).

## Guarda de fetch externo seguro (F0.2) (2026-10-22)

Uma única primitiva de saída, `safeExternalFetch`
(`packages/providers/src/safe-fetch.ts`), agora protege qualquer fetch externo
iniciado pelo servidor. O envio real de webhook passou a usá-la; a validação de
`isSafeWebhookUrl` no cadastro continua apenas como UX.

- HTTPS obrigatório, sem credenciais na URL, `localhost`/`*.localhost`
  bloqueados; `file:`, `ftp:`, `data:`, `javascript:` e desconhecidos falham.
- Resolve o host com `dns.lookup(all: true)`, valida **todos** os IPs e rejeita
  loopback, RFC1918, CGNAT, link-local, metadata de nuvem, IPv6
  unique-local/link-local e faixas reservadas. Um host público que resolve para
  IP privado falha.
- Anti-DNS-rebinding: o IP validado é devolvido pelo `lookup` do
  `https.request` (inclusive no formato `all: true` do `autoSelectFamily` do
  Node 22); não há segunda resolução.
- Redirects não são seguidos (3xx → `REDIRECT_BLOCKED`); limites de timeout
  (8 s default), conexão (3 s), corpo (256 KiB default), headers (16 KiB) e
  content-type opcional; resposta grande é interrompida.
- `SafeFetchError` expõe `reason` estruturado. O webhook loga apenas
  `reason`, `hostname` e `delivery_id` e grava o motivo em `last_error`; payload,
  segredo, assinatura e `Authorization` não aparecem no log.
- Dependência nova: `ipaddr.js` (classificação IPv4/IPv6). Nenhum segundo HTTP
  client: `node:https` + `node:dns/promises`.
- Testes: 58 casos da guarda (IP, DNS/rebinding, timeout de DNS, redirects,
  limites, content-type, timeout, servidor HTTPS local com CA de teste) e 8 de
  integração do webhook; cenário F2. Gates: `pnpm test` (73 arquivos, 689
  testes),
  `pnpm typecheck`, `pnpm lint`, `pnpm format` e `pnpm db:fence` (exit 0; sem
  migration nova).
- Decisão em [ADR-0036](docs/adr/0036-guarda-de-fetch-externo.md). Allowlist
  por autorizador fiscal/NF3e, upload, OCR, billing e wallet continuam fora.

## Artefato de evidência tenant-scoped (F0.1) (2026-10-22)

Fundação de armazenamento para documentos de cliente (PII) sem tocar em
`evidence`, que continua global e restrita ao street view. A nova tabela
`evidence_artifact` é tenant-scoped e ligada à observação por FK composta
`(claim_evidence_id, tenant_id)` — um artefato do tenant A não pode apontar para
`claim_evidence` do tenant B. O binário fica no `ObjectStore` existente
(`tenants/<tenant>/evidence/<artifact>`); o banco guarda só metadados,
`storage_key`, `sha256` e `retention_until`.

- Migration `0039_evidence_artifact.sql`: RLS ENABLE/FORCE, grants
  `SELECT/INSERT/DELETE` (sem `UPDATE`), trigger de imutabilidade, checks de
  tamanho/hash/content-type/namespace e unique `(tenant_id, storage_key)`.
- Serviço `apps/api/src/services/evidence-artifact.ts`: allowlist PDF/JPEG/PNG/
  WebP, limite de 50 MiB, hash local, compensação do storage se o INSERT falhar.
- Retenção: `validationRetentionTick` apaga o objeto, a linha do artefato e só
  então o grafo; a auditoria registra `artifacts_removed`.
- Testes: 15 de isolamento/integridade/lifecycle na API e retenção de artefato no
  worker. Gates: `pnpm test` (71 arquivos, 623 testes), `pnpm typecheck`,
  `pnpm lint`, `pnpm format`, `pnpm db:fence` (exit 0).
- Decisão em [ADR-0035](docs/adr/0035-artefato-de-evidencia-tenant-scoped.md).
  Upload/download HTTP, presigned URLs, OCR/VLM e NF3e/NFAg-e ficam fora.

## Auditoria de arquitetura, roadmap canônico e arquitetura de evidências (2026-10-22)

Auditoria documental do monorepo (sem mudança de código, schema, endpoint ou
dependência) para separar o que existe do que é intenção. O repositório não
tinha roadmap versionado — só este log e referências a um "roadmap #24" externo.

Novos documentos:

- [`docs/roadmap.md`](docs/roadmap.md) — roadmap canônico (P0–P3, fases F0–F8,
  dependências, critérios, riscos e decisões em aberto). Absorve o roadmap #24
  como concluído e reordena SSI/VLM/credencial.
- [`docs/arquitetura-evidencias.md`](docs/arquitetura-evidencias.md) — alvo de
  evidências (upload convencional + NF3e/NFAg-e), contrato de verificação,
  taxonomia, segurança de consulta externa, semântica temporal e extensões
  mínimas. Deixa explícito que nada disso está implementado.
- [`docs/adr/0033-verificacao-de-evidencias-por-adaptadores.md`](docs/adr/0033-verificacao-de-evidencias-por-adaptadores.md)
  — contrato de verificação com resultado em três dimensões e regra
  "indisponível ≠ contradiz".
- [`docs/adr/0034-consulta-a-fontes-fiscais-endpoints-oficiais.md`](docs/adr/0034-consulta-a-fontes-fiscais-endpoints-oficiais.md)
  — QR apenas identifica o autorizador; a URL de consulta vem de allowlist no
  servidor.

Correções de documentação: README (contagem de ADRs/runbooks e afirmação de
SSRF), `docs/architecture.md` (seção de evidências e policy global) e
`docs/lgpd/retencao.md` (o job de expiração já existe; detach de partição não).

Fatos externos verificados em 2026-10-22: NF3e (modelo 66) com autorizadores
MG/MS/MT/PR/SVRS/SC e QR por autorizador; NFAg-e (modelo 75) ainda como Minuta,
somente SVRS, nas UFs RS e SP. Nenhuma cobertura nacional é assumida.

## Backend de assinatura AWS KMS (roadmap #24, etapa 24.3) (2026-10-21)

O `SigningKeyProvider` ganhou uma segunda implementação, selecionável por
`SIGNING_KEY_PROVIDER=aws-kms` (default `local`). O KMS **assina** os bytes e
devolve a assinatura; a privada nunca chega à aplicação, não há `GetPrivateKey`,
envelope/`Decrypt` nem material privado do KMS em memória. O provider local e
`CREDENTIAL_SIGNING_KEYS` continuam intactos.

Antes do código, a compatibilidade criptográfica foi auditada: o KMS suporta
Ed25519 com `ECC_NIST_EDWARDS25519` + `ED25519_SHA_512` + `MessageType: RAW`
(Pure EdDSA, FIPS 186-5 §7.6), exatamente o que `eddsa-jcs-2022` usa. Não foi
preciso mudar o formato da VC, o `proof`, o DID, o verificador nem a
`verificationMethod`. `ED25519_PH_SHA_512`/`DIGEST` (HashEdDSA) foi
deliberadamente descartado: o prehash duplo quebraria a verificação Pure EdDSA.

A migration `0038_issuer_signing_key_kms_reference.sql` adiciona
`issuer_signing_key.kms_key_reference` (NULL = local; ARN canônico = KMS) e
inclui a referência na identidade imutável do trigger. O provisionamento grava o
ARN devolvido pelo `GetPublicKey`, não o alias de entrada, e a pública continua
em `public_key` — a verificação pública segue local, sem consultar a AWS.

`SigningKeyEntry` virou uma união `local | kms`; `provisionSigningKeys` e
`rotateSigningKey` publicam a pública e a referência sem nunca tocar na privada
do KMS. Os comandos explícitos são
`pnpm db:provision-kms-key <tenant_id> <key_id> <kms_key_reference>` e
`pnpm db:rotate-kms-key <tenant_id> <new_key_id> <kms_key_reference>`; não há
migração automática das chaves existentes nem endpoint HTTP novo.

Testes: unidade do provider KMS com assinador fake (assinatura verificável,
`RAW`/`ED25519_SHA_512`, referência ausente, mismatch e falha do KMS) e do
`GetPublicKey` (ARN canônico, KeySpec/KeyUsage); integração com Postgres para
persistência da referência no provisionamento/rotação, leitura por
`loadActiveSigningKey` e imutabilidade no trigger. Nenhum teste chama a AWS real.
Credenciais continuam vindo da credential provider chain; `AWS_KMS_REGION` é
opcional e não há access key/secret no `.env`.

## Rotação segura de signing key (roadmap #24, etapa 24.2) (2026-10-21)

O modelo de estados já existia (`active = false` = superada, publicada para
verificar o passado; `revoked_at` = hard stop — ADR-0029). Faltava a **operação**:
a troca era feita à mão, sem atomicidade nem serialização. Agora
`rotateSigningKey` (`apps/api/src/services/signing-key-rotation.ts`) roda numa
transação que serializa rotações do mesmo tenant com
`pg_advisory_xact_lock`, marca a chave ativa atual como **superada** (só
`active`, nunca `revoked_at`) e publica/ativa a nova. O índice parcial único
`issuer_signing_key_active_uq` continua garantindo no máximo uma ativa; não há
`if (active)` na aplicação. Conflitos são explícitos: não sobrescrever material,
não reativar `key_id` superado, não reutilizar material de outra chave; repetir a
rotação para a chave já ativa é no-op.

Não houve migration (o schema já sustentava o lifecycle) nem endpoint novo: a
operação é administrativa (owner, como o provisionamento), exposta por
`pnpm db:rotate-key <tenant_id> <new_key_id>` — a nova chave precisa estar em
`CREDENTIAL_SIGNING_KEYS`. O `SigningKeyProvider` da etapa 24.1 não mudou: ele
continua recebendo a chave já selecionada por `loadActiveSigningKey`, então a
emissão nova usa B enquanto a VC antiga continua verificando com A. KMS/HSM e
rotação automática seguem fora de escopo.

Testes: novo `apps/api/src/services/signing-key-rotation.int.test.ts` (12 casos:
rotação, `superseded ≠ revoked`, idempotência, A→B→C, conflitos, rollback após
falha no meio, lock timeout, duas rotações concorrentes, isolamento entre tenants
e bootstrap). `apps/api/src/credential.int.test.ts` passou a rotacionar pela
operação real e verifica VC antiga (A) + VC nova (B), documentos públicos e
revogação posterior de A.

## Fronteira de assinatura: `SigningKeyProvider` (roadmap #24, etapa 24.1) (2026-10-21)

O domínio de emissão deixou de resolver o material privado e de derivar/validar a
chave pública. `issueCredential` agora depende de
`SigningKeyProvider.signerFor({ tenantId, keyId, publicKey })`, que devolve um
`Signer` para a chave **já selecionada** por `loadActiveSigningKey` (RLS +
`active`/`revoked_at`). A resolução do material, o guard de coerência
(`SIGNING_KEY_UNAVAILABLE`/`SIGNING_KEY_MISMATCH`) e o isolamento por
(`tenant_id`, `key_id`) ficam atrás do provider
(`apps/api/src/services/signing-key-provider.ts`).

A implementação atual (`makeConfiguredSigningKeyProvider`) continua lendo
`CREDENTIAL_SIGNING_KEYS`, com a mesma semântica (Ed25519, sem chave global de
reserva, sem fallback). Nenhum KMS/HSM foi integrado: a fronteira só torna
possível um `KmsSigningKeyProvider` futuro, sem tocar o domínio, o formato da VC,
o `proof`, o DID, o verificador ou o `credentialStatus`.

Testes: novo `apps/api/src/services/signing-key-provider.test.ts` (assinatura
verificável com a pública publicada; material ausente/incoerente; isolamento de
tenant; determinismo; configuração inválida no boot). Validação local:
`typecheck`, `lint` e `format` OK; `pnpm test` com 45 arquivos / 357 testes — as
20 suítes de integração exigem Docker/Podman e sua validação fica na CI.

## Escopo dedicado para administração de signing keys (2026-10-21)

A revogação de signing key deixou de exigir `validate:write` e passou a exigir
o novo scope `keys:write` (`apps/api/src/plugins/scope.ts`). Uma key usada para
validar/emitir credenciais não pode mais derrubar a chave de assinatura do
tenant; em contrapartida, uma key `keys:write` não ganha leitura, emissão ou
revogação de credencial.

O default de `api_key.scopes` continua `{validate:read,validate:write}`.
`keys:write` não é adicionado por autenticação, `bootstrap`, `load-tenant` nem
migration. Como não existe endpoint de administração de API keys, o grant é
operacional e explícito por `api_key_id`, com `UPDATE api_key` usando a
credencial administrativa do banco; o procedimento está no README e no
ADR-0030. Sem o grant, a rota retorna 403.

Testes ampliados em `apps/api/src/authz.int.test.ts`: `keys:write` revoga a
signing key do próprio tenant; `validate:write` e `validate:read` recebem 403
sem efeito colateral; key sem `keys:write` não revoga signing key de outro
tenant; key com `keys:write` de outro tenant recebe 404; key criada com o
default não ganha `keys:write`; e `keys:write` não autoriza escrita de
validation/credencial. `apps/api/src/credential.int.test.ts` foi ajustado para
usar `keys:write` nas keys que revogam signing keys. `pnpm test` passou com 64
arquivos / 555 testes.

## Snapshot de auditoria x autorização da credencial (2026-10-21)

`validation.issuer_scopes` continua guardando o snapshot **completo** dos
scopes da API key associado à validation (gravado na criação e imutável),
inclusive `keys:write`, para auditoria. O mapping para a credencial passou a
publicar em `assertionAuthority.scopes` somente os scopes de validação
(`validate:read`/`validate:write`), por allowlist em
`packages/credential/src/service/assertion.service.ts`. `keys:write` é uma
capacidade administrativa da API key (ator), não uma permissão do titular da
credencial, e não entra no documento assinado.

O campo foi renomeado de `comprova:authorization` para `assertionAuthority`:
o nome agora descreve a autoridade da asserção sem repetir o nome do produto, e
o termo é declarado explicitamente no `@context`. O verificador não interpreta
o campo como capacidade; a mudança elimina a ambiguidade e a exposição do
privilégio administrativo. Credenciais antigas com `keys:write` em
`comprova:authorization` continuam verificáveis (o schema aceita a forma legada
somente para leitura e nada é reescrito). Testes: unidade em
`packages/credential/src/service/credential.service.test.ts` (novo documento e
compatibilidade de leitura) e integração em
`apps/api/src/credential.int.test.ts` (key com os três scopes: snapshot no
banco, documento filtrado e verificação independente). `pnpm test` local: 44
arquivos / 351 testes; as 20 suítes de integração exigem Docker/Podman e sua
validação fica na CI. Typecheck, lint, format e `db:fence` também passaram.

## Enforcement de scopes das API keys (2026-10-21)

A autenticação já resolvia `request.tenant.scopes`, mas as rotas mutantes não
exigiam o scope correspondente. Foi adicionado um guard declarativo por rota
(`apps/api/src/plugins/scope.ts`), executado depois do `authenticate`:

- `requireReadScope` → `validate:read`;
- `requireWriteScope` → `validate:write`;
- API key válida sem o scope → `403 FORBIDDEN`; key ausente/inválida →
  `401 UNAUTHORIZED` (comportamento existente).

Mapa aplicado: leitura de validation/batches/stats/meta/webhooks/subjects exige
`validate:read`; criação/contestação de validation, emissão de credencial,
revogação de credencial, revogação de signing key, criação de batch, gestão de
webhooks e eliminação de subject exigem `validate:write`. Não foram criados
scopes novos; emissão/revogação de credencial e revogação de signing key usam
`validate:write` por ser o único scope de escrita do contrato. A checagem que
estava dentro do controller de signing keys foi movida para a rota.

O tenant isolation não foi alterado: uma key com o scope correto do tenant A
continua recebendo 404 para validation, credencial e signing key do tenant B; o
teste verifica que o status da credencial e o `revoked_at` da chave não mudam.
Decisão e tabela completa em
`docs/adr/0030-enforcement-de-scopes-das-api-keys.md`; README e
`docs/architecture.md` atualizados.

Testes: novo `apps/api/src/authz.int.test.ts` cobre leitura permitida, escrita
permitida, leitura negada para key só de escrita, todas as mutações negadas para
key só de leitura, 401 de key inválida e cross-tenant com scope correto.
`pnpm test` passou com 64 arquivos / 549 testes.

> Atualização (2026-10-21): a revogação de signing key foi separada para
> `keys:write`; o restante desta seção descreve o escopo do PR #32.

## Revisão de conformidade pós-PR #5 — W3C VC 2.0 (2026-10-20)

Implementação dos itens A1–A4, B1–B2 e C1–C2 da revisão do PR #5, em um commit
por item e com testes. A decisão consolidada está em
`docs/adr/0024-conformidade-w3c-identificadores-e-tempos.md`, seção **“Revisão
pós-PR #5”**.

- **A1 (`82af9d4`, revisão do PR #31)** — a checagem de origem é **fail-safe**:
  só `NODE_ENV=development|test` relaxa; `production`, `prod`, `staging` e
  `NODE_ENV` ausente recusam TLDs reservados (`.test`, `.example`, `.invalid`,
  `.localhost`, `.local`), `localhost` e IP literal. O `dev` da API declara
  `NODE_ENV=development` e `.env.example` o documenta, para `https://issuer.test`
  continuar aceito em desenvolvimento sem afrouxar produção.
- **A2 (`b919ade`)** — `verifyCredential` → `verifyCredentialIntegrity`, com
  `checked { integrity, time, status }` e `now?: Date`. Janela temporal
  `[validFrom, validUntil)`, `NOT_YET_VALID`/`EXPIRED`; status permanece
  `not_checked` (revogação é do `statusResolver`).
- **A3 (`27c5aa3`, ajuste `a3357b1`)** — replay do deep path compara policy e
  scorer; policy/scorer diferentes produzem novo `completed_at`. A comparação
  usa `last_evaluated_policy_hash`/`last_evaluated_scorer_version` (migração
  `0036`), separados do binding imutável da assertion, para que replay idêntico
  sob a policy nova preserve o instante e não revogue de novo.
- **A4 (`4bb729a`)** — VC 2.0 §4.9 permite `validFrom == validUntil`. O
  verificador aceita a igualdade; o emissor continua exigindo `<`.
- **B1 (`e8e7740`)** — `validUntil` é o menor entre
  `completed_at + policy.credential_ttl_seconds` e `observed_at + ttl_seconds`;
  `credential_ttl_seconds` é opcional (default 30 dias) e nenhuma policy
  publicada foi alterada. `expires_at` segue como retenção; janela
  vazia/invertida → `VALIDITY_WINDOW_INVALID`.
- **B2 (`24d1cd9`, revisão do PR #31)** — migração `0034_credential_issuance.sql`
  (RLS, append-only) guarda `issued_at` e o ponteiro de status por validation. A
  primeira emissão e o status `ACTIVE` são gravados na mesma transação; reemitir
  usa `proof.created = issued_at` e devolve JSON byte a byte igual (teste
  compara o documento inteiro e a unicidade das linhas). Trocar
  `CREDENTIAL_ISSUER_ORIGIN` muda o `credential_id` e bloqueia a reemissão de
  forma explícita (`409 CREDENTIAL_NOT_ISSUABLE`, detalhe
  `ISSUANCE_IDENTITY_CONFLICT`); teste de integração cobre emissão → troca de
  origem → reemissão.
- **C1 (`1146c68`)** — migração `0035_credential_status_reason.sql` adiciona
  `revocation_reason` (`manual`/`superseded`). Mudança de veredito, evidências,
  policy/scorer ou regressão a `partial` revoga a credencial já emitida como
  `superseded` na mesma transação; replay idêntico não revoga e reexecuções não
  reescrevem `revoked_at`.
- **C2 (`f1d043b`)** — teste ponta a ponta resolve o DID Document público,
  extrai a chave e verifica com `verifyCredentialIntegrity`, além de conferir
  `issuer` HTTPS, `alsoKnownAs`, `proof.verificationMethod` e o método DID
  (`<did>#<keyId>`, `controller = did`). Não houve divergência: `issuer` e
  `did:web` são URIs distintas ligadas por `alsoKnownAs`.
- **Documentação** — ADR-0024 ganhou a seção de revisão (incluindo riscos de
  vocabulário/domínio, correlação estável de CPF e SHA-256 vs HMAC do escopo do
  tenant); README e `.env.example` atualizados.
- **Revisão do PR #31** — guard de origem fail-safe (não só
  `NODE_ENV=production`); default de policy do worker alinhado ao da API
  (`2026.13.1`, evita revogação espúria de credenciais sob a policy correta);
  conflito de troca de origem vira `409 ISSUANCE_IDENTITY_CONFLICT` tipado; ADR
  corrigido (`validFrom <= validUntil`, ordem do `now` após a assinatura, tabela
  sem `comprova:expiresAt`); `revocation_reason` restrito a
  `manual|superseded` (`NOT VALID` na `0035` + `VALIDATE` na `0037`, em
  transações separadas para não manter o `ACCESS EXCLUSIVE` durante o scan);
  backfill unbatched da `0036` removido (o código já cai no binding imutável
  quando `last_evaluated_*` é NULL); a assertion é montada antes de persistir a
  primeira emissão/status `ACTIVE`, então uma validation legada sem bindings não
  deixa status de uma credencial nunca devolvida.
- **Validação** — `pnpm typecheck`, `pnpm lint`, `pnpm test` e `pnpm db:fence`
  executados. Nenhum teste de integração precisou ser pulado (Docker
  disponível). A suíte cobre as migrações `0034`/`0035`/`0036`.
- **Binding de emissão vs avaliação (A3)** — `validation.policy_hash`/
  `scorer_version` continuam imutáveis (0028) e são o que a credencial declara.
  O replay usa `last_evaluated_*` (0036), mutáveis. Uma credencial emitida
  depois de uma mudança de policy ainda declara o binding original; se o produto
  quiser que ela declare a policy nova, isso exige nova validation/assertion ou
  rebinding explícito (documentado no ADR-0024).

## Integridade relacional e retenção — correções da auditoria (2026-10-16)

Endurecimento de integridade/tenant-isolation/retenção **sem alterar a lógica de
negócio** (scoring, thresholds, verdicts, checkers, policy, `building_key`).

- **ALTO-1 — retenção do grafo de claim.** `validationRetentionTick` passa a remover
  `claim_evidence → claim` antes de `signal`/`validation_idempotency`/`validation`,
  eliminando órfãos. `subject` e `canonical_address` **não** são removidos (ciclo
  próprio).
- **ALTO-2 — retenção de `evidence` material.** Nova ordem robusta a crash/retry:
  (1) desvincula (`claim_evidence.evidence_id`, `signal.evidence_id`,
  `address_signal_cache.evidence_id` → NULL) → (2) remove o objeto do storage
  (idempotente) → (3) `DELETE FROM evidence`. Nunca o objeto físico é removido antes
  do banco.
- **MÉDIO-3 — unicidade `claim_evidence (claim_id, signal_id)`** (0024): "1 claim +
  1 signal = 1 claim_evidence"; pré-checagem explícita aborta em duplicatas históricas.
- **MÉDIO-5 — FK composta `claim (subject_id, tenant_id) → subject (subject_id,
tenant_id)`** (0025): garante `claim.tenant_id = subject.tenant_id` (antes, a FK
  simples permitia claim do tenant A apontar para subject do tenant B).
- **MÉDIO-4 — constraint trigger deferido** (0026): `claim_evidence.signal_id` deve
  pertencer à mesma validation do claim (FK impossível: `signal` é particionada).
  Deferido para o `COMMIT` porque o fast path insere `claim_evidence` antes de `signal`.
- **BAIXO-6 — remove `validation_idem_uq`** (0027): o índice incluía `created_at`
  (partição) e nunca deduplicava; a PK `validation_idempotency` é a barreira real.
- **BAIXO-7 — POST × GET × replay** devolvem o **mesmo** `address` (GET agora lê
  `canonical_address`).
- **BAIXO-8 — backfill legado**: o deep path só propaga `signal.evidence_id` para
  `claim_evidence.evidence_id` quando o id existe de fato em `evidence`.
- **BAIXO-9 — batch/retenção com conexão admin** documentado (RLS é por tenant; jobs
  são cross-tenant e a retenção apaga `evidence`, sem `DELETE` para `app_user`).
- **Testes** — +9 (retenção de claim/evidence, unicidade, tenant/subject,
  claim_evidence↔signal, consistência POST/GET/replay, concorrência, backfill legado).
  Suíte: **147/147**.
- **Integridade (dev)**: órfãos/duplicatas/cross-tenant = **0**; 87.741 signals sem
  `claim_evidence` são de validations **sem claim** (era pré-claim + benchmark), não
  violação atual.

## Revisão Claim → Claim Evidence — correções e desambiguação (2026-10-16)

- **Desambiguação `evidence` × `claim_evidence`** (migração `0023_claim_evidence_material.sql`): o PK de `claim_evidence` chamava-se `evidence_id`, colidindo com o artefato material `evidence`. Renomeado para `claim_evidence_id`; adicionado `claim_evidence.evidence_id` (FK **opcional** → `evidence`) e a FK `claim.address_id → canonical_address`. pgfence: `[SAFE]`.
- **`signal.evidence_id`** — semântica única: referencia **só** artefato material (`evidence`); o fast path (T0) grava **nulo** (antes gravava, por engano, o id de `claim_evidence`). O vínculo canônico `signal → claim_evidence` é `claim_evidence.signal_id`.
- **Fase 7 — paridade signal↔claim_evidence**: o deep path garante 1 `claim_evidence` por signal da validação, incluindo **backfill** das pré-existentes (validações legadas) e novos T1/T2 — idempotente (replay não duplica).
- **Fase 10 — claim sempre criado**: o fast path não deixa mais `validation` sem claim; a idempotência reusa o existente.
- **Fase 15 — GET expõe a nova semântica**: `GET /v1/validations/:id` e o replay idempotente passam a retornar `claim` e `evidence_summary` (antes só o POST).
- **Fase 16 — webhook/outbox**: o payload do evento de validação ganha `claim_id` e `claim_type` de forma aditiva (campos existentes preservados).
- **Fase 26 — building key**: documentação alinhada à fórmula canônica (`sha256(key_version | country_code | uf | cep | logradouro_norm | numero_norm)`, implementação única em `packages/core`).
- **Benchmark (FASE 23)** — fast path mantém o SLO (p95 < 120ms) no ponto de operação: **150 rps → p50 16ms / p95 ~23ms / p99 ~31ms, 100% checks**. Detalhes e ressalvas em `docs/load-report.md`.
- **Testes** — +4 (GET claim/summary, backfill legado, vínculo material opcional, payload de webhook) + asserções de replay. Suíte: **138/138**.

## Fase 11 + 14 — Diferencial OLD vs NEW e imutabilidade histórica (2026-10-16)

- **Fase 11 — teste diferencial ponta-a-ponta** (`apps/api/src/golden.int.test.ts`): para cada classe do dataset dourado, lê a validação persistida (caminho NEW, `evaluateClaim`) e **recomputa** o caminho OLD (`weightedScore` + `decide`) a partir dos `signal` brutos relidos do banco; compara veredito, score (`tanh`), confidence e explicação. Como o `signal` preserva `neutral`, qualquer colapso indevido de stance quebra o teste.
- **Fase 14 — imutabilidade** (`apps/worker/src/deep-enrich.int.test.ts`): snapshot de `claim_evidence` prova que o enriquecimento é **append-only** (T1 anexa sem tocar as linhas do fast path), que **replay não muta nem duplica** e que não há `evidence_id` duplicado.
- **Testes** — +1 (golden) e +1 (deep-enrich). Suíte: 134/134.

## Fase 10 — `evaluateClaim` (scoring explícito) (2026-10-16)

- **`evaluateClaim({ claim, evidence, policy, now })`** em `packages/core/src/assessment.ts` — fronteira única de scoring; reconstrói signals e delega para `weightedScore` + `decide`. Retorna `{ score, decision }`.
- **Fidelidade de stance** — a evidência em memória espelha o stance fiel do signal (inclui `neutral`); colapsa `neutral → unknown` só na persistência. Preserva a confidence do `decide` (ex.: `SHARED_VIRTUAL`), garantindo no-op semântico.
- **Fast path e deep path** — passam a usar `evaluateClaim` (deep path avalia o claim já resolvido, dentro da transação).
- **Testes** — novo `packages/core/src/evaluate.test.ts` (5 casos OLD vs NEW, inclui `neutral != unknown`, hard rule `FOREIGN` e evidência vazia). Suíte: 132/132.
- **Nota** — `weightedScore`/`decide` continuam existindo como primitivas internas (deep path usa a versão intermediária como gate T1).

## Fase 13 — Explicação estruturada (2026-10-16)

- **`AssessmentExplanation`** — `buildAssessmentExplanation(decision, evidence)` no core (`packages/core/src/assessment.ts`): `code` (veredito), `message`, ids de evidências que sustentam/contradizem.
- **Persistência** — forma estruturada gravada no mesmo jsonb `validation.explanation` (`summary`, `code`, `supporting_evidence`, `contradicting_evidence`).
- **DTO** — campo aditivo `explanation_detail` (opcional); `explanation` (string) preservado; OpenAPI/contracts, SDK e dashboard atualizados.
- **Deep path** — inalterado (sem `claim_evidence`): grava `{ summary }` e devolve `explanation_detail: null`.
- **Testes** — 3 unit (core) + 4 integração (`claim.int.test.ts`, inclui round-trip POST↔GET). Suíte: 126/126.

## Deep path — trilha claim/evidence (2026-10-16)

- **`deepEnrich`** agora reusa o claim do fast path (ou cria, se ausente) e grava `claim_evidence` por sinal T1/T2, ligando `signal_id`.
- **Idempotência** — dedup por `checker@version`; replay não duplica evidências.
- **`explanation_detail`** — deep path preenche igual ao fast path (reconstruído de todas as evidências do claim).
- **Nota** — `signal.evidence_id` referencia apenas artefato material (S3/VLM); a ligação observação↔claim é `claim_evidence.signal_id` (desambiguado na migração 0023).
- **Testes** — `f3.int.test.ts` +1 (reuso de claim + ligação de evidências T1) e asserções no caso ambíguo. Suíte: 127/127.

## Provider Abstraction Layer — Billing (2026-11-26) — **PR #85 aberto, type errors pendentes**

Implementa **Provider Abstraction Layer** para billing, transformando Stripe em um _provider_ plugável (não core).

### Core (`packages/billing-core/`)

- **`BillingProvider` interface** — Operations: Products, Prices, Customers, Subscriptions, Invoices, Payments, Usage Metering, Credits, Webhooks
- **`ProviderRegistry`** — DI container para múltiplos providers
- **`PlanService`** — CRUD + auto sync Product+Price no provider
- **`CustomerService`** — Customer + payment method management
- **`SubscriptionService`** — activate/update/cancel/pause + webhook handlers (logging only; invoice/payment sync via `InvoiceService` is a follow-up)
- **`InvoiceService`** — Invoice/Payment sync via webhooks

### Stripe Provider (`packages/billing-stripe/`)

- **`StripeProvider`** — Full `BillingProvider` implementation usando Stripe SDK
- Idempotency keys em todas as chamadas (exceto `archivePrice`, `archiveProduct`, `updateProduct`, `updateCustomer`, `detachPaymentMethod`, `listPaymentMethods`, `cancelSubscription`, `pauseSubscription`, `resumeSubscription`, `finalizeInvoice`, `getInvoice`, `getPayment`, `listInvoices`, `getSubscription`, `getPayment`, `getPayment`, `reportUsage`, `createCreditNote`, `constructEvent`, `parseWebhookEvent`)
- Auto-registration helper

### Database

- **Migration 0094** — provider fields em todas as tabelas de billing
- **Novos schemas** — billingPlan, tenantSubscription, invoice, payment, providerWebhookEvent
- **Enums** — subscription/invoice/payment/plan statuses

### Architecture

```
Core (billing-core)          Providers
┌─────────────────────┐      ┌────────────────────┐
│ PlanService         │      │ StripeProvider     │
│ SubscriptionService │◄────►│ (billing-stripe)   │
│ CustomerService     │      │ MercadoPagoProvider│
│ InvoiceService      │      │ (futuro)           │
└─────────────────────┘      └────────────────────┘
       ▲
       │ interface BillingProvider
       ▼
```

### Key Benefits

- **Stripe é um provider, não core** — Fácil adicionar Mercado Pago, Asaas depois
- **Sales-led onboarding**: Admin cria plano → sync Stripe → Admin ativa billing no tenant → Verifier completa onboarding com payment_method
- **Webhooks normalizados** → `provider_webhook_event` idempotente → sync local

### CI Status

- ✅ `pnpm format` passes
- ✅ `pnpm typecheck` passes (14/14 packages)
- ✅ `pnpm vitest run` (1671 tests pass)
- ✅ `pnpm db:fence` passes
- ✅ `pnpm lint` passes (warnings only)

### CI Status — Billing Provider Abstraction

All checks pass. The billing provider abstraction layer is complete with Stripe as the first provider implementation.

## Dashboard (apps/dashboard)

## API (apps/api)

- **Better Auth** — Drizzle adapter, handler em /api/auth/*, sessionMiddleware extrai user do cookie
- **Rotas** — POST /v1/validations, GET /v1/validations/:id, GET /v1/stats, POST+GET+GET/:id+GET/:id/export /v1/batches, webhooks, subjects, contest
- **CORS** — origin: true, credentials: true (cookie cross-origin)
- **Auth API keys** — HMAC-SHA256 (sem argon2), prefix 12 chars, cache L1
- **Batch** — grava user_id, verdict, confidence, explanation em batch_item
- **Export** — CSV (posicao,tipo,documento,status,veredito,confianca,explicacao,erro) e JSON
- **Idempotência** — hash SHA-256 do request, 422 se divergir, replay com address
- **Session middleware** — lê cookie Better Auth, extrai user.id para request.sessionUser
- **Stats** — filtrado por user_id quando há sessão, COUNT DISTINCT doc_hmac para documentos únicos

## Revisão de código — 23 correções aplicadas

### Críticas (commit afd8d94)

1. Singleflight removido (ON CONFLICT resolve concorrência)
2. Policy 2026.12.1 corrigida (declarava 2026.11.1) + loader valida nome↔versão
3. deepEnrich idempotente (dedup sinais por checker_id@version)
4. Rate limiter — redis TIME, por tenant, HSET
5. API keys — HMAC-SHA256, prefix 12 chars, hash como cache key
6. Cotenancy v2.0.0 com unit_key (prédio vs sala)
7. SSRF — HTTPS only, redirect: manual, timingSafeEqual
8. Outbox — reentrance guard, poison pill → DLQ
9. Retenção — evidence S3+linha, outbox 7d, delivery 30d, batch_item hash
10. statement_timeout 10s em withTenant
11. exit(1) em shutdown com erro
12. insufficient_band lido do YAML
13. Advisory lock em migrações

### Altas (commit 467d18d)

14. Idempotência compara body (hash) + replay address
15. Batch — legal_basis, lease/timeout, error genérico
16. Canonicalização — DR/PROF/CEL/STA + 100A ≡ 100 A
17. Partições — DEFAULT + job mensal
18. timeoutMs real — Promise.race
19. address_signal_cache lido (SignalCacheReader)
20. Contest reason cifrada (AES-GCM)
21. CI — gitleaks + trivy, timeout 30min

### Fixes de produção (commits fab8e6a..30ae357)

22. Building key usa CEP (não municipioIbge) — chaves batem entre ingestor e fastpath
23. cep_not_found → unknown (não contradicts) — hard rule removida
24. Hooks order crash fix (tela branca após login)

## Dados (perfil zero-custo)

### Ingerido

- **Receita file 0**: 30M estabelecimentos, 20M building_keys distintos
- **CNEFE**: DF (1.3M) + SP (22.9M) + MG + outras UFs (28M total)
- **Municípios**: 5.572 códigos Receita
- **CEP via BrasilAPI**: ~200 CEPs (lento — 2.5/min, bulk source = CNEFE)

### Histórico de endereços (SCD Type 2 em tabela separada)

- `ref_estabelecimento_history` (migração 0018) — 32 partições hash
- Ingestão com UPSERT: detecta mudança de endereço → copia antigo para history → atualiza atual
- Detecta: logradouro, numero, complemento, bairro, cep, uf, situacao, nome_fantasia, cnae

### Known issues

- File 0 cobre CNPJs 00-98M; arquivos 1-9 ainda não ingeridos (mais ~30M CNPJs)
- CNEFE: SP completo, MG em progresso, outras UFs pendentes
- CEP backfill lento via BrasilAPI (2.5/min) — usar CNEFE como fonte bulk
- profiles:recompute precisa rodar após ingestão completa

## Infra-alvo (não provisionado — ADR-0001)

- `infra/terraform/` — network, EKS, Aurora, Redis, S3+KMS
- `infra/k8s/` — API deployment + HPA (150 rps/pod do k6) + PDB, worker spot
- `docs/capacidade.md` — estimativas de storage/queries

## Como rodar

```bash
pnpm install
pnpm db:migrate
pnpm db:seed         # cria API key dev
pnpm dev             # levanta tudo (API :3000, dashboard :5173, worker, ingestor)
pnpm test            # local sem Docker: 44 arquivos / 351 testes; integração na CI
pnpm db:fence        # pgfence gate de migrações
```

## Fluxo de uso

1. Abre `http://localhost:5173`
2. Cria conta (email/senha) ou faz login
3. Valida um CNPJ individual ou cria um lote
4. Consulta stats no dashboard (filtrado por usuário)
5. Exporta resultados CSV/JSON

## Adiadas (precisam de $ ou dados)

- Chaves OpenAI + Google Street View → T2 VLM real
- Dump completo (10 arquivos da Receita + CNEFE de todas as UFs)
- Conta AWS (apply Terraform, DR, soak test)
- Multi-região (LGPD data residency)

## Billing — PR #85 (round final de correções, 2026-11-27)

- **Fix 1 — `syncSubscription()` distingue campo ausente / nulo / presente:** `trialStart`, `trialEnd`, `canceledAt`, `pausedAt`, `paymentMethodId` agora usam `Date | null` / `string | null` no contrato `ProviderSubscription`; `null` limpa localmente, valor presente atualiza, `undefined` (apenas `pausedAt`) preserva o local.
- **Fix 2 — `pause_collection` não sobrescreve paused como `active`:** status de ciclo de vida é derivado separadamente da pausa de cobrança; sem `Date.now()` como data de pausa; `pausedAt` local preservado em sincronizações repetidas; limpo no resume.
- **Fix 3 — Webhooks idempotentes:** `provider_event_id` em `NormalizedWebhookEvent`; claim atômico via `INSERT … ON CONFLICT DO NOTHING` em `provider_webhook_event`; registro de estado/falhas; retry de eventos falhados; isolamento de tenant via customer do provider (não do payload); `customer.subscription.paused/resumed` mapeados para `subscription.updated`; migração `0095` concede `UPDATE` nas colunas de processamento.
- **Fix 4 — Mapeamento explícito de linhas de fatura:** `invoiceitem`→`charge`, `tax`→`tax`, `discount`→`discount`, `proration`→`proration`; tipos desconhecidos lançam erro rastreável (não são mascarados como `charge`); valores, quantidade, descrição, período e preço preservados.
- **Correção de pagamento:** `getPayment()` solicita `expand: ['latest_charge', 'latest_charge.balance_transaction']`; `mapPayment()` lê `pi.latest_charge` (objeto ou string) em vez de `pi.charges`, preenchendo `providerFeeMicros` e `receiptUrl`; fee fica indefinida (não zero) quando `balance_transaction` não veio expandido; `paidAt` deriva de `charge.created` (nunca do relógio do processo).
- **Correção de crédito:** `createCreditNote()` com `reason: 'other'` omite o campo `reason` (a API Stripe v16 não aceita `other`) e preserva o motivo real no memo — nunca rotula como `duplicate`.
- **Contrato de entrada integral (emenda):** `createPrice()` envia `trial_period_days` em `recurring` (configuração de trial no Price, usada com `trial_from_plan`); memo da credit note `other` recebe automaticamente a anotação `[reason: other]` (idempotente, sem duplicar se já presente).
- **Review pós-correções (round 3, 2026-11-27):** revisão de duas vias (standards + spec) sobre o diff completo do PR e fixes aplicados:
  - Tri-state (ausente/null/presente) estendido a `trialStart`, `trialEnd`, `canceledAt`, `defaultPaymentMethodId` no contrato `ProviderSubscription`; `syncSubscription` só sobrescreve campos informados.
  - `past_due` sob `pause_collection` preserva o ciclo de vida (só subscription ativa colapsa para `paused`).
  - Linhas de invoice persistidas em `invoice.items` (JSONB) no `syncInvoice` (insert e update), preservando amounts, quantity, description, period e price reference.
  - Handlers de webhook reais: `subscription.trial_will_end` re-sincroniza a subscription; `payment_method.attached` persiste `stripe_payment_method_id` no tenant (novo campo `providerPaymentMethodId` no evento normalizado).
  - DRY: `getSubscriptionOrThrow`/`findSubscriptionById` (subscription.service), `findTenantBilling`/`requireTenantBilling` (customer.service), `findSubscriptionIdByProviderId`/`findInvoiceIdByProviderId`/`requireTenantId` (invoice.service), `retrieveOrNull` (stripe-provider), lookup maps para status de pagamento e tipos de linha (sem switch/ternários aninhados).
  - Registry: tipos placeholder substituídos pelos tipos reais de `@comprova/db`; métodos sem uso removidos (`list`/`unregister`/`clear`); `has` agora usado pelo auto-registration idempotente (que também eliminou o singleton mutável com `let` em billing-stripe).
  - Config do Stripe sem campos ignorados (`apiVersion`/`publishableKey` removidos do `StripeProviderConfig`).
  - Estilo: zero `let` e zero mutação de acumuladores em billing-core/billing-stripe (`reduce` imutável, spreads condicionais).
  - Drift schema↔migração: PKs alinhadas (`plan_id`, `subscription_id`, `invoice_id`, `payment_id`); nota documentando que pgEnums são apenas tipagem (migrações usam text + CHECK).
  - RLS: exceção de `provider_webhook_event` (ledger por provider, sem `tenant_id`) registrada em [ADR-0046](docs/adr/0046-provider-webhook-event-sem-rls-por-tenant.md) e referenciada na migration 0095.
- **Testes:** 21 testes de integração (`subscription.service.test.ts`) e 28 testes de unidade (`stripe-provider.test.ts`), incluindo tri-state, `past_due` pausado, linhas de invoice persistidas, credit note sem falsa rotulagem e expansão dupla do PaymentIntent.
- **Validação local:** typecheck (db, billing-core, billing-stripe), lint, format, `db:fence` (migração 0095 SAFE), suíte completa: 150 arquivos / 1706 testes passando.
- **CI:** disparado no SHA `0af3082` (checks `ci`, `security`, `python-tests` em andamento; Supabase Preview skipped).
- **Limitações:** CI do SHA final ainda sem conclusão confirmada; edits em `0085_wallet_ledger_fixes.sql`, `render.yaml` e testes de RLS/timeouts são pré-existentes no branch (rounds anteriores, fora do escopo deste round); `db, tx?` boilerplate nos services mantido (idiomático, alternativa adicionaria complexidade); dinheiro segue `number` micros (unidade canônica do banco — type Money dedicado seria refactor amplo).
