SET lock_timeout = '5s';
SET statement_timeout = '60s';
SET idle_in_transaction_session_timeout = '30s';
SET application_name = 'comprova-migrations';

-- ============================================================================
-- 0106 — Períodos de cobrança e associação do consumo (Etapa 7, PR 2)
-- ============================================================================
-- Cria a tabela tenant_billing_period para representar ciclos de cobrança
-- associados a assinaturas, e adiciona billing_period_id a usage_event para
-- que cada evento de consumo possa ser vinculado ao período ao qual pertence.
--
-- A migration é aditiva: não altera nem remove dados existentes e não faz
-- backfill de eventos históricos (registros antigos permanecem sem associação
-- a período). Ela apenas materializa o ciclo corrente das assinaturas já
-- existentes a partir dos dados do provider já persistidos (current_period_*),
-- e não altera nenhuma lógica de cobrança ou autorização.

-- Tabela de períodos de cobrança. Cada período representa um ciclo de
-- assinatura (ex.: current_period_start / current_period_end do Stripe)
-- persistido localmente, sem consultar o provider a cada operação de consumo.
CREATE TABLE IF NOT EXISTS tenant_billing_period (
  billing_period_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(tenant_id) ON DELETE CASCADE,
  subscription_id     uuid NOT NULL,
  period_start        timestamptz NOT NULL,
  period_end          timestamptz NOT NULL,
  status              text NOT NULL DEFAULT 'active'
                      CHECK (status IN ('active', 'completed', 'canceled')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),

  -- Alvo da FK composta de usage_event: garante que o evento e o período
  -- pertençam ao mesmo tenant.
  CONSTRAINT uq_tenant_billing_period_id_tenant
    UNIQUE (billing_period_id, tenant_id),

  -- Um tenant não pode ter períodos duplicados para a mesma assinatura e
  -- mesmo início de período.
  CONSTRAINT uq_tenant_billing_period_subscription_period
    UNIQUE (tenant_id, subscription_id, period_start),

  -- O início não pode ser igual ou posterior ao fim.
  CONSTRAINT ck_tenant_billing_period_order
    CHECK (period_start < period_end),

  -- A assinatura precisa pertencer ao mesmo tenant do período. A unique
  -- (subscription_id, tenant_id) em tenant_subscription foi criada na 0086.
  CONSTRAINT fk_tenant_billing_period_subscription
    FOREIGN KEY (subscription_id, tenant_id)
    REFERENCES tenant_subscription (subscription_id, tenant_id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_tenant_billing_period_tenant
  ON tenant_billing_period (tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenant_billing_period_subscription
  ON tenant_billing_period (subscription_id);
CREATE INDEX IF NOT EXISTS idx_tenant_billing_period_period
  ON tenant_billing_period (period_start, period_end);
CREATE INDEX IF NOT EXISTS idx_tenant_billing_period_status
  ON tenant_billing_period (status);

-- Inicializa o ciclo corrente das assinaturas já existentes a partir dos dados
-- do provider já persistidos localmente (current_period_*). Sem isso, tenants
-- com assinatura antiga ficariam sem período e a cota hard deixaria de ser
-- aplicada até o próximo webhook de sincronização.
--
-- Apenas o ciclo corrente é materializado; eventos históricos NÃO são
-- associados e o fallback period_start/period_end NÃO é usado (esses campos
-- não são atualizados nas renovações e produziriam uma janela inventada).
-- Períodos cujo ciclo já terminou entram como `completed`; períodos cancelados
-- não são materializados.
INSERT INTO tenant_billing_period (tenant_id, subscription_id, period_start, period_end, status)
SELECT
  s.tenant_id,
  s.subscription_id,
  s.current_period_start,
  s.current_period_end,
  CASE
    WHEN s.status IN ('active', 'trialing', 'past_due', 'unpaid', 'paused')
      AND now() >= s.current_period_start
      AND now() < s.current_period_end
    THEN 'active'
    ELSE 'completed'
  END
FROM tenant_subscription s
WHERE s.current_period_start IS NOT NULL
  AND s.current_period_end IS NOT NULL
  AND s.current_period_start < s.current_period_end
  AND s.status NOT IN ('incomplete', 'incomplete_expired', 'canceled')
ON CONFLICT (tenant_id, subscription_id, period_start) DO NOTHING;

-- Coluna de associação do consumo ao período de cobrança.
-- Adicionada a usage_event (tabela particionada por occurred_at) como coluna
-- opcional: eventos históricos existentes permanecem sem associação, e novos
-- eventos são associados ao período vigente no momento da gravação.
ALTER TABLE usage_event
  ADD COLUMN IF NOT EXISTS billing_period_id uuid;

-- Cobre a FK composta (billing_period_id, tenant_id); o prefixo também atende
-- buscas por billing_period_id.
CREATE INDEX IF NOT EXISTS idx_usage_event_billing_period
  ON usage_event (billing_period_id, tenant_id);

-- FK composta em statement separado da criação da coluna. O PostgreSQL não
-- aceita `NOT VALID` em tabela particionada, mas como a coluna é nova (todos
-- os valores são NULL) a validação é barata. Incluir tenant_id impede que um
-- evento seja associado a um período de outro tenant.
ALTER TABLE usage_event
  ADD CONSTRAINT fk_usage_event_billing_period
    FOREIGN KEY (billing_period_id, tenant_id)
    REFERENCES tenant_billing_period (billing_period_id, tenant_id);

-- RLS sobre a nova tabela, seguindo o padrão do projeto.
ALTER TABLE tenant_billing_period ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_billing_period FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_billing_period_isolation ON tenant_billing_period;
CREATE POLICY tenant_billing_period_isolation ON tenant_billing_period
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

-- Política para admin (acesso global).
DO $$
BEGIN
  CREATE POLICY admin_global_access ON tenant_billing_period
    FOR ALL TO admin
    USING (true)
    WITH CHECK (true);
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_billing_period TO app_user;

-- Comentários de documentação.
COMMENT ON TABLE tenant_billing_period IS
  'Períodos de cobrança associados a assinaturas; define o ciclo (period_start, period_end)'
  ' ao qual cada evento de consumo pertence.';
COMMENT ON COLUMN tenant_billing_period.period_start IS 'Início do ciclo de cobrança (inclusive).';
COMMENT ON COLUMN tenant_billing_period.period_end IS 'Fim do ciclo de cobrança (exclusive).';
COMMENT ON COLUMN usage_event.billing_period_id IS
  'Período de cobrança ao qual este evento de consumo pertence; preenchido'
  ' apenas para eventos novos após a migration 0106.';
