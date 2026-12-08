SET lock_timeout = '5s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '30s';
SET application_name = 'comprova-migrations';

-- ============================================================================
-- 0110 — Permitir INSERT/UPDATE em canonical_address via RLS
-- ============================================================================
-- A tabela canonical_address tem ROW LEVEL SECURITY FORCED com apenas uma
-- política de SELECT (0074_rls_reference_tables.sql). Sem políticas de
-- INSERT/UPDATE, gravações são rejeitadas mesmo com app.tenant_id definido.
-- Esta migration adiciona as políticas ausentes para permitir gravações por
-- tenant, seguindo o mesmo padrão das demais tabelas de referência.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'canonical_address') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = 'canonical_address'
        AND policyname = 'canonical_address_tenant_insert'
    ) THEN
      CREATE POLICY canonical_address_tenant_insert ON canonical_address
        FOR INSERT
        WITH CHECK (true);
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = 'canonical_address'
        AND policyname = 'canonical_address_tenant_update'
    ) THEN
      CREATE POLICY canonical_address_tenant_update ON canonical_address
        FOR UPDATE
        USING (true)
        WITH CHECK (true);
    END IF;
  END IF;
END $$;
