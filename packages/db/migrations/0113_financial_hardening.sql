SET lock_timeout = '5s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '30s';
SET application_name = 'comprova-migrations';

-- ============================================================================
-- 0113 — Fencing de tentativas, autorizações e moeda da wallet
-- ============================================================================
-- Aditivo. Preserva reservas e ledger existentes. Cada reabertura recebe uma
-- nova autorização e uma nova referência de wallet; operações antigas continuam
-- imutáveis. A validação pesada da constraint fica para a migration 0114.
-- ============================================================================

ALTER TABLE wallet ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'BRL';
ALTER TABLE wallet_ledger ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'BRL';

ALTER TABLE wallet
  ADD CONSTRAINT ck_wallet_available_balance_nonnegative
    CHECK (available_balance >= 0) NOT VALID,
  ADD CONSTRAINT ck_wallet_reserved_balance_nonnegative
    CHECK (reserved_balance >= 0) NOT VALID;

ALTER TABLE tenant_consumption_reservation
  ADD COLUMN IF NOT EXISTS authorization_id uuid,
  ADD COLUMN IF NOT EXISTS attempt_id uuid,
  ADD COLUMN IF NOT EXISTS attempt_expires_at timestamptz;

UPDATE tenant_consumption_reservation
SET authorization_id = gen_random_uuid()
WHERE authorization_id IS NULL;

ALTER TABLE tenant_consumption_reservation
  ALTER COLUMN authorization_id SET NOT NULL,
  ALTER COLUMN authorization_id SET DEFAULT gen_random_uuid();

ALTER TABLE tenant_consumption_financial_op
  ADD COLUMN IF NOT EXISTS authorization_id uuid,
  ADD COLUMN IF NOT EXISTS wallet_reference_id uuid;

UPDATE tenant_consumption_financial_op op
SET authorization_id = r.authorization_id,
    wallet_reference_id = op.reservation_id
FROM tenant_consumption_reservation r
WHERE r.reservation_id = op.reservation_id
  AND (op.authorization_id IS NULL OR op.wallet_reference_id IS NULL);

ALTER TABLE tenant_consumption_financial_op
  ALTER COLUMN authorization_id SET NOT NULL,
  ALTER COLUMN wallet_reference_id SET NOT NULL,
  ALTER COLUMN bucket SET DEFAULT 'overage';

ALTER TABLE tenant_consumption_financial_op
  DROP CONSTRAINT IF EXISTS uq_tenant_consumption_financial_op_reservation;

ALTER TABLE tenant_consumption_financial_op
  ADD CONSTRAINT uq_tenant_consumption_financial_op_authorization
    UNIQUE (tenant_id, reservation_id, authorization_id),
  ADD CONSTRAINT uq_tenant_consumption_financial_op_wallet_reference
    UNIQUE (tenant_id, wallet_reference_id);

CREATE INDEX IF NOT EXISTS idx_consumption_reservation_attempt
  ON tenant_consumption_reservation (tenant_id, status, attempt_expires_at)
  WHERE status = 'reserved';
CREATE INDEX IF NOT EXISTS idx_consumption_financial_op_repair
  ON tenant_consumption_financial_op (tenant_id, status, authorization_id);

