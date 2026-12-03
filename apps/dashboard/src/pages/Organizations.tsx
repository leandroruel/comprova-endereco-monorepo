'use client'

import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { RiAddLine, RiBuildingLine, RiExternalLinkLine, RiRefreshLine, RiSearchLine } from '@remixicon/react'
import type { SessionUser } from '@/api/auth'
import {
  createOrganization,
  getAdminOrganizations,
  getPlans,
  getTermsVersion,
  type AdminOrganizationListItemDto,
  type AdminSubscriptionStatus,
} from '@/api/client'
import { DataGrid, type DataGridColumn } from '@/components/application/data-grid/data-grid'
import { Badge } from '@/components/base/badges/badge'
import { Button } from '@/components/base/buttons/button'
import { Input } from '@/components/base/input/input'
import { Modal, ModalBody, ModalFooter, ModalHeader } from '@/components/base/modal/modal'
import { Pagination } from '@/components/base/pagination/pagination'
import { Select, SelectItem } from '@/components/base/select/select'
import { Spinner } from '@/components/base/spinner/spinner'
import { useAlerts } from '@/components/base/alert/alert-context'
import { useDebouncedValue } from '@/lib/use-debounced-value'
import { cx } from '@/utils/cx'

type OrganizationRow = AdminOrganizationListItemDto & { readonly actions: string }

const STATUS_LABELS: Record<string, string> = {
  active: 'Ativa',
  pending: 'Pendente',
  inactive: 'Inativa',
  suspended: 'Suspensa',
  onboarding: 'Onboarding',
}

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

const formatDate = (value: string): string =>
  new Date(value).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' })

function StatusBadge({ status }: { readonly status: string }) {
  return (
    <Badge
      className={cx(
        status === 'active'
          ? 'bg-notification-success-background text-notification-success-foreground'
          : 'bg-background-secondary-default text-text-secondary',
      )}
    >
      {STATUS_LABELS[status] ?? status}
    </Badge>
  )
}

