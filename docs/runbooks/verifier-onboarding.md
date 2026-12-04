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

## Garantias

- O wizard nunca cria organização nem atribuição de plano.
- Nenhuma chamada ao Stripe ou criação de assinatura/cobrança ocorre.
- Preço e condições vêm do snapshot da atribuição vigente.
- Convites continuam com token HMAC, expiração e exibição única na criação.
- Operações de validação/evidência/consumo exigem `onboarding_status = 'completed'` tanto para sessão quanto para API key.
