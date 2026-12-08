SET lock_timeout = '5s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '30s';
SET application_name = 'comprova-migrations';

-- ============================================================================
-- 0109 — Reserva durável de consumo por organização (Etapa 7, PR 4)
-- ============================================================================
-- Cria a tabela tenant_consumption_reservation para armazenar o ciclo de vida
-- de reservas de consumo (franquia e excedente) por organização.
--
-- Cada reserva representa uma unidade de consumo (validação) que está
-- comprometida, confirmada, liberada, expirada ou ambígua. A tabela é
-- não particionada para garantir unicidade global por tenant+validation
-- independente do caminho técnico (fast/deep).
--
-- A migration é aditiva: não altera nem remove dados existentes, não grava
-- reservas retroativamente e não habilita consumo excedente para nenhuma
-- organização.

-- ---------------------------------------------------------------------------
-- Tabela tenant_consumption_reservation
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tenant_consumption_reservation (
  reservation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  tenant_id uuid NOT NULL
    REFERENCES tenant (tenant_id) ON DELETE CASCADE,

  -- Validação à qual a reserva se refere. Único por tenant: uma validação só
  -- pode ter uma reserva/confirmação ativa por vez.
  validation_id uuid NOT NULL,

  -- Período de cobrança ao qual a reserva pertence. Nunca é alterado após a
  -- criação, mesmo em rollover de ciclo.
  billing_period_id uuid NOT NULL,

  -- Chave de idempotência global por tenant. Reservas com a mesma chave são
  -- tratadas como a mesma operação lógica (retry seguro).
  idempotency_key text NOT NULL,

  -- Classificação da unidade: 'included' (dentro da franquia) ou 'overage'
  -- (excedente além da franquia).
  bucket text NOT NULL
    CHECK (bucket IN ('included', 'overage')),

  -- Quantidade de unidades reservadas (sempre positiva, inteira).
  units integer NOT NULL
    CHECK (units > 0),

  -- Estado do ciclo de vida da reserva:
  --   reserved     - aguardando confirmação da conclusão da validação
  --   confirmed    - evento de consumo confirmado (usage_event gravado)
  --   released     - liberada sem consumo (execução falhou/cancelada)
  --   expired      - expirada por TTL sem conclusão confiável
  --   ambiguous    - resultado incerto; requer revisão manual
  status text NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('reserved', 'confirmed', 'released', 'expired', 'ambiguous')),

  -- Identificador do evento de consumo confirmado (preenchido em confirmed).
  usage_event_id uuid,

  -- Instante em que a reserva foi criada.
  created_at timestamptz NOT NULL DEFAULT now(),

  -- Instante da última alteração de estado.
  updated_at timestamptz NOT NULL DEFAULT now(),

  -- Instante da confirmação (preenchido quando status = confirmed).
  confirmed_at timestamptz,

  -- Instante da liberação (preenchido quando status = released/expired).
  released_at timestamptz,

  -- Motivo da liberação/expiração (auditoria).
  release_reason text,

  -- Expiração da reserva: após este instante, sem conclusão confirmada, a
  -- reserva é candidata a expirar (via job de reconciliação).
  expires_at timestamptz NOT NULL,

  -- Usuário/ator responsável pela última alteração (auditoria).
  updated_by text REFERENCES verifier_user (id),

  -- Unicidade por tenant + validação: uma validação só pode ter uma reserva
  -- ativa por vez.
  CONSTRAINT uq_tenant_consumption_reservation_validation
    UNIQUE (tenant_id, validation_id),

  -- Unicidade da chave de idempotência por tenant.
  CONSTRAINT uq_tenant_consumption_reservation_idempotency
    UNIQUE (tenant_id, idempotency_key),

  -- Consistência: se há usage_event_id, o status deve ser confirmed.
  CONSTRAINT ck_tenant_consumption_reservation_event_status
    CHECK (
      (usage_event_id IS NULL AND status IN ('reserved', 'released', 'expired', 'ambiguous'))
      OR (usage_event_id IS NOT NULL AND status = 'confirmed')
    )
);

-- Índices de apoio para consultas operacionais e reconciliação.
CREATE INDEX IF NOT EXISTS idx_tenant_consumption_reservation_tenant_status
  ON tenant_consumption_reservation (tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_tenant_consumption_reservation_period
  ON tenant_consumption_reservation (tenant_id, billing_period_id);
CREATE INDEX IF NOT EXISTS idx_tenant_consumption_reservation_expires
  ON tenant_consumption_reservation (expires_at)
  WHERE status = 'reserved';

-- ---------------------------------------------------------------------------
-- RLS (mesmo padrão das demais tabelas de billing por tenant)
-- ---------------------------------------------------------------------------
ALTER TABLE tenant_consumption_reservation ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_consumption_reservation FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_consumption_reservation_isolation ON tenant_consumption_reservation;
CREATE POLICY tenant_consumption_reservation_isolation ON tenant_consumption_reservation
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

-- Admin global (acesso sem restrição de tenant, role administrativa específica).
DO $$
BEGIN
  CREATE POLICY admin_global_access ON tenant_consumption_reservation
    FOR ALL TO admin
    USING (true)
    WITH CHECK (true);
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

GRANT SELECT, INSERT, UPDATE ON tenant_consumption_reservation TO app_user;

-- ---------------------------------------------------------------------------
-- Trigger de updated_at automático (função já existente desde a migration 0098)
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trigger_tenant_consumption_reservation_updated_at
  ON tenant_consumption_reservation;

CREATE TRIGGER trigger_tenant_consumption_reservation_updated_at
BEFORE UPDATE ON tenant_consumption_reservation
FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- ---------------------------------------------------------------------------
-- Comentários de documentação
-- ---------------------------------------------------------------------------
COMMENT ON TABLE tenant_consumption_reservation IS
  'Reserva durável de consumo por organização (tenant). Uma linha por (tenant_id, validation_id).';
COMMENT ON COLUMN tenant_consumption_reservation.validation_id IS
  'Identificador da validação à qual a reserva se refere.';
COMMENT ON COLUMN tenant_consumption_reservation.billing_period_id IS
  'Período de cobrança ao qual a reserva pertence. Nunca é alterado após a criação.';
COMMENT ON COLUMN tenant_consumption_reservation.idempotency_key IS
  'Chave de idempotência global por tenant. Reservas com a mesma chave são a mesma operação lógica.';
COMMENT ON COLUMN tenant_consumption_reservation.bucket IS
  'Classificação da unidade: included (dentro da franquia) ou overage (excedente além da franquia).';
COMMENT ON COLUMN tenant_consumption_reservation.units IS
  'Quantidade de unidades reservadas (sempre positiva, inteira).';
COMMENT ON COLUMN tenant_consumption_reservation.status IS
  'Ciclo de vida da reserva: reserved, confirmed, released, expired, ambiguous.';
COMMENT ON COLUMN tenant_consumption_reservation.usage_event_id IS
  'Identificador do evento de consumo confirmado (preenchido quando status = confirmed).';
COMMENT ON COLUMN tenant_consumption_reservation.expires_at IS
  'Expiração da reserva: após este instante, sem conclusão confirmada, a reserva é candidata a expirar.';
COMMENT ON COLUMN tenant_consumption_reservation.release_reason IS
  'Motivo da liberação/expiração (auditoria).';
COMMENT ON COLUMN tenant_consumption_reservation.updated_by IS
  'Identificador do usuário/ator responsável pela última alteração.';
