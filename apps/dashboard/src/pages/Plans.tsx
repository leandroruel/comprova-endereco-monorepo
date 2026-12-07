'use client'

import { useCallback, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  RiAddLine,
  RiArchiveLine,
  RiBankCardLine,
  RiEditLine,
  RiExternalLinkLine,
  RiInboxUnarchiveLine,
  RiRefreshLine,
  RiSearchLine,
} from '@remixicon/react'
import type { SessionUser } from '@/api/auth'
import {
  archivePlan,
  createPlan,
  getAvailableServices,
  getPlanDetail,
  getPlans,
  reactivatePlan,
  updatePlan,
  type CreatePlanInput,
  type PlanDto,
  type PlanFeaturesInput,
  type PlanServiceAssociationInput,
  type PlanServiceLinkDto,
  type ServiceDto,
  type UpdatePlanInput,
} from '@/api/client'
import { DataGrid, type DataGridColumn } from '@/components/application/data-grid/data-grid'
import { Badge } from '@/components/base/badges/badge'
import { Button } from '@/components/base/buttons/button'
import { Checkbox } from '@/components/base/checkbox/checkbox'
import { Input } from '@/components/base/input/input'
import { Modal, ModalBody, ModalFooter, ModalHeader } from '@/components/base/modal/modal'
import { Select, SelectItem } from '@/components/base/select/select'
import { Spinner } from '@/components/base/spinner/spinner'
import { Textarea } from '@/components/base/textarea/textarea'
import { useAlerts } from '@/components/base/alert/alert-context'
import { useDebouncedValue } from '@/lib/use-debounced-value'
import { cx } from '@/utils/cx'

const MICROS_PER_CENT = 10_000
type StatusFilter = 'all' | 'active' | 'archived'
type Currency = 'BRL' | 'USD' | 'EUR'
type DebitMode = 'strict' | 'grace'
type BillingInterval = 'month' | 'year'

interface PlanServiceRow {
  readonly serviceId: string
  readonly name: string
  readonly slug: string
  readonly archived: boolean
  readonly selected: boolean
  readonly enabled: boolean
  readonly includedQuantity: string
  readonly maxUsage: string
}

interface PlanFormState {
  readonly id: string | null
  readonly name: string
  readonly description: string
  readonly priceReais: string
  readonly currency: Currency
  readonly interval: BillingInterval
  readonly intervalCount: string
  readonly trialPeriodDays: string
  readonly validationsIncluded: string
  readonly overageReais: string
  readonly debitMode: DebitMode
  readonly featuresText: string
  /** Se o plano permite comercialmente uso excedente de validações. */
  readonly overageAllowed: boolean
  /**
   * Teto máximo de unidades excedentes adicionais por ciclo.
   * String vazia = sem teto quantitativo (null).
   */
  readonly maxOverageUnits: string
  readonly services: readonly PlanServiceRow[]
  readonly expectedServicesVersion: string
}

const EMPTY_FORM: PlanFormState = {
  id: null,
  name: '',
  description: '',
  priceReais: '0.00',
  currency: 'BRL',
  interval: 'month',
  intervalCount: '1',
  trialPeriodDays: '0',
  validationsIncluded: '0',
  overageReais: '0.00',
  debitMode: 'grace',
  featuresText: '',
  overageAllowed: false,
  maxOverageUnits: '0',
  services: [],
  expectedServicesVersion: '',
}

/** Converte um valor em reais ("149,90" ou "149.90") para micros. */
const parseReaisToMicros = (value: string): number | null => {
  const trimmed = value.trim().replace(/\s/g, '')
  if (trimmed === '') return null
  const normalized = trimmed.includes(',') ? trimmed.replace(/\./g, '').replace(',', '.') : trimmed
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return null
  const cents = Math.round(Number(normalized) * 100)
  return cents * MICROS_PER_CENT
}

const microsToReaisInput = (micros: number): string => (micros / 1_000_000).toFixed(2)

const parseInteger = (value: string): number | null => {
  const trimmed = value.trim()
  return /^\d+$/.test(trimmed) ? Number(trimmed) : null
}

const formatMoney = (micros: number, currency: string): string =>
  new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: currency === 'USD' || currency === 'EUR' ? currency : 'BRL',
  }).format(micros / 1_000_000)

const formatInterval = (plan: PlanDto): string => {
  const unit = plan.interval === 'year' ? 'ano' : 'mês'
  const plural = plan.interval === 'year' ? 'anos' : 'meses'
  return plan.intervalCount > 1 ? `${plan.intervalCount} ${plural}` : `1 ${unit}`
}

const formatDate = (value: string): string =>
  new Date(value).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' })

const readFeatureFlags = (plan: PlanDto): string[] => {
  const flags = plan.features['features']
  return Array.isArray(flags) ? flags.filter((flag): flag is string => typeof flag === 'string') : []
}

