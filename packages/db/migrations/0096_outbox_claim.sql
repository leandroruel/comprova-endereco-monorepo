SET lock_timeout = '5s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '30s';
SET application_name = 'comprova-migrations';

-- ============================================================================
-- 0096 — Claim durável na outbox para consumidores concorrentes
-- ============================================================================
-- O consumidor interno (`holder_submission.processing_requested`) precisa de
-- um claim atômico e durável: dois workers não podem processar o mesmo evento
-- simultaneamente, e um claim abandonado por queda do processo precisa ser
-- recuperável após expiração.
--
-- `FOR UPDATE SKIP LOCKED` sozinho não basta: os locks duram apenas a
-- transação de seleção. O claim persiste em colunas próprias, e a recuperação
-- usa expiração (`claimed_at` mais antigo que o intervalo de stale).
--
-- `claimed_by` identifica o worker (hostname/pid) para diagnóstico; não é
-- FK para tabela de roles.

ALTER TABLE outbox
  ADD COLUMN IF NOT EXISTS claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS claimed_by text;
