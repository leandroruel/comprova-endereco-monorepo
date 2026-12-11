# Política de permissões financeiras

Documenta quem pode ler e operar dados financeiros no Comprova. A regra é explícita e igual em todas as rotas relacionadas.

## Papéis

| Papel                                         | Escopo                | Permissões                                                                                                                                                   |
| --------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Owner da organização**                      | A própria organização | Ler saldo, ledger, operações e recargas; criar recargas; sincronizar recargas; consultar e alterar configuração de excedente.                                |
| **Demais membros** (`admin` de org, `member`) | A própria organização | **Sem acesso a dados financeiros** (saldo, ledger, operações, recargas). Recebem `403`. Configuração de excedente exige `owner` para escrita.                |
| **Administrador da plataforma**               | Qualquer organização  | Rotas `/admin/organizations/:tenantId/wallet*` com `requireAdmin`: visão administrativa, crédito/ajuste manual com justificativa e auditoria, reconciliação. |
| **Sem membership / outro tenant**             | —                     | `403` em qualquer rota financeira. O tenant sempre vem da membership/sessão validada, nunca de um parâmetro livre.                                           |

## Rotas cobertas

| Rota                                                                 | Guard                                    |
| -------------------------------------------------------------------- | ---------------------------------------- |
| `GET /v1/organizations/:tenantId/wallet`                             | membership + `requireOwner`              |
| `GET /v1/organizations/:tenantId/wallet/entries`                     | membership + `requireOwner`              |
| `GET /v1/organizations/:tenantId/wallet/operations`                  | membership + `requireOwner`              |
| `POST /v1/organizations/:tenantId/wallet/recharges`                  | membership + `requireOwner`              |
| `GET /v1/organizations/:tenantId/wallet/recharges`                   | membership + `requireOwner`              |
| `GET /v1/organizations/:tenantId/wallet/recharges/:rechargeId`       | membership + `requireOwner`              |
| `POST /v1/organizations/:tenantId/wallet/recharges/:rechargeId/sync` | membership + `requireOwner`              |
| `GET/PATCH /v1/billing/overage-settings`                             | membership; escrita exige `requireOwner` |
| `/v1/admin/organizations/:tenantId/wallet*`                          | `requireAdmin`                           |

## Decisões

1. **Não há ampliação implícita.** Se um novo endpoint financeiro for criado, ele entra nesta tabela com o mesmo guard de owner.
2. **Tenant nunca vem do cliente.** O `tenantId` do caminho/query só seleciona uma organização autorizada pela sessão; sem membership válida, a resposta é `403`.
3. **Recargas não expõem dados internos da Stripe.** A API devolve apenas valor, moeda, estado, datas, referência da recarga e totais de reembolso/compensação.
4. **Crédito/ajuste manual** continua exclusivo de administradores da plataforma, com justificativa obrigatória e registro em `audit_log`.

Testes de autorização por papel e endpoint: `apps/api/tests/wallet-recharge.int.test.ts` (owner, member, admin global e owner de outro tenant).
