SET lock_timeout = '5s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '30s';
SET application_name = 'comprova-migrations';

-- Etapa 4: presença digital e progresso retomável do onboarding no Verifier.
-- onboarding_step é progresso cadastral, não liberação operacional. O estado
-- onboarding_status continua 'pending' até a contratação da Etapa 5.
ALTER TABLE tenant
  ADD COLUMN IF NOT EXISTS website_url text,
  ADD COLUMN IF NOT EXISTS onboarding_step text NOT NULL DEFAULT 'company',
  ADD COLUMN IF NOT EXISTS onboarding_updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE tenant
  ADD CONSTRAINT ck_tenant_onboarding_step
  CHECK (onboarding_step IN ('company', 'presence', 'members', 'review', 'billing')) NOT VALID;

-- A validação fica na migration seguinte para não manter o ACCESS EXCLUSIVE
-- desta transação durante o scan da tabela tenant.

COMMENT ON COLUMN tenant.website_url IS
  'URL pública da presença digital da organização, informada pelo owner no onboarding.';
COMMENT ON COLUMN tenant.onboarding_step IS
  'Etapa cadastral atual (company/presence/members/review/billing); não libera o dashboard operacional.';
COMMENT ON COLUMN tenant.onboarding_updated_at IS
  'Última alteração de dados ou progresso do onboarding.';
