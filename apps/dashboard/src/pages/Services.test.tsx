import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import type { ServiceDto } from '@/api/client'
import { Alerts } from '@/components/base/alert/alert'
import { AppProviders } from '@/test-utils/app-providers'
import { deferred, jsonResponse, mockFetch } from '@/test-utils/mock-fetch'
import ServicesPage from './Services'

const NOW = '2026-11-30T12:00:00.000Z'

const makeService = (overrides: Partial<ServiceDto> = {}): ServiceDto => ({
  id: 'service-1',
  name: 'Validação de endereço',
  slug: 'validacao-de-endereco',
  description: 'Confere o endereço informado.',
  status: 'active',
  metadata: {},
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
        <ServicesPage />
      </AppProviders>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ServicesPage', () => {
  it('carrega e exibe a lista de serviços', async () => {
    mockFetch(({ method, path }) => {
      if (method === 'GET' && path === '/v1/services') {
        return jsonResponse({ services: [makeService()] })
      }
    })

    await renderPage()

    await expect.element(page.getByText('Validação de endereço', { exact: true })).toBeVisible()
    await expect.element(page.getByText('validacao-de-endereco', { exact: true })).toBeVisible()
    await expect.element(page.getByText('Ativo', { exact: true })).toBeVisible()
  })

  it('exibe o estado de carregamento enquanto a lista não responde', async () => {
    const response = deferred(jsonResponse({ services: [makeService()] }))
    mockFetch(() => response.promise)

    await renderPage()

    await expect.element(page.getByText('Carregando serviços…')).toBeVisible()
    response.release()
    await expect.element(page.getByText('Validação de endereço', { exact: true })).toBeVisible()
  })

  it('exibe o estado vazio', async () => {
    mockFetch(() => jsonResponse({ services: [] }))

    await renderPage()

    await expect.element(page.getByText('Nenhum serviço encontrado')).toBeVisible()
    await expect.element(page.getByRole('button', { name: 'Cadastrar serviço' })).toBeVisible()
  })

  it('exibe o erro da API e permite tentar novamente', async () => {
    mockFetch(
      vi
        .fn()
        .mockImplementationOnce(() => jsonResponse({ title: 'Catálogo indisponível' }, 500))
        .mockImplementation(() => jsonResponse({ services: [makeService()] })),
    )

    await renderPage()

    await expect.element(page.getByText('Não foi possível carregar os serviços')).toBeVisible()
    await expect.element(page.getByText('Catálogo indisponível')).toBeVisible()

    await page.getByRole('button', { name: 'Tentar novamente' }).click()
    await expect.element(page.getByText('Validação de endereço', { exact: true })).toBeVisible()
  })

  it('cria um serviço e atualiza a lista', async () => {
    const created = makeService({ id: 'service-new', name: 'Cadastro nacional', slug: 'cadastro-nacional' })
    const getServices = vi
      .fn()
      .mockImplementationOnce(() => jsonResponse({ services: [] }))
      .mockImplementation(() => jsonResponse({ services: [created] }))
    const requests = mockFetch(({ method, path }) => {
      if (method === 'GET' && path === '/v1/services') return getServices()
      if (method === 'POST' && path === '/v1/services') return jsonResponse({ service: created }, 201)
    })

    await renderPage()
    await expect.element(page.getByText('Nenhum serviço encontrado')).toBeVisible()
    await page.getByRole('button', { name: 'Novo serviço' }).click()
    await page.getByRole('textbox', { name: 'Nome', exact: true }).fill('Cadastro nacional')
    await page.getByRole('textbox', { name: 'Slug', exact: true }).fill('cadastro-nacional')
    await page.getByRole('button', { name: 'Criar serviço' }).click()

    await expect.element(page.getByText('Cadastro nacional', { exact: true })).toBeVisible()
    await expect.element(page.getByText('Serviço criado')).toBeVisible()
    const create = requests().find((request) => request.method === 'POST')
    expect(create?.body).toEqual({
      name: 'Cadastro nacional',
      slug: 'cadastro-nacional',
      description: null,
    })
  })

  it('edita um serviço sem sobrescrever metadata existente', async () => {
    const original = makeService({ metadata: { internal: { owner: 'billing' } } })
    const requests = mockFetch(({ method, path, body }) => {
      if (method === 'GET' && path === '/v1/services') return jsonResponse({ services: [original] })
      if (method === 'PATCH' && path === `/v1/services/${original.id}`) {
        const input = body as { name: string; slug: string; description: string | null }
        return jsonResponse({ service: { ...original, ...input } })
      }
    })

    await renderPage()
    await expect.element(page.getByText(original.name, { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Editar', exact: true }).click()

    const name = page.getByRole('textbox', { name: 'Nome', exact: true })
    await expect.element(name).toHaveValue(original.name)
    await name.fill('Validação residencial')
    await page.getByRole('button', { name: 'Salvar alterações' }).click()

    await expect.element(page.getByText('Serviço atualizado')).toBeVisible()
    const update = requests().find((request) => request.method === 'PATCH')
    expect(update?.body).toEqual({
      name: 'Validação residencial',
      slug: original.slug,
      description: original.description,
    })
    expect(update?.body).not.toHaveProperty('metadata')
  })

  it('arquiva com confirmação e reativa um serviço', async () => {
    const active = makeService()
    const archived = makeService({
      id: 'service-2',
      name: 'Serviço legado',
      slug: 'servico-arquivado',
      status: 'archived',
    })
    const requests = mockFetch(({ method, path }) => {
      if (method === 'GET' && path === '/v1/services') {
        return jsonResponse({ services: [active, archived] })
      }
      if (method === 'POST' && path === `/v1/services/${active.id}/archive`) {
        return jsonResponse({ service: { ...active, status: 'archived' } })
      }
      if (method === 'POST' && path === `/v1/services/${archived.id}/reactivate`) {
        return jsonResponse({ service: { ...archived, status: 'active' } })
      }
    })

    await renderPage()
    await expect.element(page.getByText(active.name, { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Arquivar', exact: true }).click()
    await expect.element(page.getByRole('heading', { name: 'Arquivar serviço' })).toBeVisible()
    await page.getByRole('button', { name: 'Arquivar serviço', exact: true }).click()
    await expect.element(page.getByText('Serviço arquivado', { exact: true })).toBeVisible()

    await page.getByRole('button', { name: 'Reativar', exact: true }).click()
    await expect.element(page.getByText('Serviço reativado')).toBeVisible()

    expect(requests().map((request) => `${request.method} ${request.path}`)).toEqual(
      expect.arrayContaining([
        `POST /v1/services/${active.id}/archive`,
        `POST /v1/services/${archived.id}/reactivate`,
      ]),
    )
  })

  it('mantém o formulário aberto e mostra erro ao criar', async () => {
    mockFetch(({ method, path }) => {
      if (method === 'GET' && path === '/v1/services') return jsonResponse({ services: [] })
      if (method === 'POST' && path === '/v1/services') {
        return jsonResponse({ title: 'Já existe um serviço com este slug' }, 409)
      }
    })

    await renderPage()
    await expect.element(page.getByText('Nenhum serviço encontrado')).toBeVisible()
    await page.getByRole('button', { name: 'Novo serviço' }).click()
    await page.getByRole('textbox', { name: 'Nome', exact: true }).fill('Serviço duplicado')
    await page.getByRole('button', { name: 'Criar serviço' }).click()

    await expect
      .element(page.getByRole('alert').getByText('Já existe um serviço com este slug'))
      .toBeVisible()
    await expect
      .element(page.getByRole('textbox', { name: 'Nome', exact: true }))
      .toHaveValue('Serviço duplicado')
  })

  it('mostra erro da operação e permite repetir o arquivamento', async () => {
    const service = makeService()
    const archive = vi
      .fn()
      .mockImplementationOnce(() => jsonResponse({ title: 'Falha temporária ao arquivar' }, 500))
      .mockImplementation(() => jsonResponse({ service: { ...service, status: 'archived' } }))
    mockFetch(({ method, path }) => {
      if (method === 'GET' && path === '/v1/services') return jsonResponse({ services: [service] })
      if (method === 'POST' && path === `/v1/services/${service.id}/archive`) return archive()
    })

    await renderPage()
    await expect.element(page.getByText(service.name, { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Arquivar', exact: true }).click()
    await page.getByRole('button', { name: 'Arquivar serviço', exact: true }).click()
    await expect.element(page.getByText('Erro ao arquivar')).toBeVisible()
    await expect.element(page.getByText('Falha temporária ao arquivar')).toBeVisible()

    await page.getByRole('button', { name: 'Arquivar serviço', exact: true }).click()
    await expect.element(page.getByText('Serviço arquivado', { exact: true })).toBeVisible()
  })
})
