import { useQuery } from '@tanstack/react-query'
import { RiRefreshLine } from '@remixicon/react'
import {
  getWalletOverview,
  listWalletEntries,
  listWalletOperations,
  type WalletEntryType,
  type WalletOperationStatus,
} from '@/api/client'
import { Button } from '@/components/base/buttons/button'
import { Spinner } from '@/components/base/spinner/spinner'
import {
  Table,
  TableBody,
  TableCell,
  TableColumn,
  TableHeader,
  TableRow,
} from '@/components/base/table/table'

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

const formatMoney = (micros: number, currency = 'BRL'): string =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(micros / 1_000_000)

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

export function WalletPage({
  activeOrgId,
  onSelectValidation,
}: {
  readonly activeOrgId: string | null
  readonly onSelectValidation: (validationId: string) => void
}) {
  const overviewQuery = useQuery({
    queryKey: ['wallet', activeOrgId],
    queryFn: () => getWalletOverview(activeOrgId!),
    enabled: activeOrgId !== null,
  })
  const entriesQuery = useQuery({
    queryKey: ['wallet-entries', activeOrgId],
    queryFn: () => listWalletEntries(activeOrgId!),
    enabled: activeOrgId !== null,
  })
  const operationsQuery = useQuery({
    queryKey: ['wallet-operations', activeOrgId],
    queryFn: () => listWalletOperations(activeOrgId!),
    enabled: activeOrgId !== null,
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
    return (
      <div className="flex flex-col gap-4 rounded-3xl border border-border-error-default bg-background-primary-default p-5">
        <p className="text-body-regular text-text-error-primary">Não foi possível carregar a wallet.</p>
        <Button
          className="self-start"
          leadingIcon={RiRefreshLine}
          onClick={() => void overviewQuery.refetch()}
        >
          Tentar novamente
        </Button>
      </div>
    )
  }

  const overview = overviewQuery.data
  const entries = entriesQuery.data?.entries ?? []
  const operations = operationsQuery.data?.operations ?? []
  const currency = overview.overage.currency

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
            {formatMoney(overview.overage.unitPriceMicros, currency)} de saldo disponível.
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

      <Section title="Validações excedentes">
        {operationsQuery.isPending ? (
          <Spinner aria-label="Carregando operações" />
        ) : operations.length === 0 ? (
          <p className="text-body-regular text-text-secondary">Nenhuma operação de excedente registrada.</p>
        ) : (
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
        )}
      </Section>

      <Section title="Histórico financeiro">
        {entriesQuery.isPending ? (
          <Spinner aria-label="Carregando histórico" />
        ) : entries.length === 0 ? (
          <p className="text-body-regular text-text-secondary">Nenhuma movimentação registrada.</p>
        ) : (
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
                    <span dir="ltr">{formatMoney(entry.amountMicros, currency)}</span>
                  </TableCell>
                  <TableCell>
                    <span dir="ltr">{formatMoney(entry.balanceAfterMicros, currency)}</span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Section>
    </div>
  )
}
