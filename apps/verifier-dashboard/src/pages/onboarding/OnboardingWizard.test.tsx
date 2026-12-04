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
let requests: Array<{ method: string; path: string; body?: unknown }>

const assignment = {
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
    termsVersion: '1.0.0',
    termsDocumentHash: 'hash',
    dataRegion: 'sa-east-1',
    rateLimitRps: 50,
    burst: 100,
    monthlyQuota: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    role: 'owner',
  },
  assignment,
  members: [],
  invitations: [],
  subscription: null,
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
  return onComplete
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('OnboardingWizard', () => {
  it('percorre empresa, presença, membros e revisão sem criar assinatura', async () => {
    step = 'company'
    websiteUrl = null
    organizationName = 'Empresa Wizard'
    requests = []
    mockWizardFetch()

    const onComplete = renderWizard()
    await expect.element(page.getByLabelText('Nome fantasia')).toHaveValue('Empresa Wizard')
    await page.getByRole('button', { name: 'Salvar e continuar' }).click()

    await expect.element(page.getByLabelText('URL do site')).toBeVisible()
    await page.getByLabelText('URL do site').fill('https://empresa.test')
    await page.getByRole('button', { name: 'Salvar e continuar' }).click()

    await expect.element(page.getByText('Convites pendentes')).toBeVisible()
    await page.getByRole('button', { name: 'Revisar informações' }).click()

    await expect.element(page.getByText('Plano Pro', { exact: true })).toBeVisible()
    await expect.element(page.getByText('R$ 149,90 / mês')).toBeVisible()
    await page.getByRole('button', { name: 'Preparar para contratação' }).click()

    await expect.element(page.getByText('Configuração cadastral concluída')).toBeVisible()
    expect(onComplete).toHaveBeenCalled()
    expect(step).toBe('billing')
    expect(
      requests.some((request) => request.path.includes('subscription') || request.path.includes('stripe')),
    ).toBe(false)
  })

  it('valida a URL antes de persistir', async () => {
    step = 'presence'
    websiteUrl = null
    organizationName = 'Empresa Wizard'
    requests = []
    mockWizardFetch()

    renderWizard()
    await expect.element(page.getByLabelText('URL do site')).toBeVisible()
    await page.getByLabelText('URL do site').fill('url-invalida')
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
    requests = []
    mockWizardFetch()

    renderWizard()
    await expect.element(page.getByText('Revisão das informações')).toBeVisible()
    await expect.element(page.getByText('Empresa Retomada')).toBeVisible()
    await expect.element(page.getByText('https://empresa.test')).toBeVisible()
  })
})
