SET lock_timeout = '5s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '30s';
SET application_name = 'comprova-migrations';

-- ============================================================================
-- 0097 — Catálogo comercial (serviços + associação com planos)
-- ============================================================================
-- O catálogo é global (não pertence a um tenant): `billing_plan` continua
-- sendo a unidade comercial e `catalog_service` descreve as capacidades
-- oferecidas. A associação é muitos-para-muitos e guarda apenas o que é
-- específico do vínculo (franquia, limite, habilitado, configuração).

-- ---------------------------------------------------------------------------
-- Serviços
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS catalog_service (
  service_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  description text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_catalog_service_status ON catalog_service (status);
CREATE INDEX IF NOT EXISTS idx_catalog_service_name ON catalog_service (name);

-- ---------------------------------------------------------------------------
-- Associação plano ↔ serviço
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS billing_plan_service (
  plan_service_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id uuid NOT NULL REFERENCES billing_plan (plan_id),
  service_id uuid NOT NULL REFERENCES catalog_service (service_id),
  enabled boolean NOT NULL DEFAULT true,
  -- Franquia específica do serviço no plano; NULL = herda a franquia global.
  included_quantity integer,
  -- Limite de uso do serviço no plano; NULL = ilimitado.
  max_usage integer,
  config jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_plan_service_plan_service_uq UNIQUE (plan_id, service_id),
  CONSTRAINT billing_plan_service_included_nonnegative CHECK (
    included_quantity IS NULL OR included_quantity >= 0
  ),
  CONSTRAINT billing_plan_service_max_nonnegative CHECK (max_usage IS NULL OR max_usage >= 0),
  CONSTRAINT billing_plan_service_limit_consistent CHECK (
    included_quantity IS NULL OR max_usage IS NULL OR included_quantity <= max_usage
  )
);

CREATE INDEX IF NOT EXISTS idx_billing_plan_service_service ON billing_plan_service (service_id);

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
-- Tabelas globais do catálogo: leitura e escrita pelo `app_user` (a API é o
-- único caminho de escrita e as rotas exigem sessão administrativa). RLS
-- permanece habilitado e forçado; a política é explícita em vez de desligar
-- RLS. Serviços nunca são removidos fisicamente (sem grant de DELETE).
ALTER TABLE catalog_service ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_service FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS catalog_service_app_user_all ON catalog_service;
CREATE POLICY catalog_service_app_user_all ON catalog_service
  FOR ALL TO app_user
  USING (true)
  WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE ON catalog_service TO app_user;

ALTER TABLE billing_plan_service ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_plan_service FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS billing_plan_service_app_user_all ON billing_plan_service;
CREATE POLICY billing_plan_service_app_user_all ON billing_plan_service
  FOR ALL TO app_user
  USING (true)
  WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON billing_plan_service TO app_user;

-- ---------------------------------------------------------------------------
-- billing_plan: habilitar escrita administrativa
-- ---------------------------------------------------------------------------
-- A 0077 criou `tenant_isolation` com `WITH CHECK (false)` e a 0094 concedeu
-- INSERT/UPDATE ao `app_user` sem ajustar a política — o que deixava a
-- criação/edição de planos falhando com "new row violates row-level security
-- policy" após o Product já ter sido criado no provider. A política abaixo é
-- permissiva (as políticas permissivas são combinadas com OR), mantendo a
-- leitura pública de planos e habilitando a escrita administrativa. RLS
-- continua habilitado e forçado.
DROP POLICY IF EXISTS billing_plan_app_user_write ON billing_plan;
CREATE POLICY billing_plan_app_user_write ON billing_plan
  FOR ALL TO app_user
  USING (true)
  WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE ON billing_plan TO app_user;
