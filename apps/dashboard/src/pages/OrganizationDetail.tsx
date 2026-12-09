'use client'

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { RiArrowLeftLine, RiBuildingLine, RiRefreshLine } from '@remixicon/react'
import type { SessionUser } from '@/api/auth'
import {
  getAdminOrganization,
  getAdminOrganizationUsage,
  type AdminOrganizationDetailResponse,
  type AdminSubscriptionStatus,
  type AdminUsageDto,
} from '@/api/client'
import { Badge } from '@/components/base/badges/badge'
import { Button } from '@/components/base/buttons/button'
import { Select, SelectItem } from '@/components/base/select/select'
import { Spinner } from '@/components/base/spinner/spinner'
import { cx } from '@/utils/cx'
import { PlanAssignmentSection } from './plan-assignment-section'
import { WalletSection } from './wallet-section'

const SUBSCRIPTION_LABELS: Record<AdminSubscriptionStatus, string> = {
  incomplete: 'Incompleta',
  trialing: 'Em trial',
  active: 'Ativa',
  past_due: 'Vencida',
  canceled: 'Cancelada',
  unpaid: 'Não paga',
  paused: 'Pausada',
  incomplete_expired: 'Incompleta expirada',
}

const formatDate = (value: string | null): string =>
  value === null
    ? '—'
    : new Date(value).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' })

const formatMoney = (micros: number | null, currency: string): string =>
  micros === null
    ? '—'
    : new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(micros / 1_000_000)

const formatPeriod = (value: string): string =>
  new Date(value).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' })

type UsagePeriod = 'current' | 'previous'

const shiftMonth = (value: string, months: number): string => {
  const date = new Date(value)
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1)).toISOString()
}

function SubscriptionBadge({ status }: { readonly status: AdminSubscriptionStatus }) {
  return (
    <Badge
      className={cx(
        status === 'active' || status === 'trialing'
          ? 'bg-notification-success-background text-notification-success-foreground'
          : 'bg-background-secondary-default text-text-secondary',
      )}
    >
      {SUBSCRIPTION_LABELS[status]}
    </Badge>
  )
}

function Field({ label, value }: { readonly label: string; readonly value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-caption-1-semibold text-text-tertiary">{label}</dt>
      <dd className="text-body-regular text-text-primary">{value}</dd>
    </div>
  )
}

function Section({ title, children }: { readonly title: string; readonly children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5 shadow-xs">
      <h2 className="text-title-3-semibold text-text-primary">{title}</h2>
      {children}
    </section>
  )
}

