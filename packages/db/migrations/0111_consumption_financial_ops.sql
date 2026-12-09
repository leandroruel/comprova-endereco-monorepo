SET lock_timeout = '5s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '30s';
SET application_name = 'comprova-migrations';

-- ============================================================================
-- 0111 — Operação financeira da reserva de consumo (Etapa 7, PR 5)
-- ============================================================================
-- Liga a reserva de consumo (tenant_consumption_reservation) ao wallet e ao
-- ledger financeiro imutável. Apenas unidades de excedente geram operação
-- financeira; unidades de franquia nunca debitam wallet.
--
-- Estados financeiros:
--   not_required - excedente com preço zero no snapshot comercial (sem débito)
--   reserved     - fundos reservados no wallet, aguardando confirmação
--   captured     - fundos capturados (débito definitivo no ledger)
--   released     - fundos devolvidos ao saldo disponível
--   failed       - tentativa de reserva falhou (ex.: saldo insuficiente)
--   ambiguous    - divergência financeira que exige revisão administrativa
--
-- A migration é aditiva: não altera dados existentes, não debita nenhuma
-- organização retroativamente e não habilita excedente para ninguém.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Permitir a referência de ledger 'consumption_reservation'
-- ---------------------------------------------------------------------------
-- A constraint original foi criada inline na migration 0076 com nome gerado
-- pelo PostgreSQL. Removemos qualquer CHECK que cite reference_type antes de
-- recriar a lista explicitamente.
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
    'validation',
    'credential',
    'payment',
    'adjustment',
    'refund',
    'reservation',
    'plan',
    'consumption_reservation'
  ));