-- Recria a lista sem exigir validação imediata do histórico. Nenhum valor novo
-- inválido é aceito: o CHECK continua valendo para INSERT/UPDATE desde já.
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'wallet_ledger'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%reference_type%'
  LOOP
    EXECUTE format('ALTER TABLE wallet_ledger DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE wallet_ledger
  ADD CONSTRAINT wallet_ledger_reference_type_check
  CHECK (reference_type IN (
    'validation', 'credential', 'payment', 'adjustment', 'refund',
    'reservation', 'plan', 'consumption_reservation'
  )) NOT VALID;

COMMENT ON COLUMN tenant_consumption_reservation.authorization_id IS
  'Autorização lógica atual. Reabrir uma reserva cria uma nova autorização.';
COMMENT ON COLUMN tenant_consumption_reservation.attempt_id IS
  'Fencing token da tentativa proprietária que pode confirmar/liberar.';
COMMENT ON COLUMN tenant_consumption_financial_op.wallet_reference_id IS
  'Referência única da autorização no wallet/ledger; não é compartilhada entre reaberturas.';
COMMENT ON COLUMN wallet.currency IS
  'Moeda única dos saldos da wallet. Operações em outra moeda são rejeitadas.';

-- ============================================================================
-- Funções com ordem de lock tenant -> wallet -> ledger e validação de moeda
-- ============================================================================
CREATE OR REPLACE FUNCTION wallet_reserve_consumption(
  p_tenant_id uuid,
  p_amount_micros bigint,
  p_wallet_reference_id uuid,
  p_actor text,
  p_reason text,
  p_idempotency_key text,
  p_metadata jsonb,
  p_currency text
) RETURNS TABLE (
  status text,
  entry_id bigint,
  available_balance_micros bigint,
  reserved_balance_micros bigint,
  reason text
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_entry_id bigint;
  v_available bigint;
  v_reserved bigint;
  v_last_type text;
  v_last_amount bigint;
  v_currency text;
  v_existing_currency text;
  v_existing_type text;
  v_existing_reference_type text;
  v_existing_reference_id uuid;
  v_existing_amount bigint;
BEGIN
  IF p_tenant_id IS DISTINCT FROM app_tenant_id() THEN
    RAISE EXCEPTION 'tenant mismatch';
  END IF;

  IF p_amount_micros <= 0 THEN
    RAISE EXCEPTION 'amount_micros must be positive';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant_id::text, 0));

  LOCK TABLE wallet IN ROW EXCLUSIVE MODE;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT wl.entry_id, w.available_balance, w.reserved_balance, wl.currency,
           wl.entry_type, wl.reference_type, wl.reference_id, wl.amount_micros
    INTO v_entry_id, v_available, v_reserved, v_existing_currency,
         v_existing_type, v_existing_reference_type, v_existing_reference_id, v_existing_amount
    FROM wallet_ledger wl
    JOIN wallet w ON w.tenant_id = wl.tenant_id
    WHERE wl.tenant_id = p_tenant_id
      AND wl.idempotency_key = p_idempotency_key
    LIMIT 1;

    IF FOUND THEN
      IF v_existing_type <> 'reservation'
        OR v_existing_reference_type <> 'consumption_reservation'
        OR v_existing_reference_id <> p_wallet_reference_id
        OR v_existing_amount <> p_amount_micros
        OR v_existing_currency IS DISTINCT FROM p_currency THEN
        RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'idempotency_mismatch'::text;
        RETURN;
      END IF;
      IF v_existing_currency IS DISTINCT FROM p_currency THEN
        RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'currency_mismatch'::text;
        RETURN;
      END IF;
      RETURN QUERY SELECT 'replayed'::text, v_entry_id, v_available, v_reserved, NULL::text;
      RETURN;
    END IF;
  END IF;

  SELECT w.available_balance, w.reserved_balance, w.currency
  INTO v_available, v_reserved, v_currency
  FROM wallet w
  WHERE w.tenant_id = p_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, NULL::bigint, NULL::bigint, 'no_wallet'::text;
    RETURN;
  END IF;

  -- Última movimentação desta reserva no ledger. Uma reserva ativa já
  -- existente é replay; uma captura impede nova reserva; uma liberação
  -- permite reabrir (a chave de idempotência usa o número da tentativa).
  IF v_currency <> p_currency THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'currency_mismatch'::text;
    RETURN;
  END IF;

  SELECT wl.entry_type, wl.amount_micros
  INTO v_last_type, v_last_amount
  FROM wallet_ledger wl
  WHERE wl.tenant_id = p_tenant_id
    AND wl.reference_type = 'consumption_reservation'
    AND wl.reference_id = p_wallet_reference_id
  ORDER BY wl.entry_id DESC
  LIMIT 1;

  IF FOUND THEN
    IF v_last_type = 'reservation' THEN
      RETURN QUERY SELECT 'replayed'::text, NULL::bigint, v_available, v_reserved, NULL::text;
      RETURN;
    END IF;
    IF v_last_type = 'debit' THEN
      RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'already_captured'::text;
      RETURN;
    END IF;
  END IF;

  IF v_available < p_amount_micros THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'insufficient_balance'::text;
    RETURN;
  END IF;

  v_available := v_available - p_amount_micros;
  v_reserved := v_reserved + p_amount_micros;

  UPDATE wallet
  SET available_balance = v_available,
      reserved_balance = v_reserved,
      version = version + 1,
      updated_at = now()
  WHERE tenant_id = p_tenant_id;

  INSERT INTO wallet_ledger (
    tenant_id, entry_type, amount_micros,
    balance_after_micros, reserved_after_micros,
    reference_type, reference_id, currency,
    idempotency_key, actor, reason, metadata
  ) VALUES (
    p_tenant_id, 'reservation', p_amount_micros,
    v_available, v_reserved,
    'consumption_reservation', p_wallet_reference_id,
    p_currency, p_idempotency_key, p_actor, p_reason, COALESCE(p_metadata, '{}')
  )
  RETURNING wallet_ledger.entry_id INTO v_entry_id;

  RETURN QUERY SELECT 'reserved'::text, v_entry_id, v_available, v_reserved, NULL::text;
END $$;

CREATE OR REPLACE FUNCTION wallet_reserve_consumption(
  p_tenant_id uuid,
  p_amount_micros bigint,
  p_reservation_id uuid,
  p_actor text,
  p_reason text,
  p_idempotency_key text,
  p_metadata jsonb DEFAULT '{}'

) RETURNS TABLE (
  status text,
  entry_id bigint,
  available_balance_micros bigint,
  reserved_balance_micros bigint,
  reason text
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  RETURN QUERY SELECT * FROM wallet_reserve_consumption(p_tenant_id, p_amount_micros, p_reservation_id, p_actor, p_reason, p_idempotency_key, p_metadata, 'BRL');
END $$;

CREATE OR REPLACE FUNCTION wallet_capture_consumption(
  p_tenant_id uuid,
  p_amount_micros bigint,
  p_wallet_reference_id uuid,
  p_actor text,
  p_reason text,
  p_idempotency_key text,
  p_metadata jsonb,
  p_currency text
) RETURNS TABLE (
  status text,
  entry_id bigint,
  available_balance_micros bigint,
  reserved_balance_micros bigint,
  reason text
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_entry_id bigint;
  v_available bigint;
  v_reserved bigint;
  v_last_type text;
  v_last_amount bigint;
  v_currency text;
  v_existing_currency text;
  v_existing_type text;
  v_existing_reference_type text;
  v_existing_reference_id uuid;
  v_existing_amount bigint;
BEGIN
  IF p_tenant_id IS DISTINCT FROM app_tenant_id() THEN
    RAISE EXCEPTION 'tenant mismatch';
  END IF;

  IF p_amount_micros <= 0 THEN
    RAISE EXCEPTION 'amount_micros must be positive';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant_id::text, 0));

  LOCK TABLE wallet IN ROW EXCLUSIVE MODE;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT wl.entry_id, w.available_balance, w.reserved_balance, wl.currency,
           wl.entry_type, wl.reference_type, wl.reference_id, wl.amount_micros
    INTO v_entry_id, v_available, v_reserved, v_existing_currency,
         v_existing_type, v_existing_reference_type, v_existing_reference_id, v_existing_amount
    FROM wallet_ledger wl
    JOIN wallet w ON w.tenant_id = wl.tenant_id
    WHERE wl.tenant_id = p_tenant_id
      AND wl.idempotency_key = p_idempotency_key
    LIMIT 1;

    IF FOUND THEN
      IF v_existing_type <> 'debit'
        OR v_existing_reference_type <> 'consumption_reservation'
        OR v_existing_reference_id <> p_wallet_reference_id
        OR v_existing_amount <> p_amount_micros
        OR v_existing_currency IS DISTINCT FROM p_currency THEN
        RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'idempotency_mismatch'::text;
        RETURN;
      END IF;
      IF v_existing_currency IS DISTINCT FROM p_currency THEN
        RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'currency_mismatch'::text;
        RETURN;
      END IF;
      RETURN QUERY SELECT 'replayed'::text, v_entry_id, v_available, v_reserved, NULL::text;
      RETURN;
    END IF;
  END IF;

  SELECT w.available_balance, w.reserved_balance, w.currency
  INTO v_available, v_reserved, v_currency
  FROM wallet w
  WHERE w.tenant_id = p_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, NULL::bigint, NULL::bigint, 'no_wallet'::text;
    RETURN;
  END IF;

  IF v_currency <> p_currency THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'currency_mismatch'::text;
    RETURN;
  END IF;

  SELECT wl.entry_type, wl.amount_micros
  INTO v_last_type, v_last_amount
  FROM wallet_ledger wl
  WHERE wl.tenant_id = p_tenant_id
    AND wl.reference_type = 'consumption_reservation'
    AND wl.reference_id = p_wallet_reference_id
  ORDER BY wl.entry_id DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'not_reserved'::text;
    RETURN;
  END IF;

  IF v_last_type = 'debit' THEN
    -- Captura já registrada para esta reserva (mesmo referência, chave
    -- diferente em retry/reconciliação): replay lógico, sem novo débito.
    SELECT wl.entry_id INTO v_entry_id
    FROM wallet_ledger wl
    WHERE wl.tenant_id = p_tenant_id
      AND wl.reference_type = 'consumption_reservation'
      AND wl.reference_id = p_wallet_reference_id
      AND wl.entry_type = 'debit'
    ORDER BY wl.entry_id DESC
    LIMIT 1;
    RETURN QUERY SELECT 'replayed'::text, v_entry_id, v_available, v_reserved, NULL::text;
    RETURN;
  END IF;

  IF v_last_type <> 'reservation' THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'not_reserved'::text;
    RETURN;
  END IF;

  IF v_last_amount <> p_amount_micros THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'amount_mismatch'::text;
    RETURN;
  END IF;

  IF v_reserved < p_amount_micros THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'insufficient_reserved'::text;
    RETURN;
  END IF;

  -- Captura: o valor sai do reservado e NÃO altera o disponível (já foi
  -- reduzido no momento da reserva). O total do wallet diminui pelo valor.
  v_reserved := v_reserved - p_amount_micros;

  UPDATE wallet
  SET reserved_balance = v_reserved,
      version = version + 1,
      updated_at = now()
  WHERE tenant_id = p_tenant_id;

  INSERT INTO wallet_ledger (
    tenant_id, entry_type, amount_micros,
    balance_after_micros, reserved_after_micros,
    reference_type, reference_id, currency,
    idempotency_key, actor, reason, metadata
  ) VALUES (
    p_tenant_id, 'debit', p_amount_micros,
    v_available, v_reserved,
    'consumption_reservation', p_wallet_reference_id,
    p_currency, p_idempotency_key, p_actor, p_reason, COALESCE(p_metadata, '{}')
  )
  RETURNING wallet_ledger.entry_id INTO v_entry_id;

  RETURN QUERY SELECT 'captured'::text, v_entry_id, v_available, v_reserved, NULL::text;
