import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { RiRefreshLine } from '@remixicon/react'
import {
  createWalletRecharge,
  listWalletRecharges,
  syncWalletRecharge,
  type WalletRechargeStatus,
} from '@/api/client'
import { Button } from '@/components/base/buttons/button'
import { Input } from '@/components/base/input/input'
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

const STATUS_LABELS: Record<WalletRechargeStatus, string> = {
  pending: 'Pagamento pendente',
  action_required: 'Ação necessária',
  confirmed: 'Creditado',
  failed: 'Pagamento falhou',
  canceled: 'Cancelado',
  refunded_partial: 'Reembolso parcial',
  refunded_full: 'Reembolso integral',
  disputed: 'Em disputa',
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

const formatMoney = (micros: string, currency: string): string => {
  const value = BigInt(micros)
  const integer = value / 1_000_000n
  const fraction = (value % 1_000_000n).toString().padStart(6, '0').slice(0, 2)
  return `${currencyPrefix(currency)} ${integer.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${fraction}`
}

const formatDate = (value: string | null): string =>
  value === null
    ? '—'
    : new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value))

/** Decimal → micros com BigInt (sem ponto flutuante). */
const parseMoneyMicros = (value: string): string | null => {
  const normalized = value.trim().replace(',', '.')
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(normalized)
  if (!match) return null
  const [, integer = '0', fraction = ''] = match
  const micros = BigInt(integer) * 1_000_000n + BigInt(fraction.padEnd(6, '0'))
  return micros > 0n ? micros.toString() : null
}

function QueryError({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-error-default p-3">
      <p className="text-body-regular text-text-error-primary">Não foi possível carregar as recargas.</p>
      <Button size="small" variant="secondary" leadingIcon={RiRefreshLine} onClick={onRetry}>
        Tentar novamente
      </Button>
    </div>
  )
}

