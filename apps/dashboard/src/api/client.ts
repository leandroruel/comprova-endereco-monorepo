// Origem da API e chave: a chave vem do `.env` (o `envDir` do Vite aponta para
// a raiz do repo — ver README e `.env.example`). Sem ela a API responde 401.
// Atenção: isto é uma facilidade de desenvolvimento — num dashboard público a
// chave não pode viver no bundle (precisaria de sessão/BFF).
//
// Sempre usamos a mesma origem (/api) como base:
//   - Desenvolvimento: o proxy do Vite encaminha /api/* para http://localhost:3000
//   - Produção: o Worker proxy encaminha /api/* para https://comprova-api.onrender.com
// Isso evita qualquer dependência de VITE_API_URL ou de import.meta.env.PROD.
/**
 * Em produção, sempre usa o proxy same-origin `/api`, mesmo quando o build
 * herda um `.env` local com `VITE_API_URL=http://localhost:3000`.
 */
export const resolveApiBase = (raw: string | undefined, isProduction: boolean): string =>
  isProduction ? '/api' : normalizeApiBase(raw ?? '/api')

/**
 * Normaliza a base da API:
 *   - vazia ou '/' → '' (mesma origem: `/v1/plans`, nunca `//v1/plans`,
 *     que o browser interpretaria como host `v1`);
 *   - caminhos relativos recebem '/' inicial (`api` → `/api`);
 *   - URLs absolutas (http/https) passam intactas;
 *   - barras finais removidas para evitar duplicação ao concatenar.
 */
export const normalizeApiBase = (raw: string): string => {
  if (raw === '' || raw === '/') return ''
  return /^https?:\/\//i.test(raw) ? raw.replace(/\/+$/, '') : `/${raw.replace(/^\/+|\/+$/g, '')}`
}

export const API_BASE =
  import.meta.env.MODE === 'production' ? '/api' : resolveApiBase(import.meta.env.VITE_API_URL, false)

const apiKey = import.meta.env.VITE_API_KEY ?? ''
if (apiKey === '' && import.meta.env.DEV && import.meta.env.MODE !== 'test') {
  console.error('[api] VITE_API_KEY não definido — copie .env.example para .env')
}
export const API_KEY = apiKey

export interface ValidationSignal {
  checker: string
  checker_version: string
  stance: 'supports' | 'contradicts' | 'neutral' | 'unknown'
  strength: number
  confidence: number
  source: string
  observed_at: string
  ttl_seconds: number
  detail: Record<string, unknown>
  evidence_id: string | null
}

export interface AssessmentExplanationDto {
  code: string
  message: string
  supporting_evidence: string[]
  contradicting_evidence: string[]
}

export interface ClaimDto {
  id: string
  type: 'business_registered_address' | 'address_exists'
  subject: { type: 'organization' | 'person'; id: string }
  target: { type: 'address'; id: string | null }
}

export interface EvidenceSummaryDto {
  supporting: number
  contradicting: number
  unknown: number
}

export interface VerificationSourceDto {
  kind: string
  id: string
  authority: string | null
  environment: 'production' | 'homologation' | 'local'
}

export interface EvidenceVerificationDto {
  status: 'completed' | 'invalid' | 'inconclusive' | 'unsupported' | 'unavailable'
  method: string
  source: VerificationSourceDto
  document: 'authentic' | 'not_found' | 'invalid' | 'inconclusive' | 'unavailable' | 'unsupported'
  address: 'matches' | 'differs' | 'not_extracted'
  holder: 'matches' | 'differs' | 'not_extracted'
  analysis_id: string
  analyzer: { id: string; version: string }
  contract_version: string
  observed_at: string
  limitations: string[]
  error_codes: string[]
  comparison: {
    address: { compared_fields: string[]; reason_codes: string[] }
    holder: { reference: string; reason_codes: string[] }
  }
}

export interface FiscalVerificationDto {
  status: 'completed' | 'not_found' | 'invalid' | 'inconclusive' | 'unsupported' | 'unavailable'
  method: string
  source: VerificationSourceDto
  document: 'authentic' | 'not_found' | 'invalid' | 'inconclusive' | 'unavailable' | 'unsupported'
  address: 'matches' | 'differs' | 'not_extracted'
  holder: 'matches' | 'differs' | 'not_extracted'
  adapter_version: string
  contract_version: string
  observed_at: string
  limitations: string[]
  error_codes: string[]
}

export type ValidationProgressStage =
  'reading_document' | 'reading_qr' | 'consulting_provider' | 'verifying_authenticity' | 'comparing_evidence'

export type ValidationProgressStepStatus = 'pending' | 'in_progress' | 'completed' | 'failed' | 'skipped'

export interface ValidationProgressStep {
  stage: ValidationProgressStage
  status: ValidationProgressStepStatus
}

export interface ValidationProgressDto {
  status: 'in_progress' | 'completed' | 'failed'
  steps: ValidationProgressStep[]
}

/**
 * Endereço informado pelo usuário no dashboard (contrato `AddressInputSchema`
 * da API). Só é enviado quando o documento é um CPF — CNPJ continua usando o
 * endereço vindo do snapshot da Receita Federal.
 */
