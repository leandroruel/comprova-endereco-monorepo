'use client'

import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { RiAddLine, RiRefreshLine } from '@remixicon/react'
import {
  getAdminWallet,
  getAdminWalletEntries,
  getAdminWalletOperations,
  mutateAdminWallet,
  reconcileAdminWallet,
} from '@/api/client'
import { useAlerts } from '@/components/base/alert/alert-context'
import { Badge } from '@/components/base/badges/badge'
import { Button } from '@/components/base/buttons/button'
import { Input } from '@/components/base/input/input'
import { Modal, ModalBody, ModalFooter, ModalHeader } from '@/components/base/modal/modal'
import { Select, SelectItem } from '@/components/base/select/select'
import { Spinner } from '@/components/base/spinner/spinner'
import { Textarea } from '@/components/base/textarea/textarea'
import {
  Table,
  TableBody,
  TableCell,
  TableColumn,
  TableHeader,
  TableRow,
} from '@/components/base/table/table'

const formatMoney = (micros: number, currency = 'BRL'): string =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(micros / 1_000_000)

const formatDate = (value: string): string =>
  new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value))

const ENTRY_LABELS = {
  credit: 'Crédito',
  debit: 'Débito de excedente',
  reservation: 'Reserva',
  release: 'Liberação',
  adjustment: 'Ajuste',
} as const

const STATUS_LABELS = {
  not_required: 'Sem cobrança',
  reserved: 'Reservado',
  captured: 'Debitado',
  released: 'Liberado',
  failed: 'Falhou',
  ambiguous: 'Ambíguo',
} as const

/** Converte decimal digitado em micros inteiros, sem aritmética de float. */
const parseMoneyMicros = (value: string): number | null => {
  const normalized = value.trim().replace(',', '.')
  const match = /^(-?)(\d+)(?:\.(\d{1,6}))?$/.exec(normalized)
  if (!match) return null
  const [, sign, integer = '0', fraction = ''] = match
  const micros = BigInt(integer) * 1_000_000n + BigInt(fraction.padEnd(6, '0'))
  const signed = sign === '-' ? -micros : micros
  if (signed === 0n || signed > BigInt(Number.MAX_SAFE_INTEGER) || signed < BigInt(-Number.MAX_SAFE_INTEGER))
    return null
  return Number(signed)
}

