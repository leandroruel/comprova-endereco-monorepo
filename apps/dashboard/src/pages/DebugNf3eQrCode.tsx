import { useCallback, useRef, useState } from 'react'
import { RiFileTextLine, RiPlayLine, RiUploadCloud2Line } from '@remixicon/react'
import {
  debugNf3eQrCode,
  type DebugAddressDto,
  type DebugAnalysisDto,
  type DebugNf3eQrCodeResponse,
} from '@/api/client'
import { ExecutionTrace, TraceMetricsCard } from '@/components/trace'
import type { SessionUser } from '@/api/auth'
import { Badge } from '@/components/base/badges/badge'
import { Button } from '@/components/base/buttons/button'
import { Spinner } from '@/components/base/spinner/spinner'
import { cx } from '@/utils/cx'

const ACCEPTED_TYPES = ['application/pdf', 'image/jpeg', 'image/png']

const FIELD_LABELS: Record<Exclude<keyof DebugAddressDto, 'raw'>, string> = {
  logradouro: 'Logradouro',
  numero: 'Número',
  complemento: 'Complemento',
  bairro: 'Bairro',
  cidade: 'Cidade',
  uf: 'UF',
  cep: 'CEP',
}

const panelClassName =
  'rounded-3xl border border-border-button-default bg-background-primary-default text-text-primary shadow-xs'
const panelHeaderClassName = 'flex flex-col space-y-1.5 p-6'
const panelTitleClassName = 'flex items-center gap-2 text-body-semibold text-text-primary'
const fieldLabelClassName = 'text-caption-2-medium uppercase text-text-secondary'