export interface AddressInput {
  tipo_logradouro?: string
  logradouro: string
  numero?: string
  complemento?: string
  bairro?: string
  cep?: string
  uf?: string
  municipio?: string
  municipio_ibge?: number
  country_code?: string
}

export interface CepAddressLookup {
  logradouro: string
  bairro: string
  municipio: string
  uf: string
}

type CepLookupResponse = {
  street?: string | null
  logradouro?: string | null
  neighborhood?: string | null
  bairro?: string | null
  city?: string | null
  localidade?: string | null
  state?: string | null
  uf?: string | null
  erro?: boolean | string
}

const addressFromBrasilApi = (body: CepLookupResponse): CepAddressLookup | null => {
  const uf = body.state ?? body.uf
  if (uf === null || uf === undefined || uf === '') return null

  return {
    logradouro: body.street ?? body.logradouro ?? '',
    bairro: body.neighborhood ?? body.bairro ?? '',
    municipio: body.city ?? body.localidade ?? '',
    uf,
  }
}

const addressFromViaCep = (body: CepLookupResponse): CepAddressLookup | null => {
  if (
    body.erro === true ||
    body.erro === 'true' ||
    body.uf === null ||
    body.uf === undefined ||
    body.uf === ''
  ) {
    return null
  }

  return {
    logradouro: body.logradouro ?? '',
    bairro: body.bairro ?? '',
    municipio: body.localidade ?? '',
    uf: body.uf,
  }
}

const lookupViaCep = async (cep: string, signal?: AbortSignal): Promise<CepAddressLookup | null> => {
  const res = await fetch(`https://viacep.com.br/ws/${cep}/json/`, { signal })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`CEP fallback lookup failed: HTTP ${res.status}`)
  return addressFromViaCep((await res.json()) as CepLookupResponse)
}

/** Consulta pública de CEP usada para sugerir os campos do endereço no formulário. */
export async function getAddressByCep(cep: string, signal?: AbortSignal): Promise<CepAddressLookup | null> {
  const clean = cep.replace(/\D+/g, '')
  if (clean.length !== 8) return null

  let primary: CepAddressLookup | null = null
  try {
    const res = await fetch(`https://brasilapi.com.br/api/cep/v2/${clean}`, { signal })
    if (res.ok) {
      primary = addressFromBrasilApi((await res.json()) as CepLookupResponse)
      if (primary !== null && primary.logradouro !== '') return primary
    } else if (res.status !== 404) {
      throw new Error(`CEP lookup failed: HTTP ${res.status}`)
    }
  } catch (error) {
    if (signal?.aborted || (error as { name?: unknown }).name === 'AbortError') throw error
  }

  try {
    return (await lookupViaCep(clean, signal)) ?? primary
  } catch (error) {
    if (primary !== null) return primary
    throw error
  }
}

export interface ValidationDto {
  validation_id: string
  status: string
  verdict: string | null
  confidence: number | null
  score: number | null
  policy_version: string | null
  address: { building_key: string; country: string; uf: string | null; geo_precision: string } | null
  signals: ValidationSignal[]
  claim?: ClaimDto | null
  evidence_summary?: EvidenceSummaryDto | null
  evidence_verification?: EvidenceVerificationDto | null
  fiscal_verification?: FiscalVerificationDto | null
  /** Status da referência fiscal extraída do comprovante; `found` = consulta esperada. */
  fiscal_reference?: 'found' | 'not_found' | 'inconclusive' | 'unsupported' | null
  /** Estado durável da reavaliação pós-consulta fiscal (null = não registrada). */
  fiscal_reassessment?: 'pending' | 'completed' | null
  /** Progresso observável do fluxo de comprovante, derivado do estado durável. */
  progress?: ValidationProgressDto | null
  explanation: string | null
  explanation_detail?: AssessmentExplanationDto | null
  address_unavailable_reason?: 'cnpj_not_in_snapshot' | 'address_not_provided' | null
  created_at: string
  expires_at: string
}

export interface StatsDto {
  total: number
  unique_documents: number
  by_doc_type: Record<string, number>
  by_verdict: Record<string, number>
  completed: number
  partial: number
  failed: number
  avg_confidence: number
  avg_score: number
}

export async function getStats(): Promise<StatsDto> {
  const res = await fetch(`${API_BASE}/v1/stats`, {
    credentials: 'include',
    headers: { Authorization: `Bearer ${API_KEY}` },
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return (await res.json()) as StatsDto
}

/**
 * Cria uma validação (`POST /v1/validations`).
 *
 * `address` só é incluído no payload quando o documento é um CPF — CNPJ usa o
 * endereço do snapshot da Receita Federal. `country_code` recebe o padrão `BR`
 * quando o chamador não informar.
 */
export async function createValidation(
  document: string,
  address?: AddressInput | null,
): Promise<ValidationDto> {
  const isCpf = document.replace(/\D+/g, '').length === 11
  const addressPayload =
    isCpf && address != null ? { ...address, country_code: address.country_code ?? 'BR' } : null
  const res = await fetch(`${API_BASE}/v1/validations`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      document: { type: isCpf ? 'CPF' : 'CNPJ', value: document },
      legal_basis: 'FRAUD_PREVENTION',
      ...(addressPayload !== null ? { address: addressPayload } : {}),
    }),
  })
  if (!res.ok) {
    const problem = (await res.json()) as { code?: string; title?: string }
    throw new Error(problem.title ?? problem.code ?? `HTTP ${res.status}`)
  }
  return (await res.json()) as ValidationDto
}

