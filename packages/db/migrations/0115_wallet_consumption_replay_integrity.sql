SET lock_timeout = '5s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '30s';
SET application_name = 'comprova-migrations';

-- ============================================================================
-- 0115 — Integridade dos replays por referência no wallet de consumo
-- ============================================================================
-- AUD-05: os branches de replay por referência de
-- wallet_reserve_consumption/wallet_capture_consumption/wallet_release_consumption
-- passam a comparar também o valor original. Tipo/direção, referência e moeda
-- já eram validados; uma divergência agora retorna `amount_mismatch` em vez de
-- ser aceita como replay. Operações equivalentes continuam idempotentes.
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
      -- Replay por referência: os atributos precisam ser equivalentes. Uma
      -- divergência de valor NUNCA é aceita como replay (a moeda já foi
      -- validada contra a wallet e tipo/referência são os desta cláusula).
      IF v_last_amount <> p_amount_micros THEN
        RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'amount_mismatch'::text;
        RETURN;
      END IF;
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
    -- diferente em retry/reconciliação): replay lógico, sem novo débito, mas
    -- somente se o valor for exatamente o original.
    IF v_last_amount <> p_amount_micros THEN
      RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'amount_mismatch'::text;
      RETURN;
    END IF;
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
    -- Liberação já registrada para esta referência: replay apenas se o valor
    -- for o mesmo da liberação original.
    IF v_last_amount <> p_amount_micros THEN
      RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'amount_mismatch'::text;
      RETURN;
    END IF;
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