function DocumentPanel({ analysis }: { readonly analysis: DebugAnalysisDto }) {
  const statusColor = (status: string): string => {
    switch (status) {
      case 'completed':
      case 'analyzed':
      case 'extracted':
        return 'border-transparent bg-notification-success-background text-notification-success-foreground'
      case 'not_extracted':
        return 'border-border-button-default bg-background-secondary-default text-text-secondary'
      case 'inconclusive':
        return 'border-transparent bg-notification-information-background text-notification-information-foreground'
      case 'unsupported':
      case 'failed':
        return 'border-transparent bg-notification-error-background text-notification-error-foreground'
      default:
        return 'border-border-button-default bg-background-secondary-default text-text-secondary'
    }
  }

  const address = analysis.address.value

  // A proveniência só existe a partir do contrato v4 e apenas quando o
  // Document Intelligence está configurado. Sem ela, `local` é válido quando a
  // extração local rodou e não achou texto (`NO_TEXT_LAYER`) ou quando a análise
  // completou e o texto local foi a base. Resultados que retornam antes de
  // qualquer provedor de texto (PDF inválido, criptografado, páginas demais)
  // mostram `—`.
  const localTextRan =
    analysis.errorCodes.includes('NO_TEXT_LAYER') || analysis.limitations.includes('NO_TEXT_LAYER')
  const textSource =
    analysis.provenance?.provider ?? (analysis.status === 'completed' || localTextRan ? 'local' : '—')

  return (
    <section className={panelClassName}>
      <div className={panelHeaderClassName}>
        <h2 className={panelTitleClassName}>
          <RiFileTextLine className="size-4 text-foreground-icon-secondary" aria-hidden />
          Documento analisado
        </h2>
      </div>
      <div className="space-y-3 p-6 pt-0">
        <div className="grid grid-cols-2 gap-4 text-caption-1-regular">
          <div>
            <p className={fieldLabelClassName}>Status da análise</p>
            <Badge className={statusColor(analysis.status)}>{analysis.status}</Badge>
          </div>
          <div>
            <p className={fieldLabelClassName}>Status do documento</p>
            <Badge className={statusColor(analysis.document.status)}>{analysis.document.status}</Badge>
          </div>
          <div>
            <p className={fieldLabelClassName}>Tipo</p>
            <span className="font-mono text-text-primary">{analysis.document.kind}</span>
          </div>
          <div>
            <p className={fieldLabelClassName}>Vencimento / emissão</p>
            <span className="font-mono text-text-primary">{analysis.document.issuedRaw ?? '—'}</span>
          </div>
          <div>
            <p className={fieldLabelClassName}>Fonte do texto</p>
            <span className="font-mono text-text-primary">
              {textSource}
              {analysis.provenance?.fallback === true ? ' (fallback)' : ''}
              {analysis.provenance?.pages !== undefined ? ` · ${analysis.provenance.pages}p` : ''}
            </span>
          </div>
        </div>

        <div>
          <p className={fieldLabelClassName}>Titular</p>
          {analysis.holder.value !== null ? (
            <div className="space-y-0.5">
              <p className="text-body-medium text-text-primary">{analysis.holder.value.name ?? '—'}</p>
              {analysis.holder.value.raw.length > 0 && (
                <p className="font-mono text-caption-2-regular text-text-secondary">
                  {analysis.holder.value.raw}
                </p>
              )}
            </div>
          ) : (
            <Badge className={statusColor(analysis.holder.status)}>{analysis.holder.status}</Badge>
          )}
        </div>

        <div>
          <p className={fieldLabelClassName}>Endereço</p>
          {address !== null ? (
            <div className="space-y-1">
              <div className="grid grid-cols-2 gap-2 text-caption-1-regular sm:grid-cols-3">
                {(Object.keys(FIELD_LABELS) as Array<keyof typeof FIELD_LABELS>).map((field) => (
                  <div key={field}>
                    <p className="text-caption-2-regular text-text-secondary">{FIELD_LABELS[field]}</p>
                    <span className="font-mono text-text-primary">{address[field] ?? '—'}</span>
                  </div>
                ))}
              </div>
              {address.raw.length > 0 && (
                <p className="font-mono text-caption-2-regular text-text-secondary">raw: {address.raw}</p>
              )}
            </div>
          ) : (
            <Badge className={statusColor(analysis.address.status)}>{analysis.address.status}</Badge>
          )}
        </div>

        {analysis.limitations.length > 0 && (
          <div>
            <p className={fieldLabelClassName}>Limitações</p>
            <div className="flex flex-wrap gap-1">
              {analysis.limitations.map((limitation) => (
                <Badge key={limitation} className="text-caption-2-semibold">
                  {limitation}
                </Badge>
              ))}
            </div>
          </div>
        )}

        {analysis.errorCodes.length > 0 && (
          <div>
            <p className={fieldLabelClassName}>Códigos de erro</p>
            <div className="flex flex-wrap gap-1">
              {analysis.errorCodes.map((code) => (
                <Badge
                  key={code}
                  className="bg-notification-error-background text-caption-2-semibold text-notification-error-foreground"
                >
                  {code}
                </Badge>
              ))}
            </div>
          </div>
        )}

        <div>
          <p className={fieldLabelClassName}>Analisado em</p>
          <span dir="ltr" className="font-mono text-caption-2-regular text-text-primary">
            {analysis.analyzedAt}
          </span>
        </div>
      </div>
    </section>
  )
}

