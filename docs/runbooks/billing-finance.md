# Runbook — Billing, Wallet e Recargas

Guia operacional para investigar e recuperar divergências financeiras **sem editar o ledger manualmente**. O ledger é imutável: toda correção acontece por novos lançamentos (crédito, ajuste ou compensação) ou pela reconciliação.

## 1. Onde olhar

| Pergunta                 | Fonte                                                                                                                |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Estado da recarga        | `wallet_recharge` (status, credit_ledger_entry_id, refunded/compensated_micros, compensation_status, dispute_status) |
| Dinheiro que entrou/saiu | `wallet_ledger` (entry_type, reference_type, reference_id, idempotency_key, metadata)                                |
| Reserva de excedente     | `tenant_consumption_reservation` + `tenant_consumption_financial_op`                                                 |
| Webhook com erro         | `provider_webhook_event` (processing_error, retry_count, claimed_at, processed_at)                                   |
| Assinatura no provedor   | `tenant_subscription` (status, metadata.lastSyncedAt)                                                                |

Métricas disponíveis (quando há registry Prometheus):

- `billing_recharges_total{outcome}` — created, credited, payment_failed, refund_compensated, dispute_opened/won/lost, compensation_insufficient_balance, provider_error, stale_event_ignored.
- `billing_reconciliation_total{kind,outcome}` — ticks de reconciliação e falhas por item.
- `consumption_financial_operations_total{operation,outcome}` — reserva/captura/liberação/reconciliação de consumo.

Logs estruturados: `billing.recharge`, `billing.reconciliation.*`, `consumption.financial.*`. Nenhum deles usa tenant/payment id como label de métrica (apenas como campo de log).

## 2. Pagamento confirmado sem crédito na wallet

Sinais: `wallet_recharge.status IN ('pending','action_required')` com a sessão paga no Stripe, e `credit_ledger_entry_id IS NULL`.

1. Confirmar o estado no provedor (Dashboard Stripe → Checkout Session / PaymentIntent da recarga).
2. Executar reconciliação **manual** para aquela recarga (dono da organização):
   `POST /v1/organizations/{tenantId}/wallet/recharges/{rechargeId}/sync`
3. A sincronização chama `wallet_credit` com a chave estável `recharge-credit:{rechargeId}`; se o crédito já existir, o SQL devolve `replayed` e nada é duplicado.
4. A rotina agendada (`billingReconciliationTick`, a cada 15 min) faz o mesmo para recargas com mais de 2 minutos de idade.

Nunca insira uma linha em `wallet_ledger` manualmente para “corrigir” o saldo.

## 3. Crédito na wallet sem pagamento confirmado

Não deve existir. Para auditar:

```sql
SELECT r.recharge_id, r.status, r.credit_ledger_entry_id, l.entry_type, l.created_at
FROM wallet_recharge r
JOIN wallet_ledger l ON l.entry_id = r.credit_ledger_entry_id
WHERE r.status NOT IN ('confirmed', 'refunded_partial', 'refunded_full', 'disputed');
```

Se aparecer algo, é sinal de bug de escrita manual: preserve as linhas, registre a divergência e avalie uma **compensação** (ajuste negativo) com justificativa — nunca delete.

## 4. Webhook persistente em erro

1. Consultar `provider_webhook_event` com `processing_error IS NOT NULL AND processed_at IS NULL` (a reconciliação registra a contagem em log a cada tick).
2. Ler `processing_error` e `payload` (o payload é sanitizado para diagnóstico).
3. Corrigir a causa (ex.: plano inexistente, referência quebrada) e reentregar o evento pelo Dashboard do Stripe: a claim idempotente evita efeito duplo. Falhas antigas podem ser reivindicadas automaticamente quando o claim expira.
4. A reconciliação agendada cobre o caso de evento **perdido** (não apenas o erro): assinaturas não terminais e recargas inconclusivas são re-lidas no provedor.

## 5. Reembolso e chargeback

- `charge.refunded` → compensação incremental via ajuste negativo com chave `recharge-refund:{rechargeId}:{eventId}`. O total reembolsado fica em `refunded_micros`; o compensado em `compensated_micros`.
- `charge.dispute.created` → `status='disputed'`, `dispute_status='open'` (nenhuma compensação ainda).
- `charge.dispute.closed` com `won` → volta a `confirmed`; com `lost` → compensação integral com chave `recharge-chargeback:{rechargeId}:{eventId}`.
- Reembolso **acima** do valor creditado não é compensado: a recarga fica com `failure_reason='reembolso informado excede o valor creditado'` e `compensation_status='pending'` para análise manual.
- Saldo já consumido: a compensação não deixa o saldo negativo (`compensation_status='insufficient_balance'`). Após nova entrada de saldo, a reconciliação aplica a compensação pendente.

Para reprocessar um caso específico: `POST .../recharges/{id}/sync` (reembolsos também são reconciliados pelo total acumulado no provedor).

## 6. Reconciliação manual

- **Recarga específica:** `POST /v1/organizations/{tenantId}/wallet/recharges/{rechargeId}/sync` (owner).
- **Rotina completa:** executar `billingReconciliationTick({ adminDb, providerRegistry, logger })` em ambiente de manutenção. A trava `pg_try_advisory_lock(hashtext('billing-reconciliation'))` impede execução concorrente entre workers; todas as operações são idempotentes.
- Lote padrão: 25 assinaturas + 25 recargas por tick, sempre do registro mais antigo para o mais recente, ignorando registros atualizados nos últimos 2 minutos (para não disputar com webhooks em andamento).

## 7. Divergência de consumo (reservas de excedente)

A reconciliação de consumo (`consumptionReconciliationTick`) libera holds órfãos, captura consumo confirmado sem captura e marca `ambiguous` o que exige revisão. Nunca capture ou libere manualmente uma reserva: use o painel admin (botão **Reconciliar**) e analise as operações em `tenant_consumption_financial_op.status = 'ambiguous'`.

## 8. Permissões financeiras

Ver `docs/billing-permissions.md`. Dados financeiros do cliente exigem papel **owner**; administradores da plataforma usam as rotas `/admin/*` com `requireAdmin`. Recargas seguem a mesma regra (owner para criar/listar/sincronizar).
