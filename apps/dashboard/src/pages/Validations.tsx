import { useRef, useState, type ChangeEvent, type ComponentType } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  RiAddLine,
  RiCheckboxCircleLine,
  RiCloseCircleLine,
  RiFileUploadLine,
  RiGroupLine,
  RiPulseLine,
  RiSearchLine,
  RiTimerLine,
} from '@remixicon/react'
import { createValidation, getStats, uploadEvidence, type ValidationDto } from '@/api/client'
import { type SessionUser } from '@/api/auth'
import { ValidationCard } from '@/components/validation-card'
import { ConsoleFixedBottom } from '@/components/console/console-fixed-bottom'
import { Alert } from '@/components/base/alert/alert'
import { useAlerts } from '@/components/base/alert/alert-context'
import { Chip } from '@/components/base/badges/chip'
import { Button } from '@/components/base/buttons/button'
import { CloseButton } from '@/components/base/buttons/close-button'
import { Input } from '@/components/base/input/input'
import { Spinner } from '@/components/base/spinner/spinner'
import { Tabs, TabList, Tab, TabPanel } from '@/components/base/tabs/tabs'
import { cx } from '@/utils/cx'

function StatCard({
  icon: Icon,
  label,
  value,
  sub,
  accent,
}: {
  icon: ComponentType<{ className?: string; 'aria-hidden'?: 'true' | 'false' | boolean }>
  label: string
  value: string
  sub?: string
  accent?: string
}) {
  return (
    <div className="rounded-3xl border border-border-button-default bg-background-primary-default p-4 text-text-primary shadow-xs">
      <div className="flex items-center gap-3">
        <div
          className={cx(
            'flex size-9 shrink-0 items-center justify-center rounded-lg bg-background-secondary-default text-foreground-icon-secondary',
            accent,
          )}
        >
          <Icon className="size-4" aria-hidden />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-caption-2-medium uppercase text-text-tertiary">{label}</p>
          <p className="font-mono text-title-1-bold tabular-nums text-text-primary">{value}</p>
          {sub && <p className="mt-0.5 text-caption-2-regular text-text-secondary">{sub}</p>}
        </div>
      </div>
    </div>
  )
}

