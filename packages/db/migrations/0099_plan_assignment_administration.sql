SET lock_timeout = '5s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '30s';
SET application_name = 'comprova-migrations';

-- ============================================================================
-- 0099 — Administração de atribuições e operações de contratação
-- ============================================================================
-- Aditiva e conservadora:
-- * preserva todo o histórico de tenant_subscription;
-- * não cria/altera customers, subscriptions ou métodos no provider;
-- * só atribui automaticamente o plano quando existe exatamente UMA
--   subscription efetiva candidata para o tenant;
-- * expõe uma view com os casos que exigem reconciliação manual.

-- Snapshot comercial versionado. O preço efetivamente negociado permanece em
-- agreed_price_micros; o snapshot guarda o preço de catálogo e as condições
-- que explicam a oferta no momento da atribuição.
ALTER TABLE tenant_plan_assignment
  ADD COLUMN IF NOT EXISTS commercial_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE tenant_plan_assignment
  ADD CONSTRAINT ck_tenant_plan_assignment_snapshot_object
  CHECK (jsonb_typeof(commercial_snapshot) = 'object'),
  ADD CONSTRAINT ck_tenant_plan_assignment_period
  CHECK (ended_at IS NULL OR ended_at >= started_at),
  ADD CONSTRAINT ck_tenant_plan_assignment_end_reason
  CHECK (
    (ended_at IS NULL AND end_reason IS NULL)
    OR (ended_at IS NOT NULL AND end_reason IS NOT NULL)
  ),
  ADD CONSTRAINT ck_tenant_plan_assignment_agreed_price
  CHECK (agreed_price_micros >= 0);

-- Reforço explícito e barato da regra de uma única vigência por tenant.
-- A constraint EXCLUDE da 0098 continua protegendo também intervalos futuros.
CREATE UNIQUE INDEX IF NOT EXISTS uq_tenant_active_assignment
  ON tenant_plan_assignment (tenant_id)
  WHERE ended_at IS NULL;

-- Snapshot canônico usado apenas no backfill. Novas atribuições são montadas
-- pela camada de domínio, com o mesmo contrato JSON (version = 1).
CREATE OR REPLACE FUNCTION billing_plan_commercial_snapshot(p_plan_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'version', 1,
    'planName', bp.name,
    'planSlug', bp.slug,
    'billingModel', bp.billing_model,
    'currency', bp.currency,
    'planMonthlyPriceMicros', bp.monthly_price_micros,
    'includedValidations', bp.included_validations,
    'includedCredentials', bp.included_credentials,
    'pricePerValidationMicros', bp.price_per_validation_micros,
    'pricePerCredentialMicros', bp.price_per_credential_micros,
    'maxValidationsPerMonth', bp.max_validations_per_month,
    'maxCredentialsPerMonth', bp.max_credentials_per_month,
    'maxApiKeys', bp.max_api_keys,
    'maxWebhooks', bp.max_webhooks,
    'features', bp.features,
    'interval', bp.interval,
    'intervalCount', bp.interval_count,
    'trialPeriodDays', bp.trial_period_days,
    'services', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'serviceId', cs.service_id,
        'name', cs.name,
        'slug', cs.slug,
        'enabled', bps.enabled,
        'includedQuantity', bps.included_quantity,
        'maxUsage', bps.max_usage,
        'config', bps.config
      ) ORDER BY cs.name, cs.service_id)
      FROM billing_plan_service bps
      JOIN catalog_service cs ON cs.service_id = bps.service_id
      WHERE bps.plan_id = bp.plan_id
    ), '[]'::jsonb)
  )
  FROM billing_plan bp
  WHERE bp.plan_id = p_plan_id;
$$;

-- Preenche snapshots de atribuições que porventura tenham sido criadas entre
-- a 0098 e esta migration. Não sobrescreve snapshots já capturados.
UPDATE tenant_plan_assignment tpa
SET commercial_snapshot = billing_plan_commercial_snapshot(tpa.plan_id)
WHERE tpa.commercial_snapshot = '{}'::jsonb;

-- Backfill inequívoco. Status efetivos representam contratação existente;
-- incomplete é operação em andamento e canceled/incomplete_expired não provam
-- uma oferta vigente. Múltiplas candidatas ficam para revisão, sem escolha
-- arbitrária por created_at.
CREATE OR REPLACE FUNCTION backfill_tenant_plan_assignment_0099()
RETURNS void
LANGUAGE sql
SET search_path = public, pg_temp AS $$
  INSERT INTO tenant_plan_assignment (
    tenant_id,
    plan_id,
    subscription_id,
    started_at,
    agreed_price_micros,
    currency,
    commercial_snapshot,
    source,
    created_by_admin_id,
    change_reason,
    provider_sync_status,
    last_synced_at,
    metadata,
    created_at,
    updated_at
  )
  SELECT
    ts.tenant_id,
    ts.plan_id,
    ts.subscription_id,
    ts.period_start,
    ts.agreed_price_micros,
    ts.currency,
    billing_plan_commercial_snapshot(ts.plan_id),
    'migration',
    NULL,
    'Backfill conservador da migration 0099: única subscription efetiva',
    'synced',
    ts.updated_at,
    jsonb_build_object('migration', '0099', 'subscriptionId', ts.subscription_id),
    now(),
    now()
  FROM tenant_subscription ts
  WHERE ts.status IN ('active', 'trialing', 'past_due', 'paused', 'unpaid')
    AND (
      SELECT count(*)
      FROM tenant_subscription candidate
      WHERE candidate.tenant_id = ts.tenant_id
        AND candidate.status IN ('active', 'trialing', 'past_due', 'paused', 'unpaid')
    ) = 1
    AND NOT EXISTS (
      SELECT 1
      FROM tenant_subscription contracting
      WHERE contracting.tenant_id = ts.tenant_id
        AND contracting.status = 'incomplete'
    )
    AND NOT EXISTS (
      SELECT 1
      FROM tenant_plan_assignment existing
      WHERE existing.tenant_id = ts.tenant_id
    )
  ON CONFLICT DO NOTHING;