function UsageSection({
  usage,
  period,
  onPeriodChange,
  isLoading,
  error,
  onRetry,
}: {
  readonly usage: AdminUsageDto | undefined
  readonly period: UsagePeriod
  readonly onPeriodChange: (period: UsagePeriod) => void
  readonly isLoading: boolean
  readonly error: Error | null
  readonly onRetry: () => void
}) {
  return (
    <Section title="Consumo da plataforma">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-body-regular text-text-secondary">
          Consulta de eventos reais de `usage_event`, com limites de período em UTC.
        </p>
        <Select
          aria-label="Período do consumo"
          selectedKey={period}
          onSelectionChange={(key) => onPeriodChange(key === 'previous' ? 'previous' : 'current')}
        >
          <SelectItem id="current">Mês atual</SelectItem>
          <SelectItem id="previous">Mês anterior</SelectItem>
        </Select>
      </div>
      {isLoading ? (
        <div className="flex h-40 flex-col items-center justify-center gap-3">
          <Spinner />
          <p className="text-caption-1-semibold text-text-tertiary">Carregando consumo…</p>
        </div>
      ) : error !== null ? (
        <div className="flex flex-col items-start gap-3 rounded-xl border border-border-error-default p-4">
          <p className="text-body-medium text-text-primary">Não foi possível carregar o consumo do período</p>
          <p className="text-caption-1-semibold text-text-error-primary" role="alert">
            {error.message}
          </p>
          <Button variant="secondary" size="small" leadingIcon={RiRefreshLine} onClick={onRetry}>
            Tentar novamente
          </Button>
        </div>
      ) : usage === undefined ? null : (
        <>
          <p className="text-body-regular text-text-secondary">Período: {formatPeriod(usage.periodStart)}</p>
          {!usage.hasUsageData ? (
            <div className="rounded-xl border border-border-button-default bg-background-secondary-default p-4 text-body-regular text-text-secondary">
              Não há eventos de consumo registrados neste período.
            </div>
          ) : (
            <>
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <Field label="Unidades faturáveis" value={usage.billableUnits.toLocaleString('pt-BR')} />
                <Field label="Eventos no período" value={usage.totalEvents.toLocaleString('pt-BR')} />
                <Field
                  label="Cota global da organização"
                  value={
                    usage.monthlyQuota === null
                      ? 'Sem cota configurada'
                      : usage.monthlyQuota.toLocaleString('pt-BR')
                  }
                />
                <Field
                  label="Utilização"
                  value={usage.utilizationPercent === null ? '—' : `${usage.utilizationPercent.toFixed(1)}%`}
                />
                <Field
                  label="Restante"
                  value={usage.remainingUnits === null ? '—' : usage.remainingUnits.toLocaleString('pt-BR')}
                />
                <Field
                  label="Soft limit (80%)"
                  value={usage.isSoftLimitReached ? 'Atingido' : 'Não atingido'}
                />
                <Field label="Hard limit" value={usage.isHardLimitReached ? 'Atingido' : 'Não atingido'} />
              </dl>

              <div>
                <h3 className="mb-2 text-body-medium text-text-primary">Consumo por fonte</h3>
                <div className="overflow-hidden rounded-xl border border-border-table">
                  <table className="w-full text-body-regular">
                    <thead className="bg-background-secondary-default text-caption-1-semibold text-text-tertiary">
                      <tr>
                        <th className="px-3 py-2 text-start">Fonte</th>
                        <th className="px-3 py-2 text-end">Unidades</th>
                        <th className="px-3 py-2 text-end">Eventos</th>
                      </tr>
                    </thead>
                    <tbody>
                      {usage.bySource.map((row) => (
                        <tr key={row.source ?? 'unknown'} className="border-t border-border-table">
                          <td className="px-3 py-2 text-text-primary">{row.source ?? 'Não identificado'}</td>
                          <td className="px-3 py-2 text-end text-text-primary">
                            {row.units.toLocaleString('pt-BR')}
                          </td>
                          <td className="px-3 py-2 text-end text-text-secondary">
                            {row.eventCount.toLocaleString('pt-BR')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div>
                <h3 className="mb-2 text-body-medium text-text-primary">Histórico mensal</h3>
                <div className="flex flex-wrap gap-2">
                  {usage.history.map((row) => (
                    <div
                      key={row.periodStart}
                      className="rounded-xl bg-background-secondary-default px-3 py-2"
                    >
                      <p className="text-caption-1-semibold text-text-tertiary">
                        {formatPeriod(row.periodStart)}
                      </p>
                      <p className="text-body-medium text-text-primary">
                        {row.units.toLocaleString('pt-BR')} un.
                      </p>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <h3 className="mb-2 text-body-medium text-text-primary">Eventos recentes</h3>
                <div className="overflow-hidden rounded-xl border border-border-table">
                  <table className="w-full text-body-regular">
                    <thead className="bg-background-secondary-default text-caption-1-semibold text-text-tertiary">
                      <tr>
                        <th className="px-3 py-2 text-start">Data</th>
                        <th className="px-3 py-2 text-start">Tipo</th>
                        <th className="px-3 py-2 text-start">Fonte</th>
                        <th className="px-3 py-2 text-end">Unidades</th>
                        <th className="px-3 py-2 text-end">Faturável</th>
                      </tr>
                    </thead>
                    <tbody>
                      {usage.events.map((event) => (
                        <tr key={event.eventId} className="border-t border-border-table">
                          <td className="px-3 py-2 text-text-secondary">{formatDate(event.occurredAt)}</td>
                          <td className="px-3 py-2 text-text-primary">{event.eventType}</td>
                          <td className="px-3 py-2 text-text-primary">{event.source ?? '—'}</td>
                          <td className="px-3 py-2 text-end text-text-primary">
                            {event.units.toLocaleString('pt-BR')}
                          </td>
                          <td className="px-3 py-2 text-end text-text-primary">
                            {event.billable ? 'Sim' : 'Não'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </Section>
  )
}

export default function OrganizationDetailPage({
  tenantId,
  user: _user,
  onNavigate,
}: {
  tenantId: string
  user?: SessionUser
  onNavigate?: (page: string) => void
}) {
  const [usagePeriod, setUsagePeriod] = useState<UsagePeriod>('current')
  const query = useQuery({
    queryKey: ['admin-organization', tenantId],
    queryFn: () => getAdminOrganization(tenantId),
  })
  const previousPeriodStart = query.data === undefined ? null : shiftMonth(query.data.usage.periodStart, -1)
  const usageQuery = useQuery({
    queryKey: ['admin-organization-usage', tenantId, previousPeriodStart],
    queryFn: () => {
      if (previousPeriodStart === null) throw new Error('Período anterior indisponível')
      return getAdminOrganizationUsage(tenantId, {
        periodStart: previousPeriodStart,
        periodEnd: shiftMonth(previousPeriodStart, 1),
      })
    },
    enabled: usagePeriod === 'previous' && previousPeriodStart !== null,
  })

  if (query.isPending) {
    return (
      <div className="flex h-[420px] flex-col items-center justify-center gap-3">
        <Spinner />
        <p className="text-caption-1-semibold text-text-tertiary">Carregando organização…</p>
      </div>
    )
  }

  if (query.isError) {
    return (
      <div className="flex h-[320px] flex-col items-center justify-center gap-3 text-center">
        <RiBuildingLine className="size-6 text-text-tertiary" aria-hidden />
        <p className="text-body-medium text-text-primary">Não foi possível carregar a organização</p>
        <p className="text-caption-1-semibold text-text-error-primary">
          {query.error instanceof Error ? query.error.message : 'Erro desconhecido'}
        </p>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => onNavigate?.('organizations')}>
            Voltar
          </Button>
          <Button leadingIcon={RiRefreshLine} onClick={() => void query.refetch()}>
            Tentar novamente
          </Button>
        </div>
      </div>
    )
  }

  const detail = query.data as AdminOrganizationDetailResponse
  const { organization, assignment, subscription, usage: currentUsage, finance, members } = detail
  const usage = usagePeriod === 'current' ? currentUsage : usageQuery.data?.usage

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <Button
            variant="ghost"
            size="small"
            leadingIcon={RiArrowLeftLine}
            onClick={() => onNavigate?.('organizations')}
          >
            Voltar para organizações
          </Button>
          <h1 className="mt-2 text-title-2-medium text-text-primary">{organization.name}</h1>
          <p className="font-mono text-caption-1-semibold text-text-tertiary">{organization.tenantId}</p>
        </div>
        <Button
          variant="ghost"
          leadingIcon={RiRefreshLine}
          onClick={() => {
            void query.refetch()
            if (usagePeriod === 'previous') void usageQuery.refetch()
          }}
          disabled={query.isFetching || (usagePeriod === 'previous' && usageQuery.isFetching)}
        >
          Atualizar
        </Button>
      </div>

      <Section title="Visão geral">
        <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Nome legal" value={organization.legalName ?? '—'} />
          <Field label="Documento" value={organization.document ?? '—'} />
          <Field label="Status" value={organization.status} />
          <Field label="Criada em" value={formatDate(organization.createdAt)} />
          <Field label="Onboarding" value={organization.onboardingStatus} />
          <Field label="Região de dados" value={organization.dataRegion} />
          <Field
            label="Cota global mensal"
            value={organization.monthlyQuota?.toLocaleString('pt-BR') ?? 'Sem cota'}
          />
          <Field label="Rate limit / burst" value={`${organization.rateLimitRps} / ${organization.burst}`} />
        </dl>
        <div>
          <h3 className="mb-2 text-body-medium text-text-primary">Membros associados</h3>
          {members.length === 0 ? (
            <p className="text-body-regular text-text-secondary">Nenhum membro associado.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {members.map((member) => (
                <li
                  key={member.userId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-background-secondary-default p-3"
                >
                  <div>
                    <p className="text-body-medium text-text-primary">{member.name}</p>
                    <p className="text-caption-1-semibold text-text-tertiary" dir="ltr">
                      {member.email}
                    </p>
                  </div>
                  <Badge>{member.role}</Badge>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Section>

      <PlanAssignmentSection
        tenantId={organization.tenantId}
        assignment={assignment}
        subscriptionStatus={subscription?.status ?? null}
      />

      <Section title="Assinatura">
        {subscription === null ? (
          <div className="rounded-xl border border-border-button-default bg-background-secondary-default p-4 text-body-regular text-text-secondary">
            Esta organização não possui assinatura. A contratação não faz parte desta etapa.
          </div>
        ) : (
          <>
            <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Plano" value={subscription.plan.name} />
              <Field label="Status" value={<SubscriptionBadge status={subscription.status} />} />
              <Field label="Início" value={formatDate(subscription.periodStart)} />
              <Field label="Renovação" value={formatDate(subscription.currentPeriodEnd)} />
              <Field
                label="Preço"
                value={`${formatMoney(subscription.plan.monthlyPriceMicros, subscription.plan.currency)} / ${subscription.plan.interval}`}
              />
              <Field
                label="Intervalo"
                value={`${subscription.plan.intervalCount} ${subscription.plan.interval}`}
              />
              <Field
                label="Trial"
                value={subscription.trialEnd ? `até ${formatDate(subscription.trialEnd)}` : 'Sem trial'}
              />
              <Field label="Cancelamento" value={formatDate(subscription.canceledAt)} />
            </dl>
            <div>
              <h3 className="mb-2 text-body-medium text-text-primary">Serviços e franquias incluídos</h3>
              <p className="mb-2 text-caption-1-semibold text-text-tertiary">
                Franquia e limite são específicos de cada serviço e não alteram a cota global da organização.
              </p>
              {subscription.services.length === 0 ? (
                <p className="text-body-regular text-text-secondary">Nenhum serviço associado ao plano.</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {subscription.services.map((link) => (
                    <li
                      key={link.service.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-background-secondary-default p-3"
                    >
                      <span className="text-body-medium text-text-primary">{link.service.name}</span>
                      <span className="text-caption-1-semibold text-text-secondary">
                        Franquia: {link.includedQuantity ?? 'herdada'} · Limite:{' '}
                        {link.maxUsage ?? 'ilimitado'} · {link.enabled ? 'Habilitado' : 'Desabilitado'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </Section>

      <UsageSection
        usage={usage}
        period={usagePeriod}
        onPeriodChange={setUsagePeriod}
        isLoading={usagePeriod === 'previous' && usageQuery.isPending}
        error={usagePeriod === 'previous' && usageQuery.isError ? usageQuery.error : null}
        onRetry={() => void usageQuery.refetch()}
      />

      <WalletSection tenantId={tenantId} />

      <Section title="Financeiro">
        {finance.totals.map((total) => (
          <dl key={total.currency} className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Field
              label={`Total faturado (${total.currency})`}
              value={formatMoney(total.totalInvoicedMicros, total.currency)}
            />
            <Field
              label={`Total pago (${total.currency})`}
              value={formatMoney(total.totalPaidMicros, total.currency)}
            />
            <Field
              label={`Pendente (${total.currency})`}
              value={formatMoney(total.totalPendingMicros, total.currency)}
            />
            <Field
              label="Invoices abertas / vencidas"
              value={`${finance.openInvoicesCount} / ${finance.overdueInvoicesCount}`}
            />
          </dl>
        ))}
        {finance.invoices.length === 0 ? (
          <p className="text-body-regular text-text-secondary">Nenhuma invoice registrada.</p>
        ) : (
          <div className="overflow-hidden rounded-xl border border-border-table">
            <table className="w-full text-body-regular">
              <thead className="bg-background-secondary-default text-caption-1-semibold text-text-tertiary">
                <tr>
                  <th className="px-3 py-2 text-start">Invoice</th>
                  <th className="px-3 py-2 text-start">Status</th>
                  <th className="px-3 py-2 text-end">Devido</th>
                  <th className="px-3 py-2 text-end">Pago</th>
                  <th className="px-3 py-2 text-start">Vencimento</th>
                  <th className="px-3 py-2 text-start">Pagamentos</th>
                </tr>
              </thead>
              <tbody>
                {finance.invoices.map((invoice) => (
                  <tr key={invoice.id} className="border-t border-border-table">
                    <td className="px-3 py-2 font-mono text-text-primary">{invoice.number}</td>
                    <td className="px-3 py-2 text-text-primary">{invoice.status}</td>
                    <td className="px-3 py-2 text-end text-text-primary">
                      {formatMoney(invoice.amountDueMicros, invoice.currency)}
                    </td>
                    <td className="px-3 py-2 text-end text-text-primary">
                      {formatMoney(invoice.amountPaidMicros, invoice.currency)}
                    </td>
                    <td className="px-3 py-2 text-text-secondary">{formatDate(invoice.dueDate)}</td>
                    <td className="px-3 py-2 text-text-secondary">
                      {invoice.payments.length === 0
                        ? 'Nenhum'
                        : invoice.payments
                            .map(
                              (payment) =>
                                `${payment.status} (${formatMoney(payment.amountMicros, payment.currency)})`,
                            )
                            .join(', ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  )
}
