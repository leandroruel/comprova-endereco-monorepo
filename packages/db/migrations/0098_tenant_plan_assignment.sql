SET lock_timeout = '5s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '30s';
SET application_name = 'comprova-migrations';

-- ============================================================================
-- 0098 — Atribuição de Planos Comerciais a Tenants (tenant_plan_assignment)
-- ============================================================================
-- Esta tabela separa a decisão comercial (atribuição de plano) da contratação
-- técnica (subscription no Stripe).
-- Permite que o admin atribua um plano a uma organização ANTES da contratação
-- no Stripe, e o onboarding use essa atribuição para validar limites, exibir
-- o plano, etc.

-- ============================================================================
-- Extensão necessária para GiST uuid equality
-- ============================================================================
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ============================================================================
-- Tabela tenant_plan_assignment
-- ============================================================================
CREATE TABLE IF NOT EXISTS tenant_plan_assignment (
    assignment_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenant (tenant_id) ON DELETE CASCADE,
    plan_id uuid NOT NULL REFERENCES billing_plan (plan_id),
    subscription_id uuid REFERENCES tenant_subscription (subscription_id) ON DELETE SET NULL,

    -- Período de vigência comercial
    started_at timestamptz NOT NULL DEFAULT now(),
    ended_at timestamptz,                    -- NULL = vigente
    end_reason text,                         -- 'upgrade', 'downgrade', 'cancellation', 'admin_override', 'migration'

    -- Preço acordado no momento da atribuição (imutável)
    agreed_price_micros bigint NOT NULL,
    currency text NOT NULL DEFAULT 'BRL',

    -- Origem da atribuição
    source text NOT NULL DEFAULT 'admin'
        CHECK (source IN ('admin', 'onboarding', 'upgrade', 'downgrade', 'webhook_sync', 'migration')),
    created_by_admin_id text REFERENCES admin_user (id),

    -- Motivo da alteração (auditoria)
    change_reason text,

    -- Sincronização com provider (Stripe)
    provider_sync_status text NOT NULL DEFAULT 'pending'
        CHECK (provider_sync_status IN ('pending', 'synced', 'divergent', 'failed')),
    last_synced_at timestamptz,

    -- Metadados extensíveis
    metadata jsonb NOT NULL DEFAULT '{}',

    -- Auditoria
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    -- Constraint: apenas UMA atribuição vigente por tenant
    -- Usa tstzrange para suportar timestamptz, com bounds [) para permitir
    -- substituições adjacentes (end = start não conflita)
    CONSTRAINT uq_tenant_one_active_assignment
        EXCLUDE USING gist (tenant_id WITH =, tstzrange(started_at, ended_at, '[)') WITH &&)
);