-- ---------------------------------------------------------------------------
-- 2. Tabela tenant_consumption_financial_op
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tenant_consumption_financial_op (
  financial_op_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  tenant_id uuid NOT NULL
    REFERENCES tenant (tenant_id) ON DELETE CASCADE,

  reservation_id uuid NOT NULL
    REFERENCES tenant_consumption_reservation (reservation_id) ON DELETE CASCADE,

  validation_id uuid NOT NULL,
  billing_period_id uuid NOT NULL,

  -- Espelha o bucket da reserva. Só existe linha para 'overage'.
  bucket text NOT NULL CHECK (bucket = 'overage'),

  units integer NOT NULL CHECK (units > 0),

  -- Preço unitário congelado do snapshot comercial no momento da reserva.
  unit_price_micros bigint NOT NULL CHECK (unit_price_micros >= 0),

  -- amount_micros = units * unit_price_micros. Zero apenas quando o snapshot
  -- não define preço de excedente (status 'not_required').
  amount_micros bigint NOT NULL CHECK (amount_micros >= 0),

  currency text NOT NULL,

  status text NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('not_required', 'reserved', 'captured', 'released', 'failed', 'ambiguous')),

  -- Chaves de idempotência de cada estágio. As de reserva/liberação incluem o
  -- número da tentativa para permitir reabertura após uma liberação.
  reserve_idempotency_key text NOT NULL,
  capture_idempotency_key text,
  release_idempotency_key text,

  reserve_attempts integer NOT NULL DEFAULT 0 CHECK (reserve_attempts >= 0),
  release_attempts integer NOT NULL DEFAULT 0 CHECK (release_attempts >= 0),

  reserve_ledger_entry_id bigint,
  capture_ledger_entry_id bigint,
  release_ledger_entry_id bigint,

  -- Vínculo de auditoria com o evento de consumo confirmado.
  usage_event_id uuid,

  failure_reason text,

  metadata jsonb NOT NULL DEFAULT '{}',

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  captured_at timestamptz,
  released_at timestamptz,

  CONSTRAINT uq_tenant_consumption_financial_op_reservation
    UNIQUE (tenant_id, reservation_id),

  CONSTRAINT ck_tenant_consumption_financial_op_amount
    CHECK (
      (status = 'not_required' AND amount_micros = 0)
      OR (status <> 'not_required' AND amount_micros > 0)
    ),

  CONSTRAINT ck_tenant_consumption_financial_op_captured
    CHECK (status <> 'captured' OR captured_at IS NOT NULL),

  CONSTRAINT ck_tenant_consumption_financial_op_released
    CHECK (status <> 'released' OR released_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_tenant_consumption_financial_op_tenant_status
  ON tenant_consumption_financial_op (tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_tenant_consumption_financial_op_tenant_created
  ON tenant_consumption_financial_op (tenant_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- 3. RLS e grants
-- ---------------------------------------------------------------------------
ALTER TABLE tenant_consumption_financial_op ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_consumption_financial_op FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_consumption_financial_op_isolation
  ON tenant_consumption_financial_op;
CREATE POLICY tenant_consumption_financial_op_isolation ON tenant_consumption_financial_op
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

DO $$
BEGIN
  CREATE POLICY admin_global_access ON tenant_consumption_financial_op
    FOR ALL TO admin
    USING (true)
    WITH CHECK (true);
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- A aplicação só escreve por meio das funções SECURITY DEFINER abaixo.
GRANT SELECT ON tenant_consumption_financial_op TO app_user;
GRANT INSERT, UPDATE ON tenant_consumption_financial_op TO app_user;

-- A view de saldo passa a respeitar o RLS da tabela base. Sem security_invoker,
-- uma consulta sem filtro poderia ler outras wallets com os privilégios do
-- dono da view; a API continua filtrando por app_tenant_id().
ALTER VIEW wallet_balance SET (security_invoker = true);
REVOKE ALL ON wallet_balance FROM PUBLIC;
GRANT SELECT ON wallet_balance TO app_user;

DROP TRIGGER IF EXISTS trigger_tenant_consumption_financial_op_updated_at
  ON tenant_consumption_financial_op;
CREATE TRIGGER trigger_tenant_consumption_financial_op_updated_at
BEFORE UPDATE ON tenant_consumption_financial_op
FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- ---------------------------------------------------------------------------
-- 4. Funções de wallet específicas de reserva de consumo
-- ---------------------------------------------------------------------------
-- Diferente de wallet_reserve/wallet_release, estas funções NÃO levantam
-- exceção para saldo insuficiente: devolvem status `skipped`. Isso mantém a
-- transação do chamador utilizável (o fluxo profundo precisa registrar
-- blocked_quota na mesma transação) e permite tratar a insuficiência como
-- regra de negócio, sem abortar a transação.
--
-- Todas usam reference_type = 'consumption_reservation' e
-- reference_id = reservation_id, e são idempotentes por idempotency_key.
-- A guarda por "última entrada do ledger" impede liberar uma captura ou
-- capturar duas vezes a mesma reserva, mesmo sob concorrência.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- wallet_reserve_consumption
-- ---------------------------------------------------------------------------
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
#variable_conflict use_column
DECLARE
  v_entry_id bigint;
  v_available bigint;
  v_reserved bigint;
  v_last_type text;
  v_last_amount bigint;
BEGIN
  IF p_tenant_id IS DISTINCT FROM app_tenant_id() THEN
    RAISE EXCEPTION 'tenant mismatch';
  END IF;

  IF p_amount_micros <= 0 THEN
    RAISE EXCEPTION 'amount_micros must be positive';
  END IF;

  LOCK TABLE wallet IN ROW EXCLUSIVE MODE;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT wl.entry_id, w.available_balance, w.reserved_balance
    INTO v_entry_id, v_available, v_reserved
    FROM wallet_ledger wl
    JOIN wallet w ON w.tenant_id = wl.tenant_id
    WHERE wl.tenant_id = p_tenant_id
      AND wl.idempotency_key = p_idempotency_key
    LIMIT 1;

    IF FOUND THEN
      RETURN QUERY SELECT 'replayed'::text, v_entry_id, v_available, v_reserved, NULL::text;
      RETURN;
    END IF;
  END IF;

  SELECT available_balance, reserved_balance
  INTO v_available, v_reserved
  FROM wallet
  WHERE tenant_id = p_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, NULL::bigint, NULL::bigint, 'no_wallet'::text;
    RETURN;
  END IF;

  -- Última movimentação desta reserva no ledger. Uma reserva ativa já
  -- existente é replay; uma captura impede nova reserva; uma liberação
  -- permite reabrir (a chave de idempotência usa o número da tentativa).
  SELECT wl.entry_type, wl.amount_micros
  INTO v_last_type, v_last_amount
  FROM wallet_ledger wl
  WHERE wl.tenant_id = p_tenant_id
    AND wl.reference_type = 'consumption_reservation'
    AND wl.reference_id = p_reservation_id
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
    reference_type, reference_id,
    idempotency_key, actor, reason, metadata
  ) VALUES (
    p_tenant_id, 'reservation', p_amount_micros,
    v_available, v_reserved,
    'consumption_reservation', p_reservation_id,
    p_idempotency_key, p_actor, p_reason, COALESCE(p_metadata, '{}')
  )
  RETURNING entry_id INTO v_entry_id;

  RETURN QUERY SELECT 'reserved'::text, v_entry_id, v_available, v_reserved, NULL::text;
END $$;

-- ---------------------------------------------------------------------------
-- wallet_capture_consumption
-- ---------------------------------------------------------------------------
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
#variable_conflict use_column
DECLARE
  v_entry_id bigint;
  v_available bigint;
  v_reserved bigint;
  v_last_type text;
  v_last_amount bigint;
BEGIN
  IF p_tenant_id IS DISTINCT FROM app_tenant_id() THEN
    RAISE EXCEPTION 'tenant mismatch';
  END IF;

  IF p_amount_micros <= 0 THEN
    RAISE EXCEPTION 'amount_micros must be positive';
  END IF;

  LOCK TABLE wallet IN ROW EXCLUSIVE MODE;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT wl.entry_id, w.available_balance, w.reserved_balance
    INTO v_entry_id, v_available, v_reserved
    FROM wallet_ledger wl
    JOIN wallet w ON w.tenant_id = wl.tenant_id
    WHERE wl.tenant_id = p_tenant_id
      AND wl.idempotency_key = p_idempotency_key
    LIMIT 1;

    IF FOUND THEN
      RETURN QUERY SELECT 'replayed'::text, v_entry_id, v_available, v_reserved, NULL::text;
      RETURN;
    END IF;
  END IF;

  SELECT available_balance, reserved_balance
  INTO v_available, v_reserved
  FROM wallet
  WHERE tenant_id = p_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, NULL::bigint, NULL::bigint, 'no_wallet'::text;
    RETURN;
  END IF;

  SELECT wl.entry_type, wl.amount_micros
  INTO v_last_type, v_last_amount
  FROM wallet_ledger wl
  WHERE wl.tenant_id = p_tenant_id
    AND wl.reference_type = 'consumption_reservation'
    AND wl.reference_id = p_reservation_id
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
      AND wl.reference_id = p_reservation_id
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
    reference_type, reference_id,
    idempotency_key, actor, reason, metadata
  ) VALUES (
    p_tenant_id, 'debit', p_amount_micros,
    v_available, v_reserved,
    'consumption_reservation', p_reservation_id,
    p_idempotency_key, p_actor, p_reason, COALESCE(p_metadata, '{}')
  )
  RETURNING entry_id INTO v_entry_id;

  RETURN QUERY SELECT 'captured'::text, v_entry_id, v_available, v_reserved, NULL::text;
END $$;

-- ---------------------------------------------------------------------------
-- wallet_release_consumption
-- ---------------------------------------------------------------------------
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
#variable_conflict use_column
DECLARE
  v_entry_id bigint;
  v_available bigint;
  v_reserved bigint;
  v_last_type text;
  v_last_amount bigint;
BEGIN
  IF p_tenant_id IS DISTINCT FROM app_tenant_id() THEN
    RAISE EXCEPTION 'tenant mismatch';
  END IF;

  IF p_amount_micros <= 0 THEN
    RAISE EXCEPTION 'amount_micros must be positive';
  END IF;

  LOCK TABLE wallet IN ROW EXCLUSIVE MODE;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT wl.entry_id, w.available_balance, w.reserved_balance
    INTO v_entry_id, v_available, v_reserved
    FROM wallet_ledger wl
    JOIN wallet w ON w.tenant_id = wl.tenant_id
    WHERE wl.tenant_id = p_tenant_id
      AND wl.idempotency_key = p_idempotency_key
    LIMIT 1;

    IF FOUND THEN
      RETURN QUERY SELECT 'replayed'::text, v_entry_id, v_available, v_reserved, NULL::text;
      RETURN;
    END IF;
  END IF;

  SELECT available_balance, reserved_balance
  INTO v_available, v_reserved
  FROM wallet
  WHERE tenant_id = p_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, NULL::bigint, NULL::bigint, 'no_wallet'::text;
    RETURN;
  END IF;

  SELECT wl.entry_type, wl.amount_micros
  INTO v_last_type, v_last_amount
  FROM wallet_ledger wl
  WHERE wl.tenant_id = p_tenant_id
    AND wl.reference_type = 'consumption_reservation'
    AND wl.reference_id = p_reservation_id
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
      AND wl.reference_id = p_reservation_id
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
    reference_type, reference_id,
    idempotency_key, actor, reason, metadata
  ) VALUES (
    p_tenant_id, 'release', p_amount_micros,
    v_available, v_reserved,
    'consumption_reservation', p_reservation_id,
    p_idempotency_key, p_actor, p_reason, COALESCE(p_metadata, '{}')
  )
  RETURNING entry_id INTO v_entry_id;

  RETURN QUERY SELECT 'released'::text, v_entry_id, v_available, v_reserved, NULL::text;
