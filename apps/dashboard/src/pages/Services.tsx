'use client'

import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  RiAddLine,
  RiArchiveLine,
  RiEditLine,
  RiExternalLinkLine,
  RiInboxUnarchiveLine,
  RiRefreshLine,
  RiSearchLine,
  RiServiceLine,
} from '@remixicon/react'
import type { SessionUser } from '@/api/auth'
import {
  archiveService,
  createService,
  getServices,
  reactivateService,
  updateService,
  type ServiceDto,
  type ServiceStatus,
} from '@/api/client'
import { DataGrid, type DataGridColumn } from '@/components/application/data-grid/data-grid'
import { Badge } from '@/components/base/badges/badge'
import { Button } from '@/components/base/buttons/button'
import { Input } from '@/components/base/input/input'
import { Modal, ModalBody, ModalFooter, ModalHeader } from '@/components/base/modal/modal'
import { Select, SelectItem } from '@/components/base/select/select'
import { Spinner } from '@/components/base/spinner/spinner'
import { Textarea } from '@/components/base/textarea/textarea'
import { useAlerts } from '@/components/base/alert/alert-context'
import { useDebouncedValue } from '@/lib/use-debounced-value'
import { cx } from '@/utils/cx'

type StatusFilter = 'all' | ServiceStatus

const STATUS_LABEL: Record<ServiceStatus, string> = {
  active: 'Ativo',
  archived: 'Arquivado',
}

interface ServiceFormState {
  readonly id: string | null
  readonly name: string
  readonly slug: string
  readonly description: string
}

const EMPTY_FORM: ServiceFormState = { id: null, name: '', slug: '', description: '' }

const toForm = (service: ServiceDto): ServiceFormState => ({
  id: service.id,
  name: service.name,
  slug: service.slug,
  description: service.description ?? '',
})

const formatDate = (value: string): string =>
  new Date(value).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' })

function StatusBadge({ status }: { readonly status: ServiceStatus }) {
  return (
    <Badge
      className={cx(
        status === 'active'
          ? 'bg-notification-success-background text-notification-success-foreground'
          : 'bg-background-secondary-default text-text-secondary',
      )}
    >
      {STATUS_LABEL[status]}
    </Badge>
  )
}