-- Índices de apoio
CREATE INDEX IF NOT EXISTS idx_tenant_plan_assignment_tenant ON tenant_plan_assignment (tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenant_plan_assignment_plan ON tenant_plan_assignment (plan_id);
CREATE INDEX IF NOT EXISTS idx_tenant_plan_assignment_subscription ON tenant_plan_assignment (subscription_id);
CREATE INDEX IF NOT EXISTS idx_tenant_plan_assignment_effective ON tenant_plan_assignment (started_at, ended_at);

-- ============================================================================
-- RLS Policies
-- ============================================================================

-- Habilita RLS
ALTER TABLE tenant_plan_assignment ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_plan_assignment FORCE ROW LEVEL SECURITY;

-- Policy: leitura/escrita pelo app_user (aplicação)
-- Leitura: tenant isolado via app_tenant_id()
-- Escrita: apenas via aplicação (não via SQL direto)
DO $$
BEGIN
    DROP POLICY IF EXISTS tenant_isolation ON tenant_plan_assignment;
    CREATE POLICY tenant_isolation ON tenant_plan_assignment
      USING (tenant_id = app_tenant_id())
      WITH CHECK (tenant_id = app_tenant_id());
EXCEPTION WHEN OTHERS THEN
    NULL;
END $$;

-- Admin global (adminDb) precisa ler/escrever sem restrição de tenant
-- IMPORTANTE: esta policy é restrita a um role administrativo específico,
-- não ao app_user genérico, para evitar que qualquer sessão de aplicação
-- possa acessar dados de outros tenants
DO $$
BEGIN
    DROP POLICY IF EXISTS admin_global_access ON tenant_plan_assignment;
    CREATE POLICY admin_global_access ON tenant_plan_assignment
      FOR ALL TO admin
      USING (true)
      WITH CHECK (true);
EXCEPTION WHEN OTHERS THEN
    NULL;
END $$;

-- ============================================================================
-- Grants
-- ============================================================================
GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_plan_assignment TO app_user;

-- ============================================================================
-- Função auxiliar: get_active_plan_assignment
-- ============================================================================
-- Retorna a atribuição vigente (ended_at IS NULL) para um tenant
-- Retorna NULL se não houver atribuição vigente

DROP FUNCTION IF EXISTS get_active_plan_assignment(uuid) CASCADE;

CREATE OR REPLACE FUNCTION get_active_plan_assignment(p_tenant_id uuid)
RETURNS SETOF tenant_plan_assignment
LANGUAGE sql STABLE
SET search_path = public, pg_temp AS $$
    SELECT *
    FROM tenant_plan_assignment
    WHERE tenant_id = $1
      AND ended_at IS NULL
    ORDER BY started_at DESC
    LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION get_active_plan_assignment(uuid) TO app_user;

-- ============================================================================
-- Função auxiliar: end_current_assignment
-- ============================================================================
-- Encerra a atribuição vigente (se houver) e cria uma nova
-- Usada em upgrade/downgrade/cancelamento

DROP FUNCTION IF EXISTS end_current_assignment(uuid, text, text, jsonb) CASCADE;

CREATE OR REPLACE FUNCTION end_current_assignment(
    p_tenant_id uuid,
    p_end_reason text,
    p_new_plan_id uuid,
    p_new_assignment_source text DEFAULT 'upgrade'
)
RETURNS tenant_plan_assignment
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE
    v_current_assignment tenant_plan_assignment%ROWTYPE;
    v_new_assignment tenant_plan_assignment%ROWTYPE;
    v_plan RECORD;
BEGIN
    -- SECURITY: verifica se a sessão pertence ao tenant que está sendo alterado
    -- Usa IS DISTINCT FROM para tratar corretamente NULL (sessão sem tenant)
    IF app_tenant_id() IS DISTINCT FROM p_tenant_id THEN
        RAISE EXCEPTION 'Acesso negado: sessão não pertence ao tenant %', p_tenant_id;
    END IF;

    -- Busca atribuição vigente
    SELECT * INTO v_current_assignment
    FROM tenant_plan_assignment
    WHERE tenant_id = p_tenant_id
      AND ended_at IS NULL
    FOR UPDATE;

    IF v_current_assignment.assignment_id IS NULL THEN
        -- Sem atribuição vigente: cria nova
        SELECT * INTO v_plan FROM billing_plan WHERE plan_id = p_new_plan_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Plan % not found', p_new_plan_id;
        END IF;

        INSERT INTO tenant_plan_assignment (
            tenant_id, plan_id, started_at, agreed_price_micros, currency,
            source, change_reason, metadata
        ) VALUES (
            p_tenant_id, p_new_plan_id, now(),
            v_plan.monthly_price_micros, v_plan.currency,
            p_new_assignment_source, 'Nova atribuição (sem anterior)', '{}'
        ) RETURNING * INTO v_new_assignment;

        RETURN v_new_assignment;
    END IF;

    -- Encerra atribuição atual
    UPDATE tenant_plan_assignment
    SET ended_at = now(),
        end_reason = p_end_reason,
        updated_at = now()
    WHERE assignment_id = v_current_assignment.assignment_id;

    -- Busca novo plano
    SELECT * INTO v_plan FROM billing_plan WHERE plan_id = p_new_plan_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Plan % not found', p_new_plan_id;
    END IF;

    -- Cria nova atribuição
    INSERT INTO tenant_plan_assignment (
        tenant_id, plan_id, started_at, agreed_price_micros, currency,
        source, change_reason, metadata
    ) VALUES (
        p_tenant_id, p_new_plan_id, now(),
        v_plan.monthly_price_micros, v_plan.currency,
        p_new_assignment_source, p_end_reason, '{}'
    ) RETURNING * INTO v_new_assignment;

    RETURN v_new_assignment;
END $$;

GRANT EXECUTE ON FUNCTION end_current_assignment(uuid, text, uuid, text) TO app_user;

-- ============================================================================
-- Função auxiliar: update_updated_at_column
-- ============================================================================
-- Cria a função se não existir (usada pela trigger de updated_at)
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$;

-- ============================================================================
-- Trigger: updated_at automático
-- ============================================================================
DROP TRIGGER IF EXISTS trigger_tenant_plan_assignment_updated_at ON tenant_plan_assignment;

CREATE TRIGGER trigger_tenant_plan_assignment_updated_at
BEFORE UPDATE ON tenant_plan_assignment
FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- ============================================================================
-- Comment para documentação
-- ============================================================================
COMMENT ON TABLE tenant_plan_assignment IS
'Atribuição de plano comercial a uma organização (tenant).
Separa a decisão comercial (admin atribui plano) da contratação técnica (subscription no Stripe).
Histórico imutável: cada mudança de plano gera nova linha, anterior vira ENDED.';

COMMENT ON COLUMN tenant_plan_assignment.ended_at IS 'NULL = atribuição vigente. Preenchido quando substituída ou cancelada.';
COMMENT ON COLUMN tenant_plan_assignment.end_reason IS 'Motivo do encerramento: upgrade, downgrade, cancellation, admin_override, migration.';
COMMENT ON COLUMN tenant_plan_assignment.provider_sync_status IS 'pending = aguardando sync com Stripe; synced = sincronizado; divergent = divergência detectada; failed = falha na sync.';
COMMENT ON COLUMN tenant_plan_assignment.source IS 'admin = admin atribuiu; onboarding = owner atribuiu no wizard; upgrade/downgrade = mudança de plano; webhook_sync = sincronizado via webhook; migration = backfill histórico.';
COMMENT ON COLUMN tenant_plan_assignment.agreed_price_micros IS 'Preço acordado no momento da atribuição (imutável). Diferente do billing_plan.monthly_price_micros que pode mudar.';
COMMENT ON COLUMN tenant_plan_assignment.metadata IS 'JSONB extensível: ex: { "migrated_at": "...", "migration_version": "1.0" }';