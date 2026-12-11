SET lock_timeout = '5s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '30s';
SET application_name = 'comprova-migrations';

-- ============================================================================
-- 0117 — Rastreio separado de reembolso, disputa e recuperação da recarga
-- ============================================================================
-- Aditivo. Reembolso (charge.refunded) e perda de disputa (chargeback) passam a
-- ter acumulados independentes, porque são valores financeiros distintos.
-- Também separa o watermark de pagamento do de reembolso e preserva as URLs de
-- retorno originais da Checkout Session para recuperação idempotente.
-- ============================================================================

ALTER TABLE wallet_recharge
  ADD COLUMN IF NOT EXISTS disputed_micros bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS refund_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS success_url text,
  ADD COLUMN IF NOT EXISTS cancel_url text;

-- A compensação total é limitada pelo total revertido (reembolso + disputa),
-- nunca apenas pelo reembolso de cartão.
ALTER TABLE wallet_recharge DROP CONSTRAINT IF EXISTS ck_wallet_recharge_refund_bounds;
ALTER TABLE wallet_recharge
  ADD CONSTRAINT ck_wallet_recharge_refund_bounds
    CHECK (
      refunded_micros <= amount_micros
      AND disputed_micros <= amount_micros
      AND compensated_micros <= refunded_micros + disputed_micros
    ) NOT VALID;

COMMENT ON COLUMN wallet_recharge.disputed_micros IS
  'Total perdido em disputas/chargebacks (não é reembolso de cartão).';
COMMENT ON COLUMN wallet_recharge.refund_updated_at IS
  'Watermark de eventos de reembolso/disputa; independe do watermark de pagamento.';