export function WalletSection({ tenantId }: { readonly tenantId: string }) {
  const queryClient = useQueryClient()
  const { add } = useAlerts()
  const [editorOpen, setEditorOpen] = useState(false)
  const [operation, setOperation] = useState<'credit' | 'adjust'>('credit')
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState('')
  const [error, setError] = useState<string | null>(null)

  const overviewQuery = useQuery({
    queryKey: ['admin-wallet', tenantId],
    queryFn: () => getAdminWallet(tenantId),
  })
  const entriesQuery = useQuery({
    queryKey: ['admin-wallet-entries', tenantId],
    queryFn: () => getAdminWalletEntries(tenantId),
  })
  const operationsQuery = useQuery({
    queryKey: ['admin-wallet-operations', tenantId],
    queryFn: () => getAdminWalletOperations(tenantId),
  })

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['admin-wallet', tenantId] })
    void queryClient.invalidateQueries({ queryKey: ['admin-wallet-entries', tenantId] })
    void queryClient.invalidateQueries({ queryKey: ['admin-wallet-operations', tenantId] })
  }

  const mutation = useMutation({
    mutationFn: async () => {
      const amountMicros = parseMoneyMicros(amount)
      if (amountMicros === null) throw new Error('Informe um valor válido com até 6 casas decimais.')
      if (operation === 'credit' && amountMicros < 0) throw new Error('O crédito deve ser positivo.')
      if (reason.trim().length < 10)
        throw new Error('Informe uma justificativa com pelo menos 10 caracteres.')
      if (!idempotencyKey) throw new Error('Reabra o formulário para gerar uma chave de idempotência.')
      return mutateAdminWallet(tenantId, operation, {
        amountMicros,
        reason: reason.trim(),
        idempotencyKey,
      })
    },
    onSuccess: () => {
      setEditorOpen(false)
      setAmount('')
      setReason('')
      setIdempotencyKey('')
      setError(null)
      invalidate()
      add({
        variant: 'info',
        title: 'Wallet atualizada',
        message: 'O lançamento e a auditoria foram registrados.',
      })
    },
    onError: (cause: Error) => setError(cause.message),
  })

  const reconcileMutation = useMutation({
    mutationFn: () => reconcileAdminWallet(tenantId),
    onSuccess: (result) => {
      invalidate()
      add({
        variant: 'info',
        title: 'Reconciliação concluída',
        message: `${result.financialAmbiguous} divergência(s) financeira(s) sinalizada(s) para análise.`,
      })
    },
    onError: (cause: Error) => setError(cause.message),
  })

  const overview = overviewQuery.data
  const entries = entriesQuery.data?.entries ?? []
  const operations = operationsQuery.data?.operations ?? []
  const pending = operations.filter(
    (op) => op.status === 'reserved' || op.status === 'ambiguous' || op.status === 'failed',
  )

  return (
    <section className="flex flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-title-3-semibold text-text-primary">Wallet e cobrança de excedentes</h2>
          <p className="text-body-regular text-text-secondary">
            Saldos, ledger imutável e operações financeiras.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="small"
            variant="secondary"
            leadingIcon={RiRefreshLine}
            disabled={reconcileMutation.isPending}
            onClick={() => reconcileMutation.mutate()}
          >
            Reconciliar
          </Button>
          <Button
            size="small"
            leadingIcon={RiAddLine}
            onClick={() => {
              setIdempotencyKey(crypto.randomUUID())
              setError(null)
              setEditorOpen(true)
            }}
          >
            Crédito ou ajuste
          </Button>
        </div>
      </div>

      {error ? (
        <p role="alert" className="text-body-regular text-text-error-primary">
          {error}
        </p>
      ) : null}
      {overviewQuery.isPending ? (
        <Spinner aria-label="Carregando wallet" />
      ) : overviewQuery.isError || !overview?.balance || !overview.totals ? (
        <p className="text-body-regular text-text-error-primary">Não foi possível consultar a wallet.</p>
      ) : (
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-caption-1-semibold text-text-tertiary">Disponível</dt>
            <dd className="text-body-medium text-text-primary">
              {formatMoney(overview.balance.availableBalanceMicros)}
            </dd>
          </div>
          <div>
            <dt className="text-caption-1-semibold text-text-tertiary">Reservado</dt>
            <dd className="text-body-medium text-text-primary">
              {formatMoney(overview.balance.reservedBalanceMicros)}
            </dd>
          </div>
          <div>
            <dt className="text-caption-1-semibold text-text-tertiary">Débitos de excedente</dt>
            <dd className="text-body-medium text-text-primary">
              {formatMoney(overview.totals.overageDebitMicros)}
            </dd>
          </div>
          <div>
            <dt className="text-caption-1-semibold text-text-tertiary">Créditos</dt>
            <dd className="text-body-medium text-text-primary">
              {formatMoney(overview.totals.creditMicros)}
            </dd>
          </div>
        </dl>
      )}

      <div className="flex flex-col gap-3 border-t border-separator-border pt-4">
        <h3 className="text-body-medium text-text-primary">Operações pendentes e ambíguas</h3>
        {pending.length === 0 ? (
          <p className="text-body-regular text-text-secondary">Nenhuma operação pendente ou ambígua.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {pending.map((op) => (
              <li
                key={op.financialOpId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-background-secondary-default p-3"
              >
                <span className="text-body-regular text-text-primary" dir="ltr">
                  {op.validationId}
                </span>
                <Badge>
                  {STATUS_LABELS[op.status]} · {formatMoney(op.amountMicros, op.currency)}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex flex-col gap-3 border-t border-separator-border pt-4">
        <h3 className="text-body-medium text-text-primary">Histórico financeiro</h3>
        {entriesQuery.isPending ? (
          <Spinner aria-label="Carregando histórico financeiro" />
        ) : entries.length === 0 ? (
          <p className="text-body-regular text-text-secondary">Nenhuma movimentação registrada.</p>
        ) : (
          <Table aria-label="Histórico da wallet" size="sm">
            <TableHeader>
              <TableColumn isRowHeader>Data</TableColumn>
              <TableColumn>Tipo</TableColumn>
              <TableColumn>Validação</TableColumn>
              <TableColumn>Valor</TableColumn>
              <TableColumn>Ator</TableColumn>
            </TableHeader>
            <TableBody>
              {entries.map((entry) => (
                <TableRow key={entry.entryId}>
                  <TableCell>{formatDate(entry.createdAt)}</TableCell>
                  <TableCell>{ENTRY_LABELS[entry.entryType]}</TableCell>
                  <TableCell>
                    <span dir="ltr">{entry.validationId?.slice(0, 8) ?? '—'}</span>
                  </TableCell>
                  <TableCell>{formatMoney(entry.amountMicros)}</TableCell>
                  <TableCell>{entry.actor}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      <Modal isOpen={editorOpen} onOpenChange={setEditorOpen} size="md">
        {({ close }) => (
          <>
            <ModalHeader
              title="Crédito ou ajuste administrativo"
              description="O lançamento é idempotente e exige justificativa. O saldo nunca é editado diretamente."
              showCloseButton
            />
            <ModalBody>
              <form
                id="wallet-adjustment-form"
                className="flex flex-col gap-4"
                onSubmit={(event) => {
                  event.preventDefault()
                  setError(null)
                  mutation.mutate()
                }}
              >
                <Select
                  label="Operação"
                  selectedKey={operation}
                  onSelectionChange={(key) => setOperation(key as 'credit' | 'adjust')}
                >
                  <SelectItem id="credit">Crédito</SelectItem>
                  <SelectItem id="adjust">Ajuste (positivo ou negativo)</SelectItem>
                </Select>
                <Input
                  label="Valor em BRL"
                  value={amount}
                  onChange={setAmount}
                  placeholder="0,00"
                  inputDir="ltr"
                  isRequired
                />
                <Textarea
                  label="Justificativa"
                  value={reason}
                  onChange={setReason}
                  rows={3}
                  maxLength={1000}
                  isRequired
                />
                {error ? (
                  <p role="alert" className="text-body-regular text-text-error-primary">
                    {error}
                  </p>
                ) : null}
              </form>
            </ModalBody>
            <ModalFooter>
              <Button variant="secondary" onClick={close}>
                Cancelar
              </Button>
              <Button type="submit" form="wallet-adjustment-form" disabled={mutation.isPending}>
                Confirmar lançamento
              </Button>
            </ModalFooter>
          </>
        )}
      </Modal>
    </section>
  )
}