export default function Validations({
  user,
  onNavigate: _onNavigate,
}: {
  user?: SessionUser
  onNavigate?: (page: string) => void
}) {
  const [document, setDocument] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [history, setHistory] = useState<ValidationDto[]>([])
  const [activeValidation, setActiveValidation] = useState<ValidationDto | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const queryClient = useQueryClient()
  const { add } = useAlerts()

  const stats = useQuery({
    queryKey: ['stats'],
    queryFn: getStats,
    enabled: user?.role === 'admin',
    staleTime: Infinity,
    refetchOnWindowFocus: true,
  })

  const simpleMutation = useMutation({
    mutationFn: () => createValidation(document.trim()),
    onError: (error) => {
      add({
        variant: 'error',
        title: 'Falha ao validar',
        message: error instanceof Error ? error.message : 'Erro',
      })
    },
    onSuccess: (result) => {
      setHistory((prev) => [result, ...prev])
      setActiveValidation(result)
      setDocument('')
      void queryClient.invalidateQueries({ queryKey: ['stats'] })
    },
  })

  const completeMutation = useMutation({
    mutationFn: async () => {
      const created = await createValidation(document.trim())
      if (file !== null) {
        await uploadEvidence(created.validation_id, file)
      }
      return created
    },
    onError: (error) => {
      add({
        variant: 'error',
        title: 'Falha ao validar',
        message: error instanceof Error ? error.message : 'Erro',
      })
    },
    onSuccess: (result) => {
      setHistory((prev) => [result, ...prev])
      setActiveValidation(result)
      setDocument('')
      setFile(null)
      void queryClient.invalidateQueries({ queryKey: ['stats'] })
    },
  })

  if (!user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background-full">
        <Spinner aria-label="Carregando" />
      </div>
    )
  }

  const s = stats.data
  const cnpjCount = s?.by_doc_type?.['CNPJ'] ?? 0
  const cpfCount = s?.by_doc_type?.['CPF'] ?? 0
  const uniqueDocs = s?.unique_documents ?? 0
  const confirmedCount = s?.by_verdict?.['CONFIRMED_COMMERCIAL'] ?? 0
  const insuffCount = s?.by_verdict?.['INSUFFICIENT_EVIDENCE'] ?? 0
  const notFoundCount = s?.by_verdict?.['NOT_FOUND'] ?? 0
  const unsuccessful = insuffCount + notFoundCount + (s?.by_verdict?.['INCONSISTENT'] ?? 0)

  const apiStatus = stats.isLoading ? 'checking' : 'online'

  const handleFileSelect = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    if (f) setFile(f)
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-title-3-semibold text-text-primary">Validação de endereço</h1>
          <p className="text-body-regular text-text-secondary">
            Verificação de CNPJ/CPF contra múltiplas fontes de evidência oficiais
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Chip
            variant="caption"
            color={apiStatus === 'online' ? 'lime' : apiStatus === 'checking' ? 'soft' : 'rose'}
            className="gap-1 rounded-full"
          >
            <span
              className={cx(
                'size-1.5 rounded-full',
                apiStatus === 'online'
                  ? 'animate-pulse bg-notification-success-foreground'
                  : apiStatus === 'checking'
                    ? 'animate-pulse bg-text-secondary'
                    : 'bg-notification-error-foreground',
              )}
              aria-hidden
            />
            API Receita:{' '}
            {apiStatus === 'online' ? 'Online' : apiStatus === 'checking' ? 'Verificando…' : 'Offline'}
          </Chip>
          <Button
            variant="secondary"
            size="small"
            leadingIcon={RiAddLine}
            onClick={() => {
              setDocument('')
              setFile(null)
              setActiveValidation(null)
            }}
            disabled={simpleMutation.isPending || completeMutation.isPending}
          >
            Novo
          </Button>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          icon={RiPulseLine}
          label="Consultas Totais"
          value={stats.isLoading ? '—' : String(s?.total ?? 0)}
          sub={s ? `${uniqueDocs} doc${uniqueDocs === 1 ? '' : 's'} · ${s.completed} completas` : undefined}
        />
        <StatCard
          icon={RiGroupLine}
          label="Documentos Únicos"
          value={stats.isLoading ? '—' : `${uniqueDocs}`}
          sub={`${cnpjCount + cpfCount} CNPJ/CPF`}
          accent="bg-status-blue-background text-status-blue-text"
        />
        <StatCard
          icon={RiCheckboxCircleLine}
          label="Bem Sucedidas"
          value={stats.isLoading ? '—' : String(confirmedCount)}
          sub={s && s.total > 0 ? `${((confirmedCount / s.total) * 100).toFixed(0)}% do total` : undefined}
          accent="bg-notification-success-background text-notification-success-foreground"
        />
        <StatCard
          icon={RiCloseCircleLine}
          label="Não Sucedidas"
          value={stats.isLoading ? '—' : String(unsuccessful)}
          sub={s && s.total > 0 ? `${((unsuccessful / s.total) * 100).toFixed(0)}% do total` : undefined}
          accent="bg-notification-error-background text-notification-error-foreground"
        />
      </div>

      {/* Tabs */}
      <Tabs defaultValue="simple">
        <TabList className="w-full grid grid-cols-2">
          <Tab value="simple" key="simple" className="flex-1 justify-center py-2.5">
            Validação Simples
          </Tab>
          <Tab value="complete" key="complete" className="flex-1 justify-center py-2.5">
            Validação Completa + NF3e
          </Tab>
        </TabList>

        {/* Validação Simples */}
        <TabPanel value="simple" key="simple" className="mt-4">
          <div className="space-y-4">
            <div className="rounded-3xl border border-border-button-default bg-background-primary-default p-5 text-text-primary shadow-xs">
              <form
                className="flex flex-col gap-3"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (document.trim()) simpleMutation.mutate()
                }}
              >
                <Input
                  aria-label="CNPJ ou CPF"
                  placeholder="CNPJ ou CPF — ex: 33.986.733/0001-04"
                  value={document}
                  onChange={setDocument}
                  leadingIcon={RiSearchLine}
                  inputClassName="font-mono"
                  className="flex-1"
                />
                <div className="flex items-end gap-3">
                  <Button
                    type="submit"
                    aria-label={simpleMutation.isPending ? 'Validando…' : undefined}
                    disabled={simpleMutation.isPending || !document.trim()}
                  >
                    {simpleMutation.isPending ? (
                      <Spinner size="sm" aria-hidden className="text-text-white" />
                    ) : (
                      'Validar'
                    )}
                  </Button>
                </div>
              </form>
              {simpleMutation.isError && (
                <Alert
                  variant="error"
                  closable={false}
                  className="mt-2"
                  message={
                    simpleMutation.error instanceof Error ? simpleMutation.error.message : 'Erro desconhecido'
                  }
                />
              )}
            </div>

            {/* Resultado da Validação - full width abaixo do formulário */}
            {activeValidation && (
              <div className="rounded-3xl border border-border-button-default bg-background-primary-default p-5 text-text-primary shadow-xs">
                <h3 className="mb-4 text-caption-1-semibold uppercase text-text-tertiary">
                  Resultado da Validação
                </h3>
                <div className="space-y-3">
                  <div className="flex items-center gap-2">
                    <Chip
                      variant="caption"
                      color={activeValidation.verdict === 'CONFIRMED_COMMERCIAL' ? 'lime' : 'rose'}
                      className="gap-1 rounded-full"
                    >
                      {activeValidation.verdict === 'CONFIRMED_COMMERCIAL' ? (
                        <RiCheckboxCircleLine className="size-3.5" aria-hidden />
                      ) : (
                        <RiCloseCircleLine className="size-3.5" aria-hidden />
                      )}
                      {activeValidation.verdict}
                    </Chip>
                    <span className="font-mono text-caption-1-regular text-text-secondary">
                      {activeValidation.score?.toFixed(3) ?? '—'}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div className="rounded-lg bg-background-secondary-default p-2">
                      <p className="text-caption-2-regular uppercase text-text-secondary">Confiança</p>
                      <p className="text-body-medium text-text-primary">
                        {activeValidation.confidence?.toFixed(2) ?? '—'}
                      </p>
                    </div>
                    <div className="rounded-lg bg-background-secondary-default p-2">
                      <p className="text-caption-2-regular uppercase text-text-secondary">Score</p>
                      <p className="text-body-medium text-text-primary">
                        {activeValidation.score?.toFixed(3) ?? '—'}
                      </p>
                    </div>
                    <div className="rounded-lg bg-background-secondary-default p-2">
                      <p className="text-caption-2-regular uppercase text-text-secondary">Status</p>
                      <p className="text-body-medium text-text-primary">{activeValidation.status}</p>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {history.length > 0 && (
              <div className="mt-4">
                <h3 className="mb-3 text-caption-1-semibold uppercase text-text-tertiary">Histórico</h3>
                {history.map((validation, index) => (
                  <ValidationCard
                    key={validation.validation_id}
                    validation={validation}
                    defaultCollapsed={index > 0}
                  />
                ))}
              </div>
            )}
          </div>
        </TabPanel>

        {/* Validação Completa + NF3e */}
        <TabPanel value="complete" key="complete" className="mt-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="col-span-2">
              <div className="rounded-3xl border border-border-button-default bg-background-primary-default p-5 text-text-primary shadow-xs">
                <h3 className="mb-4 text-caption-1-semibold uppercase text-text-tertiary">
                  Validação Completa com Comprovante NF3e
                </h3>
                <p className="mb-6 text-body-regular text-text-secondary">
                  Anexe um comprovante (PDF ou imagem) com QR Code NF3e. A referência fiscal é extraída
                  automaticamente pelo backend.
                </p>
                <form
                  className="space-y-4"
                  onSubmit={(e) => {
                    e.preventDefault()
                    if (document.trim()) completeMutation.mutate()
                  }}
                >
                  <Input
                    aria-label="CNPJ ou CPF do destinatário"
                    placeholder="CNPJ ou CPF do destinatário"
                    value={document}
                    onChange={setDocument}
                    leadingIcon={RiSearchLine}
                    inputClassName="font-mono"
                  />
                  <input
                    ref={fileInputRef}
                    type="file"
                    aria-label="Anexar comprovante"
                    accept="application/pdf,image/png,image/jpeg"
                    className="sr-only"
                    tabIndex={-1}
                    onChange={handleFileSelect}
                  />
                  <Button
                    variant="secondary"
                    leadingIcon={RiFileUploadLine}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    {file?.name || 'Anexar comprovante (PDF/imagem)'}
                  </Button>
                  {file && (
                    <div className="mt-2 flex items-center gap-2 rounded-xl border border-border-button-default bg-status-yellow-background p-2 text-status-yellow-text">
                      <RiFileUploadLine className="size-4 shrink-0" aria-hidden />
                      <span className="text-caption-1-regular">
                        {file.name} ({file.size} bytes)
                      </span>
                      <CloseButton
                        size="sm"
                        className="ms-auto"
                        onClick={(e) => {
                          e.stopPropagation()
                          setFile(null)
                        }}
                        aria-label="Remover arquivo"
                      />
                    </div>
                  )}
                  <div className="flex justify-end">
                    <Button
                      type="submit"
                      aria-label={completeMutation.isPending ? 'Validando…' : undefined}
                      disabled={completeMutation.isPending || !document.trim()}
                    >
                      {completeMutation.isPending ? (
                        <Spinner size="sm" aria-hidden className="text-text-white" />
                      ) : (
                        'Validar'
                      )}
                    </Button>
                  </div>
                </form>
                {completeMutation.isError && (
                  <Alert
                    variant="error"
                    closable={false}
                    className="mt-2"
                    message={
                      completeMutation.error instanceof Error
                        ? completeMutation.error.message
                        : 'Erro desconhecido'
                    }
                  />
                )}
              </div>
            </div>
            <div className="col-span-1">
              <div className="rounded-3xl border border-border-button-default bg-background-primary-default p-5 text-text-primary shadow-xs">
                <h3 className="mb-4 text-caption-1-semibold uppercase text-text-tertiary">
                  Histórico de Consultas
                </h3>
                {history.length === 0 && (
                  <div className="flex flex-col items-center justify-center py-10 text-center">
                    <RiTimerLine className="mb-2 size-6 text-foreground-icon-quaternary" aria-hidden />
                    <p className="text-caption-1-medium text-text-secondary">Nenhuma validação registrada</p>
                    <p className="mt-1 text-caption-2-regular text-text-tertiary">
                      Execute uma validação para ver o histórico
                    </p>
                  </div>
                )}
                {history.map((validation, index) => (
                  <ValidationCard
                    key={validation.validation_id}
                    validation={validation}
                    defaultCollapsed={index > 0}
                  />
                ))}
              </div>
            </div>
          </div>
        </TabPanel>
      </Tabs>

      {/* Console flutuante no rodapé */}
      <ConsoleFixedBottom />
    </div>
  )
}
