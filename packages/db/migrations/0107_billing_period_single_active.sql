SET lock_timeout = '5s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '30s';
SET application_name = 'comprova-migrations';

-- ============================================================================
-- 0107 — No máximo um período de cobrança vigente por assinatura (Etapa 7)
-- ============================================================================
-- O ciclo vigente é um convite a corrupção sob concorrência: duas renovações
-- simultâneas podem encerrar o mesmo ciclo antigo e abrir dois ciclos novos.
-- A guarda na aplicação (lock da assinatura + encerramento de todos os
-- períodos ativos antes de inserir) evita o caso normal; este índice garante a
-- invariante no banco, inclusive contra caminhos futuros que não passem pelo
-- serviço de assinatura.
--
-- A migration é aditiva: a única escrita é o encerramento de duplicatas
-- remanescentes (mantendo como vigente o ciclo de maior `period_start`), para
-- que a criação do índice não falhe em bases que já tenham sido afetadas.

-- 1. Normaliza duplicatas: mantém `active` apenas o período mais recente de
--    cada assinatura e encerra os demais. `created_at`/`billing_period_id`
--    desempatam de forma determinística.
WITH ranked AS (
  SELECT
    billing_period_id,
    row_number() OVER (
      PARTITION BY subscription_id
      ORDER BY period_start DESC, created_at DESC, billing_period_id DESC
    ) AS rn
  FROM tenant_billing_period
  WHERE status = 'active'
)
UPDATE tenant_billing_period AS period
SET status = 'completed', updated_at = now()
FROM ranked
WHERE period.billing_period_id = ranked.billing_period_id
  AND ranked.rn > 1;

-- 2. Garante a invariante. O índice é parcial: períodos `completed` e
--    `canceled` são histórico e podem se acumular livremente.
--    O runner aplica cada migration em uma transação, então
--    `CREATE INDEX CONCURRENTLY` não é possível. O lock SHARE é breve e a
--    tabela é nova/pequena; não há janela de bloqueio relevante.
CREATE UNIQUE INDEX IF NOT EXISTS uq_tenant_billing_period_active_subscription
  ON tenant_billing_period (subscription_id)
  WHERE status = 'active';

COMMENT ON INDEX uq_tenant_billing_period_active_subscription IS
  'Garante no máximo um período de cobrança vigente (status active) por assinatura.';
