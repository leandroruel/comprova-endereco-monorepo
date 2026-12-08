import { type Db, and, eq, isNull, makeApiKeyHasher, newApiKey, keyPrefixOf } from '@comprova/db'
import { randomBytes, randomUUID } from 'node:crypto'
import { hashPassword } from 'better-auth/crypto'
import * as t from '@comprova/db'

/** Escopo verify:m2m (definido em @comprova/contracts/plugins/scope). */
const VERIFY_M2M_SCOPE = 'verify:m2m'

export const ensureLegalBasis = async (db: Db): Promise<void> => {
  await db
    .insert(t.legalBasis)
    .values([
      { code: 'FRAUD_PREVENTION', description: 'Prevencao a fraude' },
      { code: 'CONTRACT_EXECUTION', description: 'Execucao de contrato' },
      { code: 'CONSENT', description: 'Consentimento do titular' },
    ])
    .onConflictDoNothing()
}

export interface CreateVerifierUserOptions {
  readonly email: string
  readonly name: string
  readonly password?: string
}

/**
 * Provisiona um usuário do Verifier sem depender do signup público, que fica
 * desabilitado em produção. Usa o mesmo hash do Better Auth para permitir login.
 */
export const createVerifierUser = async (db: Db, opts: CreateVerifierUserOptions): Promise<string> => {
  const userId = randomUUID()
  await db.insert(t.verifierAuthUser).values({
    id: userId,
    name: opts.name,
    email: opts.email,
    emailVerified: true,
  })
  await db.insert(t.verifierAuthAccount).values({
    id: randomUUID(),
    accountId: userId,
    providerId: 'credential',
    userId,
    password: await hashPassword(opts.password ?? 'SenhaForte123!'),
  })
  return userId
}

export interface CreateTenantOptions {
  readonly name?: string
  readonly rateLimitRps?: number
  readonly burst?: number
  /**
   * Quando `true` (default), o tenant nasce com o estado comercial completo
   * exigido pela autorização operacional: onboarding concluído, termos aceitos,
   * plano atribuído e assinatura `active` com `provider_subscription_id`.
   *
   * Testes que precisam exercitar os bloqueios da política (onboarding pendente,
   * ausência de plano/assinatura) devem passar `operational: false`.
   */
  readonly operational?: boolean
}

export const createTenant = async (db: Db, opts: CreateTenantOptions = {}): Promise<string> => {
  await ensureLegalBasis(db)
  const tenantId = randomUUID()
  await db.insert(t.tenant).values({
    tenantId,
    name: opts.name ?? 'test-tenant',
    rateLimitRps: opts.rateLimitRps ?? 50,
    burst: opts.burst ?? 100,
  })
  if (opts.operational ?? true) {
    await makeTenantOperational(db, tenantId)
  }
  return tenantId
}

/**
 * Plano compartilhado usado pelos fixtures de teste.
 *
 * Um único plano `active` atende todos os tenants; o slug garante idempotência
 * entre chamadas de `makeTenantOperational`.
 */
const TEST_OPERATIONAL_PLAN_SLUG = 'test-operational-plan'

/**
 * Leva um tenant ao estado comercial mínimo para acessar rotas operacionais.
 *
 * Reutiliza o mesmo modelo persistido que a produção (tenant + billing_plan +
 * tenant_subscription + tenant_plan_assignment), sem chamar provider externo.
 * A operação é idempotente: se já houver atribuição vigente, apenas garante o
 * onboarding/termos e retorna.
 */