export default function ServicesPage(_props: { user?: SessionUser; onNavigate?: (page: string) => void }) {
  const { add } = useAlerts()
  const queryClient = useQueryClient()

  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const debouncedSearch = useDebouncedValue(search)

  const [form, setForm] = useState<ServiceFormState>(EMPTY_FORM)
  const [formOpen, setFormOpen] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [detail, setDetail] = useState<ServiceDto | null>(null)
  const [archiveTarget, setArchiveTarget] = useState<ServiceDto | null>(null)

  const query = useQuery({
    queryKey: ['catalog-services', statusFilter, debouncedSearch],
    queryFn: () =>
      getServices({
        ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
        ...(debouncedSearch.trim() !== '' ? { search: debouncedSearch } : {}),
      }),
  })

  const services = useMemo(() => query.data?.services ?? [], [query.data])
  const serviceById = useMemo(() => new Map(services.map((service) => [service.id, service])), [services])

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['catalog-services'] })

  const createMutation = useMutation({
    mutationFn: (input: { name: string; slug?: string; description?: string | null }) => createService(input),
    onSuccess: () => {
      setFormOpen(false)
      setForm(EMPTY_FORM)
      void invalidate()
      add({ variant: 'info', title: 'Serviço criado', message: 'O serviço foi cadastrado no catálogo.' })
    },
    onError: (error: Error) => setFormError(error.message),
  })

  const updateMutation = useMutation({
    mutationFn: (input: { id: string; name: string; slug?: string; description?: string | null }) =>
      updateService(input.id, { name: input.name, slug: input.slug, description: input.description }),
    onSuccess: () => {
      setFormOpen(false)
      setForm(EMPTY_FORM)
      void invalidate()
      add({ variant: 'info', title: 'Serviço atualizado', message: 'As alterações foram salvas.' })
    },
    onError: (error: Error) => setFormError(error.message),
  })

  const archiveMutation = useMutation({
    mutationFn: (service: ServiceDto) => archiveService(service.id),
    onSuccess: (_result, service) => {
      setArchiveTarget(null)
      void invalidate()
      add({
        variant: 'warning',
        title: 'Serviço arquivado',
        message: `"${service.name}" não está mais disponível para novas contratações.`,
      })
    },
    onError: (error: Error) => add({ variant: 'error', title: 'Erro ao arquivar', message: error.message }),
  })

  const reactivateMutation = useMutation({
    mutationFn: (service: ServiceDto) => reactivateService(service.id),
    onSuccess: (_result, service) => {
      void invalidate()
      add({ variant: 'info', title: 'Serviço reativado', message: `"${service.name}" voltou a ficar ativo.` })
    },
    onError: (error: Error) => add({ variant: 'error', title: 'Erro ao reativar', message: error.message }),
  })

  const isSubmitting = createMutation.isPending || updateMutation.isPending

  const openCreate = () => {
    setFormError(null)
    setForm(EMPTY_FORM)
    setFormOpen(true)
  }

  const openEdit = (service: ServiceDto) => {
    setFormError(null)
    setForm(toForm(service))
    setFormOpen(true)
  }

  const submitForm = (event: React.FormEvent) => {
    event.preventDefault()
    if (isSubmitting) return
    setFormError(null)
    const name = form.name.trim()
    if (name === '') {
      setFormError('Informe o nome do serviço.')
      return
    }
    const slug = form.slug.trim() === '' ? undefined : form.slug.trim()
    const description = form.description.trim() === '' ? null : form.description.trim()

    if (form.id === null) {
      createMutation.mutate({ name, ...(slug !== undefined ? { slug } : {}), description })
    } else {
      updateMutation.mutate({ id: form.id, name, ...(slug !== undefined ? { slug } : {}), description })
    }
  }

  const columns: DataGridColumn<ServiceDto>[] = useMemo(
    () => [
      { key: 'name', header: 'Nome', width: 260 },
      { key: 'slug', header: 'Slug', width: 220 },
      {
        key: 'status',
        header: 'Status',
        width: 130,
        format: (value) => <StatusBadge status={value as ServiceStatus} />,
      },
      {
        key: 'updatedAt',
        header: 'Atualizado em',
        width: 150,
        format: (value) => formatDate(String(value)),
      },
      {
        key: 'id',
        header: 'Ações',
        width: 250,
        format: (value) => {
          const row = serviceById.get(value as string)
          if (row === undefined) return null
          return (
            <div className="flex items-center gap-1">
              <Button size="xs" variant="ghost" leadingIcon={RiEditLine} onClick={() => openEdit(row)}>
                Editar
              </Button>
              <Button
                size="xs"
                variant="ghost"
                leadingIcon={RiExternalLinkLine}
                onClick={() => setDetail(row)}
              >
                Detalhes
              </Button>
              {row.status === 'active' ? (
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
    // `openEdit` só usa setters estáveis; as ações dependem do estado da mutation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [serviceById, reactivateMutation.isPending],
  )

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-title-2-medium text-text-primary">Catálogo de serviços</h1>
          <p className="text-body-regular text-text-secondary">
            Funcionalidades comerciais oferecidas pelo Comprova. Serviços arquivados não são oferecidos para
            novas contratações, mas preservam o histórico.
          </p>
        </div>
        <Button variant="primary" leadingIcon={RiAddLine} onClick={openCreate}>
          Novo serviço
        </Button>
      </div>

      <div className="flex flex-col gap-3 rounded-3xl border border-border-button-default bg-background-primary-default p-4 shadow-xs sm:flex-row sm:items-center">
        <Input
          aria-label="Pesquisar serviços por nome"
          placeholder="Pesquisar por nome…"
          value={search}
          onChange={(value) => setSearch(value)}
          leadingIcon={RiSearchLine}
          className="sm:max-w-sm"
        />
        <Select
          aria-label="Filtrar por status"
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
          onClick={() => void query.refetch()}
          disabled={query.isFetching}
          className="sm:ms-auto"
        >
          Atualizar
        </Button>
      </div>

      <div className="rounded-3xl border border-border-button-default bg-background-primary-default shadow-xs">
        {query.isPending ? (
          <div className="flex h-[360px] flex-col items-center justify-center gap-3">
            <Spinner />
            <p className="text-caption-1-semibold text-text-tertiary">Carregando serviços…</p>
          </div>
        ) : query.isError ? (
          <div className="flex h-[280px] flex-col items-center justify-center gap-2 p-8 text-center">
            <RiServiceLine className="size-6 text-text-tertiary" aria-hidden />
            <p className="text-body-medium text-text-primary">Não foi possível carregar os serviços</p>
            <p className="text-caption-1-semibold text-text-error-primary">
              {query.error instanceof Error ? query.error.message : 'Erro desconhecido'}
            </p>
            <Button variant="secondary" size="small" onClick={() => void query.refetch()}>
              Tentar novamente
            </Button>
          </div>
        ) : services.length === 0 ? (
          <div className="flex h-[280px] flex-col items-center justify-center gap-2 p-8 text-center">
            <RiServiceLine className="size-6 text-text-tertiary" aria-hidden />
            <p className="text-body-medium text-text-primary">Nenhum serviço encontrado</p>
            <p className="text-caption-1-semibold text-text-tertiary">
              Ajuste os filtros ou cadastre o primeiro serviço do catálogo.
            </p>
            <Button variant="secondary" size="small" leadingIcon={RiAddLine} onClick={openCreate}>
              Cadastrar serviço
            </Button>
          </div>
        ) : (
          <DataGrid<ServiceDto>
            aria-label="Serviços do catálogo"
            data={services}
            columns={columns}
            getRowId={(row) => row.id}
            height={440}
          />
        )}
      </div>

      {/* Criar/editar serviço */}
      <Modal isOpen={formOpen} onOpenChange={setFormOpen} size="md">
        {({ close }) => (
          <>
            <ModalHeader
              title={form.id === null ? 'Novo serviço' : 'Editar serviço'}
              description="O slug é o identificador estável do serviço e não muda quando o nome muda, a menos que você o edite."
              icon={RiServiceLine}
              showCloseButton
            />
            <ModalBody>
              <form onSubmit={submitForm} className="flex flex-col gap-4">
                <Input
                  label="Nome"
                  placeholder="Ex: Validação de endereço"
                  value={form.name}
                  maxLength={120}
                  isRequired
                  onChange={(value) => setForm((prev) => ({ ...prev, name: value }))}
                />
                <Input
                  label="Slug"
                  placeholder="gerado automaticamente do nome"
                  value={form.slug}
                  maxLength={120}
                  hint="Apenas letras minúsculas, números e hífens."
                  onChange={(value) => setForm((prev) => ({ ...prev, slug: value }))}
                />
                <Textarea
                  label="Descrição"
                  placeholder="Descreva a capacidade oferecida por este serviço."
                  value={form.description}
                  maxLength={1000}
                  rows={4}
                  showCount
                  onChange={(value) => setForm((prev) => ({ ...prev, description: value }))}
                />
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
                    {isSubmitting ? 'Salvando…' : form.id === null ? 'Criar serviço' : 'Salvar alterações'}
                  </Button>
                </ModalFooter>
              </form>
            </ModalBody>
          </>
        )}
      </Modal>

      {/* Detalhes */}
      <Modal isOpen={detail !== null} onOpenChange={(open) => !open && setDetail(null)} size="md">
        <ModalHeader title="Detalhes do serviço" icon={RiServiceLine} showCloseButton />
        <ModalBody>
          {detail !== null && (
            <dl className="grid grid-cols-1 gap-3 text-body-regular sm:grid-cols-2">
              <div className="sm:col-span-2">
                <dt className="text-caption-1-semibold text-text-tertiary">Nome</dt>
                <dd className="text-text-primary">{detail.name}</dd>
              </div>
              <div>
                <dt className="text-caption-1-semibold text-text-tertiary">Slug</dt>
                <dd className="font-mono text-text-primary">{detail.slug}</dd>
              </div>
              <div>
                <dt className="text-caption-1-semibold text-text-tertiary">Status</dt>
                <dd>
                  <StatusBadge status={detail.status} />
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-caption-1-semibold text-text-tertiary">Descrição</dt>
                <dd className="text-text-primary">{detail.description ?? '—'}</dd>
              </div>
              <div>
                <dt className="text-caption-1-semibold text-text-tertiary">Criado em</dt>
                <dd className="text-text-primary">{formatDate(detail.createdAt)}</dd>
              </div>
              <div>
                <dt className="text-caption-1-semibold text-text-tertiary">Atualizado em</dt>
                <dd className="text-text-primary">{formatDate(detail.updatedAt)}</dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-caption-1-semibold text-text-tertiary">Configuração (metadata)</dt>
                <dd className="rounded-xl border border-border-button-default bg-background-secondary-default p-3 font-mono text-caption-1-semibold text-text-secondary">
                  {Object.keys(detail.metadata).length === 0 ? '—' : JSON.stringify(detail.metadata, null, 2)}
                </dd>
              </div>
            </dl>
          )}
        </ModalBody>
      </Modal>

      {/* Confirmar arquivamento */}
      <Modal
        isOpen={archiveTarget !== null}
        onOpenChange={(open) => !open && setArchiveTarget(null)}
        size="sm"
      >
        <ModalHeader
          title="Arquivar serviço"
          description="O serviço deixa de ser oferecido para novas contratações. O histórico e as associações existentes são preservados."
          icon={RiArchiveLine}
          tone="danger"
        />
        <ModalBody>
          <p className="text-body-regular text-text-secondary">
            Arquivar <strong className="text-text-primary">{archiveTarget?.name}</strong>?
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
            {archiveMutation.isPending ? 'Arquivando…' : 'Arquivar serviço'}
          </Button>
        </ModalFooter>
      </Modal>
    </div>
  )
}