END $$;

-- ---------------------------------------------------------------------------
-- wallet_admin_adjust — ajuste administrativo idempotente
-- ---------------------------------------------------------------------------
-- Valor positivo credita; valor negativo debita, nunca abaixo de zero. Toda
-- correção gera uma NOVA entrada de ledger (entry_type = 'adjustment').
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
#variable_conflict use_column
DECLARE
  v_entry_id bigint;
  v_available bigint;
  v_reserved bigint;
  v_entry_type text;
  v_existing_amount bigint;
  v_existing_reason text;
  v_existing_action text;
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

  LOCK TABLE wallet IN ROW EXCLUSIVE MODE;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT wl.entry_id, w.available_balance, w.reserved_balance,
           wl.amount_micros, wl.reason, wl.metadata->>'action'
    INTO v_entry_id, v_available, v_reserved,
         v_existing_amount, v_existing_reason, v_existing_action
    FROM wallet_ledger wl
    JOIN wallet w ON w.tenant_id = wl.tenant_id
    WHERE wl.tenant_id = p_tenant_id
      AND wl.idempotency_key = p_idempotency_key
    LIMIT 1;

    IF FOUND THEN
      IF v_existing_amount <> abs(p_amount_micros)
        OR v_existing_reason IS DISTINCT FROM p_reason
        OR v_existing_action IS DISTINCT FROM p_metadata->>'action' THEN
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
    INSERT INTO wallet (tenant_id, available_balance, reserved_balance, version)
    VALUES (p_tenant_id, 0, 0, 1)
    ON CONFLICT (tenant_id) DO NOTHING;
  END IF;

  SELECT available_balance, reserved_balance
  INTO v_available, v_reserved
  FROM wallet
  WHERE tenant_id = p_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, NULL::bigint, NULL::bigint, 'no_wallet'::text;
    RETURN;
  END IF;

  IF p_amount_micros < 0 AND v_available < abs(p_amount_micros) THEN
    RETURN QUERY SELECT 'skipped'::text, NULL::bigint, v_available, v_reserved, 'insufficient_balance'::text;
    RETURN;
  END IF;

  v_available := v_available + p_amount_micros;
  v_entry_type := CASE WHEN p_amount_micros > 0 THEN 'credit' ELSE 'adjustment' END;

  UPDATE wallet
  SET available_balance = v_available,
      version = version + 1,
      updated_at = now()
  WHERE tenant_id = p_tenant_id;

  INSERT INTO wallet_ledger (
    tenant_id, entry_type, amount_micros,
    balance_after_micros, reserved_after_micros,
    reference_type, reference_id,
    idempotency_key, actor, reason, metadata
  ) VALUES (
    p_tenant_id, v_entry_type, abs(p_amount_micros),
    v_available, v_reserved,
    'adjustment', p_reference_id,
    p_idempotency_key, p_actor, p_reason, COALESCE(p_metadata, '{}')
  )
  RETURNING entry_id INTO v_entry_id;

  RETURN QUERY SELECT 'adjusted'::text, v_entry_id, v_available, v_reserved, NULL::text;