END $$;

CREATE OR REPLACE FUNCTION wallet_capture_consumption(
  p_tenant_id uuid,
  p_amount_micros bigint,
  p_reservation_id uuid,
  p_actor text,
  p_reason text,
  p_idempotency_key text,
  p_metadata jsonb DEFAULT '{}'

) RETURNS TABLE (
  status text,
  entry_id bigint,
  available_balance_micros bigint,
  reserved_balance_micros bigint,
  reason text
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  RETURN QUERY SELECT * FROM wallet_capture_consumption(p_tenant_id, p_amount_micros, p_reservation_id, p_actor, p_reason, p_idempotency_key, p_metadata, 'BRL');
END $$;

CREATE OR REPLACE FUNCTION wallet_release_consumption(
  p_tenant_id uuid,
  p_amount_micros bigint,
  p_wallet_reference_id uuid,
  p_actor text,
  p_reason text,
  p_idempotency_key text,
  p_metadata jsonb,
  p_currency text
) RETURNS TABLE (
  status text,
  entry_id bigint,
  available_balance_micros bigint,
  reserved_balance_micros bigint,
  reason text
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_entry_id bigint;
  v_available bigint;
  v_reserved bigint;
  v_last_type text;
  v_last_amount bigint;
  v_currency text;
  v_existing_currency text;
  v_existing_type text;
  v_existing_reference_type text;
  v_existing_reference_id uuid;
  v_existing_amount bigint;
BEGIN
  IF p_tenant_id IS DISTINCT FROM app_tenant_id() THEN
    RAISE EXCEPTION 'tenant mismatch';
  END IF;

  IF p_amount_micros <= 0 THEN
    RAISE EXCEPTION 'amount_micros must be positive';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant_id::text, 0));

  LOCK TABLE wallet IN ROW EXCLUSIVE MODE;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT wl.entry_id, w.available_balance, w.reserved_balance, wl.currency,
           wl.entry_type, wl.reference_type, wl.reference_id, wl.amount_micros
    INTO v_entry_id, v_available, v_reserved, v_existing_currency,
         v_existing_type, v_existing_reference_type, v_existing_reference_id, v_existing_amount
    FROM wallet_ledger wl
    JOIN wallet w ON w.tenant_id = wl.tenant_id
    WHERE wl.tenant_id = p_tenant_id
      AND wl.idempotency_key = p_idempotency_key
    LIMIT 1;

    IF FOUND THEN
      IF v_existing_type <> 'release'
        OR v_existing_reference_type <> 'consumption_reservation'
        OR v_existing_reference_id <> p_wallet_reference_id
        OR v_existing_amount <> p_amount_micros
        OR v_existing_currency IS DISTINCT FROM p_currency THEN
        RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'idempotency_mismatch'::text;
        RETURN;
      END IF;
      IF v_existing_currency IS DISTINCT FROM p_currency THEN
        RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'currency_mismatch'::text;
        RETURN;
      END IF;
      RETURN QUERY SELECT 'replayed'::text, v_entry_id, v_available, v_reserved, NULL::text;
      RETURN;
    END IF;
  END IF;

  SELECT w.available_balance, w.reserved_balance, w.currency
  INTO v_available, v_reserved, v_currency
  FROM wallet w
  WHERE w.tenant_id = p_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, NULL::bigint, NULL::bigint, 'no_wallet'::text;
    RETURN;
  END IF;

  IF v_currency <> p_currency THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'currency_mismatch'::text;
    RETURN;
  END IF;

  SELECT wl.entry_type, wl.amount_micros
  INTO v_last_type, v_last_amount
  FROM wallet_ledger wl
  WHERE wl.tenant_id = p_tenant_id
    AND wl.reference_type = 'consumption_reservation'
    AND wl.reference_id = p_wallet_reference_id
  ORDER BY wl.entry_id DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'not_reserved'::text;
    RETURN;
  END IF;

  IF v_last_type = 'release' THEN
    SELECT wl.entry_id INTO v_entry_id
    FROM wallet_ledger wl
    WHERE wl.tenant_id = p_tenant_id
      AND wl.reference_type = 'consumption_reservation'
      AND wl.reference_id = p_wallet_reference_id
      AND wl.entry_type = 'release'
    ORDER BY wl.entry_id DESC
    LIMIT 1;
    RETURN QUERY SELECT 'replayed'::text, v_entry_id, v_available, v_reserved, NULL::text;
    RETURN;
  END IF;

  IF v_last_type = 'debit' THEN
    -- Nunca liberar uma operação já capturada.
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'already_captured'::text;
    RETURN;
  END IF;

  IF v_last_type <> 'reservation' THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'not_reserved'::text;
    RETURN;
  END IF;

  IF v_last_amount <> p_amount_micros THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'amount_mismatch'::text;
    RETURN;
  END IF;

  IF v_reserved < p_amount_micros THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'insufficient_reserved'::text;
    RETURN;
  END IF;

  v_available := v_available + p_amount_micros;
  v_reserved := v_reserved - p_amount_micros;

  UPDATE wallet
  SET available_balance = v_available,
      reserved_balance = v_reserved,
      version = version + 1,
      updated_at = now()
  WHERE tenant_id = p_tenant_id;

  INSERT INTO wallet_ledger (
    tenant_id, entry_type, amount_micros,
    balance_after_micros, reserved_after_micros,
    reference_type, reference_id, currency,
    idempotency_key, actor, reason, metadata
  ) VALUES (
    p_tenant_id, 'release', p_amount_micros,
    v_available, v_reserved,
    'consumption_reservation', p_wallet_reference_id,
    p_currency, p_idempotency_key, p_actor, p_reason, COALESCE(p_metadata, '{}')
  )
  RETURNING wallet_ledger.entry_id INTO v_entry_id;

  RETURN QUERY SELECT 'released'::text, v_entry_id, v_available, v_reserved, NULL::text;