const readCurrency = (plan: PlanDto): Currency =>
  plan.currency === 'USD' || plan.currency === 'EUR' ? plan.currency : 'BRL'

const readDebitMode = (plan: PlanDto): DebitMode =>
  plan.features['debitMode'] === 'strict' ? 'strict' : 'grace'

const readOverageAllowed = (plan: PlanDto): boolean => plan.overageAllowed === true

const readMaxOverageUnits = (plan: PlanDto): string =>
  plan.maxOverageUnits === null || plan.maxOverageUnits === undefined ? '0' : String(plan.maxOverageUnits)

const parseFeatures = (value: string): string[] => {
  const unique = new Set(
    value
      .split(/[,\n]/)
      .map((item) => item.trim())
      .filter((item) => item !== ''),
  )
  return [...unique]
}

function StatusBadge({ active }: { readonly active: boolean }) {
  return (
    <Badge
      className={cx(
        active
          ? 'bg-notification-success-background text-notification-success-foreground'
          : 'bg-background-secondary-default text-text-secondary',
      )}
    >
      {active ? 'Ativo' : 'Arquivado'}
    </Badge>
  )
}

const toServiceRow = (
  service: ServiceDto,
  link: PlanServiceLinkDto | undefined,
  archived: boolean,
): PlanServiceRow => ({
  serviceId: service.id,
  name: service.name,
  slug: service.slug,
  archived,
  selected: link !== undefined,
  enabled: link?.enabled ?? true,
  includedQuantity:
    link?.includedQuantity !== null && link?.includedQuantity !== undefined
      ? String(link.includedQuantity)
      : '',
  maxUsage: link?.maxUsage !== null && link?.maxUsage !== undefined ? String(link.maxUsage) : '',
})

interface PlanListRow {
  readonly id: string
  readonly name: string
  readonly price: string
  readonly interval: string
  readonly validations: string
  readonly isActive: boolean
}

const insertByName = (rows: readonly PlanServiceRow[], row: PlanServiceRow): readonly PlanServiceRow[] => {
  const index = rows.findIndex((candidate) => candidate.name.localeCompare(row.name, 'pt-BR') > 0)
  return index === -1 ? [...rows, row] : [...rows.slice(0, index), row, ...rows.slice(index)]
}

/** Une os serviços ativos disponíveis com os já vinculados (inclusive arquivados). */
const buildServiceRows = (
  available: readonly ServiceDto[],
  links: readonly PlanServiceLinkDto[],
): readonly PlanServiceRow[] => {
  const linkByService = new Map(links.map((link) => [link.service.id, link]))
  const rows = available.map((service) => toServiceRow(service, linkByService.get(service.id), false))
  const availableIds = new Set(available.map((service) => service.id))
  const linkedOnly = links
    .filter((link) => !availableIds.has(link.service.id))
    .map((link) => toServiceRow(link.service, link, link.service.status === 'archived'))

  return [...rows, ...linkedOnly].reduce<readonly PlanServiceRow[]>(insertByName, [])
}

const formFromPlan = (
  plan: PlanDto,
  available: readonly ServiceDto[],
  links: readonly PlanServiceLinkDto[],
  servicesVersion: string,
): PlanFormState => ({
  id: plan.id,
  name: plan.name,
  description: plan.description ?? '',
  priceReais: microsToReaisInput(plan.monthlyPriceMicros),
  currency: readCurrency(plan),
  interval: plan.interval === 'year' ? 'year' : 'month',
  intervalCount: String(plan.intervalCount),
  trialPeriodDays: String(plan.trialPeriodDays ?? 0),
  validationsIncluded: String(plan.includedValidations),
  overageReais: microsToReaisInput(plan.pricePerValidationMicros),
  debitMode: readDebitMode(plan),
  featuresText: readFeatureFlags(plan).join(', '),
  overageAllowed: readOverageAllowed(plan),
  maxOverageUnits: readMaxOverageUnits(plan),
  services: buildServiceRows(available, links),
  expectedServicesVersion: servicesVersion,
})

