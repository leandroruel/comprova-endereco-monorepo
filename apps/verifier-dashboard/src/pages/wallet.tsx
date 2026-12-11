import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { RiArrowLeftLine, RiArrowRightLine, RiRefreshLine } from '@remixicon/react'
import {
  getWalletOverview,
  listWalletEntries,
  listWalletOperations,
  type WalletEntryType,
  type WalletOperationStatus,
} from '@/api/client'
import { Button } from '@/components/base/buttons/button'
import { WalletConsumptionSection } from './wallet-consumption'
import { WalletRechargeSection } from './wallet-recharge'
import { Spinner } from '@/components/base/spinner/spinner'
import {
  Table,
  TableBody,
  TableCell,
  TableColumn,
  TableHeader,
  TableRow,
} from '@/components/base/table/table'

const PAGE_SIZE = 25

const ENTRY_LABELS: Record<WalletEntryType, string> = {
  credit: 'Crédito',
  debit: 'Débito de excedente',
  reservation: 'Reserva',
  release: 'Liberação',
  adjustment: 'Ajuste',
}

const STATUS_LABELS: Record<WalletOperationStatus, string> = {
  not_required: 'Sem cobrança',
  reserved: 'Reservado',
  captured: 'Debitado',
  released: 'Liberado',
  failed: 'Falhou',
  ambiguous: 'Em análise',
}

const currencyPrefix = (currency: string): string => {
  try {
    const part = new Intl.NumberFormat('pt-BR', { style: 'currency', currency })
      .formatToParts(0)
      .find((item) => item.type === 'currency')
    return part?.value ?? currency
  } catch {
    return currency
  }
}

/** Formata micros com BigInt, inclusive acima de Number.MAX_SAFE_INTEGER. */
const formatMoney = (micros: string, currency: string): string => {
  const value = BigInt(micros)
  const negative = value < 0n
  const absolute = negative ? -value : value
  const integer = absolute / 1_000_000n
  const fraction = (absolute % 1_000_000n).toString().padStart(6, '0').slice(0, 2)
  const grouped = integer.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  return `${negative ? '-' : ''}${currencyPrefix(currency)} ${grouped},${fraction}`
}

const formatDate = (value: string | null): string =>
  value === null
    ? '—'
    : new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value))

function Section({ title, children }: { readonly title: string; readonly children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5">
      <h2 className="text-title-3-semibold text-text-primary">{title}</h2>
      {children}
    </section>
  )
}

function BalanceCard({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="flex flex-col gap-2 rounded-3xl border border-border-button-default bg-background-primary-default p-5">
      <span className="text-caption-1-semibold text-text-tertiary">{label}</span>
      <strong className="text-title-2-medium text-text-primary" dir="ltr">
        {value}
      </strong>
    </div>
  )
}

function QueryError({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-error-default p-3">
      <p className="text-body-regular text-text-error-primary">Não foi possível carregar os dados.</p>
      <Button size="small" variant="secondary" leadingIcon={RiRefreshLine} onClick={onRetry}>
        Recarregar wallet
      </Button>
    </div>
  )
}

function Pagination({
  offset,
  count,
  onChange,
}: {
  readonly offset: number
  readonly count: number
  readonly onChange: (offset: number) => void
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <Button
        size="small"
        variant="secondary"
        leadingIcon={RiArrowLeftLine}
        disabled={offset === 0}
        onClick={() => onChange(Math.max(0, offset - PAGE_SIZE))}
      >
        Anterior
      </Button>
      <span className="text-caption-1-semibold text-text-tertiary" dir="ltr">
        {offset + 1}–{offset + count}
      </span>
      <Button
        size="small"
        variant="secondary"
        trailingIcon={RiArrowRightLine}
        disabled={count < PAGE_SIZE}
        onClick={() => onChange(offset + PAGE_SIZE)}
      >
        Próxima
      </Button>
    </div>
  )
}

