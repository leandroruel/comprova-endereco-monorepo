import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import type { PlanDto, PlanServiceAssociationInput, PlanServiceLinkDto, ServiceDto } from '@/api/client'
import { Alerts } from '@/components/base/alert/alert'
import { AppProviders } from '@/test-utils/app-providers'
import { deferred, jsonResponse, mockFetch } from '@/test-utils/mock-fetch'
import PlansPage from './Plans'

const NOW = '2026-11-30T12:00:00.000Z'

const makeService = (overrides: Partial<ServiceDto> = {}): ServiceDto => ({
  id: 'service-address',
  name: 'Validação de endereço',
  slug: 'validacao-de-endereco',
  description: null,
  status: 'active',
  metadata: {},
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
})

const makePlan = (overrides: Partial<PlanDto> = {}): PlanDto => ({
  id: 'plan-1',
  name: 'Plano Profissional',
  slug: 'plano-profissional',
  description: 'Para operações em crescimento.',
  billingModel: 'postpaid',
  currency: 'BRL',
  monthlyPriceMicros: 149_900_000,
  includedValidations: 1000,
  includedCredentials: 0,
  pricePerValidationMicros: 20_000,
  pricePerCredentialMicros: 0,
  overageAllowed: false,
  maxOverageUnits: null,
  features: {
    currency: 'BRL',
    validationsIncluded: 1000,
    overagePriceMicros: 20_000,
    debitMode: 'grace',
    trialDays: 14,
    features: ['advanced_reports'],
  },
  status: 'active',
  metadata: {},
  createdAt: NOW,
  updatedAt: NOW,
  providerName: 'stripe',
  providerProductId: 'prod_1',
  providerPriceId: 'price_1',
  interval: 'month',
  intervalCount: 1,
  trialPeriodDays: 14,
  isActive: true,
  ...overrides,
})

const makeLink = (service: ServiceDto, overrides: Partial<PlanServiceLinkDto> = {}): PlanServiceLinkDto => ({
  service,
  enabled: true,
  includedQuantity: 100,
  maxUsage: 500,
  config: {},
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
})

