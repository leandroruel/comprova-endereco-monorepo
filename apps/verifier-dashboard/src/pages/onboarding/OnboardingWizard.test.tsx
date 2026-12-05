import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import { OnboardingWizard } from './OnboardingWizard'
import type { OnboardingState, OnboardingStep } from '../../api/client'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

let step: OnboardingStep
let websiteUrl: string | null
let organizationName: string
let termsAcceptedAt: string | null
let configuredTermsVersion: string
let organizationTermsVersion: string
let hasAssignment: boolean
let requests: Array<{ method: string; path: string; body?: unknown }>
let deferStepAdvance = false
let releaseStepAdvance: (() => void) | null = null

const assignment = {
  assignmentId: 'assignment-1',
  planId: 'plan-1',
  name: 'Plano Pro',
  slug: 'plano-pro',
  description: 'Plano comercial atribuído',
  agreedPriceMicros: 149_900_000,
  currency: 'BRL',
  interval: 'month',
  intervalCount: 1,
  trialPeriodDays: 14,
  includedValidations: 100,
  includedCredentials: 0,
  features: {},
  services: [],
  startedAt: '2026-01-01T00:00:00.000Z',
}

const state = (): OnboardingState => ({
  organization: {
    tenantId: 'org-1',
    name: organizationName,
    legalName: 'Empresa Ltda',
    document: '12345678000199',
    type: 'organization',
    status: 'active',
    onboardingStatus: 'pending',
    websiteUrl,
    onboardingStep: step,
    onboardingUpdatedAt: '2026-01-01T00:00:00.000Z',
    termsAcceptedAt,
    termsAcceptedBy: termsAcceptedAt ? 'owner-1' : null,
    termsVersion: organizationTermsVersion,
    termsDocumentHash: 'hash',
    dataRegion: 'sa-east-1',
    rateLimitRps: 50,
    burst: 100,
    monthlyQuota: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    role: 'owner',
  },
  assignment: hasAssignment ? assignment : null,
  members: [],
  invitations: [],
  subscription: null,
})

const billingState = () => ({
  assignment: hasAssignment ? assignment : null,
  operation: null,
  subscription: null,
  paymentIntent: null,
  onboardingStatus: 'pending',
  accessAuthorized: false,
  blockedReason: hasAssignment ? null : 'PLAN_ASSIGNMENT_REQUIRED',
})

const mockWizardFetch = () =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      requests.push({ method, path: url, body })
      if (method === 'GET' && url.endsWith('/onboarding')) return json(state())
      if (method === 'GET' && url.endsWith('/billing')) return json(billingState())
      if (method === 'GET' && url.endsWith('/terms-version')) {
        return json({ version: configuredTermsVersion, approved: true, documentHash: 'hash' })
      }
      if (method === 'PATCH') {
        organizationName = (body as { name: string }).name
        return json(state().organization)
      }
      if (method === 'PUT' && url.endsWith('/website')) {
        websiteUrl = (body as { websiteUrl: string }).websiteUrl
        return json({ websiteUrl })
      }
      if (method === 'POST' && url.endsWith('/onboarding/step')) {
        step = (body as { step: OnboardingStep }).step
        if (deferStepAdvance) {
          await new Promise<void>((resolve) => {
            releaseStepAdvance = resolve
          })
        }
        return json(state().organization)
      }
      if (method === 'POST' && url.endsWith('/onboarding/complete')) {
        termsAcceptedAt = '2026-01-02T00:00:00.000Z'
        organizationTermsVersion = (body as { termsVersion: string }).termsVersion
        return json(state().organization)
      }
      if (method === 'POST' && url.endsWith('/invitations')) {
        return json({ token: 'invite-token-123' }, 201)
      }
      throw new Error(`Unexpected ${method} ${url}`)
    }),
  )

const renderWizard = (onComplete = vi.fn()) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <OnboardingWizard tenantId="org-1" onComplete={onComplete} />
    </QueryClientProvider>,
  )
  return { onComplete, queryClient }
}