export function WalletPage({
  activeOrgId,
  onSelectValidation,
}: {
  readonly activeOrgId: string | null
  readonly onSelectValidation: (validationId: string) => void
}) {
  const [entriesOffset, setEntriesOffset] = useState(0)
  const [operationsOffset, setOperationsOffset] = useState(0)
  const overviewQuery = useQuery({
    queryKey: ['wallet', activeOrgId],
    queryFn: () => getWalletOverview(activeOrgId!),
    enabled: activeOrgId !== null,
  })
  const entriesQuery = useQuery({
    queryKey: ['wallet-entries', activeOrgId, entriesOffset],
    queryFn: () => listWalletEntries(activeOrgId!, { limit: PAGE_SIZE, offset: entriesOffset }),
    enabled: activeOrgId !== null,
    placeholderData: keepPreviousData,
  })
  const operationsQuery = useQuery({
    queryKey: ['wallet-operations', activeOrgId, operationsOffset],
    queryFn: () => listWalletOperations(activeOrgId!, { limit: PAGE_SIZE, offset: operationsOffset }),
    enabled: activeOrgId !== null,
    placeholderData: keepPreviousData,
  })

  if (!activeOrgId) {
    return (
      <p className="text-body-regular text-text-secondary">
        Selecione uma organização para consultar a wallet.
      </p>
    )
  }
  if (overviewQuery.isPending) {
    return (
      <div className="flex items-center gap-2 text-body-regular text-text-secondary">
        <Spinner aria-hidden /> Carregando wallet…
      </div>
    )
  }
  if (overviewQuery.isError || !overviewQuery.data) {
    return <QueryError onRetry={() => void overviewQuery.refetch()} />
  }

  const overview = overviewQuery.data
  const entries = entriesQuery.data?.entries ?? []
  const operations = operationsQuery.data?.operations ?? []
  const currency = overview.currency

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-title-2-medium text-text-primary">Wallet e excedentes</h1>
          <p className="text-body-regular text-text-secondary">
            Saldos e movimentações financeiras da organização.
          </p>
        </div>
        <Button
          variant="secondary"
          leadingIcon={RiRefreshLine}
          onClick={() => {
            void overviewQuery.refetch()
            void entriesQuery.refetch()
            void operationsQuery.refetch()
          }}
        >
          Atualizar
        </Button>
      </div>

      {overview.overage.enabled && !overview.overage.hasSufficientBalance ? (
        <div
          role="alert"
          className="rounded-3xl border border-border-error-default bg-background-primary-default p-4"
        >
          <p className="text-body-medium text-text-error-primary">
            Saldo insuficiente para novas validações excedentes.
          </p>
          <p className="text-body-regular text-text-secondary">
            A franquia contratada continua disponível. Cada excedente exige{' '}
            {formatMoney(overview.overage.unitPriceMicros, overview.overage.currency)} de saldo disponível.
          </p>
        </div>
      ) : null}

      <div className="grid gap-4 md:grid-cols-3">
        <BalanceCard
          label="Disponível"
          value={formatMoney(overview.balance.availableBalanceMicros, currency)}
        />
        <BalanceCard
          label="Reservado"
          value={formatMoney(overview.balance.reservedBalanceMicros, currency)}
        />
        <BalanceCard label="Total" value={formatMoney(overview.balance.totalBalanceMicros, currency)} />
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        <BalanceCard
          label="Consumido em excedentes"
          value={formatMoney(overview.totals.overageDebitMicros, currency)}
        />
        <BalanceCard
          label="Créditos e recargas"
          value={formatMoney(overview.totals.creditMicros, currency)}
        />
        <BalanceCard label="Liberações" value={formatMoney(overview.totals.releaseMicros, currency)} />
      </div>

      <WalletConsumptionSection tenantId={activeOrgId} consumption={overview.consumption} />

      <WalletRechargeSection tenantId={activeOrgId} currency={currency} />

      <Section title="Validações excedentes">
        {operationsQuery.isPending ? (
          <Spinner aria-label="Carregando operações" />
        ) : operationsQuery.isError ? (
          <QueryError onRetry={() => void operationsQuery.refetch()} />
        ) : operations.length === 0 ? (
          <p className="text-body-regular text-text-secondary">Nenhuma operação de excedente registrada.</p>
        ) : (
          <>
            <Table aria-label="Validações excedentes" size="sm">
              <TableHeader>
                <TableColumn isRowHeader>Validação</TableColumn>
                <TableColumn>Status</TableColumn>
                <TableColumn>Valor</TableColumn>
                <TableColumn>Atualização</TableColumn>
              </TableHeader>
              <TableBody>
                {operations.map((operation) => (
                  <TableRow key={operation.financialOpId}>
                    <TableCell>
                      <Button
                        variant="ghost"
                        size="small"
                        onClick={() => onSelectValidation(operation.validationId)}
                      >
                        <span dir="ltr">{operation.validationId.slice(0, 8)}</span>
                      </Button>
                    </TableCell>
                    <TableCell>{STATUS_LABELS[operation.status]}</TableCell>
                    <TableCell>
                      <span dir="ltr">{formatMoney(operation.amountMicros, operation.currency)}</span>
                    </TableCell>
                    <TableCell>
                      {formatDate(operation.capturedAt ?? operation.releasedAt ?? operation.updatedAt)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Pagination offset={operationsOffset} count={operations.length} onChange={setOperationsOffset} />
          </>
        )}
      </Section>

      <Section title="Histórico financeiro">
        {entriesQuery.isPending ? (
          <Spinner aria-label="Carregando histórico" />
        ) : entriesQuery.isError ? (
          <QueryError onRetry={() => void entriesQuery.refetch()} />
        ) : entries.length === 0 ? (
          <p className="text-body-regular text-text-secondary">Nenhuma movimentação registrada.</p>
        ) : (
          <>
            <Table aria-label="Histórico financeiro" size="sm">
              <TableHeader>
                <TableColumn isRowHeader>Data</TableColumn>
                <TableColumn>Movimentação</TableColumn>
                <TableColumn>Validação</TableColumn>
                <TableColumn>Valor</TableColumn>
                <TableColumn>Disponível após</TableColumn>
              </TableHeader>
              <TableBody>
                {entries.map((entry) => (
                  <TableRow key={entry.entryId}>
                    <TableCell>{formatDate(entry.createdAt)}</TableCell>
                    <TableCell>{ENTRY_LABELS[entry.entryType]}</TableCell>
                    <TableCell>
                      <span dir="ltr">{entry.validationId?.slice(0, 8) ?? '—'}</span>
                    </TableCell>
                    <TableCell>
                      <span dir="ltr">{formatMoney(entry.amountMicros, entry.currency)}</span>
                    </TableCell>
                    <TableCell>
                      <span dir="ltr">{formatMoney(entry.balanceAfterMicros, entry.currency)}</span>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Pagination offset={entriesOffset} count={entries.length} onChange={setEntriesOffset} />
          </>
        )}
      </Section>
    </div>
  )
}