END $$;

CREATE OR REPLACE FUNCTION wallet_release_consumption(
  p_tenant_id uuid,
  p_amount_micros bigint,
  p_reservation_id uuid,
  p_actor text,
  p_reason text,
  p_idempotency_key text,
  p_metadata jsonb DEFAULT '{}'

) RETURNS TABLE (
  status text,
  entry_id bigint,
  available_balance_micros bigint,
  reserved_balance_micros bigint,
  reason text
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  RETURN QUERY SELECT * FROM wallet_release_consumption(p_tenant_id, p_amount_micros, p_reservation_id, p_actor, p_reason, p_idempotency_key, p_metadata, 'BRL');
END $$;

CREATE OR REPLACE FUNCTION wallet_admin_adjust(
  p_tenant_id uuid,
  p_amount_micros bigint,
  p_reference_id uuid,
  p_actor text,
  p_reason text,
  p_idempotency_key text,
  p_metadata jsonb,
  p_currency text
) RETURNS TABLE (
  status text,
  entry_id bigint,
  available_balance_micros bigint,
  reserved_balance_micros bigint,
  reason text
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_entry_id bigint;
  v_available bigint;
  v_reserved bigint;
  v_entry_type text;
  v_existing_amount bigint;
  v_existing_reason text;
  v_existing_action text;
  v_existing_type text;
  v_existing_currency text;
  v_currency text;
  v_idem_available bigint;
  v_idem_reserved bigint;
BEGIN
  IF p_tenant_id IS DISTINCT FROM app_tenant_id() THEN
    RAISE EXCEPTION 'tenant mismatch';
  END IF;

  IF p_amount_micros = 0 THEN
    RAISE EXCEPTION 'amount_micros cannot be zero';
  END IF;

  IF p_actor IS NULL OR btrim(p_actor) = '' THEN
    RAISE EXCEPTION 'actor is required';
  END IF;

  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'reason is required';
  END IF;

  v_entry_type := CASE WHEN p_amount_micros > 0 THEN 'credit' ELSE 'adjustment' END;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant_id::text, 0));

  LOCK TABLE wallet IN ROW EXCLUSIVE MODE;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT wl.entry_id, w.available_balance, w.reserved_balance,
           wl.amount_micros, wl.reason, wl.metadata->>'action', wl.entry_type, wl.currency
    INTO v_entry_id, v_available, v_reserved,
         v_existing_amount, v_existing_reason, v_existing_action, v_existing_type, v_existing_currency
    FROM wallet_ledger wl
    JOIN wallet w ON w.tenant_id = wl.tenant_id
    WHERE wl.tenant_id = p_tenant_id
      AND wl.idempotency_key = p_idempotency_key
    LIMIT 1;

    IF FOUND THEN
      IF v_existing_amount <> abs(p_amount_micros)
        OR v_existing_reason IS DISTINCT FROM p_reason
        OR v_existing_action IS DISTINCT FROM p_metadata->>'action'
        OR v_existing_type IS DISTINCT FROM v_entry_type
        OR v_existing_currency IS DISTINCT FROM p_currency THEN
        RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'idempotency_mismatch'::text;
        RETURN;
      END IF;
      RETURN QUERY SELECT 'replayed'::text, v_entry_id, v_available, v_reserved, NULL::text;
      RETURN;
    END IF;
  END IF;

  -- O primeiro crédito administrativo inicializa a wallet zerada. Ajustes
  -- negativos nunca criam wallet nem permitem saldo negativo.
  IF p_amount_micros > 0 THEN
    INSERT INTO wallet (tenant_id, available_balance, reserved_balance, version, currency)
    VALUES (p_tenant_id, 0, 0, 1, p_currency)
    ON CONFLICT (tenant_id) DO NOTHING;
  END IF;

  SELECT w.available_balance, w.reserved_balance, w.currency
  INTO v_available, v_reserved, v_currency
  FROM wallet w
  WHERE w.tenant_id = p_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, NULL::bigint, NULL::bigint, 'no_wallet'::text;
    RETURN;
  END IF;

  IF v_currency <> p_currency THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'currency_mismatch'::text;
    RETURN;
  END IF;

  -- Revalidação obrigatória após o lock da wallet.
  IF p_idempotency_key IS NOT NULL THEN
    SELECT wl.entry_id, w.available_balance, w.reserved_balance,
           wl.amount_micros, wl.reason, wl.metadata->>'action', wl.entry_type, wl.currency
    INTO v_entry_id, v_idem_available, v_idem_reserved,
         v_existing_amount, v_existing_reason, v_existing_action, v_existing_type, v_existing_currency
    FROM wallet_ledger wl
    JOIN wallet w ON w.tenant_id = wl.tenant_id
    WHERE wl.tenant_id = p_tenant_id AND wl.idempotency_key = p_idempotency_key
    LIMIT 1;
    IF FOUND THEN
      IF v_existing_amount <> abs(p_amount_micros)
        OR v_existing_reason IS DISTINCT FROM p_reason
        OR v_existing_action IS DISTINCT FROM p_metadata->>'action'
        OR v_existing_type IS DISTINCT FROM v_entry_type
        OR v_existing_currency IS DISTINCT FROM p_currency THEN
        RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'idempotency_mismatch'::text;
        RETURN;
      END IF;
      RETURN QUERY SELECT 'replayed'::text, v_entry_id, v_available, v_reserved, NULL::text;
      RETURN;
    END IF;
  END IF;

  IF p_amount_micros < 0 AND v_available < abs(p_amount_micros) THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'insufficient_balance'::text;
    RETURN;
  END IF;

  -- O saldo TOTAL (disponível + reservado) também precisa caber em bigint:
  -- a leitura do saldo soma as duas parcelas, e a liberação de uma reserva
  -- devolve o valor ao disponível. A checagem usa numeric para não estourar
  -- na própria comparação.
  IF p_amount_micros > 0
    AND (v_available::numeric + v_reserved::numeric + p_amount_micros::numeric) > 9223372036854775807::numeric THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'balance_overflow'::text;
    RETURN;
  END IF;

  v_available := v_available + p_amount_micros;

  UPDATE wallet
  SET available_balance = v_available,
      version = version + 1,
      updated_at = now()
  WHERE tenant_id = p_tenant_id;

  INSERT INTO wallet_ledger (
    tenant_id, entry_type, amount_micros,
    balance_after_micros, reserved_after_micros,
    reference_type, reference_id, currency,
    idempotency_key, actor, reason, metadata
  ) VALUES (
    p_tenant_id, v_entry_type, abs(p_amount_micros),
    v_available, v_reserved,
    'adjustment', p_reference_id,
    p_currency, p_idempotency_key, p_actor, p_reason, COALESCE(p_metadata, '{}')
  )
  RETURNING wallet_ledger.entry_id INTO v_entry_id;

  RETURN QUERY SELECT 'adjusted'::text, v_entry_id, v_available, v_reserved, NULL::text;
