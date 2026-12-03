import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import type { AdminOrganizationListItemDto, AdminOrganizationsResponse, PlanDto } from '@/api/client'
import { Alerts } from '@/components/base/alert/alert'
import { AppProviders } from '@/test-utils/app-providers'
import { jsonResponse, mockFetch } from '@/test-utils/mock-fetch'
import OrganizationsPage from './Organizations'

const NOW = '2026-11-30T12:00:00.000Z'
const PLAN_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'

const makeOrganization = (
  overrides: Partial<AdminOrganizationListItemDto> = {},
): AdminOrganizationListItemDto => ({
  tenantId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  name: 'Alpha Corp',
  legalName: 'Alpha Corp Ltda',
  document: '11111111000111',
  type: 'organization',
  status: 'active',
  onboardingStatus: 'completed',
  createdAt: NOW,
  plan: { id: PLAN_ID, name: 'Plano Pro', slug: 'plano-pro' },
  assignedPlan: { id: PLAN_ID, name: 'Plano Pro', slug: 'plano-pro' },
  subscriptionStatus: 'active',
  currentPeriodEnd: '2026-12-31T00:00:00.000Z',
  usage: { units: 12, eventCount: 4 },
  ...overrides,
})

const listResponse = (
  organizations: AdminOrganizationListItemDto[],
  total = organizations.length,
): AdminOrganizationsResponse => ({ organizations, total, page: 1, pageSize: 20 })

const makePlan = (): PlanDto => ({
  id: PLAN_ID,
  name: 'Plano Pro',
  slug: 'plano-pro',
  description: null,
  billingModel: 'postpaid',
  currency: 'BRL',
  monthlyPriceMicros: 149_900_000,
  includedValidations: 100,
  includedCredentials: 0,
  pricePerValidationMicros: 20_000,
  pricePerCredentialMicros: 0,
  features: {},
  status: 'active',
  metadata: {},
  createdAt: NOW,
  updatedAt: NOW,
  providerName: 'stripe',
  providerProductId: 'prod_pro',
  providerPriceId: 'price_pro',
  interval: 'month',
  intervalCount: 1,
  trialPeriodDays: 14,
  isActive: true,
})

const renderPage = (onNavigate = vi.fn()) => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return {
    onNavigate,
    ...render(
      <QueryClientProvider client={queryClient}>
        <AppProviders>
          <Alerts />
          <OrganizationsPage onNavigate={onNavigate} />
        </AppProviders>
      </QueryClientProvider>,
    ),
  }
}