function ReferencePanel({ reference }: { readonly reference: DebugNf3eQrCodeResponse['reference'] }) {
  if (reference === null) {
    return (
      <section className={panelClassName}>
        <div className={panelHeaderClassName}>
          <h2 className={panelTitleClassName}>
            <RiFileTextLine className="size-4 text-foreground-icon-secondary" aria-hidden />
            Referência fiscal extraída
          </h2>
        </div>
        <div className="p-6 pt-0">
          <p className="text-body-regular text-text-secondary">
            Nenhuma referência fiscal extraída deste artefato.
          </p>
        </div>
      </section>
    )
  }

  const statusColor = (status: string): string => {
    switch (status) {
      case 'found':
        return 'border-transparent bg-notification-success-background text-notification-success-foreground'
      case 'not_found':
        return 'border-transparent bg-notification-error-background text-notification-error-foreground'
      case 'unsupported':
        return 'border-border-button-default bg-background-secondary-default text-text-secondary'
      case 'inconclusive':
        return 'border-transparent bg-notification-information-background text-notification-information-foreground'
      default:
        return 'border-border-button-default bg-background-secondary-default text-text-secondary'
    }
  }

  return (
    <section className={panelClassName}>
      <div className={panelHeaderClassName}>
        <h2 className={panelTitleClassName}>
          <RiFileTextLine className="size-4 text-foreground-icon-secondary" aria-hidden />
          Referência fiscal extraída
        </h2>
      </div>
      <div className="space-y-3 p-6 pt-0">
        <div className="grid grid-cols-2 gap-4 text-caption-1-regular">
          <div>
            <p className={fieldLabelClassName}>Status</p>
            <Badge className={statusColor(reference.status)}>{reference.status}</Badge>
          </div>
          <div>
            <p className={fieldLabelClassName}>Método</p>
            <span className="font-mono text-text-primary">{reference.method}</span>
          </div>
          <div>
            <p className={fieldLabelClassName}>Fonte</p>
            <span className="font-mono text-text-primary">{reference.source ?? '—'}</span>
          </div>
          <div>
            <p className={fieldLabelClassName}>Autorizador</p>
            <span className="font-mono text-text-primary">{reference.issuer ?? '—'}</span>
          </div>
          <div>
            <p className={fieldLabelClassName}>UF</p>
            <span className="font-mono text-text-primary">{reference.uf ?? '—'}</span>
          </div>
          <div>
            <p className={fieldLabelClassName}>Document ID</p>
            <span dir="ltr" className="font-mono text-text-primary">
              {reference.documentId ?? '—'}
            </span>
          </div>
        </div>
        {reference.url && (
          <div>
            <p className={fieldLabelClassName}>URL do QR</p>
            <span dir="ltr" className="break-all font-mono text-caption-2-regular text-text-secondary">
              {reference.url}
            </span>
          </div>
        )}
        {reference.limitations.length > 0 && (
          <div>
            <p className={fieldLabelClassName}>Limitações</p>
            <div className="flex flex-wrap gap-1">
              {reference.limitations.map((limitation) => (
                <Badge key={limitation} className="text-caption-2-semibold">
                  {limitation}
                </Badge>
              ))}
            </div>
          </div>
        )}
        {reference.errorCodes.length > 0 && (
          <div>
            <p className={fieldLabelClassName}>Códigos de erro</p>
            <div className="flex flex-wrap gap-1">
              {reference.errorCodes.map((code) => (
                <Badge
                  key={code}
                  className="bg-notification-error-background text-caption-2-semibold text-notification-error-foreground"
                >
                  {code}
                </Badge>
              ))}
            </div>
          </div>
        )}
        {reference.fingerprint && (
          <div>
            <p className={fieldLabelClassName}>Fingerprint</p>
            <span dir="ltr" className="truncate font-mono text-caption-2-regular text-text-primary">
              {reference.fingerprint}
            </span>
          </div>
        )}
      </div>
    </section>
  )
}