export async function getValidation(id: string): Promise<ValidationDto> {
  const res = await fetch(`${API_BASE}/v1/validations/${id}`, {
    credentials: 'include',
    headers: { Authorization: `Bearer ${API_KEY}` },
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return (await res.json()) as ValidationDto
}

/**
 * Upload do comprovante (PDF/imagem) para a validação. O backend extrai a
 * referência fiscal do QR do próprio artefato — a referência NF3e nunca é
 * digitada/enviada pelo browser.
 */
export async function uploadEvidence(
  validationId: string,
  file: File,
): Promise<{ evidence_id: string; artifact_id: string; status: string }> {
  const body = new FormData()
  body.append('file', file, file.name)
  const res = await fetch(`${API_BASE}/v1/validations/${validationId}/evidence`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      'Idempotency-Key': crypto.randomUUID(),
    },
    body,
  })
  if (!res.ok) {
    const problem = (await res.json().catch(() => ({}))) as { code?: string; title?: string }
    throw new Error(problem.title ?? problem.code ?? `HTTP ${res.status}`)
  }
  return (await res.json()) as { evidence_id: string; artifact_id: string; status: string }
}

export async function getReady(): Promise<{ status: string }> {
  const res = await fetch(`${API_BASE}/readyz`)
  return (await res.json()) as { status: string }
}

export interface DebugTraceEventDto {
  readonly code: string
  readonly level: 'info' | 'success' | 'warning' | 'error'
  readonly message: string
  readonly details?: Readonly<Record<string, unknown>>
}

export interface DebugAddressDto {
  readonly logradouro: string | null
  readonly numero: string | null
  readonly complemento: string | null
  readonly bairro: string | null
  readonly cidade: string | null
  readonly uf: string | null
  readonly cep: string | null
  readonly raw: string
}

export interface DebugAnalysisDto {
  readonly status: string
  readonly document: {
    readonly status: string
    readonly kind: string
    readonly issuedAt: string | null
    readonly issuedRaw: string | null
  }
  readonly address: {
    readonly status: string
    readonly value: DebugAddressDto | null
    readonly raw: string | null
  }
  readonly holder: {
    readonly status: string
    readonly value: { readonly name: string | null; readonly raw: string } | null
    readonly raw: string | null
  }
  readonly limitations: string[]
  readonly errorCodes: string[]
  readonly analyzedAt: string
  /** Presente a partir do contrato v4; `null`/ausente em servidores antigos. */
  readonly provenance?: {
    readonly provider: string
    readonly markerVersion?: string
    readonly pages?: number
    readonly processingTimeMs?: number
    readonly fallback?: boolean
  } | null
}

export interface DebugNf3eQrCodeResponse {
  readonly events: DebugTraceEventDto[]
  readonly reference: {
    readonly status: string
    readonly source: string | null
    readonly issuer: string | null
    readonly uf: string | null
    readonly url: string | null
    readonly documentId: string | null
    readonly method: string
    readonly limitations: string[]
    readonly errorCodes: string[]
    readonly fingerprint: string | null
  } | null
  /** `null` em servidores antigos ou quando o analyzer não devolve o contrato. */
  readonly analysis: DebugAnalysisDto | null
}

/**
 * POST /v1/debug/nf3e/qrcode — endpoint administrativo protegido por API key
 * (`validate:write`). Retorna o trace da extração da referência fiscal.
 */
const isDebugAnalysis = (value: unknown): value is DebugAnalysisDto => {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Record<string, unknown>
  const document = candidate.document as Record<string, unknown> | null | undefined
  const address = candidate.address as Record<string, unknown> | null | undefined
  const holder = candidate.holder as Record<string, unknown> | null | undefined
  return (
    typeof candidate.status === 'string' &&
    typeof document?.status === 'string' &&
    typeof document.kind === 'string' &&
    typeof address?.status === 'string' &&
    typeof address.value !== 'undefined' &&
    typeof holder?.status === 'string' &&
    typeof holder.value !== 'undefined' &&
    Array.isArray(candidate.limitations) &&
    Array.isArray(candidate.errorCodes) &&
    typeof candidate.analyzedAt === 'string'
  )
}

export async function debugNf3eQrCode(file: File): Promise<DebugNf3eQrCodeResponse> {
  const body = new FormData()
  body.append('file', file, file.name)
  const res = await fetch(`${API_BASE}/v1/debug/nf3e/qrcode`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      Authorization: `Bearer ${API_KEY}`,
    },
    body,
  })
  if (!res.ok) {
    const problem = (await res.json().catch(() => ({}))) as { code?: string; title?: string }
    throw new Error(problem.title ?? problem.code ?? `HTTP ${res.status}`)
  }
  // O JSON é externo: normaliza campos opcionais para que a página nunca
  // quebre por causa de um servidor numa versão anterior ao contrato atual.
  const json = (await res.json()) as Partial<DebugNf3eQrCodeResponse>
  return {
    events: Array.isArray(json.events) ? json.events : [],
    reference: json.reference ?? null,
    analysis: isDebugAnalysis(json.analysis) ? json.analysis : null,
  }
}