export const makeTenantOperational = async (db: Db, tenantId: string): Promise<void> => {
  const now = new Date()

  await db
    .update(t.tenant)
    .set({
      onboardingStatus: 'completed',
      onboardingStep: 'billing',
      termsAcceptedAt: now,
      termsVersion: '1.0.0',
      termsDocumentHash: 'sha256:test-operational-terms',
    })
    .where(eq(t.tenant.tenantId, tenantId))

  const [existingAssignment] = await db
    .select({ assignmentId: t.tenantPlanAssignment.assignmentId })
    .from(t.tenantPlanAssignment)
    .where(and(eq(t.tenantPlanAssignment.tenantId, tenantId), isNull(t.tenantPlanAssignment.endedAt)))
    .limit(1)
  if (existingAssignment) return

  await db
    .insert(t.billingPlan)
    .values({
      name: 'Plano Operacional (teste)',
      slug: TEST_OPERATIONAL_PLAN_SLUG,
      billingModel: 'postpaid',
      currency: 'BRL',
      status: 'active',
      isActive: true,
      includedValidations: 100,
      includedCredentials: 100,
      overageAllowed: true,
      maxOverageUnits: 1000,
    })
    .onConflictDoNothing()

  const [plan] = await db
    .select()
    .from(t.billingPlan)
    .where(eq(t.billingPlan.slug, TEST_OPERATIONAL_PLAN_SLUG))
    .limit(1)
  if (!plan) throw new Error('makeTenantOperational: falha ao criar o plano de teste')

  const subscriptionId = randomUUID()
  const periodEnd = new Date(now.getTime() + 30 * 86_400_000)
  await db.insert(t.tenantSubscription).values({
    id: subscriptionId,
    tenantId,
    planId: plan.id,
    periodStart: now,
    periodEnd,
    billingCycleAnchor: now,
    status: 'active',
    providerName: 'stripe',
    providerSubscriptionId: `test_sub_${tenantId}`,
  })

  // Período de cobrança persistido localmente, como na ativação real. Sem ele
  // o consumo não teria uma janela contratual para apurar cota.
  await db.insert(t.tenantBillingPeriod).values({
    tenantId,
    subscriptionId,
    periodStart: now,
    periodEnd,
    status: 'active',
  })

  // Snapshot comercial completo: a projeção de onboarding/plano lê estes
  // campos, e um snapshot vazio faria a resposta falhar na validação de schema.
  const commercialSnapshot = {
    version: 2 as const,
    planName: plan.name,
    planSlug: plan.slug,
    billingModel: plan.billingModel,
    currency: plan.currency,
    planMonthlyPriceMicros: plan.monthlyPriceMicros,
    agreedPriceMicros: 0,
    includedValidations: plan.includedValidations,
    includedCredentials: plan.includedCredentials,
    pricePerValidationMicros: plan.pricePerValidationMicros,
    pricePerCredentialMicros: plan.pricePerCredentialMicros,
    maxValidationsPerMonth: plan.maxValidationsPerMonth,
    maxCredentialsPerMonth: plan.maxCredentialsPerMonth,
    maxApiKeys: plan.maxApiKeys,
    maxWebhooks: plan.maxWebhooks,
    overageAllowed: plan.overageAllowed,
    maxOverageUnits: plan.maxOverageUnits,
    features: (plan.features ?? {}) as Record<string, unknown>,
    interval: plan.interval,
    intervalCount: plan.intervalCount,
    trialPeriodDays: plan.trialPeriodDays,
    services: [],
  }

  await db.insert(t.tenantPlanAssignment).values({
    tenantId,
    planId: plan.id,
    subscriptionId,
    agreedPriceMicros: 0,
    currency: 'BRL',
    commercialSnapshot,
    source: 'admin',
    providerSyncStatus: 'synced',
  })
}

export interface CreateApiKeyOptions {
  readonly scopes?: readonly string[]
  /** Tipo da chave: 'user' (dashboard/sessão) ou 'm2m' (máquina-a-máquina). Default: 'm2m'. */
  readonly keyType?: 'user' | 'm2m'
}

export const createApiKey = async (
  db: Db,
  tenantId: string,
  pepper: string,
  opts: CreateApiKeyOptions = {},
): Promise<{ readonly apiKeyId: string; readonly plaintext: string }> => {
  const apiKeyId = randomUUID()
  const plaintext = newApiKey()
  // Chaves de teste são M2M por padrão e incluem verify:m2m para serem
  // compatíveis com a política de autenticação que exige esse escopo em
  // endpoints de consumo. Testes que precisam de chaves sem verify:m2m devem
  // inserir diretamente no banco (como feito em m2m-auth.int.test.ts).
  const keyType = opts.keyType ?? 'm2m'
  const scopes = opts.scopes
    ? keyType === 'm2m'
      ? [...opts.scopes, VERIFY_M2M_SCOPE]
      : [...opts.scopes]
    : ['validate:read', 'validate:write', VERIFY_M2M_SCOPE]
  await db.insert(t.apiKey).values({
    apiKeyId,
    tenantId,
    keyPrefix: keyPrefixOf(plaintext),
    keyHash: makeApiKeyHasher(pepper).hash(plaintext),
    scopes,
    keyType,
  })
  return { apiKeyId, plaintext }
}

export const createSubject = async (
  db: Db,
  tenantId: string,
  docType: 'CPF' | 'CNPJ' = 'CNPJ',
): Promise<string> => {
  const subjectId = randomUUID()
  await db.insert(t.subject).values({
    subjectId,
    tenantId,
    docType,
    docHmac: randomBytes(32),
  })
  return subjectId
}

export interface CreateValidationOptions {
  readonly status?: 'queued' | 'running' | 'partial' | 'completed' | 'failed' | 'expired'
  readonly verdict?: (typeof t.validation.$inferInsert)['verdict']
  readonly mode?: 'fast' | 'deep' | 'auto'
  readonly explanationSummary?: string
}

export const createValidation = async (
  db: Db,
  tenantId: string,
  subjectId: string,
  opts: CreateValidationOptions = {},
): Promise<string> => {
  const validationId = randomUUID()
  await db.insert(t.validation).values({
    validationId,
    tenantId,
    subjectId,
    mode: opts.mode ?? 'fast',
    status: opts.status ?? 'completed',
    verdict: opts.verdict ?? null,
    policyVersion: 'test-policy',
    legalBasis: 'FRAUD_PREVENTION',
    explanation: opts.explanationSummary !== undefined ? { summary: opts.explanationSummary } : null,
    expiresAt: new Date(Date.now() + 30 * 86_400_000),
  })
  return validationId
}