const commonRoutes =
  (response: AdminOrganizationsResponse) =>
  ({ method, path }: { method: string; path: string }) => {
    if (method === 'GET' && path === '/v1/plans') return jsonResponse({ plans: [makePlan()] })
    if (method === 'GET' && path === '/v1/organizations/terms-version') {
      return jsonResponse({ version: '1.0.0', approved: true, documentHash: 'abc' })
    }
    if (method === 'GET' && path.startsWith('/v1/admin/organizations')) return jsonResponse(response)
  }

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('OrganizationsPage', () => {
  it('carrega a listagem global com plano, assinatura e consumo', async () => {
    mockFetch(commonRoutes(listResponse([makeOrganization()])))

    await renderPage()

    await expect.element(page.getByText('Alpha Corp', { exact: true })).toBeVisible()
    await expect
      .element(
        page
          .getByRole('grid', { name: 'Organizações administradas' })
          .getByText('Plano Pro', { exact: true }),
      )
      .toBeVisible()
    await expect.element(page.getByRole('gridcell', { name: 'Ativa', exact: true }).first()).toBeVisible()
    await expect.element(page.getByText('12 un.', { exact: true })).toBeVisible()
  })

  it('executa busca no backend com debounce', async () => {
    const requests = mockFetch(commonRoutes(listResponse([makeOrganization()])))

    await renderPage()
    await expect.element(page.getByText('Alpha Corp', { exact: true })).toBeVisible()
    await page.getByRole('textbox', { name: 'Buscar organizações' }).fill('Beta')

    await expect.poll(() => requests().some((request) => request.path.includes('search=Beta'))).toBe(true)
  })

  it('combina filtros independentes de organização, onboarding, plano e assinatura', async () => {
    const requests = mockFetch(commonRoutes(listResponse([makeOrganization()])))

    await renderPage()
    await expect.element(page.getByText('Alpha Corp', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: /Todos os status/ }).click()
    await page.getByRole('option', { name: 'Pendente' }).click()
    await page.getByRole('button', { name: /Todo o onboarding/ }).click()
    await page.getByRole('option', { name: 'Onboarding pendente' }).click()
    await page.getByRole('button', { name: /Todos os planos/ }).click()
    await page.getByRole('option', { name: 'Plano Pro' }).click()
    await page.getByRole('button', { name: /Todas as assinaturas/ }).click()
    await page.getByRole('option', { name: 'Sem assinatura' }).click()

    await expect
      .poll(() =>
        requests().some(
          (request) =>
            request.path.includes('status=pending') && request.path.includes('onboardingStatus=pending'),
        ),
      )
      .toBe(true)
    await expect
      .poll(() => requests().some((request) => request.path.includes(`planId=${PLAN_ID}`)))
      .toBe(true)
    await expect
      .poll(() => requests().some((request) => request.path.includes('subscriptionStatus=none')))
      .toBe(true)
  })

  it('navega entre páginas preservando os filtros', async () => {
    const requests = mockFetch(commonRoutes(listResponse([makeOrganization()], 40)))

    await renderPage()
    await expect.element(page.getByText('Alpha Corp', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect.poll(() => requests().some((request) => request.path.includes('page=2'))).toBe(true)
    await expect.element(page.getByText('página 2 de 2', { exact: false })).toBeVisible()
  })

  it('mantém a navegação disponível quando uma página fica vazia', async () => {
    mockFetch(
      vi
        .fn()
        .mockImplementationOnce(() =>
          jsonResponse({ ...listResponse([makeOrganization()], 40), pageSize: 1 }),
        )
        .mockImplementation(() => jsonResponse({ organizations: [], total: 40, page: 2, pageSize: 1 })),
    )

    await renderPage()
    await expect.element(page.getByText('Alpha Corp', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Next', exact: true }).click()

    await expect.element(page.getByText('Nenhuma organização encontrada')).toBeVisible()
    await expect.element(page.getByRole('button', { name: 'Previous', exact: true })).toBeEnabled()
  })

  it('apresenta estado sem resultados', async () => {
    mockFetch(commonRoutes(listResponse([], 0)))

    await renderPage()

    await expect.element(page.getByText('Nenhuma organização encontrada')).toBeVisible()
  })

  it('abre os detalhes da organização', async () => {
    const onNavigate = vi.fn()
    mockFetch(commonRoutes(listResponse([makeOrganization()])))

    await renderPage(onNavigate)
    await expect.element(page.getByText('Alpha Corp', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Detalhes', exact: true }).click()

    expect(onNavigate).toHaveBeenCalledWith('organization-detail', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
  })

  it('mantém a criação de organizações funcionando', async () => {
    const requests = mockFetch(({ method, path, body }) => {
      if (method === 'POST' && path === '/v1/organizations') {
        return jsonResponse({ tenantId: 'new-org', name: (body as { name: string }).name }, 201)
      }
      return commonRoutes(listResponse([]))({ method, path })
    })

    await renderPage()
    await expect.element(page.getByText('Nenhuma organização encontrada')).toBeVisible()
    await page.getByRole('button', { name: 'Nova organização' }).click()
    await page.getByRole('textbox', { name: 'Nome da organização' }).fill('Nova Empresa')
    await page.getByRole('button', { name: 'Criar organização', exact: true }).click()

    await expect.element(page.getByText('Organização criada')).toBeVisible()
    expect(
      requests().some((request) => request.method === 'POST' && request.path === '/v1/organizations'),
    ).toBe(true)
  })
})