const renderPage = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <AppProviders>
        <Alerts />
        <PlansPage />
      </AppProviders>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('PlansPage', () => {
  it('carrega e exibe os planos', async () => {
    mockFetch(({ method, path }) => {
      if (method === 'GET' && path === '/v1/plans') return jsonResponse({ plans: [makePlan()] })
    })

    await renderPage()

    await expect.element(page.getByText('Plano Profissional', { exact: true })).toBeVisible()
    await expect.element(page.getByText('R$ 149,90', { exact: true })).toBeVisible()
    await expect.element(page.getByText('1.000', { exact: true })).toBeVisible()
    await expect.element(page.getByText('Ativo', { exact: true })).toBeVisible()
  })

  it('exibe o estado de carregamento enquanto a lista não responde', async () => {
    const response = deferred(jsonResponse({ plans: [makePlan()] }))
    mockFetch(() => response.promise)

    await renderPage()

    await expect.element(page.getByText('Carregando planos…')).toBeVisible()
    response.release()
    await expect.element(page.getByText('Plano Profissional', { exact: true })).toBeVisible()
  })

  it('exibe o estado vazio', async () => {
    mockFetch(() => jsonResponse({ plans: [] }))

    await renderPage()

    await expect.element(page.getByText('Nenhum plano encontrado')).toBeVisible()
    await expect.element(page.getByRole('button', { name: 'Cadastrar plano' })).toBeVisible()
  })

  it('exibe o erro da API e permite tentar novamente', async () => {
    mockFetch(
      vi
        .fn()
        .mockImplementationOnce(() => jsonResponse({ title: 'Billing indisponível' }, 500))
        .mockImplementation(() => jsonResponse({ plans: [makePlan()] })),
    )

    await renderPage()

    await expect.element(page.getByText('Não foi possível carregar os planos')).toBeVisible()
    await expect.element(page.getByText('Billing indisponível')).toBeVisible()

    await page.getByRole('button', { name: 'Tentar novamente' }).click()
    await expect.element(page.getByText('Plano Profissional', { exact: true })).toBeVisible()
  })

  it('cria um plano associando serviço, franquia e limite', async () => {
    const service = makeService()
    const created = makePlan({ id: 'plan-new', name: 'Plano Essencial', slug: 'plano-essencial' })
    const getPlans = vi
      .fn()
      .mockImplementationOnce(() => jsonResponse({ plans: [] }))
      .mockImplementation(() => jsonResponse({ plans: [created] }))
    const requests = mockFetch(({ method, path }) => {
      if (method === 'GET' && path === '/v1/plans') return getPlans()
      if (method === 'GET' && path === '/v1/plans/available-services') {
        return jsonResponse({ services: [service] })
      }
      if (method === 'POST' && path === '/v1/plans') return jsonResponse({ plan: created }, 201)
    })

    await renderPage()
    await expect.element(page.getByText('Nenhum plano encontrado')).toBeVisible()
    await page.getByRole('button', { name: 'Novo plano' }).click()
    await expect.element(page.getByRole('heading', { name: 'Novo plano' })).toBeVisible()
    await page.getByRole('textbox', { name: 'Nome', exact: true }).fill('Plano Essencial')
    await page.getByPlaceholder('149,90').fill('199,90')
    // O glyph do BoardUI cobre o input nativo; o usuário clica no rótulo.
    await page.getByText('Validação de endereço', { exact: true }).click()
    await page.getByRole('spinbutton', { name: 'Franquia do serviço' }).fill('100')
    await page.getByRole('spinbutton', { name: 'Limite de uso' }).fill('200')
    await page.getByRole('button', { name: 'Criar plano', exact: true }).click()

    await expect.element(page.getByText('Plano criado')).toBeVisible()
    const create = requests().find((request) => request.method === 'POST')
    expect(create?.body).toMatchObject({
      name: 'Plano Essencial',
      monthlyPriceMicros: 199_900_000,
      services: [
        {
          serviceId: service.id,
          enabled: true,
          includedQuantity: 100,
          maxUsage: 200,
        },
      ],
    })
  })

  it('valida nome obrigatório e preço inválido antes de chamar a API', async () => {
    const requests = mockFetch(({ method, path }) => {
      if (method === 'GET' && path === '/v1/plans') return jsonResponse({ plans: [] })
      if (method === 'GET' && path === '/v1/plans/available-services') {
        return jsonResponse({ services: [] })
      }
    })

    await renderPage()
    await expect.element(page.getByText('Nenhum plano encontrado')).toBeVisible()
    await page.getByRole('button', { name: 'Novo plano' }).click()
    await page.getByRole('textbox', { name: 'Nome', exact: true }).fill('   ')
    await page.getByRole('button', { name: 'Criar plano', exact: true }).click()
    await expect.element(page.getByRole('alert').getByText('Informe o nome do plano.')).toBeVisible()

    await page.getByRole('textbox', { name: 'Nome', exact: true }).fill('Plano Inválido')
    await page.getByPlaceholder('149,90').fill('abc')
    await page.getByRole('button', { name: 'Criar plano', exact: true }).click()
    await expect
      .element(page.getByRole('alert').getByText('Informe um preço mensal válido (ex.: 149,90).'))
      .toBeVisible()

    expect(requests().some((request) => request.method === 'POST')).toBe(false)
  })

  it('mostra erro da operação de criação sem fechar o formulário', async () => {
    mockFetch(({ method, path }) => {
      if (method === 'GET' && path === '/v1/plans') return jsonResponse({ plans: [] })
      if (method === 'GET' && path === '/v1/plans/available-services') {
        return jsonResponse({ services: [] })
      }
      if (method === 'POST' && path === '/v1/plans') {
        return jsonResponse({ title: 'Stripe temporariamente indisponível' }, 502)
      }
    })

    await renderPage()
    await expect.element(page.getByText('Nenhum plano encontrado')).toBeVisible()
    await page.getByRole('button', { name: 'Novo plano' }).click()
    await page.getByRole('textbox', { name: 'Nome', exact: true }).fill('Plano com erro')
    await page.getByRole('button', { name: 'Criar plano', exact: true }).click()

    await expect
      .element(page.getByRole('alert').getByText('Stripe temporariamente indisponível'))
      .toBeVisible()
    await expect
      .element(page.getByRole('textbox', { name: 'Nome', exact: true }))
      .toHaveValue('Plano com erro')
  })

  it('abre a edição com a versão mais recente retornada pelo detalhe', async () => {
    const listedPlan = makePlan({ monthlyPriceMicros: 149_900_000 })
    const detailedPlan = { ...listedPlan, monthlyPriceMicros: 199_900_000 }
    mockFetch(({ method, path }) => {
      if (method === 'GET' && path === '/v1/plans') return jsonResponse({ plans: [listedPlan] })
      if (method === 'GET' && path === '/v1/plans/available-services') {
        return jsonResponse({ services: [] })
      }
      if (method === 'GET' && path === `/v1/plans/${listedPlan.id}`) {
        return jsonResponse({ plan: detailedPlan, services: [], servicesVersion: 'version-1' })
      }
    })

    await renderPage()
    await expect.element(page.getByText(listedPlan.name, { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Editar', exact: true }).click()

    await expect.element(page.getByPlaceholder('149,90')).toHaveValue('199.90')
  })

  it('bloqueia outra abertura enquanto uma edição está carregando', async () => {
    const first = makePlan({ id: 'plan-a', name: 'Plano A', slug: 'plano-a' })
    const second = makePlan({ id: 'plan-b', name: 'Plano B', slug: 'plano-b' })
    const firstDetail = deferred(jsonResponse({ plan: first, services: [], servicesVersion: 'version-1' }))
    const requests = mockFetch(({ method, path }) => {
      if (method === 'GET' && path === '/v1/plans') return jsonResponse({ plans: [first, second] })
      if (method === 'GET' && path === '/v1/plans/available-services') {
        return jsonResponse({ services: [] })
      }
      if (method === 'GET' && path === `/v1/plans/${first.id}`) return firstDetail.promise
      if (method === 'PATCH' && path === `/v1/plans/${first.id}`) {
        return jsonResponse({ plan: first })
      }
    })

    await renderPage()
    await expect.element(page.getByText(first.name, { exact: true })).toBeVisible()
    const editButtons = page.getByRole('button', { name: 'Editar', exact: true })
    await editButtons.nth(0).click()
    await expect.element(editButtons.nth(1)).toBeDisabled()

    firstDetail.release()
    await expect.element(page.getByRole('textbox', { name: 'Nome', exact: true })).toHaveValue(first.name)
    await page.getByRole('button', { name: 'Salvar alterações' }).click()

    await expect.element(page.getByText('Plano atualizado')).toBeVisible()
    expect(requests().some((request) => request.method === 'GET' && request.path.endsWith(second.id))).toBe(
      false,
    )
    expect(requests().some((request) => request.method === 'PATCH' && request.path.endsWith(first.id))).toBe(
      true,
    )
  })

  it('edita o plano, remove e associa serviços sem apagar config existente', async () => {
    const plan = makePlan()
    const kept = makeService()
    const removed = makeService({
      id: 'service-legacy',
      name: 'Serviço legado',
      slug: 'servico-legado',
      status: 'archived',
    })
    const added = makeService({
      id: 'service-reports',
      name: 'Relatórios avançados',
      slug: 'relatorios-avancados',
    })
    const links = [
      makeLink(kept, { config: { tier: 'gold', retries: 3 } }),
      makeLink(removed, { config: { legacy: true } }),
    ]
    const requests = mockFetch(({ method, path }) => {
      if (method === 'GET' && path === '/v1/plans') return jsonResponse({ plans: [plan] })
      if (method === 'GET' && path === '/v1/plans/available-services') {
        return jsonResponse({ services: [kept, added] })
      }
      if (method === 'GET' && path === `/v1/plans/${plan.id}`) {
        return jsonResponse({ plan, services: links, servicesVersion: 'version-1' })
      }
      if (method === 'PATCH' && path === `/v1/plans/${plan.id}`) {
        return jsonResponse({ plan: { ...plan, name: 'Plano Profissional Plus' } })
      }
    })

    await renderPage()
    await expect.element(page.getByText(plan.name, { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Editar', exact: true }).click()
    await expect.element(page.getByRole('heading', { name: 'Editar plano' })).toBeVisible()
    await page.getByRole('textbox', { name: 'Nome', exact: true }).fill('Plano Profissional Plus')
    await page.getByText('Serviço legado', { exact: true }).click()
    await page.getByText('Relatórios avançados', { exact: true }).click()
    await page.getByRole('button', { name: 'Salvar alterações' }).click()

    await expect.element(page.getByText('Plano atualizado')).toBeVisible()
    const update = requests().find((request) => request.method === 'PATCH')
    const body = update?.body as {
      name: string
      services: PlanServiceAssociationInput[]
      expectedServicesVersion: string
    }
    expect(body.name).toBe('Plano Profissional Plus')
    expect(body.expectedServicesVersion).toBe('version-1')
    expect(new Set(body.services.map((service) => service.serviceId))).toEqual(new Set([kept.id, added.id]))
    expect(body.services.some((service) => service.serviceId === removed.id)).toBe(false)
    for (const service of body.services) expect(service).not.toHaveProperty('config')
  })

  it('arquiva com confirmação e reativa um plano', async () => {
    const active = makePlan()
    const archived = makePlan({
      id: 'plan-2',
      name: 'Plano Arquivado',
      slug: 'plano-arquivado',
      status: 'archived',
      isActive: false,
    })
    const requests = mockFetch(({ method, path }) => {
      if (method === 'GET' && path === '/v1/plans') return jsonResponse({ plans: [active, archived] })
      if (method === 'POST' && path === `/v1/plans/${active.id}/archive`) {
        return jsonResponse({ ok: true })
      }
      if (method === 'POST' && path === `/v1/plans/${archived.id}/reactivate`) {
        return jsonResponse({ plan: { ...archived, status: 'active', isActive: true } })
      }
    })

    await renderPage()
    await expect.element(page.getByText(active.name, { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Arquivar', exact: true }).click()
    await expect.element(page.getByRole('heading', { name: 'Arquivar plano' })).toBeVisible()
    await page.getByRole('button', { name: 'Arquivar plano', exact: true }).click()
    await expect.element(page.getByText('Plano arquivado', { exact: true })).toBeVisible()

    await page.getByRole('button', { name: 'Reativar', exact: true }).click()
    await expect.element(page.getByText('Plano reativado')).toBeVisible()

    expect(requests().map((request) => `${request.method} ${request.path}`)).toEqual(
      expect.arrayContaining([
        `POST /v1/plans/${active.id}/archive`,
        `POST /v1/plans/${archived.id}/reactivate`,
      ]),
    )
  })

  it('mostra erro da operação e permite repetir o arquivamento', async () => {
    const plan = makePlan()
    const archive = vi
      .fn()
      .mockImplementationOnce(() => jsonResponse({ title: 'Falha temporária ao arquivar plano' }, 500))
      .mockImplementation(() => jsonResponse({ ok: true }))
    mockFetch(({ method, path }) => {
      if (method === 'GET' && path === '/v1/plans') return jsonResponse({ plans: [plan] })
      if (method === 'POST' && path === `/v1/plans/${plan.id}/archive`) return archive()
    })

    await renderPage()
    await expect.element(page.getByText(plan.name, { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Arquivar', exact: true }).click()
    await page.getByRole('button', { name: 'Arquivar plano', exact: true }).click()
    await expect.element(page.getByText('Erro ao arquivar')).toBeVisible()
    await expect.element(page.getByText('Falha temporária ao arquivar plano')).toBeVisible()

    await page.getByRole('button', { name: 'Arquivar plano', exact: true }).click()
    await expect.element(page.getByText('Plano arquivado', { exact: true })).toBeVisible()
  })
})
