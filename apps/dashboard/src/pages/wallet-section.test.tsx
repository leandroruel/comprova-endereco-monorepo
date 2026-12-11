import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { cleanup, render } from 'vitest-browser-react'
import { AppProviders } from '@/test-utils/app-providers'
import { jsonResponse, mockFetch } from '@/test-utils/mock-fetch'
import { WalletSection } from './wallet-section'

const TENANT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

const overview = {
  tenantId: TENANT_ID,
  currency: 'USD',
  balance: {
    availableBalanceMicros: '1234567890123456789',
    reservedBalanceMicros: '0',
    totalBalanceMicros: '1234567890123456789',
    version: 1,
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  totals: {
    overageDebitMicros: '0',
    creditMicros: '0',
    releaseMicros: '0',
    adjustmentMicros: '0',
  },
  overage: { enabled: true, unitPriceMicros: '20000', currency: 'USD', hasSufficientBalance: true },
}

const entry = (index: number) => ({
  entryId: String(index),
  entryType: 'debit',
  amountMicros: '20000',
  balanceAfterMicros: '0',
  reservedAfterMicros: '0',
  currency: 'USD',
  referenceType: 'consumption_reservation',
  referenceId: `ref-${index}`,
  validationId: `v${index}`,
  usageEventId: null,
  billingPeriodId: null,
  actor: 'system',
  reason: null,
  createdAt: '2026-12-01T00:00:00.000Z',
})

const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

const renderWallet = async (tenantId: string = TENANT_ID) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tree = (id: string) => (
    <QueryClientProvider client={client}>
      <AppProviders>
        <WalletSection tenantId={id} />
      </AppProviders>
    </QueryClientProvider>
  )
  const rendered = await render(tree(tenantId))
  return {
    ...rendered,
    switchTenant: async (id: string) => {
      await rendered.rerender(tree(id))
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  window.sessionStorage.clear()
})

describe('WalletSection', () => {
  it('diferencia erro de consulta de estado vazio real', async () => {
    mockFetch(async ({ path }) => {
      if (path.endsWith('/wallet')) return jsonResponse(overview)
      if (path.includes('/wallet/entries')) return jsonResponse({ code: 'FAIL' }, 500)
      if (path.includes('/wallet/operations')) return jsonResponse({ operations: [], limit: 25, offset: 0 })
      return undefined
    })
    renderWallet()

    await expect.element(page.getByText('Não foi possível carregar os dados financeiros.')).toBeVisible()
    await expect.element(page.getByText('Nenhuma operação pendente ou ambígua.')).toBeVisible()
    expect(page.getByText('Nenhuma movimentação registrada.')).not.toBeInTheDocument()
  })

  it('pagina o histórico no backend e formata valores pela moeda da wallet', async () => {
    mockFetch(async ({ path }) => {
      if (path.endsWith('/wallet')) return jsonResponse(overview)
      if (path.includes('/wallet/entries?')) {
        if (path.includes('offset=25')) return jsonResponse({ entries: [entry(25)], limit: 25, offset: 25 })
        return jsonResponse({
          entries: Array.from({ length: 25 }, (_, index) => entry(index)),
          limit: 25,
          offset: 0,
        })
      }
      if (path.includes('/wallet/operations')) return jsonResponse({ operations: [], limit: 25, offset: 0 })
      return undefined
    })
    renderWallet()

    await expect.element(page.getByText('v0')).toBeVisible()
    await page.getByRole('button', { name: 'Próxima' }).click()
    await expect.element(page.getByText('v25')).toBeVisible()
    expect(page.getByText(/US\$ 1\.234\.567\.890\.123,45/)).toBeInTheDocument()
  })

  it('timeout mantém a mesma chave após consultar a operação original', async () => {
    const bodies: Array<Record<string, unknown>> = []
    let attempts = 0
    mockFetch(async ({ method, path, body }) => {
      if (path.endsWith('/wallet')) return jsonResponse(overview)
      if (path.includes('/wallet/entries')) return jsonResponse({ entries: [], limit: 25, offset: 0 })
      if (path.includes('/wallet/operations')) return jsonResponse({ operations: [], limit: 25, offset: 0 })
      if (method === 'POST' && path.endsWith('/wallet/credit')) {
        attempts += 1
        bodies.push(body as Record<string, unknown>)
        if (attempts === 1) throw new TypeError('network timeout')
        return jsonResponse({ status: 'replayed', entryId: '1', balance: {}, currency: 'USD' })
      }
      return undefined
    })
    renderWallet()

    await page.getByRole('button', { name: 'Crédito ou ajuste' }).click()
    await page.getByRole('textbox', { name: 'Valor (USD)' }).fill('10,00')
    await page.getByRole('textbox', { name: 'Justificativa' }).fill('Crédito de teste com timeout')
    await page.getByRole('button', { name: 'Confirmar lançamento' }).click()
    await expect.element(page.getByRole('button', { name: 'Consultar operação original' })).toBeVisible()
    // Mesmo editando o formulário, a confirmação repete o corpo ORIGINAL.
    await page.getByRole('textbox', { name: 'Valor (USD)' }).fill('20,00')
    await page.getByRole('button', { name: 'Consultar operação original' }).click()

    await expect.element(page.getByRole('button', { name: 'Crédito ou ajuste' })).toBeVisible()
    expect(bodies).toHaveLength(2)
    expect(bodies[0]?.idempotencyKey).toBe(bodies[1]?.idempotencyKey)
    expect(bodies[0]).toMatchObject({ amountMicros: '10000000', currency: 'USD' })
    expect(bodies[1]).toMatchObject({ amountMicros: '10000000', currency: 'USD' })
  })

  it('troca de tenant sem reutilizar a chave de outra organização', async () => {
    const requests: Array<{ path: string; body: Record<string, unknown> }> = []
    let attempts = 0
    mockFetch(async ({ method, path, body }) => {
      if (path.endsWith('/wallet')) {
        const tenantId = path.includes(TENANT_B) ? TENANT_B : TENANT_ID
        return jsonResponse({ ...overview, tenantId })
      }
      if (path.includes('/wallet/entries')) return jsonResponse({ entries: [], limit: 25, offset: 0 })
      if (path.includes('/wallet/operations')) return jsonResponse({ operations: [], limit: 25, offset: 0 })
      if (method === 'POST' && path.endsWith('/wallet/credit')) {
        attempts += 1
        requests.push({ path, body: body as Record<string, unknown> })
        if (attempts === 1) throw new TypeError('network timeout')
        return jsonResponse({ status: 'replayed', entryId: '1', balance: {}, currency: 'USD' })
      }
      return undefined
    })
    const { switchTenant } = await renderWallet()

    await page.getByRole('button', { name: 'Crédito ou ajuste' }).click()
    await page.getByRole('textbox', { name: 'Valor (USD)' }).fill('10,00')
    await page.getByRole('textbox', { name: 'Justificativa' }).fill('Crédito de teste com timeout')
    await page.getByRole('button', { name: 'Confirmar lançamento' }).click()
    await expect.element(page.getByRole('button', { name: 'Consultar operação original' })).toBeVisible()
    const keyA = requests[0]?.body.idempotencyKey
    expect(keyA).toBeTruthy()

    // Tenant B nunca herda o rascunho nem a chave de A.
    switchTenant(TENANT_B)
    await page.getByRole('button', { name: 'Crédito ou ajuste' }).click()
    await expect.element(page.getByRole('textbox', { name: 'Justificativa' })).toHaveValue('')
    await page.getByRole('textbox', { name: 'Valor (USD)' }).fill('5,00')
    await page.getByRole('textbox', { name: 'Justificativa' }).fill('Crédito do tenant B')
    await page.getByRole('button', { name: 'Confirmar lançamento' }).click()
    await expect.element(page.getByRole('button', { name: 'Crédito ou ajuste' })).toBeVisible()
    expect(requests).toHaveLength(2)
    expect(requests[1]?.path).toContain(TENANT_B)
    expect(requests[1]?.body.idempotencyKey).not.toBe(keyA)

    // Voltando para A, a operação pendente e a chave original continuam lá.
    switchTenant(TENANT_ID)
    await page.getByRole('button', { name: 'Crédito ou ajuste' }).click()
    await expect.element(page.getByRole('button', { name: 'Consultar operação original' })).toBeVisible()
    await page.getByRole('button', { name: 'Consultar operação original' }).click()
    expect(requests).toHaveLength(3)
    expect(requests[2]?.path).toContain(TENANT_ID)
    expect(requests[2]?.body.idempotencyKey).toBe(keyA)
  })

  it('conclusão da mutation vale para o tenant submetido, não para o aberto', async () => {
    let finishCredit!: (response: Response) => void
    const pendingCredit = new Promise<Response>((resolve) => {
      finishCredit = resolve
    })
    mockFetch(async ({ method, path }) => {
      if (path.endsWith('/wallet')) {
        const tenantId = path.includes(TENANT_B) ? TENANT_B : TENANT_ID
        return jsonResponse({ ...overview, tenantId })
      }
      if (path.includes('/wallet/entries')) return jsonResponse({ entries: [], limit: 25, offset: 0 })
      if (path.includes('/wallet/operations')) return jsonResponse({ operations: [], limit: 25, offset: 0 })
      if (method === 'POST' && path.endsWith('/wallet/credit')) return pendingCredit
      return undefined
    })
    const { switchTenant } = await renderWallet()

    await page.getByRole('button', { name: 'Crédito ou ajuste' }).click()
    await page.getByRole('textbox', { name: 'Valor (USD)' }).fill('10,00')
    await page.getByRole('textbox', { name: 'Justificativa' }).fill('Crédito do tenant A em voo')
    await page.getByRole('button', { name: 'Confirmar lançamento' }).click()

    // Troca de tenant com a requisição de A ainda pendente.
    switchTenant(TENANT_B)
    await page.getByRole('button', { name: 'Crédito ou ajuste' }).click()
    await page.getByRole('textbox', { name: 'Valor (USD)' }).fill('5,00')
    await page.getByRole('textbox', { name: 'Justificativa' }).fill('Rascunho do tenant B')

    finishCredit(jsonResponse({ status: 'adjusted', entryId: '1', balance: {}, currency: 'USD' }))

    // O sucesso de A não fecha o editor de B nem apaga o rascunho de B.
    await expect
      .element(page.getByRole('textbox', { name: 'Justificativa' }))
      .toHaveValue('Rascunho do tenant B')
    await expect.element(page.getByRole('textbox', { name: 'Valor (USD)' })).toHaveValue('5,00')

    // Em A, a operação concluída foi limpa: nova operação começa do zero.
    switchTenant(TENANT_ID)
    await page.getByRole('button', { name: 'Crédito ou ajuste' }).click()
    await expect.element(page.getByRole('textbox', { name: 'Justificativa' })).toHaveValue('')
    await expect.element(page.getByRole('textbox', { name: 'Valor (USD)' })).toHaveValue('')
  })

  it('reload após timeout recupera a operação original com a mesma chave', async () => {
    const bodies: Array<Record<string, unknown>> = []
    let attempts = 0
    mockFetch(async ({ method, path, body }) => {
      if (path.endsWith('/wallet')) return jsonResponse(overview)
      if (path.includes('/wallet/entries')) return jsonResponse({ entries: [], limit: 25, offset: 0 })
      if (path.includes('/wallet/operations')) return jsonResponse({ operations: [], limit: 25, offset: 0 })
      if (method === 'POST' && path.endsWith('/wallet/credit')) {
        attempts += 1
        bodies.push(body as Record<string, unknown>)
        if (attempts === 1) throw new TypeError('network timeout')
        return jsonResponse({ status: 'replayed', entryId: '1', balance: {}, currency: 'USD' })
      }
      return undefined
    })
    renderWallet()

    await page.getByRole('button', { name: 'Crédito ou ajuste' }).click()
    await page.getByRole('textbox', { name: 'Valor (USD)' }).fill('10,00')
    await page.getByRole('textbox', { name: 'Justificativa' }).fill('Crédito de teste com timeout')
    await page.getByRole('button', { name: 'Confirmar lançamento' }).click()
    await expect.element(page.getByRole('button', { name: 'Consultar operação original' })).toBeVisible()
    const originalKey = bodies[0]?.idempotencyKey

    // Reload da página: o rascunho e a chave precisam sobreviver.
    await cleanup()
    renderWallet()
    await page.getByRole('button', { name: 'Crédito ou ajuste' }).click()
    await expect.element(page.getByRole('button', { name: 'Consultar operação original' })).toBeVisible()
    await page.getByRole('button', { name: 'Consultar operação original' }).click()

    expect(bodies).toHaveLength(2)
    expect(bodies[1]?.idempotencyKey).toBe(originalKey)
    expect(bodies[1]).toMatchObject({ amountMicros: '10000000', currency: 'USD' })
  })
})
