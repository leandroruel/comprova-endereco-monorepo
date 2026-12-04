import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import { BillingStep } from './BillingStep'
import type { OnboardingOrganization, VerifierBillingState } from '../../api/client'

const api = vi.hoisted(() => ({
  getBillingState: vi.fn(),
  activateBilling: vi.fn(),
}))
vi.mock('../../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/client')>()),
  getBillingState: api.getBillingState,
  activateBilling: api.activateBilling,
}))

const stripeApi = vi.hoisted(() => ({
  createPaymentMethod: vi.fn(),
  confirmCardPayment: vi.fn(),
}))
vi.mock('@stripe/react-stripe-js', () => ({
  Elements: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CardElement: () => <div data-testid="card-element" />,
  useStripe: () => stripeApi,
  useElements: () => ({ getElement: () => ({}) }),
}))
vi.mock('@stripe/stripe-js', () => ({ loadStripe: vi.fn() }))

const assignment = {
  assignmentId: 'assignment-1',
  planId: 'plan-1',
  name: 'Plano Pro',
  slug: 'plano-pro',
  description: null,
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

const organization: OnboardingOrganization = {
  tenantId: 'org-1',
  name: 'Empresa Wizard',
  legalName: 'Empresa Wizard Ltda',
  document: '12345678000199',
  type: 'organization',
  status: 'active',
  onboardingStatus: 'pending',
  websiteUrl: 'https://empresa.test',
  onboardingStep: 'billing',
  onboardingUpdatedAt: null,
  termsVersion: '1.0.0',
  termsDocumentHash: 'hash',
  dataRegion: 'sa-east-1',
  rateLimitRps: 50,
  burst: 100,
  monthlyQuota: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  role: 'owner',
}

const billingState = (overrides: Partial<VerifierBillingState> = {}): VerifierBillingState => ({
  assignment,
  operation: null,
  subscription: null,
  paymentIntent: null,
  onboardingStatus: 'pending',
  accessAuthorized: false,
  blockedReason: null,
  ...overrides,
})

const renderStep = (onComplete = vi.fn()) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <BillingStep
        tenantId="org-1"
        organization={organization}
        assignment={assignment}
        pending={false}
        onBack={vi.fn()}
        onComplete={onComplete}
      />
    </QueryClientProvider>,
  )
  return onComplete
}

afterEach(() => {
  vi.clearAllMocks()
})

describe('BillingStep — retry após timeout', () => {
  it('recarrega a operação e reutiliza o Payment Method original na nova tentativa', async () => {
    api.getBillingState
      .mockResolvedValueOnce(billingState())
      .mockResolvedValueOnce(
        billingState({
          operation: {
            status: 'failed',
            failureClass: 'uncertain',
            providerPaymentMethodId: 'pm_original',
            retryable: false,
          },
        }),
      )
      .mockResolvedValue(
        billingState({
          operation: {
            status: 'succeeded',
            failureClass: null,
            providerPaymentMethodId: 'pm_original',
            retryable: false,
          },
          subscription: { status: 'active' },
          onboardingStatus: 'completed',
          accessAuthorized: true,
        }),
      )
    api.activateBilling.mockRejectedValueOnce(new Error('timeout do Stripe')).mockResolvedValueOnce(
      billingState({
        operation: {
          status: 'succeeded',
          failureClass: null,
          providerPaymentMethodId: 'pm_original',
          retryable: false,
        },
        subscription: { status: 'active' },
        onboardingStatus: 'completed',
        accessAuthorized: true,
      }),
    )
    stripeApi.createPaymentMethod.mockResolvedValue({ paymentMethod: { id: 'pm_original' } })

    renderStep()
    await expect.element(page.getByRole('button', { name: 'Confirmar contratação' })).toBeEnabled()
    await page.getByRole('button', { name: 'Confirmar contratação' }).click()
    await expect.poll(() => api.activateBilling.mock.calls.length).toBe(1)
    await expect.element(page.getByText('timeout do Stripe')).toBeVisible()

    await page.getByRole('button', { name: 'Confirmar contratação' }).click()

    await expect.poll(() => api.activateBilling.mock.calls.length).toBe(2)
    expect(stripeApi.createPaymentMethod).toHaveBeenCalledTimes(1)
    expect(api.getBillingState.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(api.activateBilling.mock.calls[0]?.[1]).toMatchObject({ paymentMethodId: 'pm_original' })
    expect(api.activateBilling.mock.calls[1]?.[1]).toMatchObject({ paymentMethodId: 'pm_original' })
  })
})