function SubscriptionBadge({ status }: { readonly status: AdminSubscriptionStatus | null }) {
  if (status === null) return <Badge>Sem assinatura</Badge>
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

export default function OrganizationsPage({
  user: _user,
  onNavigate,
}: {
  user?: SessionUser
  onNavigate?: (page: string, organizationId?: string) => void
}) {
  const { add } = useAlerts()
  const queryClient = useQueryClient()

  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('all')
  const [onboardingStatus, setOnboardingStatus] = useState('all')
  const [planId, setPlanId] = useState('all')
  const [subscriptionStatus, setSubscriptionStatus] = useState('all')
  const [page, setPage] = useState(1)
  const [pageSize] = useState(20)
  const debouncedSearch = useDebouncedValue(search)

  const [createOpen, setCreateOpen] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [legalName, setLegalName] = useState('')
  const [document, setDocument] = useState('')
  const [dataRegion, setDataRegion] = useState('sa-east-1')

  const query = useQuery({
    queryKey: [
      'admin-organizations',
      debouncedSearch,
      status,
      onboardingStatus,
      planId,
      subscriptionStatus,
      page,
      pageSize,
    ],
    queryFn: () =>
      getAdminOrganizations({
        ...(debouncedSearch.trim() ? { search: debouncedSearch } : {}),
        ...(status !== 'all' ? { status } : {}),
        ...(onboardingStatus !== 'all' ? { onboardingStatus } : {}),
        ...(planId !== 'all' ? { planId } : {}),
        ...(subscriptionStatus !== 'all'
          ? { subscriptionStatus: subscriptionStatus as AdminSubscriptionStatus | 'none' }
          : {}),
        page,
        pageSize,
      }),
  })

  const plansQuery = useQuery({ queryKey: ['plans'], queryFn: getPlans })
  const termsQuery = useQuery({ queryKey: ['terms-version'], queryFn: getTermsVersion })
  const organizations = useMemo<OrganizationRow[]>(
    () =>
      (query.data?.organizations ?? []).map((organization) => ({
        ...organization,
        actions: organization.tenantId,
      })),
    [query.data],
  )
  const total = query.data?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / pageSize))

  const createMutation = useMutation({
    mutationFn: () =>
      createOrganization({
        name: name.trim(),
        legalName: legalName.trim() || null,
        document: document.trim() || null,
        termsVersion: termsQuery.data?.version ?? '',
        dataRegion: dataRegion.trim() || 'sa-east-1',
      }),
    onSuccess: () => {
      setCreateOpen(false)
      setName('')
      setLegalName('')
      setDocument('')
      setDataRegion('sa-east-1')
      void queryClient.invalidateQueries({ queryKey: ['admin-organizations'] })
      add({
        variant: 'info',
        title: 'Organização criada',
        message: 'A organização foi cadastrada com sucesso.',
      })
    },
    onError: (error: Error) => setCreateError(error.message),
  })

  const columns: DataGridColumn<OrganizationRow>[] = useMemo(
    () => [
      { key: 'name', header: 'Nome', width: 220 },
      {
        key: 'tenantId',
        header: 'Identificador',
        width: 130,
        format: (value) => `${String(value).slice(0, 8)}…`,
      },
      {
        key: 'createdAt',
        header: 'Criada em',
        width: 120,
        format: (value) => formatDate(String(value)),
      },
      {
        key: 'status',
        header: 'Status',
        width: 115,
        format: (value) => <StatusBadge status={String(value)} />,
      },
      {
        key: 'assignedPlan',
        header: 'Plano atribuído',
        width: 160,
        format: (value) => (value as OrganizationRow['assignedPlan'])?.name ?? 'Sem plano atribuído',
      },
      {
        key: 'subscriptionStatus',
        header: 'Assinatura',
        width: 160,
        format: (value) => <SubscriptionBadge status={value as AdminSubscriptionStatus | null} />,
      },
      {
        key: 'usage',
        header: 'Consumo no mês',
        width: 135,
        format: (value) => {
          const usage = value as OrganizationRow['usage']
          return usage.eventCount > 0 ? `${usage.units.toLocaleString('pt-BR')} un.` : 'Sem dados'
        },
      },
      {
        key: 'actions',
        header: 'Ações',
        width: 105,
        format: (value) => (
          <Button
            size="xs"
            variant="ghost"
            leadingIcon={RiExternalLinkLine}
            onClick={() => onNavigate?.('organization-detail', String(value))}
          >
            Detalhes
          </Button>
        ),
      },
    ],
    [onNavigate],
  )

  const resetPage = () => setPage(1)

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-title-2-medium text-text-primary">Organizações</h1>
          <p className="text-body-regular text-text-secondary">
            Gestão administrativa global de tenants, dados comerciais, assinaturas e consumo.
          </p>
        </div>
        <Button variant="primary" leadingIcon={RiAddLine} onClick={() => setCreateOpen(true)}>
          Nova organização
        </Button>
      </div>

      <div className="grid gap-3 rounded-3xl border border-border-button-default bg-background-primary-default p-4 shadow-xs sm:grid-cols-2 xl:grid-cols-[minmax(260px,1fr)_auto_auto_auto_auto_auto]">
        <Input
          aria-label="Buscar organizações"
          placeholder="Nome, identificador ou documento…"
          value={search}
          onChange={(value) => {
            setSearch(value)
            resetPage()
          }}
          leadingIcon={RiSearchLine}
        />
        <Select
          aria-label="Filtrar por status da organização"
          selectedKey={status}
          onSelectionChange={(key) => {
            setStatus(String(key ?? 'all'))
            resetPage()
          }}
        >
          <SelectItem id="all">Todos os status</SelectItem>
          <SelectItem id="active">Ativa</SelectItem>
          <SelectItem id="pending">Pendente</SelectItem>
          <SelectItem id="inactive">Inativa</SelectItem>
          <SelectItem id="suspended">Suspensa</SelectItem>
        </Select>
        <Select
          aria-label="Filtrar por status do onboarding"
          selectedKey={onboardingStatus}
          onSelectionChange={(key) => {
            setOnboardingStatus(String(key ?? 'all'))
            resetPage()
          }}
        >
          <SelectItem id="all">Todo o onboarding</SelectItem>
          <SelectItem id="pending">Onboarding pendente</SelectItem>
          <SelectItem id="completed">Onboarding concluído</SelectItem>
          <SelectItem id="suspended">Onboarding suspenso</SelectItem>
        </Select>
        <Select
          aria-label="Filtrar por plano"
          selectedKey={planId}
          onSelectionChange={(key) => {
            setPlanId(String(key ?? 'all'))
            resetPage()
          }}
        >
          <SelectItem id="all">Todos os planos</SelectItem>
          {(plansQuery.data?.plans ?? []).map((plan) => (
            <SelectItem key={plan.id} id={plan.id}>
              {plan.name}
            </SelectItem>
          ))}
        </Select>
        <Select
          aria-label="Filtrar por situação da assinatura"
          selectedKey={subscriptionStatus}
          onSelectionChange={(key) => {
            setSubscriptionStatus(String(key ?? 'all'))
            resetPage()
          }}
        >
          <SelectItem id="all">Todas as assinaturas</SelectItem>
          <SelectItem id="none">Sem assinatura</SelectItem>
          <SelectItem id="active">Ativa</SelectItem>
          <SelectItem id="trialing">Em trial</SelectItem>
          <SelectItem id="incomplete">Incompleta</SelectItem>
          <SelectItem id="past_due">Vencida</SelectItem>
          <SelectItem id="paused">Pausada</SelectItem>
          <SelectItem id="unpaid">Não paga</SelectItem>
          <SelectItem id="canceled">Cancelada</SelectItem>
          <SelectItem id="incomplete_expired">Incompleta expirada</SelectItem>
        </Select>
        <Button
          variant="ghost"
          leadingIcon={RiRefreshLine}
          onClick={() => void query.refetch()}
          disabled={query.isFetching}
        >
          Atualizar
        </Button>
      </div>

      <div className="rounded-3xl border border-border-button-default bg-background-primary-default shadow-xs">
        {query.isPending ? (
          <div className="flex h-[420px] flex-col items-center justify-center gap-3">
            <Spinner />
            <p className="text-caption-1-semibold text-text-tertiary">Carregando organizações…</p>
          </div>
        ) : query.isError ? (
          <div className="flex h-[320px] flex-col items-center justify-center gap-2 p-8 text-center">
            <RiBuildingLine className="size-6 text-text-tertiary" aria-hidden />
            <p className="text-body-medium text-text-primary">Não foi possível carregar as organizações</p>
            <p className="text-caption-1-semibold text-text-error-primary">
              {query.error instanceof Error ? query.error.message : 'Erro desconhecido'}
            </p>
            <Button variant="secondary" size="small" onClick={() => void query.refetch()}>
              Tentar novamente
            </Button>
          </div>
        ) : organizations.length === 0 ? (
          <div className="flex h-[320px] flex-col items-center justify-center gap-2 p-8 text-center">
            <RiBuildingLine className="size-6 text-text-tertiary" aria-hidden />
            <p className="text-body-medium text-text-primary">Nenhuma organização encontrada</p>
            <p className="text-caption-1-semibold text-text-tertiary">
              Ajuste a busca e os filtros ou cadastre uma nova organização.
            </p>
            <Button
              variant="secondary"
              size="small"
              leadingIcon={RiAddLine}
              onClick={() => setCreateOpen(true)}
            >
              Cadastrar organização
            </Button>
            {total > 0 && page > 1 && (
              <div className="mt-4 w-full">
                <Pagination page={page} totalPages={totalPages} onChange={setPage} />
              </div>
            )}
          </div>
        ) : (
          <>
            <DataGrid<OrganizationRow>
              aria-label="Organizações administradas"
              data={organizations}
              columns={columns}
              getRowId={(row) => row.tenantId}
              height={480}
            />
            <div className="flex flex-col gap-3 border-t border-separator-border p-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-caption-1-semibold text-text-tertiary">
                {total.toLocaleString('pt-BR')} resultado(s) · página {page} de {totalPages}
              </p>
              <Pagination page={page} totalPages={totalPages} onChange={setPage} />
            </div>
          </>
        )}
      </div>

      <Modal isOpen={createOpen} onOpenChange={setCreateOpen} size="md">
        {({ close }) => (
          <>
            <ModalHeader
              title="Nova organização"
              description="Cadastre os dados básicos da empresa. O onboarding completo será finalizado pela própria empresa pelo dashboard do verifier."
              icon={RiBuildingLine}
              showCloseButton
            />
            <ModalBody>
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  setCreateError(null)
                  if (!termsQuery.data?.version) {
                    setCreateError('Versão dos termos não disponível. Tente novamente mais tarde.')
                    return
                  }
                  if (name.trim() === '') {
                    setCreateError('Informe o nome da organização.')
                    return
                  }
                  createMutation.mutate()
                }}
                className="flex flex-col gap-4"
              >
                <Input
                  label="Nome da organização"
                  placeholder="Ex: Comprova Endereço"
                  value={name}
                  isRequired
                  onChange={setName}
                />
                <Input
                  label="Nome legal (opcional)"
                  placeholder="Ex: Comprova Endereço Ltda."
                  value={legalName}
                  onChange={setLegalName}
                />
                <Input
                  label="Documento CNPJ (opcional)"
                  placeholder="Ex: 12.345.678/0001-90"
                  value={document}
                  onChange={setDocument}
                />
                <Input label="Região de dados" value={dataRegion} onChange={setDataRegion} />
                <Input label="Versão dos termos" value={termsQuery.data?.version ?? '—'} isDisabled />
                {createError !== null && (
                  <p className="text-caption-1-semibold text-text-error-primary" role="alert">
                    {createError}
                  </p>
                )}
                <ModalFooter>
                  <Button type="button" variant="secondary" onClick={() => close()}>
                    Cancelar
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={createMutation.isPending || !termsQuery.data?.version}
                  >
                    {createMutation.isPending ? 'Criando…' : 'Criar organização'}
                  </Button>
                </ModalFooter>
              </form>
            </ModalBody>
          </>
        )}
      </Modal>
    </div>
  )
}