END $$;

CREATE OR REPLACE FUNCTION wallet_admin_adjust(
  p_tenant_id uuid,
  p_amount_micros bigint,
  p_reference_id uuid,
  p_actor text,
  p_reason text,
  p_idempotency_key text,
  p_metadata jsonb DEFAULT '{}'

) RETURNS TABLE (
  status text,
  entry_id bigint,
  available_balance_micros bigint,
  reserved_balance_micros bigint,
  reason text
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  RETURN QUERY SELECT * FROM wallet_admin_adjust(p_tenant_id, p_amount_micros, p_reference_id, p_actor, p_reason, p_idempotency_key, p_metadata, 'BRL');
END $$;

CREATE OR REPLACE FUNCTION wallet_credit(
  p_tenant_id uuid,
  p_amount_micros bigint,
  p_reference_type text,
  p_reference_id uuid,
  p_actor text,
  p_reason text,
  p_idempotency_key text,
  p_metadata jsonb,
  p_currency text
) RETURNS TABLE (
  entry_id bigint,
  available_balance_micros bigint,
  reserved_balance_micros bigint
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_entry_id bigint;
  v_available bigint;
  v_reserved bigint;
  v_currency text;
  v_existing_currency text;
  v_existing_type text;
  v_existing_reference_type text;
  v_existing_reference_id uuid;
  v_existing_amount bigint;
  v_idem_available bigint;
  v_idem_reserved bigint;
BEGIN

  IF p_tenant_id IS DISTINCT FROM app_tenant_id() THEN
    RAISE EXCEPTION 'tenant mismatch: function called for tenant % but session is %', p_tenant_id, app_tenant_id();
  END IF;

  IF p_amount_micros <= 0 THEN
    RAISE EXCEPTION 'amount_micros must be positive';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant_id::text, 0));

  LOCK TABLE wallet IN ROW EXCLUSIVE MODE;

  INSERT INTO wallet (tenant_id, available_balance, reserved_balance, version, currency)
  VALUES (p_tenant_id, 0, 0, 1, p_currency)
  ON CONFLICT (tenant_id) DO NOTHING;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT wl.entry_id, w.available_balance, w.reserved_balance, wl.currency,
           wl.entry_type, wl.reference_type, wl.reference_id, wl.amount_micros
    INTO v_entry_id, v_available, v_reserved, v_existing_currency,
         v_existing_type, v_existing_reference_type, v_existing_reference_id, v_existing_amount
    FROM wallet_ledger wl
    JOIN wallet w ON w.tenant_id = wl.tenant_id
    WHERE wl.tenant_id = p_tenant_id
      AND wl.idempotency_key = p_idempotency_key
    LIMIT 1;

    IF FOUND THEN
      IF v_existing_type <> 'credit'
        OR v_existing_reference_type IS DISTINCT FROM p_reference_type
        OR v_existing_reference_id IS DISTINCT FROM p_reference_id
        OR v_existing_amount <> p_amount_micros
        OR v_existing_currency IS DISTINCT FROM p_currency THEN
        RAISE EXCEPTION 'idempotency mismatch';
      END IF;
      IF v_existing_currency IS DISTINCT FROM p_currency THEN
        RAISE EXCEPTION 'idempotency mismatch: currency';
      END IF;
      RETURN QUERY SELECT v_entry_id, v_available, v_reserved;
      RETURN;
    END IF;
  END IF;

  SELECT w.available_balance, w.reserved_balance, w.currency
  INTO v_available, v_reserved, v_currency
  FROM wallet w
  WHERE w.tenant_id = p_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'wallet row not found after credit initialization: %', p_tenant_id;
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT wl.entry_id, w.available_balance, w.reserved_balance, wl.currency,
           wl.entry_type, wl.reference_type, wl.reference_id, wl.amount_micros
    INTO v_entry_id, v_idem_available, v_idem_reserved, v_existing_currency,
         v_existing_type, v_existing_reference_type, v_existing_reference_id, v_existing_amount
    FROM wallet_ledger wl
    JOIN wallet w ON w.tenant_id = wl.tenant_id
    WHERE wl.tenant_id = p_tenant_id AND wl.idempotency_key = p_idempotency_key
    LIMIT 1;
    IF FOUND THEN
      IF v_existing_type <> 'credit'
        OR v_existing_reference_type IS DISTINCT FROM p_reference_type
        OR v_existing_reference_id IS DISTINCT FROM p_reference_id
        OR v_existing_amount <> p_amount_micros
        OR v_existing_currency IS DISTINCT FROM p_currency THEN
        RAISE EXCEPTION 'idempotency mismatch';
      END IF;
      IF v_existing_currency IS DISTINCT FROM p_currency THEN
        RAISE EXCEPTION 'idempotency mismatch: currency';
      END IF;
      RETURN QUERY SELECT v_entry_id, v_available, v_reserved;
      RETURN;
    END IF;
  END IF;

  IF v_currency <> p_currency THEN
    RAISE EXCEPTION 'wallet currency mismatch: wallet %, operation %', v_currency, p_currency;
  END IF;

  -- Mesmo limite do ajuste administrativo: disponível + reservado + crédito.
  IF (v_available::numeric + v_reserved::numeric + p_amount_micros::numeric) > 9223372036854775807::numeric THEN
    RAISE EXCEPTION 'wallet balance overflow';
  END IF;

  v_available := v_available + p_amount_micros;

  UPDATE wallet
  SET available_balance = v_available,
      version = version + 1,
      updated_at = now()
  WHERE tenant_id = p_tenant_id;

  INSERT INTO wallet_ledger (
    tenant_id, entry_type, amount_micros,
    balance_after_micros, reserved_after_micros,
    reference_type, reference_id, currency,
    idempotency_key, actor, reason, metadata
  ) VALUES (
    p_tenant_id, 'credit', p_amount_micros,
    v_available, v_reserved,
    p_reference_type, p_reference_id,
    p_currency, p_idempotency_key, p_actor, p_reason, COALESCE(p_metadata, '{}')
  )
  RETURNING wallet_ledger.entry_id, wallet_ledger.balance_after_micros, wallet_ledger.reserved_after_micros
  INTO v_entry_id, v_available, v_reserved;

  RETURN QUERY SELECT v_entry_id, v_available, v_reserved;