afterEach(() => {
  vi.unstubAllGlobals()
  deferStepAdvance = false
  releaseStepAdvance = null
})

describe('OnboardingWizard', () => {
  it('percorre empresa, presença, membros e revisão sem criar assinatura', async () => {
    step = 'company'
    websiteUrl = null
    organizationName = 'Empresa Wizard'
    termsAcceptedAt = null
    configuredTermsVersion = '1.0.0'
    organizationTermsVersion = '1.0.0'
    hasAssignment = true
    requests = []
    mockWizardFetch()

    const { onComplete } = renderWizard()
    await expect
      .element(page.getByRole('textbox', { name: 'Nome fantasia' }))
      .toHaveValue('Empresa Wizard')
    await page.getByRole('button', { name: 'Salvar e continuar' }).click()

    await expect.element(page.getByRole('textbox', { name: 'URL do site' })).toBeVisible()
    await page.getByRole('textbox', { name: 'URL do site' }).fill('https://empresa.test')
    await page.getByRole('button', { name: 'Salvar e continuar' }).click()

    await expect.element(page.getByText('Convites pendentes')).toBeVisible()
    await page.getByRole('button', { name: 'Revisar informações' }).click()

    await expect.element(page.getByText('Plano Pro', { exact: true })).toBeVisible()
    await expect.element(page.getByText('R$ 149,90 / mês')).toBeVisible()
    const termsCheckbox = page.getByRole('checkbox')
    await expect.element(termsCheckbox).toBeVisible()
    termsCheckbox.element().click()
    await page.getByRole('button', { name: 'Registrar aceite dos termos' }).click()
    await expect.element(page.getByText('Termos da versão 1.0.0 já aceitos.')).toBeVisible()
    await page.getByRole('button', { name: 'Continuar para contratação' }).click()

    await expect.element(page.getByText('Contratação e ativação')).toBeVisible()
    expect(onComplete).not.toHaveBeenCalled()
    expect(step).toBe('billing')
    expect(
      requests.some((request) => request.path.includes('subscription') || request.path.includes('stripe')),
    ).toBe(false)
  })

  it('valida a URL antes de persistir', async () => {
    step = 'presence'
    websiteUrl = null
    organizationName = 'Empresa Wizard'
    termsAcceptedAt = null
    configuredTermsVersion = '1.0.0'
    organizationTermsVersion = '1.0.0'
    hasAssignment = true
    requests = []
    mockWizardFetch()

    renderWizard()
    await expect.element(page.getByRole('textbox', { name: 'URL do site' })).toBeVisible()
    await page.getByRole('textbox', { name: 'URL do site' }).fill('url-invalida')
    await page.getByRole('button', { name: 'Salvar e continuar' }).click()

    await expect
      .element(page.getByRole('alert'))
      .toHaveTextContent('Informe uma URL válida, incluindo http:// ou https://.')
    expect(requests.some((request) => request.method === 'PUT')).toBe(false)
  })

  it('retoma na etapa persistida pelo backend', async () => {
    step = 'review'
    websiteUrl = 'https://empresa.test'
    organizationName = 'Empresa Retomada'
    termsAcceptedAt = '2026-01-02T00:00:00.000Z'
    configuredTermsVersion = '1.0.0'
    organizationTermsVersion = '1.0.0'
    hasAssignment = true
    requests = []
    mockWizardFetch()

    renderWizard()
    await expect.element(page.getByText('Revisão das informações')).toBeVisible()
    await expect.element(page.getByText('Empresa Retomada')).toBeVisible()
    await expect.element(page.getByText('https://empresa.test')).toBeVisible()
    await expect.element(page.getByText('Termos da versão 1.0.0 já aceitos.')).toBeVisible()
  })

  it('bloqueia convite enquanto a navegação para a próxima etapa está pendente', async () => {
    step = 'members'
    websiteUrl = 'https://empresa.test'
    organizationName = 'Empresa com Navegação Pendente'
    termsAcceptedAt = null
    configuredTermsVersion = '1.0.0'
    organizationTermsVersion = '1.0.0'
    hasAssignment = true
    requests = []
    deferStepAdvance = true
    mockWizardFetch()

    renderWizard()
    await expect.element(page.getByText('Convites pendentes')).toBeVisible()
    await page.getByRole('button', { name: 'Revisar informações' }).click()

    await expect.element(page.getByRole('button', { name: 'Revisar informações' })).toBeDisabled()
    await expect.element(page.getByRole('button', { name: 'Convidar' })).toBeDisabled()
    page.getByRole('button', { name: 'Convidar' }).element().closest('form')?.requestSubmit()
    expect(requests.some((request) => request.path.endsWith('/invitations'))).toBe(false)

    releaseStepAdvance?.()
    await expect.element(page.getByText('Revisão das informações')).toBeVisible()
  })

  it('solicita novo aceite quando a versão dos termos muda', async () => {
    step = 'review'
    websiteUrl = 'https://empresa.test'
    organizationName = 'Empresa com Termos Antigos'
    termsAcceptedAt = '2026-01-02T00:00:00.000Z'
    configuredTermsVersion = '2.0.0'
    organizationTermsVersion = '1.0.0'
    hasAssignment = true
    requests = []
    mockWizardFetch()

    renderWizard()
    await expect.element(page.getByText('Empresa com Termos Antigos')).toBeVisible()
    await expect.element(page.getByText(/Versão 2\.0\.0/)).toBeVisible()
    await expect
      .element(page.getByRole('checkbox'))
      .toBeVisible()
  })

  it('desabilita o aceite se a versão mudar depois da marcação', async () => {
    step = 'review'
    websiteUrl = 'https://empresa.test'
    organizationName = 'Empresa com Versão Atualizada'
    termsAcceptedAt = null
    configuredTermsVersion = '1.0.0'
    organizationTermsVersion = '1.0.0'
    hasAssignment = true
    requests = []
    mockWizardFetch()

    const { queryClient } = renderWizard()
    const termsCheckbox = page.getByRole('checkbox')
    await expect.element(termsCheckbox).toBeVisible()
    termsCheckbox.element().click()

    configuredTermsVersion = '2.0.0'
    await queryClient.invalidateQueries({ queryKey: ['terms-version'] })

    await expect.element(page.getByText(/Versão 2\.0\.0/)).toBeVisible()
    await expect.element(termsCheckbox).not.toBeChecked()
    await expect.element(page.getByRole('button', { name: 'Registrar aceite dos termos' })).toBeDisabled()
    expect(requests.some((request) => request.path.includes('/onboarding/complete'))).toBe(false)
  })

  it('permite aceitar termos sem plano, mas bloqueia a progressão comercial', async () => {
    step = 'review'
    websiteUrl = 'https://empresa.test'
    organizationName = 'Empresa Sem Plano'
    termsAcceptedAt = null
    configuredTermsVersion = '1.0.0'
    organizationTermsVersion = '1.0.0'
    hasAssignment = false
    requests = []
    mockWizardFetch()

    renderWizard()
    await expect.element(page.getByText('Empresa Sem Plano')).toBeVisible()
    const termsCheckbox = page.getByRole('checkbox')
    await expect.element(termsCheckbox).toBeVisible()
    termsCheckbox.element().click()
    await page.getByRole('button', { name: 'Registrar aceite dos termos' }).click()
    await expect.element(page.getByText('Termos da versão 1.0.0 já aceitos.')).toBeVisible()
    await page.getByRole('button', { name: 'Continuar para contratação' }).click()
    await expect.element(page.getByText('Contratação e ativação')).toBeVisible()
    await expect.element(page.getByText(/O administrador ainda não atribuiu um plano vigente/)).toBeVisible()
    await expect.element(page.getByRole('button', { name: 'Confirmar contratação' })).toBeDisabled()
    expect(requests.some((request) => request.path.includes('/onboarding/complete'))).toBe(true)
    expect(requests.some((request) => request.path.includes('/onboarding/step'))).toBe(true)
  })
})