const validateForm = (form: PlanFormState): string | null => {
  if (form.name.trim() === '') return 'Informe o nome do plano.'

  const priceMicros = parseReaisToMicros(form.priceReais)
  if (priceMicros === null) return 'Informe um preço mensal válido (ex.: 149,90).'

  const overageMicros = parseReaisToMicros(form.overageReais)
  if (overageMicros === null) return 'Informe um preço de excedente válido (ex.: 0,15).'

  const intervalCount = parseInteger(form.intervalCount)
  if (intervalCount === null || intervalCount < 1) {
    return 'O intervalo deve repetir ao menos uma vez.'
  }

  const trialDays = parseInteger(form.trialPeriodDays)
  if (trialDays === null) return 'O período de teste deve ser um número inteiro de dias.'

  const validationsIncluded = parseInteger(form.validationsIncluded)
  if (validationsIncluded === null) {
    return 'A franquia de validações deve ser um número inteiro.'
  }

  if (form.overageAllowed) {
    const maxOverageRaw = form.maxOverageUnits.trim()
    if (maxOverageRaw === '') {
      return 'Informe o limite máximo adicional quando o uso excedente está habilitado.'
    }
    const maxOverage = parseInteger(maxOverageRaw)
    if (maxOverage === null) {
      return 'Limite máximo adicional inválido. Use um número inteiro não negativo.'
    }
    if (maxOverage < 0) {
      return 'Limite máximo adicional não pode ser negativo.'
    }
  }

  for (const service of form.services) {
    if (!service.selected) continue
    const included = service.includedQuantity.trim() === '' ? null : parseInteger(service.includedQuantity)
    if (included === null && service.includedQuantity.trim() !== '') {
      return `Franquia inválida para "${service.name}".`
    }
    const max = service.maxUsage.trim() === '' ? null : parseInteger(service.maxUsage)
    if (max === null && service.maxUsage.trim() !== '') {
      return `Limite inválido para "${service.name}".`
    }
    if (included !== null && max !== null && included > max) {
      return `A franquia de "${service.name}" não pode ser maior que o limite.`
    }
  }

  return null
}

const buildFeatures = (form: PlanFormState): PlanFeaturesInput => ({
  currency: form.currency,
  validationsIncluded: parseInteger(form.validationsIncluded) ?? 0,
  overagePriceMicros: parseReaisToMicros(form.overageReais) ?? 0,
  debitMode: form.debitMode,
  trialDays: parseInteger(form.trialPeriodDays) ?? 0,
  features: parseFeatures(form.featuresText),
  overageAllowed: form.overageAllowed,
  maxOverageUnits: form.overageAllowed ? (parseInteger(form.maxOverageUnits) ?? null) : 0,
})

const buildServices = (form: PlanFormState): PlanServiceAssociationInput[] =>
  form.services
    .filter((service) => service.selected)
    .map((service) => ({
      serviceId: service.serviceId,
      enabled: service.enabled,
      includedQuantity:
        service.includedQuantity.trim() === '' ? null : (parseInteger(service.includedQuantity) ?? null),
      maxUsage: service.maxUsage.trim() === '' ? null : (parseInteger(service.maxUsage) ?? null),
    }))

