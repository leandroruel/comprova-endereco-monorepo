SET lock_timeout = '5s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '30s';
SET application_name = 'comprova-migrations';

-- Congela o Payment Method da primeira tentativa para que retries da mesma
-- operação enviem exatamente os mesmos parâmetros ao provider.
ALTER TABLE tenant_billing_operation
  ADD COLUMN IF NOT EXISTS provider_payment_method_id text;

COMMENT ON COLUMN tenant_billing_operation.provider_payment_method_id IS
  'Payment Method congelado na reserva; retries não podem alterar esse parâmetro sob a mesma idempotency key.';
