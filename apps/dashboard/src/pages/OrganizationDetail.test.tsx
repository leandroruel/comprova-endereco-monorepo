import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import type { AdminOrganizationDetailResponse, PlanDto } from '@/api/client'
import { Alerts } from '@/components/base/alert/alert'
import { AppProviders } from '@/test-utils/app-providers'
import { jsonResponse, mockFetch } from '@/test-utils/mock-fetch'
import OrganizationDetailPage from './OrganizationDetail'

const TENANT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const NOW = '2026-11-30T12:00:00.000Z'
const ASSIGNMENT_ID = 'abababab-abab-4bab-8bab-abababababab'

const makeAssignment = (
  overrides: Partial<NonNullable<AdminOrganizationDetailResponse['assignment']>> = {},
): AdminOrganizationDetailResponse['assignment'] => ({
  assignmentId: ASSIGNMENT_ID,
  status: 'active',
  startedAt: '2026-11-01T00:00:00.000Z',
  endedAt: null,
  endReason: null,
  agreedPriceMicros: 149_900_000,
  currency: 'BRL',
  source: 'admin',
  changeReason: 'Oferta negociada',
  providerSyncStatus: 'synced',
  subscriptionId: 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd',
  commercialSnapshot: { version: 1 },
  plan: {
    id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    name: 'Plano Pro',
    slug: 'plano-pro',
    currency: 'BRL',
    monthlyPriceMicros: 149_900_000,
    interval: 'month',
    intervalCount: 1,
    trialPeriodDays: 14,
    status: 'active',
    isActive: true,
  },
  createdByAdmin: { id: 'admin-1', name: 'Admin Comercial', email: 'admin@comprova.test' },
  ...overrides,
})

const makePlan = (overrides: Partial<PlanDto> = {}): PlanDto => ({
  id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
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
  overageAllowed: false,
  maxOverageUnits: null,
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
  ...overrides,
})

const makeDetail = (
  overrides: Partial<AdminOrganizationDetailResponse> = {},
): AdminOrganizationDetailResponse => ({
  organization: {
    tenantId: TENANT_ID,
    name: 'Alpha Corp',
    legalName: 'Alpha Corp Ltda',
    document: '11111111000111',
    type: 'organization',
    status: 'active',
    onboardingStatus: 'completed',
    termsAcceptedAt: null,
    termsAcceptedBy: null,
    termsVersion: '1.0.0',
    dataRegion: 'sa-east-1',
    rateLimitRps: 50,
    burst: 100,
    monthlyQuota: 100,
    createdAt: NOW,
  },
  members: [
    {
      userId: 'member-1',
      name: 'Membro Alpha',
      email: 'membro@alpha.test',
      role: 'owner',
      joinedAt: NOW,
    },
  ],
  assignment: makeAssignment(),
  subscription: {
    id: 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd',
    status: 'active',
    periodStart: '2026-11-01T00:00:00.000Z',
    periodEnd: '2026-12-01T00:00:00.000Z',
    currentPeriodStart: '2026-11-01T00:00:00.000Z',
    currentPeriodEnd: '2026-12-31T00:00:00.000Z',
    trialStart: null,
    trialEnd: null,
    canceledAt: null,
    createdAt: NOW,
    plan: {
      id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      name: 'Plano Pro',
      slug: 'plano-pro',
      currency: 'BRL',
      monthlyPriceMicros: 149_900_000,
      interval: 'month',
      intervalCount: 1,
      trialPeriodDays: 14,
    },
    services: [
      {
        service: {
          id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
          name: 'Validação de endereço',
          slug: 'validacao-endereco',
        },
        enabled: true,
        includedQuantity: 100,
        maxUsage: 200,
      },
    ],
  },
  usage: {
    periodStart: '2026-11-01T00:00:00.000Z',
    periodEnd: '2026-12-01T00:00:00.000Z',
    totalEvents: 2,
    billableUnits: 12,
    hasUsageData: true,
    monthlyQuota: 100,
    softThresholdPercent: 80,
    isSoftLimitReached: false,
    isHardLimitReached: false,
    remainingUnits: 88,
    utilizationPercent: 12,
    bySource: [{ source: 'validation', units: 12, eventCount: 2 }],
    history: [{ periodStart: '2026-11-01T00:00:00.000Z', units: 12, eventCount: 2 }],
    events: [
      {
        eventId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        occurredAt: NOW,
        eventType: 'usage_event',
        kind: 'validation',
        units: 12,
        billable: true,
        source: 'validation',
      },
    ],
  },
  finance: {
    totals: [
      {
        currency: 'BRL',
        totalInvoicedMicros: 50_000,
        totalPaidMicros: 20_000,
        totalPendingMicros: 30_000,
      },
    ],
    openInvoicesCount: 1,
    overdueInvoicesCount: 1,
    invoices: [
      {
        id: 'efefefef-efef-4fef-8fef-efefefefefef',
        number: 'in_open',
        status: 'open',
        amountDueMicros: 50_000,
        amountPaidMicros: 20_000,
        currency: 'BRL',
        dueDate: '2026-12-15T00:00:00.000Z',
        paidAt: null,
        createdAt: NOW,
        payments: [
          {
            id: 'fafafafa-fafa-4faf-8faf-fafafafafafa',
            status: 'succeeded',
            amountMicros: 20_000,
            currency: 'BRL',
            paidAt: NOW,
            receiptUrl: null,
          },
        ],
      },
    ],
  },
  ...overrides,
})

