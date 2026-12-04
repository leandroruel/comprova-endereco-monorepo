SET lock_timeout = '5s';
SET statement_timeout = '0';
SET idle_in_transaction_session_timeout = '30s';
SET application_name = 'comprova-migrations';

-- Validação separada da 0100: após o commit da ADD CONSTRAINT, este scan usa
-- SHARE UPDATE EXCLUSIVE e não bloqueia leituras da tabela tenant.
ALTER TABLE tenant
  VALIDATE CONSTRAINT ck_tenant_onboarding_step;