END $$;

CREATE OR REPLACE FUNCTION wallet_credit(
  p_tenant_id uuid,
  p_amount_micros bigint,
  p_reference_type text,
  p_reference_id uuid,
  p_actor text,
  p_reason text,
  p_idempotency_key text DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'
) RETURNS TABLE (
  entry_id bigint,
  available_balance_micros bigint,
  reserved_balance_micros bigint
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  RETURN QUERY SELECT * FROM wallet_credit(p_tenant_id, p_amount_micros, p_reference_type, p_reference_id, p_actor, p_reason, p_idempotency_key, p_metadata, 'BRL');
END $$;

CREATE OR REPLACE FUNCTION wallet_debit(
  p_tenant_id uuid,
  p_amount_micros bigint,
  p_reference_type text,
  p_reference_id uuid,
  p_actor text,
  p_reason text,
  p_idempotency_key text DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'
) RETURNS TABLE (
  status text,
  entry_id bigint,
  available_balance_micros bigint,
  reserved_balance_micros bigint,
  reason text
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_entry_id bigint;
  v_available bigint;
  v_reserved bigint;
  v_currency text;
  v_existing_type text;
  v_existing_reference_type text;
  v_existing_reference_id uuid;
  v_existing_amount bigint;
BEGIN

  IF p_tenant_id IS DISTINCT FROM app_tenant_id() THEN
    RAISE EXCEPTION 'tenant mismatch: function called for tenant % but session is %', p_tenant_id, app_tenant_id();
  END IF;

  IF p_amount_micros <= 0 THEN
    RAISE EXCEPTION 'amount_micros must be positive';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant_id::text, 0));

  LOCK TABLE wallet IN ROW EXCLUSIVE MODE;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT wl.entry_id, w.available_balance, w.reserved_balance,
           wl.entry_type, wl.reference_type, wl.reference_id, wl.amount_micros, wl.currency
    INTO v_entry_id, v_available, v_reserved, v_existing_type, v_existing_reference_type, v_existing_reference_id, v_existing_amount
    FROM wallet_ledger wl
    JOIN wallet w ON w.tenant_id = wl.tenant_id
    WHERE wl.tenant_id = p_tenant_id
      AND wl.idempotency_key = p_idempotency_key
    LIMIT 1;

    IF FOUND THEN
      IF v_existing_type <> 'debit'
        OR v_existing_reference_type IS DISTINCT FROM p_reference_type
        OR v_existing_reference_id IS DISTINCT FROM p_reference_id
        OR v_existing_amount <> p_amount_micros THEN
        RAISE EXCEPTION 'idempotency mismatch';
      END IF;
      RETURN QUERY SELECT 'replayed', v_entry_id, v_available, v_reserved, NULL;
      RETURN;
    END IF;
  END IF;

  SELECT w.available_balance, w.reserved_balance, w.currency
  INTO v_available, v_reserved, v_currency
  FROM wallet w
  WHERE w.tenant_id = p_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'skipped', NULL::bigint, NULL::bigint, NULL::bigint, 'no_wallet';
    RETURN;
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT wl.entry_id, w.available_balance, w.reserved_balance
    INTO v_entry_id, v_available, v_reserved
    FROM wallet_ledger wl
    JOIN wallet w ON w.tenant_id = wl.tenant_id
    WHERE wl.tenant_id = p_tenant_id
      AND wl.idempotency_key = p_idempotency_key
    LIMIT 1;

    IF FOUND THEN
      RETURN QUERY SELECT 'replayed', v_entry_id, v_available, v_reserved, NULL;
      RETURN;
    END IF;
  END IF;

  IF v_available < p_amount_micros THEN
    RETURN QUERY SELECT 'skipped', NULL::bigint, NULL::bigint, NULL::bigint, 'insufficient_balance';
    RETURN;
  END IF;

  IF v_currency <> 'BRL' THEN
    RAISE EXCEPTION 'wallet currency mismatch: wallet %, operation BRL', v_currency;
  END IF;

  v_available := v_available - p_amount_micros;

  UPDATE wallet
  SET available_balance = v_available,
      version = version + 1,
      updated_at = now()
  WHERE tenant_id = p_tenant_id;

  INSERT INTO wallet_ledger (
    tenant_id, entry_type, amount_micros,
    balance_after_micros, reserved_after_micros,
    reference_type, reference_id, currency,
    idempotency_key, actor, reason, metadata
  ) VALUES (
    p_tenant_id, 'debit', p_amount_micros,
    v_available, v_reserved,
    p_reference_type, p_reference_id,
    'BRL', p_idempotency_key, p_actor, p_reason, COALESCE(p_metadata, '{}')
  )
  RETURNING wallet_ledger.entry_id, wallet_ledger.balance_after_micros, wallet_ledger.reserved_after_micros
  INTO v_entry_id, v_available, v_reserved;

  RETURN QUERY SELECT 'debited', v_entry_id, v_available, v_reserved, NULL;