export default function PlansPage(_props: { user?: SessionUser; onNavigate?: (page: string) => void }) {
  const { add } = useAlerts()
  const queryClient = useQueryClient()

  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const debouncedSearch = useDebouncedValue(search)

  const [form, setForm] = useState<PlanFormState>(EMPTY_FORM)
  const [formOpen, setFormOpen] = useState(false)
  const [formLoading, setFormLoading] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [detailId, setDetailId] = useState<string | null>(null)
  const [archiveTarget, setArchiveTarget] = useState<PlanDto | null>(null)

  const plansQuery = useQuery({ queryKey: ['plans'], queryFn: getPlans })

  const detailQuery = useQuery({
    queryKey: ['plan-detail', detailId],
    queryFn: () => getPlanDetail(detailId as string),
    enabled: detailId !== null,
  })

  const plans = useMemo(() => plansQuery.data?.plans ?? [], [plansQuery.data])

  const filteredPlans = useMemo(() => {
    const term = debouncedSearch.trim().toLowerCase()
    return plans.filter((plan) => {
      if (statusFilter === 'active' && !plan.isActive) return false
      if (statusFilter === 'archived' && plan.isActive) return false
      if (term === '') return true
      return plan.name.toLowerCase().includes(term) || plan.slug.toLowerCase().includes(term)
    })
  }, [plans, statusFilter, debouncedSearch])

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['plans'] })
    void queryClient.invalidateQueries({ queryKey: ['plan-detail'] })
  }

  const plansById = useMemo(() => new Map(filteredPlans.map((plan) => [plan.id, plan])), [filteredPlans])

  const planRows = useMemo<PlanListRow[]>(
    () =>
      filteredPlans.map((plan) => ({
        id: plan.id,
        name: plan.name,
        price: formatMoney(plan.monthlyPriceMicros, plan.currency),
        interval: formatInterval(plan),
        validations: plan.includedValidations.toLocaleString('pt-BR'),
        isActive: plan.isActive,
      })),
    [filteredPlans],
  )

  const createMutation = useMutation({
    mutationFn: (input: CreatePlanInput) => createPlan(input),
    onSuccess: () => {
      setFormOpen(false)
      setForm(EMPTY_FORM)
      invalidate()
      add({ variant: 'info', title: 'Plano criado', message: 'O plano foi cadastrado e sincronizado.' })
    },
    onError: (error: Error) => setFormError(error.message),
  })

  const updateMutation = useMutation({
    mutationFn: (input: { id: string; data: UpdatePlanInput }) => updatePlan(input.id, input.data),
    onSuccess: () => {
      setFormOpen(false)
      setForm(EMPTY_FORM)
      invalidate()
      add({ variant: 'info', title: 'Plano atualizado', message: 'As alterações foram salvas.' })
    },
    onError: (error: Error) => setFormError(error.message),
  })

  const archiveMutation = useMutation({
    mutationFn: (plan: PlanDto) => archivePlan(plan.id),
    onSuccess: (_result, plan) => {
      setArchiveTarget(null)
      invalidate()
      add({
        variant: 'warning',
        title: 'Plano arquivado',
        message: `"${plan.name}" não está mais disponível para novas contratações.`,
      })
    },
    onError: (error: Error) => add({ variant: 'error', title: 'Erro ao arquivar', message: error.message }),
  })

  const reactivateMutation = useMutation({
    mutationFn: (plan: PlanDto) => reactivatePlan(plan.id),
    onSuccess: (_result, plan) => {
      invalidate()
      add({ variant: 'info', title: 'Plano reativado', message: `"${plan.name}" voltou a ficar ativo.` })
    },
    onError: (error: Error) => add({ variant: 'error', title: 'Erro ao reativar', message: error.message }),
  })

  const isSubmitting = createMutation.isPending || updateMutation.isPending

  const openCreate = useCallback(async () => {
    if (formLoading) return
    setFormLoading(true)
    setFormError(null)
    try {
      const { services } = await getAvailableServices()
      setForm({ ...EMPTY_FORM, services: buildServiceRows(services, []) })
      setFormOpen(true)
    } catch (error) {
      add({
        variant: 'error',
        title: 'Erro ao carregar serviços',
        message: error instanceof Error ? error.message : 'Erro desconhecido',
      })
    } finally {
      setFormLoading(false)
    }
  }, [add, formLoading])

  const openEdit = useCallback(
    async (plan: PlanDto) => {
      if (formLoading) return
      setFormLoading(true)
      setFormError(null)
      try {
        const [available, detail] = await Promise.all([getAvailableServices(), getPlanDetail(plan.id)])
        setForm(formFromPlan(detail.plan, available.services, detail.services, detail.servicesVersion))
        setFormOpen(true)
      } catch (error) {
        add({
          variant: 'error',
          title: 'Erro ao carregar plano',
          message: error instanceof Error ? error.message : 'Erro desconhecido',
        })
      } finally {
        setFormLoading(false)
      }
    },
    [add, formLoading],
  )

  const submitForm = (event: React.FormEvent) => {
    event.preventDefault()
    if (isSubmitting) return

    const error = validateForm(form)
    if (error !== null) {
      setFormError(error)
      return
    }

    setFormError(null)
    const name = form.name.trim()
    const description = form.description.trim()
    const priceMicros = parseReaisToMicros(form.priceReais) as number
    const intervalCount = parseInteger(form.intervalCount) as number
    const trialDays = parseInteger(form.trialPeriodDays) as number
    const features = buildFeatures(form)
    const services = buildServices(form)

    if (form.id === null) {
      const input: CreatePlanInput = {
        name,
        ...(description !== '' ? { description } : {}),
        providerName: 'stripe',
        monthlyPriceMicros: priceMicros,
        interval: form.interval,
        intervalCount,
        trialPeriodDays: trialDays,
        features,
        services,
      }
      createMutation.mutate(input)
      return
    }

    const input: UpdatePlanInput = {
      name,
      description: description === '' ? null : description,
      monthlyPriceMicros: priceMicros,
      interval: form.interval,
      intervalCount,
      trialPeriodDays: trialDays,
      features,
      services,
      expectedServicesVersion: form.expectedServicesVersion,
    }
    updateMutation.mutate({ id: form.id, data: input })
  }

  const updateServiceRow = (serviceId: string, patch: Partial<PlanServiceRow>) => {
    setForm((prev) => ({
      ...prev,
      services: prev.services.map((service) =>
        service.serviceId === serviceId ? { ...service, ...patch } : service,
      ),
    }))
  }

  const columns: DataGridColumn<PlanListRow>[] = useMemo(
    () => [
      { key: 'name', header: 'Nome', width: 240 },
      { key: 'price', header: 'Preço', width: 130 },
      { key: 'interval', header: 'Periodicidade', width: 120 },
      { key: 'validations', header: 'Validações inclusas', width: 150 },
      {
        key: 'isActive',
        header: 'Status',
        width: 120,
        format: (value) => <StatusBadge active={value as boolean} />,
      },
      {
        key: 'id',
        header: 'Ações',
        width: 250,
        format: (value) => {
          const row = plansById.get(value as string)
          if (row === undefined) return null
          return (
            <div className="flex items-center gap-1">
              <Button
                size="xs"
                variant="ghost"
                leadingIcon={RiEditLine}
                disabled={formLoading}
                onClick={() => void openEdit(row)}
              >
                Editar
              </Button>
              <Button
                size="xs"
                variant="ghost"
                leadingIcon={RiExternalLinkLine}
                onClick={() => setDetailId(row.id)}
              >
                Detalhes
              </Button>
              {row.isActive ? (
                <Button
                  size="xs"
                  variant="ghost"
                  leadingIcon={RiArchiveLine}
                  onClick={() => setArchiveTarget(row)}
                >
                  Arquivar
                </Button>
              ) : (
                <Button
                  size="xs"
                  variant="ghost"
                  leadingIcon={RiInboxUnarchiveLine}
                  disabled={reactivateMutation.isPending}
                  onClick={() => reactivateMutation.mutate(row)}
                >
                  Reativar
                </Button>
              )}
            </div>
          )
        },
      },
    ],
    // Ações dependem de setters estáveis e do estado da mutation de reativação.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [plansById, formLoading, openEdit, reactivateMutation.isPending],
  )

  const detail = detailQuery.data
  const detailPlan = detail?.plan
  const detailServices = detail?.services ?? []

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-title-2-medium text-text-primary">Planos de billing</h1>
          <p className="text-body-regular text-text-secondary">
            Planos de assinatura do Comprova, com preço, franquia e os serviços incluídos em cada contratação.
            Os valores são sincronizados com o Stripe.
          </p>
        </div>
        <Button
          variant="primary"
          leadingIcon={RiAddLine}
          disabled={formLoading}
          onClick={() => void openCreate()}
        >
          {formLoading ? 'Carregando…' : 'Novo plano'}
        </Button>
      </div>

      <div className="flex flex-col gap-3 rounded-3xl border border-border-button-default bg-background-primary-default p-4 shadow-xs sm:flex-row sm:items-center">
        <Input
          aria-label="Pesquisar planos por nome"
          placeholder="Pesquisar por nome ou slug…"
          value={search}
          onChange={(value) => setSearch(value)}
          leadingIcon={RiSearchLine}
          className="sm:max-w-sm"
        />
        <Select
          aria-label="Filtrar planos por status"
          selectedKey={statusFilter}
          onSelectionChange={(key) => setStatusFilter((key as StatusFilter | null) ?? 'all')}
          className="sm:w-48"
        >
          <SelectItem id="all">Todos os status</SelectItem>
          <SelectItem id="active">Ativos</SelectItem>
          <SelectItem id="archived">Arquivados</SelectItem>
        </Select>
        <Button
          variant="ghost"
          leadingIcon={RiRefreshLine}
          onClick={() => void plansQuery.refetch()}
          disabled={plansQuery.isFetching}
          className="sm:ms-auto"
        >
          Atualizar
        </Button>
      </div>

      <div className="rounded-3xl border border-border-button-default bg-background-primary-default shadow-xs">
        {plansQuery.isPending ? (
          <div className="flex h-[360px] flex-col items-center justify-center gap-3">
            <Spinner />
            <p className="text-caption-1-semibold text-text-tertiary">Carregando planos…</p>
          </div>
        ) : plansQuery.isError ? (
          <div className="flex h-[280px] flex-col items-center justify-center gap-2 p-8 text-center">
            <RiBankCardLine className="size-6 text-text-tertiary" aria-hidden />
            <p className="text-body-medium text-text-primary">Não foi possível carregar os planos</p>
            <p className="text-caption-1-semibold text-text-error-primary">
              {plansQuery.error instanceof Error ? plansQuery.error.message : 'Erro desconhecido'}
            </p>
            <Button variant="secondary" size="small" onClick={() => void plansQuery.refetch()}>
              Tentar novamente
            </Button>
          </div>
        ) : filteredPlans.length === 0 ? (
          <div className="flex h-[280px] flex-col items-center justify-center gap-2 p-8 text-center">
            <RiBankCardLine className="size-6 text-text-tertiary" aria-hidden />
            <p className="text-body-medium text-text-primary">Nenhum plano encontrado</p>
            <p className="text-caption-1-semibold text-text-tertiary">
              Ajuste os filtros ou cadastre o primeiro plano do catálogo.
            </p>
            <Button
              variant="secondary"
              size="small"
              leadingIcon={RiAddLine}
              onClick={() => void openCreate()}
            >
              Cadastrar plano
            </Button>
          </div>
        ) : (
          <DataGrid<PlanListRow>
            aria-label="Planos de billing"
            data={planRows}
            columns={columns}
            getRowId={(row) => row.id}
            height={440}
          />
        )}
      </div>

      {/* Criar/editar plano */}
      <Modal isOpen={formOpen} onOpenChange={setFormOpen} size="xl">
        {({ close }) => (
          <>
            <ModalHeader
              title={form.id === null ? 'Novo plano' : 'Editar plano'}
              description={
                form.id === null
                  ? 'O produto e o preço são criados no Stripe junto com o plano.'
                  : 'Alterar preço, moeda ou intervalo cria um novo Price no Stripe e arquiva o anterior. Assinaturas existentes permanecem no preço antigo.'
              }
              icon={RiBankCardLine}
              showCloseButton
            />
            <ModalBody>
              <form onSubmit={submitForm} className="flex flex-col gap-6">
                <section className="flex flex-col gap-3">
                  <h3 className="text-body-medium text-text-primary">Identificação</h3>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <Input
                      label="Nome"
                      placeholder="Ex: Plano Profissional"
                      value={form.name}
                      maxLength={100}
                      isRequired
                      onChange={(value) => setForm((prev) => ({ ...prev, name: value }))}
                    />
                    <Input
                      label="Período de teste (dias)"
                      type="number"
                      value={form.trialPeriodDays}
                      onChange={(value) => setForm((prev) => ({ ...prev, trialPeriodDays: value }))}
                    />
                  </div>
                  <Textarea
                    label="Descrição"
                    placeholder="Descreva o público e o que o plano oferece."
                    value={form.description}
                    maxLength={500}
                    rows={3}
                    showCount
                    onChange={(value) => setForm((prev) => ({ ...prev, description: value }))}
                  />
                </section>

                <section className="flex flex-col gap-3">
                  <h3 className="text-body-medium text-text-primary">Cobrança</h3>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <Input
                      label="Preço por período (reais)"
                      placeholder="149,90"
                      value={form.priceReais}
                      isRequired
                      onChange={(value) => setForm((prev) => ({ ...prev, priceReais: value }))}
                    />
                    <Select
                      label="Moeda"
                      selectedKey={form.currency}
                      onSelectionChange={(key) =>
                        setForm((prev) => ({ ...prev, currency: (key as Currency) ?? 'BRL' }))
                      }
                    >
                      <SelectItem id="BRL">BRL — Real</SelectItem>
                      <SelectItem id="USD">USD — Dólar</SelectItem>
                      <SelectItem id="EUR">EUR — Euro</SelectItem>
                    </Select>
                    <Select
                      label="Intervalo"
                      selectedKey={form.interval}
                      onSelectionChange={(key) =>
                        setForm((prev) => ({
                          ...prev,
                          interval: (key as BillingInterval) ?? 'month',
                        }))
                      }
                    >
                      <SelectItem id="month">Mensal</SelectItem>
                      <SelectItem id="year">Anual</SelectItem>
                    </Select>
                  </div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <Input
                      label="Repetir a cada"
                      type="number"
                      value={form.intervalCount}
                      onChange={(value) => setForm((prev) => ({ ...prev, intervalCount: value }))}
                    />
                    <Input
                      label="Validações inclusas"
                      type="number"
                      value={form.validationsIncluded}
                      onChange={(value) => setForm((prev) => ({ ...prev, validationsIncluded: value }))}
                    />
                    <Input
                      label="Excedente por validação (reais)"
                      placeholder="0,15"
                      value={form.overageReais}
                      onChange={(value) => setForm((prev) => ({ ...prev, overageReais: value }))}
                    />
                    <Select
                      label="Permitir uso excedente"
                      selectedKey={form.overageAllowed ? 'true' : 'false'}
                      onSelectionChange={(key) =>
                        setForm((prev) => ({
                          ...prev,
                          overageAllowed: key === 'true',
                        }))
                      }
                    >
                      <SelectItem id="false">Não — plano sem excedente</SelectItem>
                      <SelectItem id="true">Sim — cliente pode configurar excedente</SelectItem>
                    </Select>
                    <Input
                      label="Limite máximo adicional (validações)"
                      placeholder="sem limite"
                      type="number"
                      value={form.maxOverageUnits}
                      onChange={(value) => setForm((prev) => ({ ...prev, maxOverageUnits: value }))}
                    />
                  </div>
                  <Select
                    label="Modo de débito do excedente"
                    selectedKey={form.debitMode}
                    onSelectionChange={(key) =>
                      setForm((prev) => ({ ...prev, debitMode: (key as DebitMode) ?? 'grace' }))
                    }
                  >
                    <SelectItem id="grace">Grace — permite saldo negativo</SelectItem>
                    <SelectItem id="strict">Strict — bloqueia sem saldo</SelectItem>
                  </Select>
                  <Input
                    label="Recursos (flags)"
                    placeholder="advanced_reports, webhooks"
                    hint="Separe por vírgulas. Cada flag é um recurso do plano."
                    value={form.featuresText}
                    onChange={(value) => setForm((prev) => ({ ...prev, featuresText: value }))}
                  />
                </section>

                <section className="flex flex-col gap-3">
                  <div className="flex flex-col gap-1">
                    <h3 className="text-body-medium text-text-primary">Serviços do plano</h3>
                    <p className="text-caption-1-semibold text-text-tertiary">
                      Marque os serviços incluídos. Deixe a franquia em branco para herdar a franquia global
                      do plano e o limite em branco para uso ilimitado. Serviços arquivados só permanecem se
                      já estavam vinculados.
                    </p>
                  </div>

                  {form.services.length === 0 ? (
                    <p className="rounded-xl border border-border-button-default bg-background-secondary-default p-4 text-body-regular text-text-secondary">
                      Nenhum serviço ativo no catálogo. Cadastre um serviço antes de associá-lo a um plano.
                    </p>
                  ) : (
                    <div className="flex max-h-80 flex-col gap-2 overflow-y-auto pe-1">
                      {form.services.map((service) => (
                        <div
                          key={service.serviceId}
                          className={cx(
                            'flex flex-col gap-3 rounded-xl border p-3',
                            service.selected
                              ? 'border-border-button-hover bg-background-primary-default'
                              : 'border-border-button-default bg-background-secondary-default',
                          )}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <Checkbox
                              isSelected={service.selected}
                              onChange={(selected) => updateServiceRow(service.serviceId, { selected })}
                            >
                              <span className="flex flex-wrap items-center gap-2">
                                <span className="text-body-medium text-text-primary">{service.name}</span>
                                <span className="font-mono text-caption-1-semibold text-text-tertiary">
                                  {service.slug}
                                </span>
                                {service.archived && <Badge>Arquivado</Badge>}
                              </span>
                            </Checkbox>
                            {service.selected && (
                              <Checkbox
                                size="sm"
                                isSelected={service.enabled}
                                onChange={(enabled) => updateServiceRow(service.serviceId, { enabled })}
                              >
                                Habilitado
                              </Checkbox>
                            )}
                          </div>

                          {service.selected && (
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                              <Input
                                label="Franquia do serviço"
                                placeholder="herda do plano"
                                type="number"
                                value={service.includedQuantity}
                                onChange={(value) =>
                                  updateServiceRow(service.serviceId, {
                                    includedQuantity: value,
                                  })
                                }
                              />
                              <Input
                                label="Limite de uso"
                                placeholder="ilimitado"
                                type="number"
                                value={service.maxUsage}
                                onChange={(value) => updateServiceRow(service.serviceId, { maxUsage: value })}
                              />
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {formError !== null && (
                  <p className="text-caption-1-semibold text-text-error-primary" role="alert">
                    {formError}
                  </p>
                )}

                <ModalFooter>
                  <Button type="button" variant="secondary" onClick={() => close()}>
                    Cancelar
                  </Button>
                  <Button type="submit" variant="primary" disabled={isSubmitting}>
                    {isSubmitting ? 'Salvando…' : form.id === null ? 'Criar plano' : 'Salvar alterações'}
                  </Button>
                </ModalFooter>
              </form>
            </ModalBody>
          </>
        )}
      </Modal>

      {/* Detalhes do plano */}
      <Modal isOpen={detailId !== null} onOpenChange={(open) => !open && setDetailId(null)} size="lg">
        <ModalHeader title="Detalhes do plano" icon={RiBankCardLine} showCloseButton />
        <ModalBody>
          {detailQuery.isPending ? (
            <div className="flex h-40 flex-col items-center justify-center gap-3">
              <Spinner />
              <p className="text-caption-1-semibold text-text-tertiary">Carregando plano…</p>
            </div>
          ) : detailQuery.isError ? (
            <div className="flex h-40 flex-col items-center justify-center gap-2 text-center">
              <p className="text-body-medium text-text-primary">Não foi possível carregar o plano</p>
              <p className="text-caption-1-semibold text-text-error-primary">
                {detailQuery.error instanceof Error ? detailQuery.error.message : 'Erro desconhecido'}
              </p>
              <Button variant="secondary" size="small" onClick={() => void detailQuery.refetch()}>
                Tentar novamente
              </Button>
            </div>
          ) : detailPlan !== undefined ? (
            <div className="flex flex-col gap-5">
              <dl className="grid grid-cols-1 gap-3 text-body-regular sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <dt className="text-caption-1-semibold text-text-tertiary">Nome</dt>
                  <dd className="text-text-primary">{detailPlan.name}</dd>
                </div>
                <div>
                  <dt className="text-caption-1-semibold text-text-tertiary">Slug</dt>
                  <dd className="font-mono text-text-primary">{detailPlan.slug}</dd>
                </div>
                <div>
                  <dt className="text-caption-1-semibold text-text-tertiary">Status</dt>
                  <dd>
                    <StatusBadge active={detailPlan.isActive} />
                  </dd>
                </div>
                <div>
                  <dt className="text-caption-1-semibold text-text-tertiary">Preço</dt>
                  <dd className="text-text-primary">
                    {formatMoney(detailPlan.monthlyPriceMicros, detailPlan.currency)} /{' '}
                    {formatInterval(detailPlan)}
                  </dd>
                </div>
                <div>
                  <dt className="text-caption-1-semibold text-text-tertiary">Período de teste</dt>
                  <dd className="text-text-primary">{detailPlan.trialPeriodDays ?? 0} dias</dd>
                </div>
                <div>
                  <dt className="text-caption-1-semibold text-text-tertiary">Validações inclusas</dt>
                  <dd className="text-text-primary">
                    {detailPlan.includedValidations.toLocaleString('pt-BR')}
                  </dd>
                </div>
                <div>
                  <dt className="text-caption-1-semibold text-text-tertiary">Excedente</dt>
                  <dd className="text-text-primary">
                    {formatMoney(detailPlan.pricePerValidationMicros, detailPlan.currency)} por validação
                  </dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-caption-1-semibold text-text-tertiary">Descrição</dt>
                  <dd className="text-text-primary">{detailPlan.description ?? '—'}</dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-caption-1-semibold text-text-tertiary">Recursos</dt>
                  <dd className="flex flex-wrap gap-1">
                    {readFeatureFlags(detailPlan).length === 0
                      ? '—'
                      : readFeatureFlags(detailPlan).map((flag) => (
                          <Badge key={flag} color="primary">
                            {flag}
                          </Badge>
                        ))}
                  </dd>
                </div>
                <div>
                  <dt className="text-caption-1-semibold text-text-tertiary">Provider</dt>
                  <dd className="font-mono text-caption-1-semibold text-text-secondary">
                    {detailPlan.providerName}
                    {detailPlan.providerPriceId !== null && detailPlan.providerPriceId !== undefined
                      ? ` · ${detailPlan.providerPriceId}`
                      : ''}
                  </dd>
                </div>
                <div>
                  <dt className="text-caption-1-semibold text-text-tertiary">Criado em</dt>
                  <dd className="text-text-primary">{formatDate(detailPlan.createdAt)}</dd>
                </div>
              </dl>

              <div className="flex flex-col gap-2">
                <h3 className="text-body-medium text-text-primary">Serviços incluídos</h3>
                {detailServices.length === 0 ? (
                  <p className="rounded-xl border border-border-button-default bg-background-secondary-default p-3 text-body-regular text-text-secondary">
                    Nenhum serviço associado a este plano.
                  </p>
                ) : (
                  <ul className="flex flex-col gap-2">
                    {detailServices.map((link) => (
                      <li
                        key={link.service.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-button-default bg-background-secondary-default p-3"
                      >
                        <div className="flex flex-col">
                          <span className="flex flex-wrap items-center gap-2 text-body-medium text-text-primary">
                            {link.service.name}
                            {link.service.status === 'archived' && <Badge>Arquivado</Badge>}
                            {!link.enabled && <Badge>Desabilitado</Badge>}
                          </span>
                          <span className="font-mono text-caption-1-semibold text-text-tertiary">
                            {link.service.slug}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-4 text-caption-1-semibold text-text-secondary">
                          <span>
                            Franquia:{' '}
                            <strong className="text-text-primary">
                              {link.includedQuantity ?? 'herdada'}
                            </strong>
                          </span>
                          <span>
                            Limite:{' '}
                            <strong className="text-text-primary">{link.maxUsage ?? 'ilimitado'}</strong>
                          </span>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          ) : null}
        </ModalBody>
        {detailPlan !== undefined && (
          <ModalFooter>
            <Button
              variant="secondary"
              leadingIcon={RiEditLine}
              disabled={formLoading}
              onClick={() => {
                const plan = detailPlan
                setDetailId(null)
                void openEdit(plan)
              }}
            >
              Editar plano
            </Button>
            <Button variant="secondary" onClick={() => setDetailId(null)}>
              Fechar
            </Button>
          </ModalFooter>
        )}
      </Modal>

      {/* Confirmar arquivamento */}
      <Modal
        isOpen={archiveTarget !== null}
        onOpenChange={(open) => !open && setArchiveTarget(null)}
        size="sm"
      >
        <ModalHeader
          title="Arquivar plano"
          description="O plano deixa de ser oferecido para novas contratações. Assinaturas existentes não são alteradas."
          icon={RiArchiveLine}
          tone="danger"
        />
        <ModalBody>
          <p className="text-body-regular text-text-secondary">
            Arquivar <strong className="text-text-primary">{archiveTarget?.name}</strong>?
          </p>
          <p className="mt-2 text-caption-1-semibold text-text-tertiary">
            O preço correspondente também é arquivado no Stripe; o histórico é preservado.
          </p>
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" onClick={() => setArchiveTarget(null)}>
            Cancelar
          </Button>
          <Button
            variant="danger"
            leadingIcon={RiArchiveLine}
            disabled={archiveMutation.isPending}
            onClick={() => archiveTarget !== null && archiveMutation.mutate(archiveTarget)}
          >
            {archiveMutation.isPending ? 'Arquivando…' : 'Arquivar plano'}
          </Button>
        </ModalFooter>
      </Modal>
    </div>
  )
}
