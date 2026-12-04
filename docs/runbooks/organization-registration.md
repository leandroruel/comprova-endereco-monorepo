# Cadastro administrativo de organizações — operação

## Endpoint

`POST /v1/admin/organizations` (admin/superadmin, sessão administrativa).

```json
{
  "name": "Empresa Exemplo",
  "legalName": "Empresa Exemplo Ltda",
  "document": "12345678000199",
  "dataRegion": "sa-east-1",
  "owner": { "name": "Maria Silva", "email": "maria@empresa.com" },
  "planId": "uuid-do-plano-ativo",
  "reason": "Cadastro administrativo"
}
```

Resposta `201`: `organization`, `owner`, `assignment` e `invitation` (nulo quando o owner já existe).

## Estados do responsável

| `owner.state` | Significado                                   | Próximo passo                                                                             |
| ------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `member`      | Conta Verifier existente vinculada como owner | Usuário entra no Verifier e conclui o onboarding                                          |
| `invited`     | Não existe conta; convite owner criado        | Entregar `invitation.token` por canal seguro; o responsável faz signup e aceita o convite |

O token aparece apenas na resposta do cadastro e na tela de resultado. No banco há somente HMAC-SHA256. Validade: 7 dias. Não há envio de e-mail nesta etapa.

## Garantias

- Tenant + owner/convite + atribuição + auditoria em uma única transação.
- `onboarding_status = 'pending'`; nenhuma assinatura ou Customer é criado.
- Plano inexistente → `404 PLAN_NOT_FOUND`; inativo → `409 PLAN_UNAVAILABLE`; ambos sem persistir nada.
- E-mail com múltiplas contas Verifier normalizadas → `409 OWNER_AMBIGUOUS`.
- Sem `DATABASE_ADMIN_URL` → `503 ADMIN_DATABASE_UNAVAILABLE`.

## Falhas

Se o cadastro retornar erro, não é necessário compensar manualmente: a transação foi revertida. Repetir após corrigir a causa. Se retornar `201`, mas o responsável não receber o token, usar o fluxo existente de convites da organização; o token original não pode ser recuperado.