END $$;

CREATE OR REPLACE FUNCTION wallet_reserve(
  p_tenant_id uuid,
  p_amount_micros bigint,
  p_reference_type text,
  p_reference_id uuid,
  p_actor text,
  p_reason text,
  p_idempotency_key text DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'
) RETURNS TABLE (
  entry_id bigint,
  available_balance_micros bigint,
  reserved_balance_micros bigint
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_entry_id bigint;
  v_available bigint;
  v_reserved bigint;
  v_currency text;
BEGIN

  IF p_tenant_id IS DISTINCT FROM app_tenant_id() THEN
    RAISE EXCEPTION 'tenant mismatch';
  END IF;

  IF p_amount_micros <= 0 THEN
    RAISE EXCEPTION 'amount_micros must be positive';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant_id::text, 0));

  LOCK TABLE wallet IN ROW EXCLUSIVE MODE;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT wl.entry_id, w.available_balance, w.reserved_balance
    INTO v_entry_id, v_available, v_reserved
    FROM wallet_ledger wl
    JOIN wallet w ON w.tenant_id = wl.tenant_id
    WHERE wl.tenant_id = p_tenant_id
      AND wl.idempotency_key = p_idempotency_key
    LIMIT 1;

    IF FOUND THEN RETURN QUERY SELECT v_entry_id, v_available, v_reserved; RETURN; END IF;
  END IF;

  SELECT w.available_balance, w.reserved_balance, w.currency
  INTO v_available, v_reserved, v_currency
  FROM wallet w
  WHERE w.tenant_id = p_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Wallet not found for tenant %', p_tenant_id;
  END IF;

  IF v_available < p_amount_micros THEN
    RAISE EXCEPTION 'Insufficient available balance for reservation: % < %', v_available, p_amount_micros;
  END IF;

  IF v_currency <> 'BRL' THEN
    RAISE EXCEPTION 'wallet currency mismatch: wallet %, operation BRL', v_currency;
  END IF;

  v_available := v_available - p_amount_micros;
  v_reserved := v_reserved + p_amount_micros;

  UPDATE wallet
  SET available_balance = v_available,
      reserved_balance = v_reserved,
      version = version + 1,
      updated_at = now()
  WHERE tenant_id = p_tenant_id;

  INSERT INTO wallet_ledger (
    tenant_id, entry_type, amount_micros,
    balance_after_micros, reserved_after_micros,
    reference_type, reference_id, currency,
    idempotency_key, actor, reason, metadata
  ) VALUES (
    p_tenant_id, 'reservation', p_amount_micros,
    v_available, v_reserved,
    p_reference_type, p_reference_id,
    'BRL', p_idempotency_key, p_actor, p_reason, COALESCE(p_metadata, '{}')
  )
  RETURNING wallet_ledger.entry_id, wallet_ledger.balance_after_micros, wallet_ledger.reserved_after_micros
  INTO v_entry_id, v_available, v_reserved;

  RETURN QUERY SELECT v_entry_id, v_available, v_reserved;
END $$;

