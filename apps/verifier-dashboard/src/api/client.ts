const API_BASE = '/v1'

/** Headers comuns para requisições autenticadas por sessão (cookie). */
function authHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
  }
}

/** Faz uma requisição à API e lança em caso de erro HTTP. */
async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...authHeaders(),
    ...(init.headers ? { ...(init.headers as Record<string, string>) } : {}),
  }
  // Somente envia Content-Type quando há corpo na requisição.
  if (init.body === undefined) {
    delete headers['Content-Type']
  }
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: 'include',
    headers,
  })
  if (!res.ok) {
    const problem = (await res.json().catch(() => ({}))) as {
      code?: string
      title?: string
      detail?: string
    }
    throw Object.assign(new Error(problem.title ?? problem.code ?? `HTTP ${res.status}`), {
      status: res.status,
    })
  }
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

/** GET /api/me — dados da sessão corrente (sem API key). */
export async function getMe(): Promise<{
  id: string
  email: string
  name: string
  role: string
} | null> {
  const res = await fetch('/api/me', {
    method: 'GET',
    credentials: 'include',
  })
  if (res.status === 401 || res.status === 403) return null
  if (!res.ok) return null
  return (await res.json()) as {
    id: string
    email: string
    name: string
    role: string
  }
}

/** GET /organizations/terms-version — versão vigente dos termos (definida pelo servidor). */
export async function getTermsVersion(): Promise<{
  version: string | null
  approved: boolean
  documentHash: string | null
}> {
  return apiRequest('/organizations/terms-version', { method: 'GET' })
}

