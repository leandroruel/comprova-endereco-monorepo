SET lock_timeout = '5s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '30s';
SET application_name = 'comprova-migrations';

-- Validação separada: NOT VALID já protege INSERT/UPDATE na 0113; aqui apenas
-- o histórico é verificado com SHARE UPDATE EXCLUSIVE, sem bloquear escritas.
ALTER TABLE wallet_ledger
  VALIDATE CONSTRAINT wallet_ledger_reference_type_check;

ALTER TABLE wallet
  VALIDATE CONSTRAINT ck_wallet_available_balance_nonnegative,
  VALIDATE CONSTRAINT ck_wallet_reserved_balance_nonnegative;

CREATE OR REPLACE VIEW wallet_balance AS
SELECT
  w.tenant_id,
  w.available_balance,
  w.reserved_balance,
  (w.available_balance + w.reserved_balance) AS total_balance,
  w.version,
  w.updated_at,
  w.currency
FROM wallet w;

ALTER VIEW wallet_balance SET (security_invoker = true);
REVOKE ALL ON wallet_balance FROM PUBLIC;
GRANT SELECT ON wallet_balance TO app_user;