CREATE OR REPLACE FUNCTION wallet_release(
  p_tenant_id uuid,
  p_amount_micros bigint,
  p_reference_type text,
  p_reference_id uuid,
  p_actor text,
  p_reason text,
  p_idempotency_key text DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'
) RETURNS TABLE (
  entry_id bigint,
  available_balance_micros bigint,
  reserved_balance_micros bigint
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_entry_id bigint;
  v_available bigint;
  v_reserved bigint;
  v_currency text;
BEGIN

  IF p_tenant_id IS DISTINCT FROM app_tenant_id() THEN
    RAISE EXCEPTION 'tenant mismatch';
  END IF;

  IF p_amount_micros <= 0 THEN
    RAISE EXCEPTION 'amount_micros must be positive';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant_id::text, 0));

  LOCK TABLE wallet IN ROW EXCLUSIVE MODE;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT wl.entry_id, w.available_balance, w.reserved_balance
    INTO v_entry_id, v_available, v_reserved
    FROM wallet_ledger wl
    JOIN wallet w ON w.tenant_id = wl.tenant_id
    WHERE wl.tenant_id = p_tenant_id
      AND wl.idempotency_key = p_idempotency_key
    LIMIT 1;

    IF FOUND THEN RETURN QUERY SELECT v_entry_id, v_available, v_reserved; RETURN; END IF;
  END IF;

  SELECT w.available_balance, w.reserved_balance, w.currency
  INTO v_available, v_reserved, v_currency
  FROM wallet w
  WHERE w.tenant_id = p_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Wallet not found for tenant %', p_tenant_id;
  END IF;

  IF v_reserved < p_amount_micros THEN
    RAISE EXCEPTION 'Insufficient reserved balance: % < %', v_reserved, p_amount_micros;
  END IF;

  IF v_currency <> 'BRL' THEN
    RAISE EXCEPTION 'wallet currency mismatch: wallet %, operation BRL', v_currency;
  END IF;

  v_available := v_available + p_amount_micros;
  v_reserved := v_reserved - p_amount_micros;

  UPDATE wallet
  SET available_balance = v_available,
      reserved_balance = v_reserved,
      version = version + 1,
      updated_at = now()
  WHERE tenant_id = p_tenant_id;

  INSERT INTO wallet_ledger (
    tenant_id, entry_type, amount_micros,
    balance_after_micros, reserved_after_micros,
    reference_type, reference_id, currency,
    idempotency_key, actor, reason, metadata
  ) VALUES (
    p_tenant_id, 'release', p_amount_micros,
    v_available, v_reserved,
    p_reference_type, p_reference_id,
    'BRL', p_idempotency_key, p_actor, p_reason, COALESCE(p_metadata, '{}')
  )
  RETURNING wallet_ledger.entry_id, wallet_ledger.balance_after_micros, wallet_ledger.reserved_after_micros
  INTO v_entry_id, v_available, v_reserved;

  RETURN QUERY SELECT v_entry_id, v_available, v_reserved;
END $$;

CREATE OR REPLACE FUNCTION wallet_adjust(
  p_tenant_id uuid,
  p_amount_micros bigint,
  p_reference_type text,
  p_reference_id uuid,
  p_actor text,
  p_reason text,
  p_metadata jsonb DEFAULT '{}'
) RETURNS TABLE (
  entry_id bigint,
  available_balance_micros bigint,
  reserved_balance_micros bigint
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_entry_id bigint;
  v_available bigint;
  v_reserved bigint;
  v_currency text;
  v_entry_type text;
BEGIN

  IF p_tenant_id IS DISTINCT FROM app_tenant_id() THEN
    RAISE EXCEPTION 'tenant mismatch';
  END IF;

  IF p_amount_micros = 0 THEN
    RAISE EXCEPTION 'amount_micros cannot be zero';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant_id::text, 0));

  LOCK TABLE wallet IN ROW EXCLUSIVE MODE;

  SELECT w.available_balance, w.reserved_balance, w.currency
  INTO v_available, v_reserved, v_currency
  FROM wallet w
  WHERE w.tenant_id = p_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Wallet not found for tenant %', p_tenant_id;
  END IF;

  IF v_currency <> 'BRL' THEN
    RAISE EXCEPTION 'wallet currency mismatch: wallet %, operation BRL', v_currency;
  END IF;

  IF p_amount_micros > 0 THEN
    IF v_currency <> 'BRL' THEN
    RAISE EXCEPTION 'wallet currency mismatch: wallet %, operation BRL', v_currency;
  END IF;

  v_available := v_available + p_amount_micros;
    v_entry_type := 'adjustment';
  ELSE
    IF v_available < abs(p_amount_micros) THEN
      RAISE EXCEPTION 'Insufficient balance for negative adjustment';
    END IF;
    v_available := v_available - abs(p_amount_micros);
    v_entry_type := 'adjustment';
  END IF;

  UPDATE wallet
  SET available_balance = v_available,
      version = version + 1,
      updated_at = now()
  WHERE tenant_id = p_tenant_id;

  INSERT INTO wallet_ledger (
    tenant_id, entry_type, amount_micros,
    balance_after_micros, reserved_after_micros,
    reference_type, reference_id, currency,
    actor, reason, metadata
  ) VALUES (
    p_tenant_id, v_entry_type, abs(p_amount_micros),
    v_available, v_reserved,
    p_reference_type, p_reference_id,
    'BRL', p_actor, p_reason, COALESCE(p_metadata, '{}')
  )
  RETURNING wallet_ledger.entry_id, wallet_ledger.balance_after_micros, wallet_ledger.reserved_after_micros
  INTO v_entry_id, v_available, v_reserved;

  RETURN QUERY SELECT v_entry_id, v_available, v_reserved;
END $$;


REVOKE EXECUTE ON FUNCTION wallet_reserve_consumption(uuid,bigint,uuid,text,text,text,jsonb,text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION wallet_capture_consumption(uuid,bigint,uuid,text,text,text,jsonb,text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION wallet_release_consumption(uuid,bigint,uuid,text,text,text,jsonb,text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION wallet_admin_adjust(uuid,bigint,uuid,text,text,text,jsonb,text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION wallet_credit(uuid,bigint,text,uuid,text,text,text,jsonb,text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION wallet_reserve_consumption(uuid,bigint,uuid,text,text,text,jsonb,text) TO app_user;
GRANT EXECUTE ON FUNCTION wallet_capture_consumption(uuid,bigint,uuid,text,text,text,jsonb,text) TO app_user;
GRANT EXECUTE ON FUNCTION wallet_release_consumption(uuid,bigint,uuid,text,text,text,jsonb,text) TO app_user;
GRANT EXECUTE ON FUNCTION wallet_admin_adjust(uuid,bigint,uuid,text,text,text,jsonb,text) TO app_user;
GRANT EXECUTE ON FUNCTION wallet_credit(uuid,bigint,text,uuid,text,text,text,jsonb,text) TO app_user;
