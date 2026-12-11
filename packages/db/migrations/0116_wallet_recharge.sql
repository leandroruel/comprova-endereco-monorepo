SET lock_timeout = '5s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '30s';
SET application_name = 'comprova-migrations';

-- ============================================================================
-- 0116 — Recarga pré-paga da wallet via provider (Stripe Checkout)
-- ============================================================================
-- Aditivo. Nenhum backfill financeiro e nenhuma recarga habilitada para
-- organizações existentes: a tabela nasce vazia e o crédito só acontece após
-- confirmação confiável do provedor.
-- ============================================================================

CREATE TABLE IF NOT EXISTS wallet_recharge (
  recharge_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  tenant_id uuid NOT NULL
    REFERENCES tenant (tenant_id) ON DELETE CASCADE,

  -- Snapshot do valor/moeda solicitados. O crédito usa exatamente estes dados,
  -- nunca um valor vindo do frontend ou de outra operação.
  amount_micros bigint NOT NULL CHECK (amount_micros > 0),
  currency text NOT NULL,

  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN (
      'pending', 'action_required', 'confirmed', 'failed', 'canceled',
      'refunded_partial', 'refunded_full', 'disputed'
    )),

  provider_name text NOT NULL DEFAULT 'stripe',
  provider_checkout_session_id text,
  provider_payment_id text,
  provider_charge_id text,
  checkout_url text,

  -- Idempotência da criação (cliente) e do crédito (estável por recarga).
  idempotency_key text NOT NULL,
  credit_idempotency_key text NOT NULL,
  credit_ledger_entry_id bigint,

  -- Reembolso é cumulativo no provedor; a compensação no ledger é incremental.
  refunded_micros bigint NOT NULL DEFAULT 0 CHECK (refunded_micros >= 0),
  compensated_micros bigint NOT NULL DEFAULT 0 CHECK (compensated_micros >= 0),
  compensation_status text NOT NULL DEFAULT 'not_required'
    CHECK (compensation_status IN ('not_required', 'pending', 'applied', 'insufficient_balance')),
  dispute_status text CHECK (dispute_status IN ('open', 'won', 'lost')),

  failure_reason text,
  provider_updated_at timestamptz,
  confirmed_at timestamptz,
  canceled_at timestamptz,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_wallet_recharge_tenant_idempotency
    UNIQUE (tenant_id, idempotency_key),
  CONSTRAINT uq_wallet_recharge_credit_key
    UNIQUE (credit_idempotency_key),
  CONSTRAINT ck_wallet_recharge_refund_bounds
    CHECK (refunded_micros <= amount_micros AND compensated_micros <= refunded_micros)
);

-- Referências externas únicas quando presentes (evita duas recargas para o
-- mesmo pagamento, mesmo com linhas históricas sem referência).
CREATE UNIQUE INDEX IF NOT EXISTS uq_wallet_recharge_checkout_session
  ON wallet_recharge (provider_name, provider_checkout_session_id)
  WHERE provider_checkout_session_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_wallet_recharge_payment
  ON wallet_recharge (provider_name, provider_payment_id)
  WHERE provider_payment_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_wallet_recharge_tenant_created
  ON wallet_recharge (tenant_id, created_at DESC);

-- Candidatos à reconciliação: pagamento inconclusivo, disputa aberta ou
-- compensação ainda não aplicada. Não varre o histórico concluído.
CREATE INDEX IF NOT EXISTS idx_wallet_recharge_reconcile
  ON wallet_recharge (updated_at)
  WHERE status IN ('pending', 'action_required', 'disputed')
     OR compensation_status IN ('pending', 'insufficient_balance');

ALTER TABLE wallet_recharge ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_recharge FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS wallet_recharge_isolation ON wallet_recharge;
CREATE POLICY wallet_recharge_isolation ON wallet_recharge
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

DO $$
BEGIN
  CREATE POLICY admin_global_access ON wallet_recharge
    FOR ALL TO admin
    USING (true)
    WITH CHECK (true);
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

GRANT SELECT, INSERT, UPDATE ON wallet_recharge TO app_user;
