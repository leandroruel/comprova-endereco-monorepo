SET lock_timeout = '5s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '30s';
SET application_name = 'comprova-migrations';

-- ============================================================================
-- 0105 — Condições comerciais de uso excedente nos planos (Etapa 7, PR 1)
-- ============================================================================
-- Adiciona ao billing_plan as condições de excedente que devem ser preservadas
-- no snapshot comercial de cada atribuição:
--
-- * overage_allowed: booleano. Se false, o plano não permite excedente sob
--   nenhuma circunstância. Se true, o cliente pode configurar excedente
--   (etapa posterior), sujeito ao teto max_overage_units.
--
-- * max_overage_units: inteiro não negativo ou nulo.
--   * valor positivo: teto máximo adicional permitido pelo plano;
--   * zero: não permite nenhuma unidade excedente;
--   * null: ausência de teto comercial quantitativo (modalidade ilimitada,
--     quando o plano também autoriza excedente).
--
-- A migration é aditiva e conservadora: não altera semântica de campos
-- existentes, não habilita excedente automaticamente para planos ou
-- organizações existentes, e não gera cobranças.

-- Coluna overage_allowed: default false (conservador — planos existentes
-- não ganham autorização implícita para excedente).
ALTER TABLE billing_plan
  ADD COLUMN IF NOT EXISTS overage_allowed boolean NOT NULL DEFAULT false;

-- Coluna max_overage_units: nula por padrão.
-- Planos existentes com overage_allowed = false e max_overage_units NULL
-- são normalizados para 0 (sem excedente), mantendo a semântica de que
-- o excedente não está habilitado. Isso não altera dados históricos de
-- forma a permitir uso excedente onde antes não havia.
ALTER TABLE billing_plan
  ADD COLUMN IF NOT EXISTS max_overage_units integer;

UPDATE billing_plan
SET max_overage_units = 0
WHERE overage_allowed = false
  AND max_overage_units IS NULL;

-- CHECK constraint: max_overage_units não pode ser negativo quando presente.
ALTER TABLE billing_plan
  ADD CONSTRAINT ck_billing_plan_max_overage_units_nonnegative
    CHECK (max_overage_units IS NULL OR max_overage_units >= 0) NOT VALID;

-- Preflight: falha se houver planos existentes com max_overage_units < 0
-- (não deve acontecer dado o default NULL, mas garante consistência).
DO $$
DECLARE
  v_bad_plans bigint;
  v_sample text;
BEGIN
  SELECT count(*) INTO v_bad_plans
  FROM billing_plan
  WHERE max_overage_units IS NOT NULL AND max_overage_units < 0;

  IF v_bad_plans > 0 THEN
    SELECT string_agg(plan_id::text, ', ' ORDER BY plan_id) INTO v_sample
    FROM (
      SELECT plan_id
      FROM billing_plan
      WHERE max_overage_units IS NOT NULL AND max_overage_units < 0
      ORDER BY plan_id
      LIMIT 50
    ) bad;

    RAISE EXCEPTION
      '0105 preflight: % plano(s) com max_overage_units negativo. IDs (até 50): %',
      v_bad_plans,
      v_sample;
  END IF;
END $$;

ALTER TABLE billing_plan
  VALIDATE CONSTRAINT ck_billing_plan_max_overage_units_nonnegative;

-- Atualiza a função de snapshot comercial para incluir as novas condições.
-- Atribuições existentes mantêm seus snapshots inalterados; apenas novas
-- atribuições (e backfill de snapshots vazios) usarão o novo contrato.
CREATE OR REPLACE FUNCTION billing_plan_commercial_snapshot(
  p_plan_id uuid,
  p_agreed_price_micros bigint DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'version', 2,
    'planName', bp.name,
    'planSlug', bp.slug,
    'billingModel', bp.billing_model,
    'currency', bp.currency,
    'planMonthlyPriceMicros', bp.monthly_price_micros,
    'providerPriceId', bp.provider_price_id,
    'agreedPriceMicros', COALESCE(p_agreed_price_micros, bp.monthly_price_micros),
    'includedValidations', bp.included_validations,
    'includedCredentials', bp.included_credentials,
    'pricePerValidationMicros', bp.price_per_validation_micros,
    'pricePerCredentialMicros', bp.price_per_credential_micros,
    'maxValidationsPerMonth', bp.max_validations_per_month,
    'maxCredentialsPerMonth', bp.max_credentials_per_month,
    'maxApiKeys', bp.max_api_keys,
    'maxWebhooks', bp.max_webhooks,
    'overageAllowed', bp.overage_allowed,
    'maxOverageUnits', bp.max_overage_units,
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

-- Preenche snapshots de atribuições que tenham snapshot vazio ('{}'), para
-- que o contrato comercial seja completo mesmo em atribuições antigas.
-- Snapshots já preenchidos não são sobrescritos (imutabilidade).
UPDATE tenant_plan_assignment tpa
SET commercial_snapshot = billing_plan_commercial_snapshot(tpa.plan_id, tpa.agreed_price_micros)
WHERE tpa.commercial_snapshot = '{}'::jsonb;

-- Revoga execução pública das funções de migration.
REVOKE ALL ON FUNCTION billing_plan_commercial_snapshot(uuid, bigint) FROM PUBLIC;

COMMENT ON COLUMN billing_plan.overage_allowed IS
  'Indica se o plano permite comercialmente uso excedente de validações. false = não permite; true = permite, sujeito a max_overage_units e configuração do cliente (etapa posterior).';
COMMENT ON COLUMN billing_plan.max_overage_units IS
  'Teto comercial máximo de unidades excedentes adicionais por ciclo. Null = ausência de teto quantitativo (modalidade ilimitada, quando overage_allowed = true). Zero = não permite excedente.';

COMMENT ON FUNCTION billing_plan_commercial_snapshot(uuid, bigint) IS
  'Constrói o commercial_snapshot JSON (versão 1) para um plano, incluindo condições de excedente (overageAllowed, maxOverageUnits).';