$$;

SELECT backfill_tenant_plan_assignment_0099();

-- Funções de migração não fazem parte da superfície do app_user. Em PostgreSQL,
-- EXECUTE é concedido a PUBLIC por padrão, portanto a revogação é obrigatória.
REVOKE ALL ON FUNCTION billing_plan_commercial_snapshot(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION backfill_tenant_plan_assignment_0099() FROM PUBLIC;

-- Relatório permanente e sempre atualizado dos casos não migrados. Não contém
-- dados de pagamento nem informações comerciais sensíveis.
CREATE OR REPLACE VIEW tenant_plan_assignment_backfill_review AS
SELECT
  ts.tenant_id,
  CASE
    WHEN count(*) FILTER (
      WHERE ts.status IN ('active', 'trialing', 'past_due', 'paused', 'unpaid')
    ) > 1 THEN 'MULTIPLE_EFFECTIVE_SUBSCRIPTIONS'
    WHEN bool_or(ts.status = 'incomplete') THEN 'CONTRACTING_INCOMPLETE'
    ELSE 'NO_EFFECTIVE_SUBSCRIPTION'
  END AS review_reason,
  jsonb_agg(jsonb_build_object(
    'subscriptionId', ts.subscription_id,
    'planId', ts.plan_id,
    'status', ts.status,
    'createdAt', ts.created_at
  ) ORDER BY ts.created_at, ts.subscription_id) AS subscriptions
FROM tenant_subscription ts
WHERE NOT EXISTS (
  SELECT 1
  FROM tenant_plan_assignment tpa
  WHERE tpa.tenant_id = ts.tenant_id
    AND tpa.ended_at IS NULL
)
GROUP BY ts.tenant_id
HAVING count(*) FILTER (
  WHERE ts.status IN ('active', 'trialing', 'past_due', 'paused', 'unpaid')
) <> 1
  OR bool_or(ts.status = 'incomplete');

COMMENT ON VIEW tenant_plan_assignment_backfill_review IS
  'Casos de subscription sem atribuição vigente que não puderam ser migrados automaticamente pela 0099.';

-- ============================================================================
-- Ledger de contratação
-- ============================================================================
-- Uma linha in_progress bloqueia alterações administrativas da atribuição.
-- As transações curtas de início/fim usam o mesmo FOR UPDATE no tenant que o
-- AssignmentService. Nenhuma transação fica aberta durante chamadas ao Stripe.
CREATE TABLE IF NOT EXISTS tenant_billing_operation (
  operation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant (tenant_id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES billing_plan (plan_id),
  assignment_id uuid NOT NULL REFERENCES tenant_plan_assignment (assignment_id),
  idempotency_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress', 'succeeded', 'failed')),
  provider_subscription_id text,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  reconciled_at timestamptz,
  CONSTRAINT ck_tenant_billing_operation_completion CHECK (
    (status = 'in_progress' AND completed_at IS NULL)
    OR (status IN ('succeeded', 'failed') AND completed_at IS NOT NULL)
  ),
  CONSTRAINT ck_tenant_billing_operation_reconciliation CHECK (
    reconciled_at IS NULL OR status = 'failed'
  )
);

CREATE INDEX IF NOT EXISTS idx_tenant_billing_operation_tenant
  ON tenant_billing_operation (tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenant_billing_operation_assignment
  ON tenant_billing_operation (assignment_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_tenant_billing_operation_in_progress
  ON tenant_billing_operation (tenant_id)
  WHERE status = 'in_progress';

ALTER TABLE tenant_billing_operation ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON tenant_billing_operation
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

DO $$
BEGIN
  CREATE POLICY admin_global_access ON tenant_billing_operation
    FOR ALL TO admin
    USING (true)
    WITH CHECK (true);
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

GRANT SELECT, INSERT, UPDATE ON tenant_billing_operation TO app_user;

COMMENT ON TABLE tenant_billing_operation IS
  'Operações de contratação com identidade própria. in_progress bloqueia alteração da atribuição sem manter transação aberta no provider.';
COMMENT ON COLUMN tenant_billing_operation.idempotency_key IS
  'Chave única por tentativa lógica; também usada como idempotency key do provider.';