export function DebugNf3eQrCodePage({
  onNavigate: _onNavigate,
  user: _user,
}: {
  onNavigate?: (page: string) => void
  user?: SessionUser
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [uploading, setUploading] = useState(false)
  const [response, setResponse] = useState<DebugNf3eQrCodeResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [elapsedMs, setElapsedMs] = useState<number | null>(null)

  const handleFile = useCallback((selectedFile: File | null) => {
    setFile(selectedFile)
    setError(null)
    setResponse(null)
    setElapsedMs(null)
  }, [])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!file) return
    setUploading(true)
    setError(null)
    setResponse(null)
    setElapsedMs(null)
    const startedAt = performance.now()
    try {
      const result = await debugNf3eQrCode(file)
      setElapsedMs(Math.round(performance.now() - startedAt))
      setResponse(result)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro desconhecido ao processar o documento')
    } finally {
      setUploading(false)
    }
  }

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    const dropped = e.dataTransfer.files[0]
    if (dropped) handleFile(dropped)
  }

  const isAccepted = (f: File | null): boolean => f !== null && ACCEPTED_TYPES.includes(f.type)

  return (
    <div className="mx-auto w-full max-w-7xl space-y-6">
      <div>
        <h1 className="text-title-2-semibold text-text-primary">QRCode NF3e debugger</h1>
        <p className="text-body-regular text-text-secondary">
          Envie um comprovante (PDF, JPEG ou PNG) e acompanhe cada passo da extração da referência fiscal
        </p>
      </div>

      <section className={panelClassName}>
        <div className="p-6">
          <div
            role="button"
            tabIndex={0}
            aria-label="Selecionar documento para análise"
            onDragOver={(e) => e.preventDefault()}
            onDragLeave={(e) => e.preventDefault()}
            onDrop={handleDrop}
            className={cx(
              'flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed py-12 text-center outline-none transition-colors focus-visible:ring-2 focus-visible:ring-border-focus-ring',
              isAccepted(file)
                ? 'border-border-button-active bg-background-secondary-default hover:border-border-button-hover'
                : 'border-border-button-default hover:border-border-button-hover hover:bg-background-secondary-hover',
            )}
            onClick={() => fileRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                fileRef.current?.click()
              }
            }}
          >
            {uploading ? (
              <div className="mb-3">
                <Spinner size="lg" aria-label="Processando documento" />
              </div>
            ) : (
              <RiUploadCloud2Line className="mb-3 size-8 text-foreground-icon-quaternary" aria-hidden />
            )}
            <p className="text-body-medium text-text-primary">
              {uploading ? 'Processando…' : 'Arraste um documento aqui'}
            </p>
            <p className="mt-1 text-caption-1-regular text-text-secondary">
              {isAccepted(file) ? file?.name : 'ou clique para selecionar (.pdf, .jpg, .png)'}
            </p>
            <input
              ref={fileRef}
              type="file"
              accept={ACCEPTED_TYPES.join(',')}
              className="hidden"
              tabIndex={-1}
              onChange={(e) => {
                const selected = e.target.files?.[0] ?? null
                handleFile(selected)
              }}
            />
            {!isAccepted(file) && file && (
              <p role="alert" className="mt-2 text-body-regular text-text-error-primary">
                Tipo não suportado: {file.type}. Envie PDF, JPEG ou PNG.
              </p>
            )}
          </div>
          <div className="mt-4 flex items-center gap-3">
            <Button
              aria-label="Analisar documento"
              leadingIcon={uploading ? RiPlayLine : undefined}
              disabled={uploading || !file || !isAccepted(file)}
              onClick={handleSubmit}
            >
              {uploading ? undefined : 'Analisar documento'}
            </Button>
            {error && (
              <span role="alert" className="flex-1 text-body-regular text-text-error-primary">
                {error}
              </span>
            )}
          </div>
        </div>
      </section>

      {uploading && <ExecutionTrace events={[]} loading />}

      {response && (
        <>
          {response.analysis ? (
            <DocumentPanel analysis={response.analysis} />
          ) : (
            <section className={panelClassName}>
              <div className={panelHeaderClassName}>
                <h2 className={panelTitleClassName}>
                  <RiFileTextLine className="size-4 text-foreground-icon-secondary" aria-hidden />
                  Documento analisado
                </h2>
              </div>
              <div className="p-6 pt-0">
                <p className="text-body-regular text-text-secondary">
                  A análise completa não está disponível nesta resposta. O trace abaixo continua válido;
                  reinicie a API para carregar o contrato atual do analyzer.
                </p>
              </div>
            </section>
          )}
          <ReferencePanel reference={response.reference} />

          <ExecutionTrace events={response.events} elapsedMs={elapsedMs ?? undefined} />

          {response.events.length > 0 ? (
            <TraceMetricsCard
              events={response.events}
              elapsedMs={elapsedMs ?? undefined}
              provenance={response.analysis?.provenance ?? undefined}
            />
          ) : null}
        </>
      )}
    </div>
  )
}
