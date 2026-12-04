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

## Reemissão do convite do owner

`POST /v1/admin/organizations/:tenantId/owner-invitation` (admin/superadmin), body `{ "email": "maria@empresa.com" }`.

Só funciona quando a organização não possui owner vinculado. Emite um novo token e remove convites owner ainda não aceitos, invalidando o token anterior. Retorna `200 { owner, invitation }` e registra `organization_invitation.reissued` na auditoria. Se já existe owner, retorna `409 OWNER_ALREADY_ASSIGNED`; se a organização não existe, `404 ORGANIZATION_NOT_FOUND`.

## Falhas

Erros de validação/domínio (`400`, `404`, `409`) confirmam que a transação foi revertida: corrigir a causa e repetir o cadastro.

Em timeout, desconexão ou erro de gateway, o servidor pode ter commitado sem o admin receber o `201`. **Antes de repetir**, consultar `GET /v1/admin/organizations` ou o detalhe pelo nome/documento:

- Se a organização não existir, repetir o cadastro.
- Se existir e o owner estiver `invited`, não repetir: reemitir o convite pelo endpoint acima. O token original não pode ser recuperado.
- Se existir com owner `member`, o acesso já está vinculado; não há convite a recuperar.