const renderPage = (onNavigate = vi.fn()) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <AppProviders>
        <Alerts />
        <OrganizationDetailPage tenantId={TENANT_ID} onNavigate={onNavigate} />
      </AppProviders>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('OrganizationDetailPage', () => {
  it('exibe visão geral, assinatura, consumo e financeiro', async () => {
    mockFetch(({ method, path }) => {
      if (method === 'GET' && path === `/v1/admin/organizations/${TENANT_ID}`) {
        return jsonResponse(makeDetail())
      }
    })

    await renderPage()

    await expect.element(page.getByRole('heading', { name: 'Alpha Corp', exact: true })).toBeVisible()
    await expect.element(page.getByText('Alpha Corp Ltda', { exact: true })).toBeVisible()
    await expect.element(page.getByText('Membro Alpha', { exact: true })).toBeVisible()
    await expect.element(page.getByText('Plano Pro', { exact: true }).first()).toBeVisible()
    await expect.element(page.getByText('Consumo por fonte', { exact: true })).toBeVisible()
    await expect.element(page.getByText(/novembro de 2026/).first()).toBeVisible()
    await expect.element(page.getByText('Validação de endereço', { exact: true })).toBeVisible()
    await expect.element(page.getByText('Cota global da organização', { exact: true })).toBeVisible()
    await expect.element(page.getByText('Cota global mensal', { exact: true })).toBeVisible()
    await expect.element(page.getByText(/Franquia: 100 · Limite: 200/)).toBeVisible()
    await expect.element(page.getByText('12', { exact: true }).first()).toBeVisible()
    await expect.element(page.getByText(/12[.,]0%/)).toBeVisible()
    await expect.element(page.getByText('R$ 0,05', { exact: true }).first()).toBeVisible()
    await expect.element(page.getByText('succeeded (R$ 0,02)', { exact: true })).toBeVisible()
  })

  it('consulta o mês anterior com limites UTC e permite voltar ao mês atual', async () => {
    const currentUsage = makeDetail().usage
    const previousUsage = {
      ...currentUsage,
      periodStart: '2026-10-01T00:00:00.000Z',
      periodEnd: '2026-11-01T00:00:00.000Z',
      totalEvents: 1,
      billableUnits: 4,
      remainingUnits: 96,
      utilizationPercent: 4,
      bySource: [{ source: 'validation', units: 4, eventCount: 1 }],
      history: [{ periodStart: '2026-10-01T00:00:00.000Z', units: 4, eventCount: 1 }],
      events: [],
    }
    const requests = mockFetch(({ method, path }) => {
      if (method === 'GET' && path === `/v1/admin/organizations/${TENANT_ID}`) {
        return jsonResponse(makeDetail())
      }
      if (method === 'GET' && path.startsWith(`/v1/admin/organizations/${TENANT_ID}/usage?`)) {
        return jsonResponse({ usage: previousUsage })
      }
    })

    await renderPage()
    await expect.element(page.getByRole('heading', { name: 'Alpha Corp', exact: true })).toBeVisible()
    expect(requests().some((request) => request.path.includes('/usage?'))).toBe(false)

    await page.getByRole('button', { name: /Mês atual/ }).click()
    await page.getByRole('option', { name: 'Mês anterior', exact: true }).click()

    await expect.element(page.getByText(/outubro de 2026/).first()).toBeVisible()
    await expect.element(page.getByText('4 un.', { exact: true })).toBeVisible()
    const usageRequest = requests().find((request) => request.path.includes('/usage?'))
    const params = new URL(usageRequest?.path ?? '', 'http://dashboard.test').searchParams
    expect(params.get('periodStart')).toBe('2026-10-01T00:00:00.000Z')
    expect(params.get('periodEnd')).toBe('2026-11-01T00:00:00.000Z')

    await page.getByRole('button', { name: /Mês anterior/ }).click()
    await page.getByRole('option', { name: 'Mês atual', exact: true }).click()
    await expect.element(page.getByText(/novembro de 2026/).first()).toBeVisible()
    expect(requests().filter((request) => request.path.includes('/usage?'))).toHaveLength(1)
  })

  it('exibe erro da consulta histórica e permite tentar novamente', async () => {
    const usageResponse = vi
      .fn()
      .mockImplementationOnce(() => jsonResponse({ title: 'Falha no consumo' }, 500))
      .mockImplementation(() =>
        jsonResponse({
          usage: {
            ...makeDetail().usage,
            periodStart: '2026-10-01T00:00:00.000Z',
            periodEnd: '2026-11-01T00:00:00.000Z',
          },
        }),
      )
    mockFetch(({ method, path }) => {
      if (method === 'GET' && path === `/v1/admin/organizations/${TENANT_ID}`) {
        return jsonResponse(makeDetail())
      }
      if (method === 'GET' && path.startsWith(`/v1/admin/organizations/${TENANT_ID}/usage?`)) {
        return usageResponse()
      }
    })

    await renderPage()
    await expect.element(page.getByRole('heading', { name: 'Alpha Corp', exact: true })).toBeVisible()
    await page.getByRole('button', { name: /Mês atual/ }).click()
    await page.getByRole('option', { name: 'Mês anterior', exact: true }).click()

    await expect.element(page.getByText('Não foi possível carregar o consumo do período')).toBeVisible()
    await expect.element(page.getByText('Falha no consumo')).toBeVisible()
    await expect.element(page.getByText('Plano Pro', { exact: true }).first()).toBeVisible()
    await page.getByRole('button', { name: 'Tentar novamente' }).click()
    await expect.element(page.getByText(/outubro de 2026/).first()).toBeVisible()
    expect(usageResponse).toHaveBeenCalledTimes(2)
  })

  it('distingue ausência de assinatura e ausência de eventos', async () => {
    const detail = makeDetail({
      assignment: null,
      subscription: null,
      usage: {
        ...makeDetail().usage,
        totalEvents: 0,
        billableUnits: 0,
        hasUsageData: false,
        bySource: [],
        history: [],
        events: [],
      },
      finance: {
        ...makeDetail().finance,
        invoices: [],
        totals: [],
      },
    })
    mockFetch(({ method, path }) => {
      if (method === 'GET' && path === `/v1/admin/organizations/${TENANT_ID}`) {
        return jsonResponse(detail)
      }
    })

    await renderPage()

    await expect
      .element(
        page.getByText('Esta organização não possui assinatura. A contratação não faz parte desta etapa.'),
      )
      .toBeVisible()
    await expect.element(page.getByText('Não há eventos de consumo registrados neste período.')).toBeVisible()
    await expect.element(page.getByText('Nenhuma invoice registrada.')).toBeVisible()
    await expect.element(page.getByText(/Nenhum plano comercial atribuído/)).toBeVisible()
  })

  it('exibe erro e permite tentar novamente', async () => {
    mockFetch(
      vi
        .fn()
        .mockImplementationOnce(() => jsonResponse({ title: 'Falha temporária' }, 500))
        .mockImplementation(() => jsonResponse(makeDetail())),
    )

    await renderPage()

    await expect.element(page.getByText('Não foi possível carregar a organização')).toBeVisible()
    await expect.element(page.getByText('Falha temporária')).toBeVisible()
    await page.getByRole('button', { name: 'Tentar novamente' }).click()
    await expect.element(page.getByRole('heading', { name: 'Alpha Corp', exact: true })).toBeVisible()
  })

  it('volta para a listagem', async () => {
    const onNavigate = vi.fn()
    mockFetch(({ method, path }) => {
      if (method === 'GET' && path === `/v1/admin/organizations/${TENANT_ID}`) {
        return jsonResponse(makeDetail())
      }
    })

    await renderPage(onNavigate)
    await expect.element(page.getByRole('heading', { name: 'Alpha Corp', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Voltar para organizações' }).click()

    expect(onNavigate).toHaveBeenCalledWith('organizations')
  })

  it('atribui um plano sem criar assinatura e atualiza o detalhe', async () => {
    let detail = makeDetail({ assignment: null, subscription: null })
    const requests = mockFetch(({ method, path }) => {
      if (method === 'GET' && path === `/v1/admin/organizations/${TENANT_ID}`) {
        return jsonResponse(detail)
      }
      if (method === 'GET' && path === '/v1/plans') return jsonResponse({ plans: [makePlan()] })
      if (method === 'POST' && path === `/v1/admin/organizations/${TENANT_ID}/plan-assignment`) {
        detail = makeDetail({ subscription: null })
        return jsonResponse({ assignment: detail.assignment }, 201)
      }
    })

    await renderPage()
    await page.getByRole('button', { name: 'Atribuir plano', exact: true }).click()
    await expect.element(page.getByRole('dialog')).toBeVisible()
    await page.getByRole('button', { name: /Selecione um plano/ }).click({ timeout: 3000 })
    await page.getByRole('option', { name: /Plano Pro/ }).click()
    await page.getByRole('textbox', { name: 'Motivo administrativo (opcional)' }).fill('Negociação inicial')
    await page.getByRole('button', { name: 'Confirmar atribuição', exact: true }).click()

    await expect.element(page.getByText('Plano atribuído', { exact: true }).first()).toBeVisible()
    const request = requests().find((item) => item.method === 'POST')
    expect(request?.body).toMatchObject({ planId: makePlan().id, reason: 'Negociação inicial' })
    await expect.element(page.getByText('Admin Comercial', { exact: true })).toBeVisible()
  })

  it('substitui o plano usando a atribuição esperada', async () => {
    const basicPlan = makePlan({
      id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      name: 'Plano Basic',
      slug: 'plano-basic',
      monthlyPriceMicros: 49_900_000,
    })
    let detail = makeDetail({ subscription: null })
    const requests = mockFetch(({ method, path }) => {
      if (method === 'GET' && path === `/v1/admin/organizations/${TENANT_ID}`) return jsonResponse(detail)
      if (method === 'GET' && path === '/v1/plans') return jsonResponse({ plans: [makePlan(), basicPlan] })
      if (method === 'PUT' && path === `/v1/admin/organizations/${TENANT_ID}/plan-assignment`) {
        detail = makeDetail({
          subscription: null,
          assignment: makeAssignment({
            plan: { ...makeAssignment()!.plan, id: basicPlan.id, name: basicPlan.name, slug: basicPlan.slug },
          }),
        })
        return jsonResponse({ assignment: detail.assignment })
      }
    })

    await renderPage()
    await page.getByRole('button', { name: 'Alterar plano', exact: true }).click()
    await page.getByRole('button', { name: /Selecione um plano/ }).click()
    await page.getByRole('option', { name: /Plano Basic/ }).click()
    await page.getByRole('button', { name: 'Confirmar alteração', exact: true }).click()

    await expect.element(page.getByText('Plano substituído', { exact: true })).toBeVisible()
    expect(requests().find((item) => item.method === 'PUT')?.body).toMatchObject({
      planId: basicPlan.id,
      expectedAssignmentId: ASSIGNMENT_ID,
    })
  })

  it('mostra conflito de concorrência sem simular sucesso', async () => {
    mockFetch(({ method, path }) => {
      if (method === 'GET' && path === `/v1/admin/organizations/${TENANT_ID}`) {
        return jsonResponse(makeDetail({ subscription: null }))
      }
      if (method === 'GET' && path === '/v1/plans') return jsonResponse({ plans: [makePlan()] })
      if (method === 'PUT' && path === `/v1/admin/organizations/${TENANT_ID}/plan-assignment`) {
        return jsonResponse({ title: 'A atribuição foi alterada por outra operação' }, 409)
      }
    })

    await renderPage()
    await page.getByRole('button', { name: 'Alterar plano', exact: true }).click()
    await page.getByRole('button', { name: /Selecione um plano/ }).click()
    await page.getByRole('option', { name: /Plano Pro/ }).click()
    await page.getByRole('button', { name: 'Confirmar alteração', exact: true }).click()

    await expect.element(page.getByText('A atribuição foi alterada por outra operação')).toBeVisible()
    await expect.element(page.getByRole('button', { name: 'Confirmar alteração', exact: true })).toBeVisible()
  })

  it('exibe o histórico e bloqueia alteração com assinatura efetiva', async () => {
    mockFetch(({ method, path }) => {
      if (method === 'GET' && path === `/v1/admin/organizations/${TENANT_ID}`)
        return jsonResponse(makeDetail())
      if (method === 'GET' && path === `/v1/admin/organizations/${TENANT_ID}/plan-assignment/history`) {
        return jsonResponse({
          history: [
            makeAssignment(),
            makeAssignment({
              assignmentId: '99999999-9999-4999-8999-999999999999',
              status: 'superseded',
              endedAt: NOW,
            }),
          ],
        })
      }
    })

    await renderPage()
    await expect.element(page.getByRole('button', { name: 'Alterar plano', exact: true })).toBeDisabled()
    await expect.element(page.getByText(/alteração administrativa está bloqueada/)).toBeVisible()
    await page.getByRole('button', { name: 'Ver histórico', exact: true }).click()
    await expect.element(page.getByText('Histórico de atribuições', { exact: true })).toBeVisible()
    await expect.element(page.getByText('Substituída', { exact: true })).toBeVisible()
  })
})
