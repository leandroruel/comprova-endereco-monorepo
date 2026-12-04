'use client'

import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { RiAddLine, RiBuildingLine, RiExternalLinkLine, RiRefreshLine, RiSearchLine } from '@remixicon/react'
import type { SessionUser } from '@/api/auth'
import {
  createAdminOrganization,
  getAdminOrganizations,
  getPlans,
  type AdminOrganizationListItemDto,
  type AdminSubscriptionStatus,
  type CreateAdminOrganizationResponse,
  type PlanDto,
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

const formatMoney = (micros: number, currency: string): string =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(micros / 1_000_000)

const formatInterval = (interval: string, intervalCount: number): string => {
  const singular = interval === 'month' ? 'mês' : interval === 'year' ? 'ano' : interval
  if (intervalCount === 1) return singular
  const plural = interval === 'month' ? 'meses' : interval === 'year' ? 'anos' : singular
  return `${intervalCount} ${plural}`
}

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
  const [createStep, setCreateStep] = useState<'form' | 'review' | 'success'>('form')
  const [createError, setCreateError] = useState<string | null>(null)
  const [created, setCreated] = useState<CreateAdminOrganizationResponse | null>(null)
  const [name, setName] = useState('')
  const [legalName, setLegalName] = useState('')
  const [document, setDocument] = useState('')
  const [dataRegion, setDataRegion] = useState('sa-east-1')
  const [ownerName, setOwnerName] = useState('')
  const [ownerEmail, setOwnerEmail] = useState('')
  const [createPlanId, setCreatePlanId] = useState('')
  const [reviewPlan, setReviewPlan] = useState<PlanDto | null>(null)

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

  const availablePlans = (plansQuery.data?.plans ?? []).filter(
    (plan) => plan.isActive && plan.status === 'active',
  )
  const selectedPlan = availablePlans.find((plan) => plan.id === createPlanId)
  const reviewPlanActive = reviewPlan !== null && availablePlans.some((plan) => plan.id === reviewPlan.id)

  const resetCreate = () => {
    setCreateStep('form')
    setCreateError(null)
    setCreated(null)
    setName('')
    setLegalName('')
    setDocument('')
    setDataRegion('sa-east-1')
    setOwnerName('')
    setOwnerEmail('')
    setCreatePlanId('')
    setReviewPlan(null)
  }
  const openCreate = () => {
    resetCreate()
    setCreateOpen(true)
  }

  const createMutation = useMutation({
    mutationFn: () =>
      createAdminOrganization({
        name: name.trim(),
        legalName: legalName.trim() || null,
        document: document.trim() || null,
        dataRegion: dataRegion.trim() || 'sa-east-1',
        owner: { name: ownerName.trim(), email: ownerEmail.trim() },
        planId: createPlanId,
      }),
    onSuccess: (result) => {
      setCreated(result)
      setCreateStep('success')
      setCreateError(null)
      void queryClient.invalidateQueries({ queryKey: ['admin-organizations'] })
      add({
        variant: 'info',
        title: 'Organização criada',
        message:
          result.owner.state === 'member'
            ? 'Organização, responsável e plano comercial cadastrados.'
            : 'Organização e plano cadastrados. Entregue o convite ao responsável.',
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
        <Button variant="primary" leadingIcon={RiAddLine} onClick={openCreate}>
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
            <Button variant="secondary" size="small" leadingIcon={RiAddLine} onClick={openCreate}>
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

      <Modal
        isOpen={createOpen}
        onOpenChange={(open) => {
          // Não permite fechar durante o POST: o token do convite é exibido
          // apenas uma vez, no resultado retornado pelo servidor.
          if (createMutation.isPending) return
          setCreateOpen(open)
          if (!open) resetCreate()
        }}
        size="md"
      >
        {({ close }) => (
          <>
            <ModalHeader
              title={createStep === 'success' ? 'Organização cadastrada' : 'Nova organização'}
              description="Cadastre a empresa, o responsável e o plano comercial. O onboarding será concluído pela empresa no Verifier; nenhuma assinatura é criada."
              icon={RiBuildingLine}
              showCloseButton
            />
            <ModalBody>
              {createStep === 'form' ? (
                <form
                  noValidate
                  onSubmit={(event) => {
                    event.preventDefault()
                    setCreateError(null)
                    if (name.trim() === '') {
                      setCreateError('Informe o nome da organização.')
                      return
                    }
                    if (ownerName.trim() === '') {
                      setCreateError('Informe o nome do responsável.')
                      return
                    }
                    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail.trim())) {
                      setCreateError('Informe um e-mail válido do responsável.')
                      return
                    }
                    if (!selectedPlan) {
                      setCreateError('Selecione um plano comercial ativo.')
                      return
                    }
                    setReviewPlan(selectedPlan)
                    setCreateStep('review')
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
                  <p className="text-caption-1-semibold text-text-tertiary">
                    A versão dos termos vigente na configuração do servidor será registrada no cadastro.
                  </p>
                  <Input
                    label="Nome do responsável"
                    placeholder="Ex: Maria Silva"
                    value={ownerName}
                    isRequired
                    onChange={setOwnerName}
                  />
                  <Input
                    label="E-mail do responsável"
                    placeholder="maria@empresa.com.br"
                    value={ownerEmail}
                    isRequired
                    onChange={setOwnerEmail}
                  />
                  {plansQuery.isPending ? (
                    <div className="flex items-center gap-2 text-body-regular text-text-secondary">
                      <Spinner /> Carregando planos…
                    </div>
                  ) : plansQuery.isError ? (
                    <div className="flex flex-col items-start gap-2 rounded-xl border border-border-button-default p-3">
                      <p className="text-caption-1-semibold text-text-error-primary" role="alert">
                        Não foi possível carregar os planos: {plansQuery.error.message}
                      </p>
                      <Button
                        type="button"
                        size="small"
                        variant="secondary"
                        leadingIcon={RiRefreshLine}
                        onClick={() => void plansQuery.refetch()}
                      >
                        Tentar novamente
                      </Button>
                    </div>
                  ) : availablePlans.length === 0 ? (
                    <p className="text-body-regular text-text-secondary">Nenhum plano ativo disponível.</p>
                  ) : (
                    <Select
                      label="Plano comercial"
                      placeholder="Selecione um plano ativo"
                      selectedKey={createPlanId}
                      onSelectionChange={(key) => setCreatePlanId(String(key ?? ''))}
                    >
                      {availablePlans.map((plan) => (
                        <SelectItem key={plan.id} id={plan.id} textValue={plan.name}>
                          {plan.name}
                        </SelectItem>
                      ))}
                    </Select>
                  )}
                  {selectedPlan ? (
                    <p className="rounded-xl bg-background-secondary-default p-3 text-body-regular text-text-secondary">
                      {formatMoney(selectedPlan.monthlyPriceMicros, selectedPlan.currency)} /{' '}
                      {formatInterval(selectedPlan.interval, selectedPlan.intervalCount)} ·{' '}
                      {selectedPlan.includedValidations.toLocaleString('pt-BR')} validações incluídas.
                    </p>
                  ) : null}
                  {createError !== null && (
                    <p className="text-caption-1-semibold text-text-error-primary" role="alert">
                      {createError}
                    </p>
                  )}
                  <ModalFooter>
                    <Button type="button" variant="secondary" onClick={() => close()}>
                      Cancelar
                    </Button>
                    <Button type="submit" variant="primary">
                      Revisar cadastro
                    </Button>
                  </ModalFooter>
                </form>
              ) : createStep === 'review' && reviewPlan ? (
                <div className="flex flex-col gap-4">
                  <dl className="grid grid-cols-1 gap-3 rounded-xl bg-background-secondary-default p-4 sm:grid-cols-2">
                    <div>
                      <dt className="text-caption-1-semibold text-text-tertiary">Organização</dt>
                      <dd className="text-body-regular text-text-primary">{name.trim()}</dd>
                    </div>
                    <div>
                      <dt className="text-caption-1-semibold text-text-tertiary">Nome legal</dt>
                      <dd className="text-body-regular text-text-primary">{legalName.trim() || '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-caption-1-semibold text-text-tertiary">Documento</dt>
                      <dd className="text-body-regular text-text-primary">{document.trim() || '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-caption-1-semibold text-text-tertiary">Região de dados</dt>
                      <dd className="text-body-regular text-text-primary">
                        {dataRegion.trim() || 'sa-east-1'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-caption-1-semibold text-text-tertiary">Responsável</dt>
                      <dd className="text-body-regular text-text-primary">{ownerName.trim()}</dd>
                    </div>
                    <div>
                      <dt className="text-caption-1-semibold text-text-tertiary">E-mail</dt>
                      <dd className="text-body-regular text-text-primary">{ownerEmail.trim()}</dd>
                    </div>
                    <div>
                      <dt className="text-caption-1-semibold text-text-tertiary">Plano atribuído</dt>
                      <dd className="text-body-regular text-text-primary">{reviewPlan.name}</dd>
                    </div>
                    <div>
                      <dt className="text-caption-1-semibold text-text-tertiary">Estado inicial</dt>
                      <dd className="text-body-regular text-text-primary">
                        Onboarding pendente · sem assinatura
                      </dd>
                    </div>
                  </dl>
                  {!reviewPlanActive ? (
                    <p
                      className="rounded-xl border border-border-error-default p-3 text-body-regular text-text-error-primary"
                      role="alert"
                    >
                      O plano selecionado não está mais ativo no catálogo. Volte e escolha outro plano antes
                      de confirmar.
                    </p>
                  ) : null}
                  <p className="text-body-regular text-text-secondary">
                    Se o responsável ainda não tiver conta no Verifier, o cadastro gerará um convite de owner
                    para ativação por canal externo.
                  </p>
                  {createError !== null && (
                    <p className="text-caption-1-semibold text-text-error-primary" role="alert">
                      {createError}
                    </p>
                  )}
                  <ModalFooter>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        setCreateStep('form')
                        setCreateError(null)
                      }}
                      disabled={createMutation.isPending}
                    >
                      Voltar
                    </Button>
                    <Button
                      type="button"
                      variant="primary"
                      onClick={() => {
                        setCreateError(null)
                        createMutation.mutate()
                      }}
                      disabled={createMutation.isPending || !reviewPlanActive}
                    >
                      {createMutation.isPending ? 'Cadastrando…' : 'Confirmar cadastro'}
                    </Button>
                  </ModalFooter>
                </div>
              ) : created ? (
                <div className="flex flex-col gap-4">
                  <dl className="grid grid-cols-1 gap-3 rounded-xl bg-background-secondary-default p-4 sm:grid-cols-2">
                    <div>
                      <dt className="text-caption-1-semibold text-text-tertiary">Organização</dt>
                      <dd className="text-body-regular text-text-primary">{created.organization.name}</dd>
                    </div>
                    <div>
                      <dt className="text-caption-1-semibold text-text-tertiary">Identificador</dt>
                      <dd className="text-body-regular text-text-primary">{created.organization.tenantId}</dd>
                    </div>
                    <div>
                      <dt className="text-caption-1-semibold text-text-tertiary">Responsável</dt>
                      <dd className="text-body-regular text-text-primary">
                        {created.owner.name} · {created.owner.email}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-caption-1-semibold text-text-tertiary">Acesso</dt>
                      <dd className="text-body-regular text-text-primary">
                        {created.owner.state === 'member' ? 'Owner vinculado' : 'Convite pendente'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-caption-1-semibold text-text-tertiary">Plano atribuído</dt>
                      <dd className="text-body-regular text-text-primary">{created.assignment.plan.name}</dd>
                    </div>
                    <div>
                      <dt className="text-caption-1-semibold text-text-tertiary">Estado cadastral</dt>
                      <dd className="text-body-regular text-text-primary">
                        Onboarding pendente · sem assinatura
                      </dd>
                    </div>
                  </dl>
                  {created.invitation ? (
                    <div className="flex flex-col gap-2 rounded-xl border border-border-button-default p-3">
                      <p className="text-body-regular text-text-secondary">
                        Entregue este token ao responsável por um canal seguro. Ele não será exibido
                        novamente; a conta e a senha serão criadas pelo próprio responsável no Verifier.
                      </p>
                      <Input
                        label="Token do convite (exibido uma única vez)"
                        value={created.invitation.token}
                        isDisabled
                      />
                    </div>
                  ) : null}
                  <ModalFooter>
                    <Button
                      type="button"
                      variant="primary"
                      onClick={() => {
                        onNavigate?.('organization-detail', created.organization.tenantId)
                        close()
                        resetCreate()
                      }}
                    >
                      Ver organização
                    </Button>
                  </ModalFooter>
                </div>
              ) : null}
            </ModalBody>
          </>
        )}
      </Modal>
    </div>
  )
}