/** POST /organizations — cria uma organização Verifier. */
export async function createOrganization(body: {
  name: string
  legalName?: string
  document?: string
  termsVersion: string
  dataRegion?: string
}): Promise<{
  tenantId: string
  name: string
  legalName: string | null
  document: string | null
  type: string
  status: string
  onboardingStatus: string
  websiteUrl: string | null
  onboardingStep: OnboardingStep
  onboardingUpdatedAt: string | null
  termsAcceptedAt: string | null
  termsAcceptedBy: string | null
  termsVersion: string | null
  dataRegion: string
  rateLimitRps: number
  burst: number
  monthlyQuota: number | null
  createdAt: string
  role: string | null
}> {
  return apiRequest('/organizations', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

/** GET /organizations — lista organizações às quais o usuário pertence. */
export async function listOrganizations(): Promise<
  Array<{
    tenantId: string
    name: string
    type: string
    status: string
    onboardingStatus: string
    websiteUrl: string | null
    onboardingStep: OnboardingStep
    onboardingUpdatedAt: string | null
    termsAcceptedAt: string | null
    termsAcceptedBy: string | null
    termsVersion: string | null
    dataRegion: string
    rateLimitRps: number
    burst: number
    monthlyQuota: number | null
    createdAt: string
    role: string | null
  }>
> {
  return apiRequest('/organizations', { method: 'GET' })
}

/** GET /organizations/:tenantId — obtém uma organização. */
export async function getOrganization(tenantId: string): Promise<{
  tenantId: string
  name: string
  legalName: string | null
  document: string | null
  type: string
  status: string
  onboardingStatus: string
  websiteUrl: string | null
  onboardingStep: OnboardingStep
  onboardingUpdatedAt: string | null
  termsAcceptedAt: string | null
  termsAcceptedBy: string | null
  termsVersion: string | null
  dataRegion: string
  rateLimitRps: number
  burst: number
  monthlyQuota: number | null
  createdAt: string
} | null> {
  try {
    return await apiRequest(`/organizations/${tenantId}`, { method: 'GET' })
  } catch (err) {
    if ((err as { status?: number } | null)?.status === 404) return null
    throw err
  }
}

/** POST /organizations/:tenantId/onboarding/complete — registra o aceite dos termos. */
export async function completeOnboarding(
  tenantId: string,
  termsVersion: string,
  _termsDocumentHash?: string | null,
): Promise<{
  tenantId: string
  onboardingStatus: string
  termsAcceptedAt: string | null
  termsAcceptedBy: string | null
  termsVersion: string | null
  termsDocumentHash: string | null
}> {
  return apiRequest(`/organizations/${tenantId}/onboarding/complete`, {
    method: 'POST',
    body: JSON.stringify({ termsVersion }),
  })
}

/** GET /organizations/:tenantId/members — lista membros da organização. */
export async function listMembers(tenantId: string): Promise<
  Array<{
    organizationMemberId: string
    tenantId: string
    userId: string
    userEmail: string
    userName: string
    role: string
    joinedAt: string
    invitedBy: string | null
  }>
> {
  return apiRequest(`/organizations/${tenantId}/members`, { method: 'GET' })
}

/** POST /organizations/:tenantId/members — adiciona um membro. */
export async function addMember(
  tenantId: string,
  body: { email: string; role: 'owner' | 'admin' | 'member' },
): Promise<{
  organizationMemberId: string
  tenantId: string
  userId: string
  userEmail: string
  userName: string
  role: string
  joinedAt: string
  invitedBy: string | null
}> {
  return apiRequest(`/organizations/${tenantId}/members`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

/** POST /organizations/:tenantId/invitations — cria um convite. Retorna o token apenas uma vez. */
export async function createInvitation(
  tenantId: string,
  body: { email: string; role: 'owner' | 'admin' | 'member'; expiresInDays?: number },
): Promise<{
  organizationInvitationId: string
  tenantId: string
  email: string
  role: string
  expiresAt: string
  createdAt: string
  token: string
}> {
  return apiRequest(`/organizations/${tenantId}/invitations`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

/** POST /organizations/invitations/accept — aceita o convite na conta autenticada. */
export async function acceptInvitation(token: string): Promise<OrganizationMember> {
  return apiRequest('/organizations/invitations/accept', {
    method: 'POST',
    body: JSON.stringify({ token }),
  })
}

/** POST /m2m/api-keys — cria uma credencial M2M. Retorna o segredo em claro apenas agora. */
export async function createApiKey(body: {
  tenantId: string
  name: string
  scopes?: string[]
  keyType?: 'user' | 'm2m'
  expiresInDays?: number
}): Promise<{
  apiKey: {
    apiKeyId: string
    tenantId: string
    keyPrefix: string
    key: string | undefined
    scopes: string[]
    keyType: string
    revokedAt: string | null
    lastUsedAt: string | null
    createdAt: string
  }
  secret: string
}> {
  const query = new URLSearchParams({ tenantId: body.tenantId })
  return apiRequest(`/m2m/api-keys?${query.toString()}`, {
    method: 'POST',
    body: JSON.stringify({
      name: body.name,
      scopes: body.scopes,
      keyType: body.keyType,
      expiresInDays: body.expiresInDays,
    }),
  })
}

/** Item de listagem de validações (contrato `ValidationListItemDtoSchema`). */
export interface ValidationListItem {
  validation_id: string
  status: string
  verdict: string | null
  score: number | null
  confidence: number | null
  has_customer_document: boolean
  document_processing: boolean
  holder_external_reference: string | null
  consent_granted: boolean
  holder_request_id: string | null
  holder_request_state: 'pending' | 'in_progress' | 'completed' | 'cancelled' | 'expired' | null
  holder_request_created_at: string | null
  holder_request_expires_at: string | null
  holder_consent_accepted_at: string | null
  holder_documents_received: boolean
  holder_document_processing_state: 'awaiting' | 'processing' | 'processed' | 'partial' | 'failed' | null
  /**
   * Metadados temporais do documento original (evidence_artifact) e da
   * verificação (evidence_analysis), quando disponíveis.
   */
  holder_document_issued_at: string | null
  holder_document_received_at: string | null
  holder_document_verified_at: string | null
  holder_document_expires_at: string | null
  created_at: string
  expires_at: string
}

/**
 * GET /v1/validations — lista paginada de validações da organização.
 * A autorização vem da sessão (cookie): o `tenantId` é apenas contexto de
 * consulta validado por membership no backend.
 */
export async function listValidations(
  tenantId: string,
  pagination: { limit?: number; offset?: number } = {},
): Promise<{
  validations: ValidationListItem[]
  total: number
  limit: number
  offset: number
}> {
  const query = new URLSearchParams({
    tenantId,
    limit: String(pagination.limit ?? 20),
    offset: String(pagination.offset ?? 0),
  })
  return apiRequest(`/validations?${query.toString()}`, { method: 'GET' })
}

/** DTO público do detalhe (contrato `ValidationDtoSchema`). Campos usados pelo UI. */
export interface ValidationDetail {
  validation_id: string
  status: string
  verdict: string | null
  confidence: number | null
  score: number | null
  policy_version: string | null
  explanation: string | null
  explanation_detail: {
    code: string
    message: string
    supporting_evidence: string[]
    contradicting_evidence: string[]
  } | null
  created_at: string
  expires_at: string
  progress: {
    status: 'in_progress' | 'completed' | 'failed'
    steps: { stage: string; status: string }[]
  } | null
  evidence_summary: { supporting: number; contradicting: number; unknown: number } | null
  claim: {
    id: string
    type: string
    subject: { type: string; id: string }
    target: { type: string; id: string | null }
  } | null
  evidence_verification: {
    status: string
    method: string
    source: { kind: string; id: string; authority: string | null; environment: string }
    document: string
    address: string
    holder: string
    analysis_id: string
    analyzer: { id: string; version: string }
    contract_version: string
    observed_at: string
    limitations: string[]
    error_codes: string[]
  } | null
  fiscal_verification: {
    status: string
    method: string
    document: string
    address: string
    holder: string
    observed_at: string
    limitations: string[]
    error_codes: string[]
  } | null
  fiscal_reference: string | null
  fiscal_reassessment: string | null
  has_customer_document?: boolean
  signals: {
    checker: string
    checker_version: string
    stance: string
    strength: number
    confidence: number
    source: string
    observed_at: string
    ttl_seconds: number
  }[]
}

/**
 * GET /v1/validations/:id — detalhe/resultado da validação. O `tenantId` é
 * exigido pelo fluxo de sessão e validado por membership no backend.
 */
export async function getValidation(tenantId: string, validationId: string): Promise<ValidationDetail> {
  const query = new URLSearchParams({ tenantId })
  return apiRequest(`/validations/${validationId}?${query.toString()}`, { method: 'GET' })
}

/** GET /m2m/api-keys — lista credenciais da organização (sem segredo). */
export async function listApiKeys(tenantId: string): Promise<{
  apiKeys: Array<{
    apiKeyId: string
    tenantId: string
    keyPrefix: string
    key: undefined
    scopes: string[]
    keyType: string
    revokedAt: string | null
    lastUsedAt: string | null
    createdAt: string
  }>
}> {
  const query = new URLSearchParams({ tenantId })
  return apiRequest(`/m2m/api-keys?${query.toString()}`, { method: 'GET' })
}

/** DELETE /m2m/api-keys/:apiKeyId — revoga uma credencial M2M. */
export async function revokeApiKey(tenantId: string, apiKeyId: string): Promise<{ revoked: boolean }> {
  const query = new URLSearchParams({ tenantId })
  return apiRequest(`/m2m/api-keys/${apiKeyId}?${query.toString()}`, {
    method: 'DELETE',
  })
}

// ---------------------------------------------------------------------------
// Onboarding da organização (Etapa 4)
// ---------------------------------------------------------------------------

export type OnboardingStep = 'company' | 'presence' | 'members' | 'review' | 'billing'

export interface OnboardingOrganization {
  tenantId: string
  name: string
  legalName: string | null
  document: string | null
  type: string
  status: string
  onboardingStatus: string
  websiteUrl: string | null
  onboardingStep: OnboardingStep
  onboardingUpdatedAt: string | null
  termsAcceptedAt: string | null
  termsAcceptedBy: string | null
  termsVersion: string | null
  termsDocumentHash: string | null
  dataRegion: string
  rateLimitRps: number
  burst: number
  monthlyQuota: number | null
  createdAt: string
  role?: string | null
}

export interface VerifierPlanService {
  serviceId: string
  name: string
  slug: string
  enabled: boolean
  includedQuantity: number | null
  maxUsage: number | null
  config: Record<string, unknown>
}

export interface VerifierPlanAssignment {
  assignmentId: string
  planId: string
  name: string
  slug: string
  description: string | null
  agreedPriceMicros: number
  currency: string
  interval: string
  intervalCount: number
  trialPeriodDays: number | null
  includedValidations: number
  includedCredentials: number
  features: Record<string, unknown>
  services: VerifierPlanService[]
  startedAt: string
}

export interface OrganizationMember {
  organizationMemberId: string
  tenantId: string
  userId: string
  userEmail: string
  userName: string
  role: string
  joinedAt: string
  invitedBy: string | null
}

export interface OnboardingState {
  organization: OnboardingOrganization
  assignment: VerifierPlanAssignment | null
  members: OrganizationMember[]
  invitations: OrganizationInvitation[]
  subscription: { status: string } | null
}

export type BillingPaymentIntentStatus =
  | 'requires_payment_method'
  | 'requires_confirmation'
  | 'requires_action'
  | 'processing'
  | 'succeeded'
  | 'requires_capture'
  | 'canceled'
  | 'unknown'

export interface VerifierBillingState {
  assignment: VerifierPlanAssignment | null
  operation: {
    status: 'in_progress' | 'succeeded' | 'failed'
    failureClass: 'pre_provider' | 'uncertain' | 'persistence' | null
    providerPaymentMethodId: string | null
    retryable: boolean
  } | null
  subscription: { status: string } | null
  paymentIntent: { status: BillingPaymentIntentStatus; clientSecret: string | null } | null
  onboardingStatus: string
  accessAuthorized: boolean
  blockedReason: string | null
}

export interface OrganizationInvitation {
  organizationInvitationId: string
  tenantId: string
  email: string
  role: string
  expiresAt: string
  acceptedAt: string | null
  createdAt: string
}

export async function getOnboardingState(tenantId: string): Promise<OnboardingState> {
  return apiRequest<OnboardingState>(`/organizations/${tenantId}/onboarding`)
}

export async function getBillingState(tenantId: string): Promise<VerifierBillingState> {
  return apiRequest<VerifierBillingState>(`/organizations/${tenantId}/billing`, { method: 'GET' })
}

// ---------------------------------------------------------------------------
// Wallet pré-paga e cobrança de excedentes
// ---------------------------------------------------------------------------

export interface WalletConsumption {
  includedValidations: number
  confirmedUnits: number
  remainingIncludedUnits: number
  overageConfirmedUnits: number
  overageReservedUnits: number
  overageEnabled: boolean
  overageLimitType: 'limited' | 'unlimited'
  overageLimitAdditional: number
  availableOverageUnits: number | null
  periodStart: string
  periodEnd: string
}

export interface WalletOverview {
  tenantId: string
  currency: string
  consumption: WalletConsumption | null
  balance: {
    availableBalanceMicros: string
    reservedBalanceMicros: string
    totalBalanceMicros: string
    version: number
    updatedAt: string | null
  }
  totals: {
    overageDebitMicros: string
    creditMicros: string
    releaseMicros: string
    adjustmentMicros: string
  }
  overage: {
    enabled: boolean
    unitPriceMicros: string
    currency: string
    hasSufficientBalance: boolean
  }
}

export type WalletEntryType = 'credit' | 'debit' | 'reservation' | 'release' | 'adjustment'

export interface WalletLedgerEntry {
  entryId: string
  entryType: WalletEntryType
  amountMicros: string
  balanceAfterMicros: string
  reservedAfterMicros: string
  currency: string
  referenceType: string | null
  referenceId: string | null
  validationId: string | null
  usageEventId: string | null
  billingPeriodId: string | null
  actor: string
  reason: string | null
  createdAt: string
}

export type WalletOperationStatus =
  'not_required' | 'reserved' | 'captured' | 'released' | 'failed' | 'ambiguous'

export interface WalletOperation {
  financialOpId: string
  reservationId: string
  validationId: string
  billingPeriodId: string
  usageEventId: string | null
  status: WalletOperationStatus
  units: number
  unitPriceMicros: string
  amountMicros: string
  currency: string
  failureReason: string | null
  createdAt: string
  updatedAt: string
  capturedAt: string | null
  releasedAt: string | null
}

export async function getWalletOverview(tenantId: string): Promise<WalletOverview> {
  return apiRequest<WalletOverview>(`/organizations/${tenantId}/wallet`)
}

export async function listWalletEntries(
  tenantId: string,
  page: { limit: number; offset: number },
): Promise<{ entries: WalletLedgerEntry[]; limit: number; offset: number }> {
  return apiRequest<{ entries: WalletLedgerEntry[]; limit: number; offset: number }>(
    `/organizations/${tenantId}/wallet/entries?limit=${page.limit}&offset=${page.offset}`,
  )
}

export async function listWalletOperations(
  tenantId: string,
  page: { limit: number; offset: number },
): Promise<{ operations: WalletOperation[]; limit: number; offset: number }> {
  return apiRequest<{ operations: WalletOperation[]; limit: number; offset: number }>(
    `/organizations/${tenantId}/wallet/operations?limit=${page.limit}&offset=${page.offset}`,
  )
}

export async function activateBilling(
  tenantId: string,
  body: {
    expectedAssignmentId: string
    paymentMethodId: string
    idempotencyKey: string
    billingContact: {
      email: string
      companyName: string
      taxId: string
      address: { street: string; city: string; state: string; zip: string; country?: string }
      contactEmail?: string
    }
  },
): Promise<VerifierBillingState> {
  return apiRequest<VerifierBillingState>(`/organizations/${tenantId}/billing/activate`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export async function updateOrganizationData(
  tenantId: string,
  body: { name?: string; legalName?: string | null; document?: string | null },
): Promise<OnboardingOrganization> {
  return apiRequest<OnboardingOrganization>(`/organizations/${tenantId}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  })
}

export async function updateWebsite(
  tenantId: string,
  websiteUrl: string | null,
): Promise<{ websiteUrl: string | null }> {
  return apiRequest<{ websiteUrl: string | null }>(`/organizations/${tenantId}/website`, {
    method: 'PUT',
    body: JSON.stringify({ websiteUrl }),
  })
}

export async function listInvitations(tenantId: string): Promise<OrganizationInvitation[]> {
  return apiRequest<OrganizationInvitation[]>(`/organizations/${tenantId}/invitations`)
}

export async function advanceOnboardingStep(
  tenantId: string,
  step: OnboardingStep,
): Promise<OnboardingOrganization> {
  return apiRequest<OnboardingOrganization>(`/organizations/${tenantId}/onboarding/step`, {
    method: 'POST',
    body: JSON.stringify({ step }),
  })
}

export type WalletRechargeStatus =
  | 'pending'
  | 'action_required'
  | 'confirmed'
  | 'failed'
  | 'canceled'
  | 'refunded_partial'
  | 'refunded_full'
  | 'disputed'

export interface WalletRecharge {
  rechargeId: string
  status: WalletRechargeStatus
  amountMicros: string
  currency: string
  checkoutUrl: string | null
  refundedMicros: string
  disputedMicros: string
  compensatedMicros: string
  compensationStatus: 'not_required' | 'pending' | 'applied' | 'insufficient_balance'
  disputeStatus: 'open' | 'won' | 'lost' | null
  failureReason: string | null
  createdAt: string
  confirmedAt: string | null
  canceledAt: string | null
}

export async function createWalletRecharge(
  tenantId: string,
  input: { amountMicros: string; currency?: string; idempotencyKey: string },
): Promise<WalletRecharge> {
  return apiRequest<WalletRecharge>(`/organizations/${tenantId}/wallet/recharges`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export async function listWalletRecharges(
  tenantId: string,
  page: { limit: number; offset: number },
): Promise<{ recharges: WalletRecharge[]; limit: number; offset: number }> {
  return apiRequest<{ recharges: WalletRecharge[]; limit: number; offset: number }>(
    `/organizations/${tenantId}/wallet/recharges?limit=${page.limit}&offset=${page.offset}`,
  )
}

export async function syncWalletRecharge(tenantId: string, rechargeId: string): Promise<WalletRecharge> {
  return apiRequest<WalletRecharge>(`/organizations/${tenantId}/wallet/recharges/${rechargeId}/sync`, {
    method: 'POST',
  })
}

export interface OverageSettings {
  tenantId: string
  overageEnabled: boolean
  overageLimitType: 'limited' | 'unlimited'
  overageLimitAdditional: number | null
  commercialEligibility: { allowed: boolean; maxOverageUnits: number | null }
  includedValidations: number
  billingPeriod: { start: string; end: string } | null
  updatedAt: string | null
}

export async function getOverageSettings(tenantId: string): Promise<OverageSettings> {
  return apiRequest<OverageSettings>(`/billing/overage-settings?tenantId=${tenantId}`)
}

export async function updateOverageSettings(
  tenantId: string,
  input: {
    overageEnabled?: boolean
    overageLimitType?: 'limited' | 'unlimited'
    overageLimitAdditional?: number | null
  },
): Promise<OverageSettings> {
  return apiRequest<OverageSettings>(`/billing/overage-settings?tenantId=${tenantId}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  })
}
