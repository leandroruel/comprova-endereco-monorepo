'use client'

import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { RiAddLine, RiArrowLeftLine, RiArrowRightLine, RiRefreshLine } from '@remixicon/react'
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

const PAGE_SIZE = 25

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

const formatMoney = (micros: string, currency: string): string => {
  const value = BigInt(micros)
  const negative = value < 0n
  const absolute = negative ? -value : value
  const integer = absolute / 1_000_000n
  const fraction = (absolute % 1_000_000n).toString().padStart(6, '0').slice(0, 2)
  const grouped = integer.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  return `${negative ? '-' : ''}${currencyPrefix(currency)} ${grouped},${fraction}`
}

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

/** Converte decimal em micros com BigInt, sem aritmética de float. */
const parseMoneyMicros = (value: string): string | null => {
  const normalized = value.trim().replace(',', '.')
  const match = /^(-?)(\d+)(?:\.(\d{1,6}))?$/.exec(normalized)
  if (!match) return null
  const [, sign, integer = '0', fraction = ''] = match
  const micros = BigInt(integer) * 1_000_000n + BigInt(fraction.padEnd(6, '0'))
  const signed = sign === '-' ? -micros : micros
  if (signed === 0n) return null
  return signed.toString()
}

function QueryError({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-error-default p-3">
      <p className="text-body-regular text-text-error-primary">
        Não foi possível carregar os dados financeiros.
      </p>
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

const WALLET_DRAFTS_STORAGE_KEY = 'comprova:wallet-drafts:v1'

interface WalletDraft {
  readonly operation: 'credit' | 'adjust'
  readonly amount: string
  readonly reason: string
  readonly idempotencyKey: string
  readonly error: string | null
  readonly unresolved: boolean
  /** Corpo exato da última submissão: permite repetir a MESMA operação. */
  readonly submission?: WalletSubmission
}

interface WalletSubmission {
  readonly tenantId: string
  readonly operation: 'credit' | 'adjust'
  readonly amountMicros: string
  readonly currency: string
  readonly reason: string
  readonly idempotencyKey: string
}

const emptyDraft = (): WalletDraft => ({
  operation: 'credit',
  amount: '',
  reason: '',
  idempotencyKey: '',
  error: null,
  unresolved: false,
})

export function WalletSection({ tenantId }: { readonly tenantId: string }) {
  const queryClient = useQueryClient()
  const { add } = useAlerts()
  const [entriesOffset, setEntriesOffset] = useState(0)
  const [operationsOffset, setOperationsOffset] = useState(0)
  // O editor pertence ao tenant que o abriu: trocar de organização fecha o
  // modal, mas preserva o rascunho (e a chave) de cada tenant.
  const [editorTenant, setEditorTenant] = useState<string | null>(null)
  const editorOpen = editorTenant === tenantId
  const setEditorOpen = (open: boolean) => setEditorTenant(open ? tenantId : null)
  // O rascunho é vinculado ao tenant que o originou: trocar de organização sem
  // perder a chave da operação pendente impede creditar B com a chave de A e,
  // ao voltar para A, permite repetir a MESMA operação em vez de duplicá-la.
  // Persistência em sessionStorage: reload da página NÃO pode gerar uma nova
  // chave para uma operação cujo resultado ainda é desconhecido.
  const [drafts, setDraftsState] = useState<Record<string, WalletDraft>>(() => {
    try {
      const raw = window.sessionStorage.getItem(WALLET_DRAFTS_STORAGE_KEY)
      if (!raw) return {}
      const restored = JSON.parse(raw) as Record<string, WalletDraft>
      // Uma submissão restaurada precisa ser resolvida ANTES de qualquer nova
      // operação: Confirm permanece desabilitado até repetir exatamente o
      // corpo/chave originais. Rascunhos sem submissão continuam editáveis.
      return Object.fromEntries(
        Object.entries(restored).map(([tenant, draft]) => [
          tenant,
          draft.submission ? { ...draft, unresolved: true } : draft,
        ]),
      )
    } catch {
      return {}
    }
  })
  const draft = drafts[tenantId] ?? emptyDraft()
  const { operation, amount, reason, idempotencyKey, error, unresolved } = draft
  const setDrafts = (updater: (current: Record<string, WalletDraft>) => Record<string, WalletDraft>) =>
    setDraftsState((current) => {
      const next = updater(current)
      try {
        window.sessionStorage.setItem(WALLET_DRAFTS_STORAGE_KEY, JSON.stringify(next))
      } catch {
        // Sem storage disponível, a operação continua em memória.
      }
      return next
    })

  const updateDraft = (patch: Partial<WalletDraft>) =>
    setDrafts((current) => ({
      ...current,
      [tenantId]: { ...(current[tenantId] ?? emptyDraft()), ...patch },
    }))
  const setOperation = (value: 'credit' | 'adjust') => updateDraft({ operation: value })
  const setAmount = (value: string) => updateDraft({ amount: value })
  const setReason = (value: string) => updateDraft({ reason: value })
  const setIdempotencyKey = (value: string) => updateDraft({ idempotencyKey: value })
  const setError = (value: string | null) => updateDraft({ error: value })

  const overviewQuery = useQuery({
    queryKey: ['admin-wallet', tenantId],
    queryFn: () => getAdminWallet(tenantId),
  })
  const entriesQuery = useQuery({
    queryKey: ['admin-wallet-entries', tenantId, entriesOffset],
    queryFn: () => getAdminWalletEntries(tenantId, { limit: PAGE_SIZE, offset: entriesOffset }),
    placeholderData: keepPreviousData,
  })
  const operationsQuery = useQuery({
    queryKey: ['admin-wallet-operations', tenantId, operationsOffset],
    queryFn: () => getAdminWalletOperations(tenantId, { limit: PAGE_SIZE, offset: operationsOffset }),
    placeholderData: keepPreviousData,
  })

  const invalidate = (targetTenantId: string) => {
    void queryClient.invalidateQueries({ queryKey: ['admin-wallet', targetTenantId] })
    void queryClient.invalidateQueries({ queryKey: ['admin-wallet-entries', targetTenantId] })
    void queryClient.invalidateQueries({ queryKey: ['admin-wallet-operations', targetTenantId] })
  }

  // Callbacks da mutation usam o tenant/chave SUBMETIDOS, não os do render
  // atual: trocar de organização durante uma requisição pendente não pode
  // limpar nem marcar o rascunho de outro tenant.
  const submit = (submitted: WalletSubmission) => {
    updateDraft({ submission: submitted })
    mutation.mutate(submitted)
  }

  const patchSubmittedDraft = (submitted: WalletSubmission, patch: Partial<WalletDraft>) =>
    setDrafts((current) => {
      const existing = current[submitted.tenantId]
      if (!existing || existing.idempotencyKey !== submitted.idempotencyKey) return current
      return { ...current, [submitted.tenantId]: { ...existing, ...patch } }
    })

  const mutation = useMutation({
    mutationFn: async (submitted: WalletSubmission) =>
      mutateAdminWallet(submitted.tenantId, submitted.operation, {
        amountMicros: submitted.amountMicros,
        currency: submitted.currency,
        reason: submitted.reason,
        idempotencyKey: submitted.idempotencyKey,
      }),
    onSuccess: (_result, submitted) => {
      patchSubmittedDraft(submitted, {
        amount: '',
        reason: '',
        idempotencyKey: '',
        error: null,
        unresolved: false,
        submission: undefined,
      })
      setEditorTenant((current) => (current === submitted.tenantId ? null : current))
      invalidate(submitted.tenantId)
      add({
        variant: 'info',
        title: 'Wallet atualizada',
        message: 'O lançamento e a auditoria foram registrados.',
      })
    },
    onError: (cause: Error, submitted) => {
      // Rejeição definitiva (4xx) significa que a operação NÃO foi aplicada:
      // o usuário pode corrigir e reenviar com outra chave. Resultado
      // desconhecido (rede/timeout/5xx) exige replay exato da mesma operação.
      const status = (cause as { status?: number }).status
      // Somente validações de negócio comprovam que a operação não foi
      // aplicada. 401/403 (autenticação/sessão) NÃO provam isso: a chave
      // original precisa continuar pendente de replay, nunca descartada.
      const definitiveRejection =
        typeof status === 'number' && [400, 402, 404, 409, 422].includes(status)
      patchSubmittedDraft(submitted, {
        error: cause.message,
        unresolved: !definitiveRejection,
        ...(definitiveRejection ? { submission: undefined, idempotencyKey: '' } : {}),
      })
    },
  })

  const reconcileMutation = useMutation({
    mutationFn: () => reconcileAdminWallet(tenantId),
    onSuccess: (result) => {
      invalidate(tenantId)
      add({
        variant: 'info',
        title: 'Reconciliação concluída',
        message: `${result.financialAmbiguous} divergência(s) financeira(s) sinalizada(s) para análise.`,
      })
    },
    onError: (cause: Error) => updateDraft({ error: cause.message }),
  })

  const overview = overviewQuery.data
  const entries = entriesQuery.data?.entries ?? []
  const operations = operationsQuery.data?.operations ?? []
  const currency = overview?.currency ?? 'BRL'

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
            disabled={!overview?.currency}
            onClick={() => {
              // Reabrir após timeout mantém a MESMA operação. Só uma operação
              // confirmada limpa a chave e permite gerar a próxima.
              if (!idempotencyKey) setIdempotencyKey(crypto.randomUUID())
              setError(null)
              setEditorOpen(true)
            }}
          >
            Crédito ou ajuste
          </Button>
        </div>
      </div>

      {error && !editorOpen ? (
        <p role="alert" className="text-body-regular text-text-error-primary">
          {error}
        </p>
      ) : null}
      {overviewQuery.isPending ? (
        <Spinner aria-label="Carregando wallet" />
      ) : overviewQuery.isError || !overview?.balance || !overview.totals ? (
        <QueryError onRetry={() => void overviewQuery.refetch()} />
      ) : (
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-caption-1-semibold text-text-tertiary">Disponível</dt>
            <dd className="text-body-medium text-text-primary">
              {formatMoney(overview.balance.availableBalanceMicros, currency)}
            </dd>
          </div>
          <div>
            <dt className="text-caption-1-semibold text-text-tertiary">Reservado</dt>
            <dd className="text-body-medium text-text-primary">
              {formatMoney(overview.balance.reservedBalanceMicros, currency)}
            </dd>
          </div>
          <div>
            <dt className="text-caption-1-semibold text-text-tertiary">Débitos de excedente</dt>
            <dd className="text-body-medium text-text-primary">
              {formatMoney(overview.totals.overageDebitMicros, currency)}
            </dd>
          </div>
          <div>
            <dt className="text-caption-1-semibold text-text-tertiary">Créditos</dt>
            <dd className="text-body-medium text-text-primary">
              {formatMoney(overview.totals.creditMicros, currency)}
            </dd>
          </div>
        </dl>
      )}

      <div className="flex flex-col gap-3 border-t border-separator-border pt-4">
        <h3 className="text-body-medium text-text-primary">Operações pendentes e ambíguas</h3>
        {operationsQuery.isPending ? (
          <Spinner aria-label="Carregando operações pendentes" />
        ) : operationsQuery.isError ? (
          <QueryError onRetry={() => void operationsQuery.refetch()} />
        ) : operations.length === 0 ? (
          <p className="text-body-regular text-text-secondary">Nenhuma operação pendente ou ambígua.</p>
        ) : (
          <>
            <ul className="flex flex-col gap-2">
              {operations.map((op) => (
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
            <Pagination offset={operationsOffset} count={operations.length} onChange={setOperationsOffset} />
          </>
        )}
      </div>

      <div className="flex flex-col gap-3 border-t border-separator-border pt-4">
        <h3 className="text-body-medium text-text-primary">Histórico financeiro</h3>
        {entriesQuery.isPending ? (
          <Spinner aria-label="Carregando histórico financeiro" />
        ) : entriesQuery.isError ? (
          <QueryError onRetry={() => void entriesQuery.refetch()} />
        ) : entries.length === 0 ? (
          <p className="text-body-regular text-text-secondary">Nenhuma movimentação registrada.</p>
        ) : (
          <>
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
                    <TableCell>{formatMoney(entry.amountMicros, entry.currency)}</TableCell>
                    <TableCell>{entry.actor}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Pagination offset={entriesOffset} count={entries.length} onChange={setEntriesOffset} />
          </>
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
                  const parsed = parseMoneyMicros(amount)
                  if (parsed === null) {
                    setError('Informe um valor válido com até 6 casas decimais.')
                    return
                  }
                  if (operation === 'credit' && parsed.startsWith('-')) {
                    setError('O crédito deve ser positivo.')
                    return
                  }
                  if (reason.trim().length < 10) {
                    setError('Informe uma justificativa com pelo menos 10 caracteres.')
                    return
                  }
                  if (!idempotencyKey) {
                    setError('Reabra o formulário para gerar uma chave de idempotência.')
                    return
                  }
                  const walletCurrency = overviewQuery.data?.currency
                  if (!walletCurrency) {
                    setError('Consulte a moeda da wallet antes de ajustar.')
                    return
                  }
                  submit({
                    tenantId,
                    operation,
                    amountMicros: parsed,
                    currency: walletCurrency,
                    reason: reason.trim(),
                    idempotencyKey,
                  })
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
                  label={`Valor (${currency})`}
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
                {unresolved ? (
                  <div className="flex flex-col gap-2 rounded-xl border border-border-button-default bg-background-secondary-default p-3">
                    <p className="text-body-regular text-text-secondary">
                      O resultado anterior está incerto. Consulte a operação original antes de tentar
                      novamente; a mesma chave de idempotência será mantida.
                    </p>
                    <Button
                      type="button"
                      size="small"
                      variant="secondary"
                      leadingIcon={RiRefreshLine}
                      onClick={() => {
                        invalidate(tenantId)
                        // Repete a MESMA operação (mesma chave e corpo original):
                        // o servidor responde `replayed` se ela já foi aplicada,
                        // então o resultado fica conhecido em vez de apenas
                        // limpar o aviso. Edições posteriores no formulário não
                        // alteram a operação que está sendo confirmada.
                        if (draft.submission) submit(draft.submission)
                      }}
                    >
                      Consultar operação original
                    </Button>
                  </div>
                ) : null}
              </form>
            </ModalBody>
            <ModalFooter>
              <Button variant="secondary" onClick={close}>
                Cancelar
              </Button>
              <Button type="submit" form="wallet-adjustment-form" disabled={mutation.isPending || unresolved}>
                Confirmar lançamento
              </Button>
            </ModalFooter>
          </>
        )}
      </Modal>
    </section>
  )
}
