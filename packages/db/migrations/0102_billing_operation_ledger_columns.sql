SET lock_timeout = '5s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '30s';
SET application_name = 'comprova-migrations';

-- A 0099 foi enriquecida durante a revisão do PR #99. Bancos que já a tinham
-- aplicado antes dessa revisão não receberam as colunas/constraints novas.
-- Esta migration é incremental e idempotente para esses ambientes.
ALTER TABLE tenant_billing_operation
  ADD COLUMN IF NOT EXISTS failure_class text,
  ADD COLUMN IF NOT EXISTS provider_price_id text,
  ADD COLUMN IF NOT EXISTS provider_trial_days integer;

DO $$
BEGIN
  -- Na 0099 atual o CHECK de valores é inline (sem nome). A verificação por
  -- definição evita duplicá-lo em bancos novos.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'tenant_billing_operation'::regclass
      AND pg_get_constraintdef(oid) ILIKE '%failure_class%pre_provider%uncertain%persistence%'
  ) THEN
    ALTER TABLE tenant_billing_operation
      ADD CONSTRAINT ck_tenant_billing_operation_failure_class_values
      CHECK (failure_class IS NULL OR failure_class IN ('pre_provider', 'uncertain', 'persistence'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_tenant_billing_operation_failure_class') THEN
    ALTER TABLE tenant_billing_operation
      ADD CONSTRAINT ck_tenant_billing_operation_failure_class
      CHECK (
        (status = 'failed' AND failure_class IS NOT NULL)
        OR (status <> 'failed' AND failure_class IS NULL)
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_tenant_billing_operation_persistence_id') THEN
    ALTER TABLE tenant_billing_operation
      ADD CONSTRAINT ck_tenant_billing_operation_persistence_id
      CHECK (failure_class <> 'persistence' OR provider_subscription_id IS NOT NULL);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_tenant_billing_operation_pre_provider_id') THEN
    ALTER TABLE tenant_billing_operation
      ADD CONSTRAINT ck_tenant_billing_operation_pre_provider_id
      CHECK (failure_class <> 'pre_provider' OR provider_subscription_id IS NULL);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_tenant_billing_operation_trial_days') THEN
    ALTER TABLE tenant_billing_operation
      ADD CONSTRAINT ck_tenant_billing_operation_trial_days
      CHECK (provider_trial_days IS NULL OR provider_trial_days >= 0);
  END IF;
END $$;

COMMENT ON COLUMN tenant_billing_operation.failure_class IS
  'pre_provider = falha comprovada antes da assinatura (não bloqueia); uncertain/persistence = resultado externo pendente de retry ou reconciliação.';
COMMENT ON COLUMN tenant_billing_operation.provider_price_id IS
  'Price do provider congelado na reserva para que retries enviem os mesmos termos.';
COMMENT ON COLUMN tenant_billing_operation.provider_trial_days IS
  'Trial em dias congelado na reserva para que retries enviem os mesmos termos.';