END $$;

-- ---------------------------------------------------------------------------
-- 5. Privilégios das funções
-- ---------------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION wallet_reserve_consumption(uuid, bigint, uuid, text, text, text, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION wallet_capture_consumption(uuid, bigint, uuid, text, text, text, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION wallet_release_consumption(uuid, bigint, uuid, text, text, text, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION wallet_admin_adjust(uuid, bigint, uuid, text, text, text, jsonb) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION wallet_reserve_consumption(uuid, bigint, uuid, text, text, text, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION wallet_capture_consumption(uuid, bigint, uuid, text, text, text, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION wallet_release_consumption(uuid, bigint, uuid, text, text, text, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION wallet_admin_adjust(uuid, bigint, uuid, text, text, text, jsonb) TO app_user;

-- ---------------------------------------------------------------------------
-- 6. Comentários de documentação
-- ---------------------------------------------------------------------------
COMMENT ON TABLE tenant_consumption_financial_op IS
  'Operação financeira de uma reserva de consumo de excedente, ligada ao wallet/ledger.';
COMMENT ON COLUMN tenant_consumption_financial_op.amount_micros IS
  'Valor total em micros (units * unit_price_micros). Zero apenas quando o preço de excedente é zero.';
COMMENT ON COLUMN tenant_consumption_financial_op.status IS
  'not_required | reserved | captured | released | failed | ambiguous.';
COMMENT ON COLUMN tenant_consumption_financial_op.reserve_attempts IS
  'Número da tentativa de reserva. Compõe a chave de idempotência de reabertura após liberação.';
