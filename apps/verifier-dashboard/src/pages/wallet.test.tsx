import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import { WalletPage } from './wallet'

const TENANT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const overview = {
  tenantId: TENANT_ID,
  currency: 'USD',
  balance: {
    availableBalanceMicros: '1000000',
    reservedBalanceMicros: '0',
    totalBalanceMicros: '1000000',
    version: 1,
    updatedAt: null,
  },
  totals: { overageDebitMicros: '0', creditMicros: '0', releaseMicros: '0', adjustmentMicros: '0' },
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

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const renderPage = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <WalletPage activeOrgId={TENANT_ID} onSelectValidation={() => undefined} />
    </QueryClientProvider>,
  )
}

afterEach(() => vi.unstubAllGlobals())

describe('WalletPage', () => {
  it('não renderiza erro do ledger como histórico vazio', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/wallet')) return json(overview)
        if (url.includes('/wallet/entries')) return json({ code: 'FAIL' }, 500)
        if (url.includes('/wallet/operations')) return json({ operations: [], limit: 25, offset: 0 })
        throw new Error(`unexpected ${url}`)
      }),
    )
    renderPage()
    await expect.element(page.getByText('Não foi possível carregar os dados.')).toBeVisible()
    expect(page.getByText('Nenhuma movimentação registrada.')).not.toBeInTheDocument()
    await expect.element(page.getByText('Nenhuma operação de excedente registrada.')).toBeVisible()
  })

  it('busca a próxima página pelo offset da API', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/wallet')) return json(overview)
        if (url.includes('/wallet/entries')) {
          if (url.includes('offset=25')) return json({ entries: [entry(25)], limit: 25, offset: 25 })
          return json({
            entries: Array.from({ length: 25 }, (_, index) => entry(index)),
            limit: 25,
            offset: 0,
          })
        }
        if (url.includes('/wallet/operations')) return json({ operations: [], limit: 25, offset: 0 })
        throw new Error(`unexpected ${url}`)
      }),
    )
    renderPage()
    await expect.element(page.getByText('v0')).toBeVisible()
    await page.getByRole('button', { name: 'Próxima' }).click()
    await expect.element(page.getByText('v25')).toBeVisible()
  })
})