export interface MeDto {
  readonly id: string
  readonly email: string
  readonly name: string
  readonly role: string
}

/**
 * GET /api/me — retorna os dados da sessão corrente, incluindo o role do usuário.
 * Usa apenas cookie de sessão (não precisa de API key).
 */
export async function getMe(): Promise<MeDto | null> {
  const res = await fetch(`${API_BASE}/api/me`, {
    method: 'GET',
    credentials: 'include',
  })
  if (res.status === 401 || res.status === 403) return null
  if (!res.ok) {
    const problem = (await res.json().catch(() => ({}))) as { code?: string; title?: string }
    throw new Error(problem.title ?? problem.code ?? `HTTP ${res.status}`)
  }
  return (await res.json()) as MeDto
}

/**
 * Organizações
 */
export interface OrganizationDto {
  readonly tenantId: string
  readonly name: string
  readonly legalName: string | null
  readonly document: string | null
  readonly type: string
  readonly status: string
  readonly onboardingStatus: string
  readonly termsAcceptedAt: string | null
  readonly termsAcceptedBy: string | null
  readonly termsVersion: string | null
  readonly termsDocumentHash: string | null
  readonly dataRegion: string
  readonly rateLimitRps: number
  readonly burst: number
  readonly monthlyQuota: number | null
  readonly createdAt: string
}

/**
 * GET /v1/organizations — lista as organizações do usuário logado.
 * Requer sessão válida (cookie). Usa a mesma API key dos demais endpoints v1.
 */
