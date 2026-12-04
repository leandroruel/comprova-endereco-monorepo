# ADR-0048: Cadastro administrativo de organizações

## Status

Aceito (2026-12-04). Complementa o ADR-0047.

## Contexto

O cadastro de organizações era self-service no Verifier (`POST /v1/organizations`), com o usuário autenticado tornando-se owner. O painel administrativo chamava esse endpoint, o que não permite definir um responsável diferente e falha quando o admin não possui identidade no Verifier.

`admin_user` e `verifier_user` são identidades separadas, em instâncias Better Auth distintas. `organization_member.user_id` referencia exclusivamente `verifier_user`. Não existe infraestrutura de envio de e-mails, password reset ou magic link.

## Decisões

### 1. Endpoint administrativo próprio

`POST /v1/admin/organizations` exige `admin`/`superadmin` e recebe dados da empresa, responsável (`name`, `email`) e `planId`. O `adminUserId` vem apenas da sessão. A resposta informa organização, responsável, atribuição e, quando houver, o convite.

### 2. Provisionamento do responsável sem senha temporária

- Se o e-mail normalizado já existe em `verifier_user`, a organização recebe `organization_member(role = 'owner')` para essa identidade. Credenciais, role global e `emailVerified` não são alterados.
- Se não existe, é criado `organization_invitation(role = 'owner')`, reutilizando o mecanismo de token UUID + HMAC-SHA256 (`INVITE_TOKEN_PEPPER`) e expiração. O token cru é retornado uma única vez para entrega por canal externo seguro. O responsável cria sua própria conta/senha no Verifier e aceita o convite pelo fluxo já existente.
- Não são criados usuários no Verifier pelo admin, senhas temporárias ou vínculos com `admin_user`. E-mails ambíguos (mais de uma conta normalizada) são rejeitados com `409 OWNER_AMBIGUOUS`.

Limitação: o convite não comprova posse da caixa de e-mail, pois o Verifier não exige verificação de e-mail. Envio de e-mail permanece fora de escopo.

Se o `201` se perder, `POST /v1/admin/organizations/:tenantId/owner-invitation` permite ao admin reemitir o convite enquanto não houver owner vinculado, invalidando convites owner pendentes e registrando auditoria.

### 3. Cadastro atômico

Tenant, membership ou convite, atribuição de plano e auditoria são persistidos em uma única transação no pool administrativo. `AssignmentService.assignPlan` aceita uma transação externa opcional, preservando seu comportamento anterior quando chamado sem ela. Plano inexistente/inativo ou qualquer falha aborta tudo: não há organização parcialmente cadastrada.

### 4. Estado inicial

A organização nasce `type = 'organization'`, `status = 'active'` e `onboarding_status = 'pending'`. A versão/hash dos termos vêm da configuração do servidor, não do cliente. Não há `tenant_subscription`, Customer ou chamada ao Stripe. Plano atribuído não é apresentado como assinatura.

### 5. Interface

O modal administrativo tem três etapas: dados, revisão e resultado. Só planos ativos podem ser selecionados. O resultado mostra owner, plano, estado do acesso e estado cadastral; para convite, exibe o token uma única vez. Erros de domínio permanecem na revisão sem fechar o modal.

## Consequências

- O responsável existente pode iniciar o onboarding imediatamente; o inexistente depende da entrega externa do token e do aceite.
- O fluxo de aceite já existente continua sendo a única forma de consumir convites; não foi criada uma segunda regra de ativação.
- `POST /v1/organizations` permanece para o self-service do Verifier e não é usado pelo painel administrativo.
