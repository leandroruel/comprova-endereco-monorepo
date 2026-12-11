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

const settings = {
  tenantId: TENANT_ID,
  overageEnabled: false,
  overageLimitType: 'limited',
  overageLimitAdditional: 100,
  commercialEligibility: { allowed: true, maxOverageUnits: 500 },
  includedValidations: 100,
  billingPeriod: { start: '2026-12-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z' },
  updatedAt: null,
}

const consumption = {
  includedValidations: 100,
  confirmedUnits: 40,
  remainingIncludedUnits: 60,
  overageConfirmedUnits: 5,
  overageReservedUnits: 2,
  overageEnabled: false,
  overageLimitType: 'limited',
  overageLimitAdditional: 100,
  availableOverageUnits: 93,
  periodStart: '2026-12-01T00:00:00.000Z',
  periodEnd: '2027-01-01T00:00:00.000Z',
}

const recharge = {
  rechargeId: '11111111-1111-4111-8111-111111111111',
  status: 'confirmed',
  amountMicros: '100000000',
  currency: 'USD',
  checkoutUrl: 'https://checkout.test/cs_1',
  refundedMicros: '0',
  disputedMicros: '0',
  compensatedMicros: '0',
  compensationStatus: 'not_required',
  disputeStatus: null,
  failureReason: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  confirmedAt: '2026-12-01T01:00:00.000Z',
  canceledAt: null,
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
        if (url.includes('/wallet/recharges')) return json({ recharges: [], limit: 25, offset: 0 })
        if (url.includes('/billing/overage-settings')) return json(settings)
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
        if (url.includes('/wallet/recharges')) return json({ recharges: [], limit: 25, offset: 0 })
        if (url.includes('/billing/overage-settings')) return json(settings)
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

describe('WalletPage — recarga e franquia', () => {
  it('inicia recarga e mostra o crédito confirmado no histórico', async () => {
    const bodies: Array<Record<string, unknown>> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        if (url.endsWith('/wallet')) return json({ ...overview, consumption })
        if (url.includes('/wallet/recharges')) {
          if (method === 'POST' && !url.endsWith('/sync')) {
            bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
            return json({ ...recharge, status: 'pending', confirmedAt: null })
          }
          return json({ recharges: [recharge], limit: 25, offset: 0 })
        }
        if (url.includes('/billing/overage-settings')) return json(settings)
        if (url.includes('/wallet/entries')) return json({ entries: [], limit: 25, offset: 0 })
        if (url.includes('/wallet/operations')) return json({ operations: [], limit: 25, offset: 0 })
        throw new Error(`unexpected ${url}`)
      }),
    )
    renderPage()

    await page.getByRole('textbox', { name: 'Valor (USD)' }).fill('100,00')
    await page.getByRole('button', { name: 'Recarregar', exact: true }).click()
    await expect.element(page.getByRole('button', { name: 'Continuar pagamento' })).toBeVisible()
    await expect.element(page.getByText('Creditado', { exact: true })).toBeVisible()

    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toMatchObject({ amountMicros: '100000000' })
    expect(bodies[0]?.idempotencyKey).toBeTruthy()
  })

  it('apresenta franquia e permite salvar configuração de excedente', async () => {
    const patches: Array<Record<string, unknown>> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.endsWith('/wallet')) return json({ ...overview, consumption })
        if (url.includes('/wallet/recharges')) return json({ recharges: [], limit: 25, offset: 0 })
        if (url.includes('/billing/overage-settings')) {
          if (init?.method === 'PATCH') {
            patches.push(JSON.parse(String(init.body)) as Record<string, unknown>)
            return json({ ...settings, overageEnabled: true })
          }
          return json(settings)
        }
        if (url.includes('/wallet/entries')) return json({ entries: [], limit: 25, offset: 0 })
        if (url.includes('/wallet/operations')) return json({ operations: [], limit: 25, offset: 0 })
        throw new Error(`unexpected ${url}`)
      }),
    )
    renderPage()

    await expect.element(page.getByText('Franquia restante')).toBeVisible()
    await expect.element(page.getByText('60', { exact: true })).toBeVisible()
    await expect.element(page.getByText('Excedente ainda disponível')).toBeVisible()

    await page.getByText('Permitir validações excedentes', { exact: true }).click()
    await page.getByRole('button', { name: 'Salvar configuração' }).click()
    await expect.element(page.getByText('Configuração salva.')).toBeVisible()
    expect(patches).toHaveLength(1)
    expect(patches[0]).toMatchObject({ overageEnabled: true, overageLimitType: 'limited' })
  })
})
