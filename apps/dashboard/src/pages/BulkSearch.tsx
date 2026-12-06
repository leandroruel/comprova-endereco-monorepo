import { useCallback, useRef, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  RiCheckboxCircleLine,
  RiCloseCircleLine,
  RiDownloadLine,
  RiFileTextLine,
  RiUploadCloud2Line,
} from '@remixicon/react'
import { useAlerts } from '@/components/base/alert/alert-context'
import { Badge } from '@/components/base/badges/badge'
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
import { Textarea } from '@/components/base/textarea/textarea'
import { ScrollFade, useScrollFade } from '@/components/foundations/scroll-fade/scroll-fade'
import { API_BASE, API_KEY } from '@/api/client'
import type { SessionUser } from '@/api/auth'
import { cx } from '@/utils/cx'

interface BatchItem {
  position: number
  doc_type: string
  status: string
  verdict: string | null
  confidence: number | null
  explanation: string | null
  error_code: string | null
}

interface Batch {
  batch_id: string
  status: string
  total_items: number
  completed: number
  failed: number
  created_at: string
}

async function createBatch(documents: Array<{ type: 'CPF' | 'CNPJ'; value: string }>) {
  const res = await fetch(`${API_BASE}/v1/batches`, {
    method: 'POST',
    credentials: 'include',
    headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ documents, legal_basis: 'FRAUD_PREVENTION' }),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

async function listBatches(): Promise<{ batches: Batch[] }> {
  const res = await fetch(`${API_BASE}/v1/batches`, {
    credentials: 'include',
    headers: { Authorization: `Bearer ${API_KEY}` },
  })
  if (!res.ok) return { batches: [] }
  return res.json()
}

async function getBatchItems(id: string): Promise<BatchItem[]> {
  const res = await fetch(`${API_BASE}/v1/batches/${id}`, {
    credentials: 'include',
    headers: { Authorization: `Bearer ${API_KEY}` },
  })
  if (!res.ok) return []
  const data = await res.json()
  return data.items
}

function parseDocuments(text: string): Array<{ type: 'CPF' | 'CNPJ'; value: string }> {
  return text
    .split(/[\n,;]+/)
    .map((line) => line.trim().replace(/\D+/g, ''))
    .filter((digits) => digits.length === 11 || digits.length === 14)
    .map((digits) => ({
      type: digits.length === 11 ? ('CPF' as const) : ('CNPJ' as const),
      value: digits,
    }))
}

/**
 * Exporta via `fetch` com a mesma credencial usada no restante da página.
 * `window.open` não envia o header `Authorization` e, com sessão de usuário,
 * ainda precisaria de `tenantId` na query para o guard de tenant.
 */
async function exportBatch(id: string, format: 'csv' | 'json'): Promise<void> {
  const res = await fetch(`${API_BASE}/v1/batches/${id}/export?format=${format}`, {
    credentials: 'include',
    headers: { Authorization: `Bearer ${API_KEY}` },
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `batch-${id}.${format}`
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

const panelClassName =
  'rounded-3xl border border-border-button-default bg-background-primary-default text-text-primary shadow-xs'

export function BulkSearchPage({
  onNavigate: _onNavigate,
  user: _user,
}: {
  onNavigate?: (page: string) => void
  user?: SessionUser
}) {
  const [rawText, setRawText] = useState('')
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const queryClient = useQueryClient()
  const { add } = useAlerts()

  const batches = useQuery({
    queryKey: ['batches'],
    queryFn: listBatches,
    refetchInterval: 3_000,
  })

  const mutation = useMutation({
    mutationFn: (docs: Array<{ type: 'CPF' | 'CNPJ'; value: string }>) => createBatch(docs),
    onError: (error) => {
      add({
        variant: 'error',
        title: 'Falha ao processar lote',
        message: error instanceof Error ? error.message : 'Erro desconhecido',
      })
    },
    onSuccess: () => {
      setRawText('')
      void queryClient.invalidateQueries({ queryKey: ['batches'] })
    },
  })

  const handleFile = useCallback(
    async (file: File) => {
      setUploading(true)
      setUploadError(null)
      try {
        const text = await file.text()
        const docs = parseDocuments(text)
        if (docs.length === 0) {
          setUploadError('Nenhum CNPJ/CPF válido encontrado no arquivo')
        } else {
          mutation.mutate(docs)
        }
      } catch {
        setUploadError('Erro ao ler o arquivo')
      } finally {
        setUploading(false)
        if (fileRef.current) fileRef.current.value = ''
      }
    },
    [mutation],
  )

  const handleTextareaSubmit = () => {
    const docs = parseDocuments(rawText)
    if (docs.length > 0) mutation.mutate(docs)
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-title-2-semibold text-text-primary">Busca em lote</h1>
        <p className="text-body-regular text-text-secondary">
          Envie múltiplos CNPJs/CPFs via CSV ou colagem — processamento em background
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className={panelClassName}>
          <div className="p-5">
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                const file = e.dataTransfer.files[0]
                if (file) void handleFile(file)
              }}
              className="flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-border-button-default py-12 text-center transition-colors hover:border-border-button-hover hover:bg-background-secondary-hover"
              onClick={() => fileRef.current?.click()}
            >
              {uploading ? (
                <Spinner aria-label="Lendo arquivo" />
              ) : (
                <RiUploadCloud2Line className="mb-3 size-8 text-foreground-icon-quaternary" aria-hidden />
              )}
              <p className="text-body-medium text-text-primary">Arraste um arquivo CSV aqui</p>
              <Button
                variant="ghost"
                size="xs"
                aria-label="Selecionar arquivo CSV ou TXT"
                onClick={(event) => {
                  event.stopPropagation()
                  fileRef.current?.click()
                }}
                className="mt-1 h-auto whitespace-normal bg-transparent px-0 py-0 text-caption-1-regular text-text-secondary hover:bg-transparent hover:text-text-primary active:bg-transparent"
              >
                ou clique para selecionar (.csv, .txt — um CNPJ/CPF por linha)
              </Button>
              <input
                ref={fileRef}
                type="file"
                accept=".csv,.txt"
                className="hidden"
                tabIndex={-1}
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) void handleFile(file)
                }}
              />
            </div>
            {uploadError && (
              <p role="alert" className="mt-2 text-body-regular text-text-error-primary">
                {uploadError}
              </p>
            )}
          </div>
        </section>

        <section className={panelClassName}>
          <div className="p-5">
            <Textarea
              label="Ou cole os documentos (um por linha)"
              rows={6}
              resize="none"
              placeholder={'33986733000104\n52998224725\n11222333000181'}
              value={rawText}
              onChange={setRawText}
            />
            <div className="mt-3 flex items-center justify-between gap-3">
              <span className="text-caption-1-regular text-text-secondary">
                {parseDocuments(rawText).length} documento(s) válido(s)
              </span>
              <Button
                size="small"
                disabled={mutation.isPending || parseDocuments(rawText).length === 0}
                onClick={handleTextareaSubmit}
              >
                {mutation.isPending ? (
                  <Spinner size="sm" className="text-text-white" aria-label="Processando" />
                ) : (
                  'Processar'
                )}
              </Button>
            </div>
          </div>
        </section>
      </div>

      <div className="space-y-3">
        <h2 className="text-body-semibold text-text-primary">Lotes recentes</h2>
        {batches.isPending ? (
          <section className={panelClassName}>
            <div className="flex justify-center p-8">
              <Spinner aria-label="Carregando lotes" />
            </div>
          </section>
        ) : batches.data?.batches.length === 0 ? (
          <section className={panelClassName}>
            <div className="flex flex-col items-center py-8 text-center">
              <RiFileTextLine className="mb-2 size-6 text-foreground-icon-quaternary" aria-hidden />
              <p className="text-caption-1-regular text-text-secondary">Nenhum lote ainda</p>
            </div>
          </section>
        ) : (
          batches.data?.batches.map((batch) => <BatchRow key={batch.batch_id} batch={batch} />)
        )}
      </div>
    </div>
  )
}

