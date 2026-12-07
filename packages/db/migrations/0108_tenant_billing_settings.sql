SET lock_timeout = '5s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '30s';
SET application_name = 'comprova-migrations';

-- ============================================================================
-- 0108 — Configurações de uso excedente por organização (Etapa 7, PR 3)
-- ============================================================================
-- Cria a tabela tenant_billing_settings para armazenar as preferências de uso
-- excedente de cada organização (tenant).
--
-- Cada organização possui no máximo uma configuração, vinculada ao tenant por
-- chave primária. Valores iniciais: excedente desabilitado, tipo limitado,
-- adicional zero. Não habilita excedente retroativamente.
--
-- A migration é aditiva: não altera nem remove dados existentes e não habilita
-- uso excedente para nenhuma organização.

-- ---------------------------------------------------------------------------
-- Tabela tenant_billing_settings
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tenant_billing_settings (
  tenant_id uuid PRIMARY KEY
    REFERENCES tenant (tenant_id) ON DELETE CASCADE,

  overage_enabled boolean NOT NULL DEFAULT false,

  -- 'limited' = limite quantitativo adicional; 'unlimited' = sem teto
  -- quantitativo escolhido pelo cliente (sujeito a regras comerciais).
  overage_limit_type text NOT NULL DEFAULT 'limited'
    CHECK (overage_limit_type IN ('limited', 'unlimited')),

  -- Limite adicional de validações excedentes. Obrigatório e > 0 quando
  -- overage_limit_type = 'limited'; NULL quando 'unlimited'.
  overage_limit_additional integer DEFAULT 0,

  -- Usuário responsável pela última alteração (verifier_user.id).
  updated_by text
    REFERENCES verifier_user (id),

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  -- Consistência dos campos: proíbe estados contraditórios.
  --   * desabilitado     -> tipo 'limited', adicional = 0
  --   * limitado         -> adicional inteiro > 0, não null
  --   * ilimitado        -> adicional NULL
  CONSTRAINT ck_tenant_billing_settings_consistency CHECK (
    (overage_enabled = false
     AND overage_limit_type = 'limited'
     AND overage_limit_additional IS NOT NULL
     AND overage_limit_additional = 0)
    OR
    (overage_enabled = true
     AND overage_limit_type = 'limited'
     AND overage_limit_additional IS NOT NULL
     AND overage_limit_additional > 0)
    OR
    (overage_enabled = true
     AND overage_limit_type = 'unlimited'
     AND overage_limit_additional IS NULL)
  )
);

-- Índice de apoio para consultas pelo usuário responsável (auditoria).
CREATE INDEX IF NOT EXISTS idx_tenant_billing_settings_updated_by
  ON tenant_billing_settings (updated_by);

-- ---------------------------------------------------------------------------
-- RLS (mesmo padrão das demais tabelas de billing por tenant)
-- ---------------------------------------------------------------------------
ALTER TABLE tenant_billing_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_billing_settings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_billing_settings_isolation ON tenant_billing_settings;
CREATE POLICY tenant_billing_settings_isolation ON tenant_billing_settings
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

-- Admin global (acesso sem restrição de tenant, role administrativa específica).
DO $$
BEGIN
  CREATE POLICY admin_global_access ON tenant_billing_settings
    FOR ALL TO admin
    USING (true)
    WITH CHECK (true);
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

GRANT SELECT, INSERT, UPDATE ON tenant_billing_settings TO app_user;

-- ---------------------------------------------------------------------------
-- Trigger de updated_at automático (função já existente desde a migration 0098)
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trigger_tenant_billing_settings_updated_at ON tenant_billing_settings;

CREATE TRIGGER trigger_tenant_billing_settings_updated_at
BEFORE UPDATE ON tenant_billing_settings
FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- ---------------------------------------------------------------------------
-- Backfill: configurações padrão para tenants existentes (idempotente)
-- ---------------------------------------------------------------------------
-- Não sobrescreve configurações já existentes. Não habilita excedente.
INSERT INTO tenant_billing_settings (tenant_id, overage_enabled, overage_limit_type, overage_limit_additional)
SELECT t.tenant_id, false, 'limited', 0
FROM tenant t
WHERE NOT EXISTS (
  SELECT 1
  FROM tenant_billing_settings tbs
  WHERE tbs.tenant_id = t.tenant_id
);

-- ---------------------------------------------------------------------------
-- Defaults para TODOS os novos tenants, independentemente do fluxo de criação
-- ---------------------------------------------------------------------------
-- O trigger cobre onboarding do Verifier, cadastro administrativo, bootstrap e
-- caminhos internos futuros. SECURITY DEFINER evita que o insert dos defaults
-- dependa do contexto RLS do fluxo que criou o tenant; a função não aceita
-- parâmetros e só grava os valores conservadores. ON CONFLICT preserva uma
-- configuração já existente (idempotência).
CREATE OR REPLACE FUNCTION initialize_tenant_billing_settings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO tenant_billing_settings (
    tenant_id,
    overage_enabled,
    overage_limit_type,
    overage_limit_additional
  ) VALUES (
    NEW.tenant_id,
    false,
    'limited',
    0
  )
  ON CONFLICT (tenant_id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trigger_tenant_initialize_billing_settings ON tenant;
CREATE TRIGGER trigger_tenant_initialize_billing_settings
AFTER INSERT ON tenant
FOR EACH ROW EXECUTE FUNCTION initialize_tenant_billing_settings();

REVOKE ALL ON FUNCTION initialize_tenant_billing_settings() FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Comentários de documentação
-- ---------------------------------------------------------------------------
COMMENT ON TABLE tenant_billing_settings IS
  'Configurações de uso excedente por organização (tenant). Uma linha por tenant.';
COMMENT ON COLUMN tenant_billing_settings.overage_enabled IS
  'Indica se a organização permite uso excedente de validações. Default: false.';
COMMENT ON COLUMN tenant_billing_settings.overage_limit_type IS
  'Tipo de limite adicional: limited (com teto quantitativo) ou unlimited (sem teto quantitativo escolhido pelo cliente). Default: limited.';
COMMENT ON COLUMN tenant_billing_settings.overage_limit_additional IS
  'Limite adicional de validações excedentes por ciclo. Obrigatório e > 0 quando overage_limit_type = limited; NULL quando unlimited. Default: 0.';
COMMENT ON COLUMN tenant_billing_settings.updated_by IS
  'Identificador do usuário (verifier_user.id) responsável pela última alteração.';