export async function getOrganizations(): Promise<OrganizationDto[]> {
  const res = await fetch(`${API_BASE}/v1/organizations`, {
    credentials: 'include',
    headers: { Authorization: `Bearer ${API_KEY}` },
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return (await res.json()) as OrganizationDto[]
}

/**
 * POST /v1/organizations — cadastra uma organização (básico).
 * Usado pela plataforma para criar a empresa; o onboarding completo é
 * finalizado pela própria empresa pelo dashboard do verifier.
 */
export interface CreateOrganizationInput {
  readonly name: string
  readonly legalName?: string | null
  readonly document?: string | null
  readonly termsVersion: string
  readonly dataRegion?: string | null
}

/**
 * GET /v1/organizations/terms-version — retorna a versão vigente dos termos
 * da plataforma, definida pelo servidor.
 */
export async function getTermsVersion(): Promise<{ version: string | null; approved: boolean }> {
  const res = await fetch(`${API_BASE}/v1/organizations/terms-version`, {
    credentials: 'include',
    headers: { Authorization: `Bearer ${API_KEY}` },
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return (await res.json()) as { version: string | null; approved: boolean }
}

export async function createOrganization(input: CreateOrganizationInput): Promise<OrganizationDto> {
  const res = await fetch(`${API_BASE}/v1/organizations`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(input),
  })
  if (!res.ok) {
    const problem = (await res.json().catch(() => ({}))) as { code?: string; title?: string }
    throw new Error(problem.title ?? problem.code ?? `HTTP ${res.status}`)
  }
  return (await res.json()) as OrganizationDto
}

/**
 * GET /v1/plans — lista todos os planos de billing (admin).
 */
export interface PlanDto {
  readonly id: string
  readonly name: string
  readonly slug: string
  readonly description?: string | null
  readonly billingModel: string
  readonly currency: string
  readonly monthlyPriceMicros: number
  readonly includedValidations: number
  readonly includedCredentials: number
  readonly pricePerValidationMicros: number
  readonly pricePerCredentialMicros: number
  readonly maxValidationsPerMonth?: number | null
  readonly maxCredentialsPerMonth?: number | null
  readonly maxApiKeys?: number | null
  readonly maxWebhooks?: number | null
  /** Se o plano permite comercialmente uso excedente de validações. */
  readonly overageAllowed: boolean
  /** Teto máximo de unidades excedentes adicionais por ciclo. Null = sem teto quantitativo. */
  readonly maxOverageUnits: number | null
  readonly features: Record<string, unknown>
  readonly status: string
  readonly metadata: Record<string, unknown>
  readonly createdAt: string
  readonly updatedAt: string
  readonly providerName: string
  readonly providerProductId?: string | null
  readonly providerPriceId?: string | null
  readonly interval: string
  readonly intervalCount: number
  readonly trialPeriodDays?: number | null
  readonly isActive: boolean
  readonly createdByAdminId?: string | null
}

export interface CreatePlanInput {
  readonly name: string
  readonly description?: string
  readonly providerName: string
  readonly monthlyPriceMicros: number
  readonly interval?: 'month' | 'year'
  readonly intervalCount?: number
  readonly trialPeriodDays?: number
  readonly features?: Partial<PlanFeaturesInput>
  /** Serviços incluídos no plano (persistidos na mesma transação do plano). */
  readonly services?: PlanServiceAssociationInput[]
}

export async function getPlans(): Promise<{ plans: PlanDto[] }> {
  const res = await fetch(`${API_BASE}/v1/plans`, {
    credentials: 'include',
    headers: { Authorization: `Bearer ${API_KEY}` },
  })
  if (!res.ok) {
    const problem = (await res.json().catch(() => ({}))) as { code?: string; title?: string }
    throw new Error(problem.title ?? problem.code ?? `HTTP ${res.status}`)
  }
  return (await res.json()) as { plans: PlanDto[] }
}

export async function createPlan(input: CreatePlanInput): Promise<{ plan: PlanDto }> {
  const res = await fetch(`${API_BASE}/v1/plans`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(input),
  })
  if (!res.ok) {
    const problem = (await res.json().catch(() => ({}))) as { code?: string; title?: string }
    throw new Error(problem.title ?? problem.code ?? `HTTP ${res.status}`)
  }
  return (await res.json()) as { plan: PlanDto }
}

// ---------------------------------------------------------------------------
// Catálogo comercial — serviços, planos e associação
// ---------------------------------------------------------------------------

const parseProblemError = async (res: Response): Promise<Error> => {
  const problem = (await res.json().catch(() => ({}))) as { code?: string; title?: string; detail?: string }
  return Object.assign(new Error(problem.title ?? problem.detail ?? problem.code ?? `HTTP ${res.status}`), {
    status: res.status,
    code: problem.code,
  })
}

/** Request JSON autenticado (sessão do dashboard + API key) para o catálogo. */
const catalogRequest = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const hasBody = init?.body !== undefined
  const res = await fetch(`${API_BASE}/v1${path}`, {
    credentials: 'include',
    ...init,
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  })
  if (!res.ok) throw await parseProblemError(res)
  return (await res.json()) as T
}

// ---------------------------------------------------------------------------
// Administração global de organizações (etapas 2.1/2.2)
// ---------------------------------------------------------------------------

export type AdminSubscriptionStatus =
  'incomplete' | 'trialing' | 'active' | 'past_due' | 'canceled' | 'unpaid' | 'paused' | 'incomplete_expired'

export interface AdminOrganizationPlanDto {
  readonly id: string
  readonly name: string
  readonly slug: string
}

export interface AdminOrganizationListItemDto {
  readonly tenantId: string
  readonly name: string
  readonly legalName: string | null
  readonly document: string | null
  readonly type: string
  readonly status: string
  readonly onboardingStatus: string
  readonly createdAt: string
  readonly plan: AdminOrganizationPlanDto | null
  readonly assignedPlan: AdminOrganizationPlanDto | null
  readonly subscriptionStatus: AdminSubscriptionStatus | null
  readonly currentPeriodEnd: string | null
  readonly usage: {
    readonly units: number
    readonly eventCount: number
  }
}

export interface AdminOrganizationsResponse {
  readonly organizations: AdminOrganizationListItemDto[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
}

export interface AdminOrganizationsQuery {
  readonly search?: string
  readonly status?: string
  readonly onboardingStatus?: string
  readonly planId?: string
  readonly subscriptionStatus?: AdminSubscriptionStatus | 'none'
  readonly page?: number
  readonly pageSize?: number
}

const adminOrganizationsPath = (query: AdminOrganizationsQuery): string => {
  const params = new URLSearchParams()
  if (query.search?.trim()) params.set('search', query.search.trim())
  if (query.status) params.set('status', query.status)
  if (query.onboardingStatus) params.set('onboardingStatus', query.onboardingStatus)
  if (query.planId) params.set('planId', query.planId)
  if (query.subscriptionStatus) params.set('subscriptionStatus', query.subscriptionStatus)
  if (query.page) params.set('page', String(query.page))
  if (query.pageSize) params.set('pageSize', String(query.pageSize))
  const suffix = params.size > 0 ? `?${params.toString()}` : ''
  return `/admin/organizations${suffix}`
}

export async function getAdminOrganizations(
  query: AdminOrganizationsQuery = {},
): Promise<AdminOrganizationsResponse> {
  return catalogRequest<AdminOrganizationsResponse>(adminOrganizationsPath(query))
}

export interface CreateAdminOrganizationInput {
  readonly name: string
  readonly legalName?: string | null
  readonly document?: string | null
  readonly dataRegion?: string
  readonly owner: {
    readonly name: string
    readonly email: string
  }
  readonly planId: string
  readonly reason?: string
}

export interface CreateAdminOrganizationResponse {
  readonly organization: {
    readonly tenantId: string
    readonly name: string
    readonly legalName: string | null
    readonly document: string | null
    readonly type: string
    readonly status: string
    readonly onboardingStatus: string
    readonly dataRegion: string
    readonly termsVersion: string | null
  }
  readonly owner: {
    readonly name: string
    readonly email: string
    readonly state: 'member' | 'invited'
    readonly userId: string | null
  }
  readonly assignment: AdminPlanAssignmentDto
  readonly invitation: { readonly token: string; readonly expiresAt: string } | null
}

/** POST /v1/admin/organizations — cadastro administrativo com owner e plano. */
export async function createAdminOrganization(
  input: CreateAdminOrganizationInput,
): Promise<CreateAdminOrganizationResponse> {
  return catalogRequest<CreateAdminOrganizationResponse>('/admin/organizations', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export interface AdminOrganizationMemberDto {
  readonly userId: string
  readonly name: string
  readonly email: string
  readonly role: string
  readonly joinedAt: string
}

export interface AdminPlanServiceDto {
  readonly service: {
    readonly id: string
    readonly name: string
    readonly slug: string
  }
  readonly enabled: boolean
  readonly includedQuantity: number | null
  readonly maxUsage: number | null
}

export interface AdminSubscriptionDto {
  readonly id: string
  readonly status: AdminSubscriptionStatus
  readonly periodStart: string
  readonly periodEnd: string
  readonly currentPeriodStart: string | null
  readonly currentPeriodEnd: string | null
  readonly trialStart: string | null
  readonly trialEnd: string | null
  readonly canceledAt: string | null
  readonly createdAt: string
  readonly plan: AdminOrganizationPlanDto & {
    readonly currency: string
    readonly monthlyPriceMicros: number
    readonly interval: string
    readonly intervalCount: number
    readonly trialPeriodDays: number | null
  }
  readonly services: AdminPlanServiceDto[]
}

export type AdminPlanAssignmentStatus = 'active' | 'superseded' | 'canceled'

export interface AdminPlanAssignmentDto {
  readonly assignmentId: string
  readonly status: AdminPlanAssignmentStatus
  readonly startedAt: string
  readonly endedAt: string | null
  readonly endReason: string | null
  readonly agreedPriceMicros: number
  readonly currency: string
  readonly source: string
  readonly changeReason: string | null
  readonly providerSyncStatus: string
  readonly subscriptionId: string | null
  readonly commercialSnapshot: Record<string, unknown>
  readonly plan: AdminSubscriptionDto['plan'] & {
    readonly status: string
    readonly isActive: boolean
  }
  readonly createdByAdmin: {
    readonly id: string
    readonly name: string
    readonly email: string
  } | null
}

export interface AdminUsageBySourceDto {
  readonly source: string | null
  readonly units: number
  readonly eventCount: number
}

export interface AdminUsageHistoryDto {
  readonly periodStart: string
  readonly units: number
  readonly eventCount: number
}

export interface AdminUsageEventDto {
  readonly eventId: string
  readonly occurredAt: string
  readonly eventType: string
  readonly kind: string
  readonly units: number
  readonly billable: boolean
  readonly source: string | null
}

export interface AdminUsageDto {
  readonly periodStart: string
  readonly periodEnd: string
  readonly totalEvents: number
  readonly billableUnits: number
  readonly hasUsageData: boolean
  readonly monthlyQuota: number | null
  readonly softThresholdPercent: number
  readonly isSoftLimitReached: boolean
  readonly isHardLimitReached: boolean
  readonly remainingUnits: number | null
  readonly utilizationPercent: number | null
  readonly bySource: AdminUsageBySourceDto[]
  readonly history: AdminUsageHistoryDto[]
  readonly events: AdminUsageEventDto[]
}

export interface AdminInvoicePaymentDto {
  readonly id: string
  readonly status: string
  readonly amountMicros: number
  readonly currency: string
  readonly paidAt: string | null
  readonly receiptUrl: string | null
}

export interface AdminInvoiceDto {
  readonly id: string
  readonly number: string
  readonly status: string
  readonly amountDueMicros: number | null
  readonly amountPaidMicros: number | null
  readonly currency: string
  readonly dueDate: string | null
  readonly paidAt: string | null
  readonly createdAt: string
  readonly payments: AdminInvoicePaymentDto[]
}

export interface AdminFinanceTotalDto {
  readonly currency: string
  readonly totalInvoicedMicros: number
  readonly totalPaidMicros: number
  readonly totalPendingMicros: number
}

export interface AdminFinanceDto {
  readonly totals: AdminFinanceTotalDto[]
  readonly openInvoicesCount: number
  readonly overdueInvoicesCount: number
  readonly invoices: AdminInvoiceDto[]
}

export interface AdminOrganizationDetailResponse {
  readonly organization: {
    readonly tenantId: string
    readonly name: string
    readonly legalName: string | null
    readonly document: string | null
    readonly type: string
    readonly status: string
    readonly onboardingStatus: string
    readonly termsAcceptedAt: string | null
    readonly termsAcceptedBy: string | null
    readonly termsVersion: string | null
    readonly dataRegion: string
    readonly rateLimitRps: number
    readonly burst: number
    readonly monthlyQuota: number | null
    readonly createdAt: string
  }
  readonly members: AdminOrganizationMemberDto[]
  readonly assignment: AdminPlanAssignmentDto | null
  readonly subscription: AdminSubscriptionDto | null
  readonly usage: AdminUsageDto
  readonly finance: AdminFinanceDto
}

export async function getAdminOrganization(tenantId: string): Promise<AdminOrganizationDetailResponse> {
  return catalogRequest<AdminOrganizationDetailResponse>(`/admin/organizations/${tenantId}`)
}

export async function getAdminOrganizationUsage(
  tenantId: string,
  period?: { readonly periodStart?: string; readonly periodEnd?: string },
): Promise<{ usage: AdminUsageDto }> {
  const params = new URLSearchParams()
  if (period?.periodStart) params.set('periodStart', period.periodStart)
  if (period?.periodEnd) params.set('periodEnd', period.periodEnd)
  const suffix = params.size > 0 ? `?${params.toString()}` : ''
  return catalogRequest<{ usage: AdminUsageDto }>(`/admin/organizations/${tenantId}/usage${suffix}`)
}

export async function getAdminPlanAssignment(
  tenantId: string,
): Promise<{ assignment: AdminPlanAssignmentDto | null }> {
  return catalogRequest<{ assignment: AdminPlanAssignmentDto | null }>(
    `/admin/organizations/${tenantId}/plan-assignment`,
  )
}

export async function getAdminPlanAssignmentHistory(
  tenantId: string,
): Promise<{ history: AdminPlanAssignmentDto[] }> {
  return catalogRequest<{ history: AdminPlanAssignmentDto[] }>(
    `/admin/organizations/${tenantId}/plan-assignment/history`,
  )
}

export async function createAdminPlanAssignment(
  tenantId: string,
  input: { readonly planId: string; readonly reason?: string },
): Promise<{ assignment: AdminPlanAssignmentDto }> {
  return catalogRequest<{ assignment: AdminPlanAssignmentDto }>(
    `/admin/organizations/${tenantId}/plan-assignment`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  )
}

export async function replaceAdminPlanAssignment(
  tenantId: string,
  input: { readonly planId: string; readonly expectedAssignmentId: string; readonly reason?: string },
): Promise<{ assignment: AdminPlanAssignmentDto }> {
  return catalogRequest<{ assignment: AdminPlanAssignmentDto }>(
    `/admin/organizations/${tenantId}/plan-assignment`,
    {
      method: 'PUT',
      body: JSON.stringify(input),
    },
  )
}

export type ServiceStatus = 'active' | 'archived'

/** Serviço comercial do catálogo (global, sem tenant). */
export interface ServiceDto {
  readonly id: string
  readonly name: string
  readonly slug: string
  readonly description: string | null
  readonly status: ServiceStatus
  readonly metadata: Record<string, unknown>
  readonly createdAt: string
  readonly updatedAt: string
}

export interface CreateServiceInput {
  readonly name: string
  readonly slug?: string
  readonly description?: string | null
  readonly metadata?: Record<string, unknown>
}

export interface UpdateServiceInput {
  readonly name?: string
  readonly slug?: string
  readonly description?: string | null
  readonly metadata?: Record<string, unknown>
}

export interface ListServicesParams {
  readonly status?: ServiceStatus
  readonly search?: string
}

export async function getServices(params: ListServicesParams = {}): Promise<{ services: ServiceDto[] }> {
  const query = new URLSearchParams()
  if (params.status !== undefined) query.set('status', params.status)
  if (params.search !== undefined && params.search.trim() !== '') query.set('search', params.search.trim())
  const suffix = query.size > 0 ? `?${query.toString()}` : ''
  return catalogRequest<{ services: ServiceDto[] }>(`/services${suffix}`)
}

export async function getService(id: string): Promise<{ service: ServiceDto }> {
  return catalogRequest<{ service: ServiceDto }>(`/services/${id}`)
}

export async function createService(input: CreateServiceInput): Promise<{ service: ServiceDto }> {
  return catalogRequest<{ service: ServiceDto }>('/services', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export async function updateService(id: string, input: UpdateServiceInput): Promise<{ service: ServiceDto }> {
  return catalogRequest<{ service: ServiceDto }>(`/services/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  })
}

export async function archiveService(id: string): Promise<{ service: ServiceDto }> {
  return catalogRequest<{ service: ServiceDto }>(`/services/${id}/archive`, { method: 'POST' })
}

export async function reactivateService(id: string): Promise<{ service: ServiceDto }> {
  return catalogRequest<{ service: ServiceDto }>(`/services/${id}/reactivate`, { method: 'POST' })
}

/** Configuração específica do vínculo plano ↔ serviço. */
export interface PlanServiceLinkDto {
  readonly service: ServiceDto
  readonly enabled: boolean
  /** Franquia específica do serviço; `null` = herda a franquia global do plano. */
  readonly includedQuantity: number | null
  /** Limite de uso do serviço; `null` = ilimitado. */
  readonly maxUsage: number | null
  readonly config: Record<string, unknown>
  readonly createdAt: string
  readonly updatedAt: string
}

export interface PlanServiceAssociationInput {
  readonly serviceId: string
  readonly enabled?: boolean
  readonly includedQuantity?: number | null
  readonly maxUsage?: number | null
  readonly config?: Record<string, unknown>
}

export interface PlanFeaturesInput {
  readonly currency: 'BRL' | 'USD' | 'EUR'
  readonly validationsIncluded: number
  readonly overagePriceMicros: number
  readonly debitMode: 'strict' | 'grace'
  readonly trialDays?: number
  readonly features: string[]
  /** Se o plano permite comercialmente uso excedente de validações. */
  readonly overageAllowed: boolean
  /** Teto máximo de unidades excedentes adicionais por ciclo. Null = sem teto quantitativo. */
  readonly maxOverageUnits: number | null
}

export interface UpdatePlanInput {
  readonly name?: string
  readonly description?: string | null
  readonly monthlyPriceMicros?: number
  readonly interval?: 'month' | 'year'
  readonly intervalCount?: number
  readonly trialPeriodDays?: number
  readonly features?: Partial<PlanFeaturesInput>
  readonly idempotencyKey?: string
  /** Quando presente, substitui o conjunto de serviços do plano. */
  readonly services?: PlanServiceAssociationInput[]
  /** Fingerprint das associações lido ao abrir o editor. */
  readonly expectedServicesVersion?: string
}

export async function getPlanDetail(
  id: string,
): Promise<{ plan: PlanDto; services: PlanServiceLinkDto[]; servicesVersion: string }> {
  return catalogRequest<{ plan: PlanDto; services: PlanServiceLinkDto[]; servicesVersion: string }>(
    `/plans/${id}`,
  )
}

export async function updatePlan(id: string, input: UpdatePlanInput): Promise<{ plan: PlanDto }> {
  return catalogRequest<{ plan: PlanDto }>(`/plans/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  })
}

export async function archivePlan(id: string): Promise<{ ok: boolean }> {
  return catalogRequest<{ ok: boolean }>(`/plans/${id}/archive`, { method: 'POST' })
}

export async function reactivatePlan(id: string): Promise<{ plan: PlanDto }> {
  return catalogRequest<{ plan: PlanDto }>(`/plans/${id}/reactivate`, { method: 'POST' })
}

/** Serviços ativos disponíveis para novas associações. */
export async function getAvailableServices(): Promise<{ services: ServiceDto[] }> {
  return catalogRequest<{ services: ServiceDto[] }>('/plans/available-services')
}

export async function getPlanServices(planId: string): Promise<{ services: PlanServiceLinkDto[] }> {
  return catalogRequest<{ services: PlanServiceLinkDto[] }>(`/plans/${planId}/services`)
}

export async function replacePlanServices(
  planId: string,
  services: PlanServiceAssociationInput[],
): Promise<{ services: PlanServiceLinkDto[] }> {
  return catalogRequest<{ services: PlanServiceLinkDto[] }>(`/plans/${planId}/services`, {
    method: 'PUT',
    body: JSON.stringify({ services }),
  })
}

// ---------------------------------------------------------------------------
// Wallet da organização (consulta e ajustes administrativos auditados)
// ---------------------------------------------------------------------------

export interface AdminWalletOverview {
  readonly currency: string
  readonly balance: {
    readonly availableBalanceMicros: string
    readonly reservedBalanceMicros: string
    readonly totalBalanceMicros: string
    readonly version: number
    readonly updatedAt: string | null
  }
  readonly totals: {
    readonly overageDebitMicros: string
    readonly creditMicros: string
    readonly releaseMicros: string
    readonly adjustmentMicros: string
  }
  readonly overage: {
    readonly enabled: boolean
    readonly unitPriceMicros: string
    readonly currency: string
    readonly hasSufficientBalance: boolean
  }
}

export interface AdminWalletEntry {
  readonly entryId: string
  readonly entryType: 'credit' | 'debit' | 'reservation' | 'release' | 'adjustment'
  readonly amountMicros: string
  readonly balanceAfterMicros: string
  readonly currency: string
  readonly validationId: string | null
  readonly actor: string
  readonly reason: string | null
  readonly createdAt: string
}

export interface AdminWalletOperation {
  readonly financialOpId: string
  readonly reservationId: string
  readonly validationId: string
  readonly status: 'not_required' | 'reserved' | 'captured' | 'released' | 'failed' | 'ambiguous'
  readonly amountMicros: string
  readonly currency: string
  readonly failureReason: string | null
  readonly updatedAt: string
}

export async function getAdminWallet(tenantId: string): Promise<AdminWalletOverview> {
  return catalogRequest<AdminWalletOverview>(`/admin/organizations/${tenantId}/wallet`)
}

export async function getAdminWalletEntries(
  tenantId: string,
  page: { limit: number; offset: number } = { limit: 50, offset: 0 },
): Promise<{ entries: AdminWalletEntry[]; limit: number; offset: number }> {
  return catalogRequest<{ entries: AdminWalletEntry[]; limit: number; offset: number }>(
    `/admin/organizations/${tenantId}/wallet/entries?limit=${page.limit}&offset=${page.offset}`,
  )
}

export async function getAdminWalletOperations(
  tenantId: string,
  page: { limit: number; offset: number } = { limit: 50, offset: 0 },
): Promise<{ operations: AdminWalletOperation[]; limit: number; offset: number }> {
  return catalogRequest<{ operations: AdminWalletOperation[]; limit: number; offset: number }>(
    `/admin/organizations/${tenantId}/wallet/operations?pending=true&limit=${page.limit}&offset=${page.offset}`,
  )
}

export async function mutateAdminWallet(
  tenantId: string,
  operation: 'credit' | 'adjust',
  input: {
    readonly amountMicros: string
    readonly currency?: string
    readonly reason: string
    readonly idempotencyKey: string
  },
): Promise<{ status: 'adjusted' | 'replayed'; entryId: string }> {
  return catalogRequest<{ status: 'adjusted' | 'replayed'; entryId: string }>(
    `/admin/organizations/${tenantId}/wallet/${operation}`,
    { method: 'POST', body: JSON.stringify(input) },
  )
}

export async function reconcileAdminWallet(tenantId: string): Promise<{ financialAmbiguous: number }> {
  return catalogRequest<{ financialAmbiguous: number }>(`/admin/organizations/${tenantId}/wallet/reconcile`, {
    method: 'POST',
  })
}