function BatchRow({ batch }: { batch: Batch }) {
  const [expanded, setExpanded] = useState(false)
  const { add } = useAlerts()
  const detailsFade = useScrollFade()

  const handleExport = (format: 'csv' | 'json') => {
    void exportBatch(batch.batch_id, format).catch((error: unknown) => {
      add({
        variant: 'error',
        title: 'Falha ao exportar lote',
        message: error instanceof Error ? error.message : 'Erro desconhecido',
      })
    })
  }
  const items = useQuery({
    queryKey: ['batch-items', batch.batch_id],
    queryFn: () => getBatchItems(batch.batch_id),
    enabled: expanded,
  })

  const progress =
    batch.total_items > 0 ? Math.round(((batch.completed + batch.failed) / batch.total_items) * 100) : 0

  return (
    <section className={panelClassName}>
      <div className="p-4">
        <div className="flex items-center justify-between gap-4">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <div className="flex-1">
              <div className="flex items-center gap-2">
                <span dir="ltr" className="font-mono text-caption-1-regular text-text-secondary">
                  {batch.batch_id.slice(0, 8)}…
                </span>
                <Badge
                  className={cx(
                    batch.status === 'completed'
                      ? 'bg-notification-success-background text-notification-success-foreground'
                      : batch.status === 'queued'
                        ? 'bg-background-secondary-default text-text-secondary'
                        : 'bg-notification-information-background text-notification-information-foreground',
                  )}
                >
                  {batch.status}
                </Badge>
                <span className="text-caption-1-regular text-text-secondary">
                  {batch.completed}/{batch.total_items} ok
                  {batch.failed > 0 && `, ${batch.failed} falhas`}
                </span>
              </div>
              <div className="mt-2 h-1 overflow-hidden rounded-full bg-background-tertiary-default">
                <div
                  className={cx(
                    'h-full rounded-full transition-all',
                    batch.failed > 0
                      ? 'bg-notification-error-foreground'
                      : 'bg-notification-success-foreground',
                  )}
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Button
              size="small"
              variant="secondary"
              aria-expanded={expanded}
              onClick={() => {
                setExpanded(!expanded)
                detailsFade.reset()
              }}
            >
              {expanded ? 'Ocultar' : 'Detalhes'}
            </Button>
            {batch.status === 'completed' && (
              <>
                <Button
                  size="small"
                  variant="ghost"
                  leadingIcon={RiDownloadLine}
                  onClick={() => handleExport('csv')}
                >
                  CSV
                </Button>
                <Button
                  size="small"
                  variant="ghost"
                  leadingIcon={RiDownloadLine}
                  onClick={() => handleExport('json')}
                >
                  JSON
                </Button>
              </>
            )}
          </div>
        </div>

        {expanded && (
          <div className="relative mt-4">
            <div
              className="max-h-64 overflow-auto rounded-lg border border-border-table"
              onScroll={detailsFade.onScroll}
            >
              {items.isPending ? (
                <div className="flex justify-center p-4">
                  <Spinner aria-label="Carregando itens do lote" />
                </div>
              ) : (
                <Table aria-label="Itens do lote" size="sm">
                  <TableHeader>
                    <TableColumn isRowHeader>#</TableColumn>
                    <TableColumn>Tipo</TableColumn>
                    <TableColumn>Status</TableColumn>
                    <TableColumn>Veredito</TableColumn>
                    <TableColumn>Conf.</TableColumn>
                  </TableHeader>
                  <TableBody>
                    {(items.data ?? []).map((item) => (
                      <TableRow key={item.position}>
                        <TableCell className="font-mono">{item.position + 1}</TableCell>
                        <TableCell>{item.doc_type}</TableCell>
                        <TableCell>
                          {item.status === 'completed' ? (
                            <RiCheckboxCircleLine
                              className="size-3 text-notification-success-foreground"
                              aria-label="Concluído"
                            />
                          ) : item.status === 'failed' ? (
                            <RiCloseCircleLine
                              className="size-3 text-notification-error-foreground"
                              aria-label="Falhou"
                            />
                          ) : (
                            <Spinner size="xs" aria-label="Processando" />
                          )}
                        </TableCell>
                        <TableCell>
                          {item.verdict && (
                            <Badge
                              className={cx(
                                item.verdict === 'CONFIRMED_COMMERCIAL'
                                  ? 'bg-notification-success-background text-notification-success-foreground'
                                  : item.verdict === 'NOT_FOUND' || item.verdict === 'INCONSISTENT'
                                    ? 'bg-notification-error-background text-notification-error-foreground'
                                    : 'bg-background-secondary-default text-text-secondary',
                              )}
                            >
                              {item.verdict.replace(/_/g, ' ').toLowerCase()}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="font-mono">
                          {item.confidence !== null ? `${(item.confidence * 100).toFixed(0)}%` : '—'}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
            <ScrollFade progress={detailsFade.progress} />
          </div>
        )}
      </div>
    </section>
  )
}