export function WalletRechargeSection({
  tenantId,
  currency,
}: {
  readonly tenantId: string
  readonly currency: string
}) {
  const queryClient = useQueryClient()
  const [amount, setAmount] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [offset, setOffset] = useState(0)
  const [lastPayloadHash, setLastPayloadHash] = useState<string | null>(null)

  const rechargesQuery = useQuery({
    queryKey: ['wallet-recharges', tenantId, offset],
    queryFn: () => listWalletRecharges(tenantId, { limit: PAGE_SIZE, offset }),
    placeholderData: keepPreviousData,
  })

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['wallet-recharges', tenantId] })
    void queryClient.invalidateQueries({ queryKey: ['wallet', tenantId] })
    void queryClient.invalidateQueries({ queryKey: ['wallet-entries', tenantId] })
  }

  const mutation = useMutation({
    mutationFn: (input: { amountMicros: string; idempotencyKey: string }) =>
      createWalletRecharge(tenantId, { ...input, currency }),
    onSuccess: () => {
      setAmount('')
      setIdempotencyKey(null)
      setError(null)
      invalidate()
    },
    onError: (cause: Error) => setError(cause.message),
  })

  const syncMutation = useMutation({
    mutationFn: (rechargeId: string) => syncWalletRecharge(tenantId, rechargeId),
    onSuccess: () => invalidate(),
    onError: (cause: Error) => setError(cause.message),
  })

  // State para armazenar o hash do último payload submetido
  const [lastPayloadHash, setLastPayloadHash] = useState<string | null>(null)

  const submit = () => {
    const micros = parseMoneyMicros(amount)
    if (micros === null) {
      setError('Informe um valor válido com até 2 casas decimais.')
      return
    }
    // A chave de idempotência é associada ao payload (valor + moeda).
    // Se o payload mudar, uma nova chave é gerada automaticamente.
    const payload = { amountMicros: parseMoneyMicros(amount) ?? '0', currency }
    const payloadHash = JSON.stringify(payload)
    const key = idempotencyKey ?? crypto.randomUUID()
    // Se já existe uma chave para este payload diferente, gera nova
    if (idempotencyKey && lastPayloadHash !== null && lastPayloadHash !== JSON.stringify({ amountMicros: parseMoneyMicros(amount) ?? '0', currency })) {
      setIdempotencyKey(crypto.randomUUID())
    } else if (!idempotencyKey) {
      setIdempotencyKey(key)
    }
    setLastPayloadHash(JSON.stringify({ amountMicros: parseMoneyMicros(amount) ?? '0', currency }))
    setError(null)
    mutation.mutate({ amountMicros: parseMoneyMicros(amount)!, idempotencyKey: idempotencyKey ?? key })
  }

  const recharges = rechargesQuery.data?.recharges ?? []
  const latest = mutation.data

  return (
    <section className="flex flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5">
      <div className="flex flex-col gap-1">
        <h2 className="text-title-3-semibold text-text-primary">Recarga de créditos</h2>
        <p className="text-body-regular text-text-secondary">
          O crédito só entra no saldo depois da confirmação do pagamento pela Stripe.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div className="w-48">
          <Input
            label={`Valor (${currency})`}
            value={amount}
            onChange={setAmount}
            placeholder="100,00"
            inputDir="ltr"
          />
        </div>
        <Button onClick={submit} disabled={mutation.isPending}>
          {mutation.isPending ? 'Criando recarga…' : 'Recarregar'}
        </Button>
        {latest?.checkoutUrl ? (
          <Button variant="secondary" onClick={() => window.open(latest.checkoutUrl!, '_blank', 'noopener')}>
            Continuar pagamento
          </Button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-body-regular text-text-error-primary">
          {error}
        </p>
      ) : null}
      {latest ? (
        <p className="text-body-regular text-text-secondary">
          Recarga {latest.rechargeId.slice(0, 8)}: {STATUS_LABELS[latest.status]}.
        </p>
      ) : null}

      {rechargesQuery.isPending ? (
        <Spinner aria-label="Carregando recargas" />
      ) : rechargesQuery.isError ? (
        <QueryError onRetry={() => void rechargesQuery.refetch()} />
      ) : recharges.length === 0 ? (
        <p className="text-body-regular text-text-secondary">Nenhuma recarga registrada.</p>
      ) : (
        <>
          <Table aria-label="Histórico de recargas" size="sm">
            <TableHeader>
              <TableColumn isRowHeader>Criada em</TableColumn>
              <TableColumn>Valor</TableColumn>
              <TableColumn>Estado</TableColumn>
              <TableColumn>Reembolsado</TableColumn>
              <TableColumn>Disputa</TableColumn>
              <TableColumn>Confirmada em</TableColumn>
              <TableColumn>Ações</TableColumn>
            </TableHeader>
            <TableBody>
              {recharges.map((recharge) => (
                <TableRow key={recharge.rechargeId}>
                  <TableCell>{formatDate(recharge.createdAt)}</TableCell>
                  <TableCell>
                    <span dir="ltr">{formatMoney(recharge.amountMicros, recharge.currency)}</span>
                  </TableCell>
                  <TableCell>{STATUS_LABELS[recharge.status]}</TableCell>
                  <TableCell>
                    <span dir="ltr">{formatMoney(recharge.refundedMicros, recharge.currency)}</span>
                  </TableCell>
                  <TableCell>
                    <span dir="ltr">{formatMoney(recharge.disputedMicros, recharge.currency)}</span>
                  </TableCell>
                  <TableCell>{formatDate(recharge.confirmedAt)}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-2">
                      {recharge.checkoutUrl && recharge.status !== 'confirmed' ? (
                        <Button
                          size="small"
                          variant="ghost"
                          onClick={() => window.open(recharge.checkoutUrl!, '_blank', 'noopener')}
                        >
                          Pagar
                        </Button>
                      ) : null}
                      <Button
                        size="small"
                        variant="ghost"
                        disabled={syncMutation.isPending}
                        onClick={() => syncMutation.mutate(recharge.rechargeId)}
                      >
                        Sincronizar
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="flex items-center justify-between gap-3">
            <Button
              size="small"
              variant="secondary"
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
            >
              Anterior
            </Button>
            <span className="text-caption-1-semibold text-text-tertiary" dir="ltr">
              {offset + 1}–{offset + recharges.length}
            </span>
            <Button
              size="small"
              variant="secondary"
              disabled={recharges.length < PAGE_SIZE && offset + recharges.length < rechargesQuery.data?.limit + offset}
              onClick={() => setOffset(offset + PAGE_SIZE)}
            >
              Próxima
            </Button>
          </div>
        </>
      )}
    </section>
  )
}
