import { useEffect, useMemo } from 'react'
import { useLazyLoadQuery } from 'react-relay'
import { RiFileSearchLine as FileSearch } from '@remixicon/react'
import { ValidationsListQuery } from '@/relay/queries/ValidationsListQuery'
import type { ValidationsListQuery as ValidationsListQueryOperation } from '@/relay/__generated__/ValidationsListQuery.graphql'
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui'
import {
  holderProcessingLabel,
  holderRequestUiBadge,
  validationUiBadge,
} from '@/pages/validations-state'
import { nextOffsetFromPageInfo, offsetToCursorArgs, prevOffsetFromPageInfo } from '@/lib/relay-cursor'
import { RelayQueryBoundary } from '@/relay/relay-query-boundary'

const PAGE_SIZE = 20

const formatDate = (value: string | null | undefined): string => {
  if (value === null || value === undefined) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(date)
}

interface ValidationsPageProps {
  activeOrgId: string | null
  onSelectValidation: (validationId: string) => void
  offset: number
  setOffset: (offset: number) => void
}

interface ValidationListItem {
  readonly validation_id: string
  readonly status: string
  readonly verdict: string | null | undefined
  readonly score: number | null | undefined
  readonly confidence: number | null | undefined
  readonly has_customer_document: boolean
  readonly document_processing: boolean
  readonly holder_external_reference: string | null | undefined
  readonly consent_granted: boolean
  readonly holder_request_id: string | null | undefined
  readonly holder_request_state: string | null | undefined
  readonly holder_request_created_at: string | null | undefined
  readonly holder_request_expires_at: string | null | undefined
  readonly holder_consent_accepted_at: string | null | undefined
  readonly holder_documents_received: boolean
  readonly holder_document_processing_state: string | null | undefined
  readonly holder_document_issued_at: string | null | undefined
  readonly holder_document_received_at: string | null | undefined
  readonly holder_document_verified_at: string | null | undefined
  readonly holder_document_expires_at: string | null | undefined
  readonly created_at: string
  readonly expires_at: string
}

const LoadingState = () => (
  <div className="flex min-h-[50vh] items-center justify-center">
    <Spinner className="mr-2" />
    <span className="text-sm text-muted-foreground">Carregando validações…</span>
  </div>
)

const ErrorState = ({ onRetry }: { onRetry: () => void }) => (
  <div className="max-w-md mx-auto">
    <Card>
      <CardContent className="text-center p-10">
        <p className="text-sm text-destructive">Erro ao carregar validações</p>
        <Button className="mt-4" onClick={onRetry}>
          Tentar novamente
        </Button>
      </CardContent>
    </Card>
  </div>
)

const EmptyState = () => (
  <p className="text-sm text-muted-foreground text-center py-8">
    Nenhuma validação encontrada para esta organização.
  </p>
)

interface ValidationsTableProps {
  readonly validations: readonly ValidationListItem[]
  readonly total: number
  readonly pageInfo: { hasNextPage: boolean; hasPreviousPage: boolean; startCursor: string | null | undefined; endCursor: string | null | undefined }
  readonly offset: number
  readonly onSelectValidation: (validationId: string) => void
  readonly setOffset: (offset: number) => void
}

function ValidationsTable({
  validations,
  total,
  pageInfo,
  offset,
  onSelectValidation,
  setOffset,
}: ValidationsTableProps) {
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))

  const nextOffset = useMemo(() => nextOffsetFromPageInfo(pageInfo), [pageInfo])
  const prevOffset = useMemo(() => prevOffsetFromPageInfo(pageInfo), [pageInfo])

  return (
    <>
      <Table aria-label="Validações da organização">
        <TableHeader>
          <TableHead>Solicitada em</TableHead>
          <TableHead isRowHeader>Validação</TableHead>
          <TableHead>Holder</TableHead>
          <TableHead>Solicitação</TableHead>
          <TableHead>Consentimento</TableHead>
          <TableHead>Documentos</TableHead>
          <TableHead>Processamento</TableHead>
          <TableHead>Resultado</TableHead>
        </TableHeader>
        <TableBody>
          {validations.map((validation) => {
            const badge = validationUiBadge({
              status: validation.status as never,
              verdict: (validation.verdict ?? null) as never,
              hasCustomerDocument: validation.has_customer_document,
              progressStatus: validation.document_processing ? 'in_progress' : null,
            })
            const holderBadge = holderRequestUiBadge({
              requestState: validation.holder_request_state as never,
              consentGranted: validation.consent_granted,
              documentsReceived: validation.holder_documents_received,
              documentProcessingState: validation.holder_document_processing_state as never,
            })
            return (
              <TableRow key={validation.validation_id}>
                <TableCell>
                  <span className="text-sm text-muted-foreground">
                    {formatDate(validation.created_at)}
                  </span>
                </TableCell>
                <TableCell>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => onSelectValidation(validation.validation_id)}
                    className="font-mono text-xs text-foreground underline-offset-2 hover:underline"
                  >
                    <bdi dir="ltr">{validation.validation_id.slice(0, 8)}…</bdi>
                  </Button>
                </TableCell>
                <TableCell>
                  <span className="text-sm text-muted-foreground">
                    {validation.holder_external_reference ?? '—'}
                  </span>
                </TableCell>
                <TableCell>
                  <div className="space-y-1">
                    <Badge variant={holderBadge.variant}>{holderBadge.label}</Badge>
                    <p className="text-[11px] text-muted-foreground">
                      Criada {formatDate(validation.holder_request_created_at)}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      Expira {formatDate(validation.holder_request_expires_at)}
                    </p>
                  </div>
                </TableCell>
                <TableCell>
                  <div className="space-y-1">
                    <Badge variant={validation.consent_granted ? 'success' : 'secondary'}>
                      {validation.consent_granted ? 'Registrado' : 'Pendente'}
                    </Badge>
                    {validation.holder_consent_accepted_at !== null ? (
                      <p className="text-[11px] text-muted-foreground">
                        {formatDate(validation.holder_consent_accepted_at)}
                      </p>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell>
                  <div className="space-y-1">
                    <Badge variant={validation.holder_documents_received ? 'info' : 'secondary'}>
                      {validation.holder_documents_received ? 'Recebido' : 'Aguardando'}
                    </Badge>
                    {validation.holder_document_issued_at !== null ? (
                      <p className="text-[11px] text-muted-foreground">
                        Emitido {formatDate(validation.holder_document_issued_at)}
                      </p>
                    ) : null}
                    {validation.holder_document_received_at !== null ? (
                      <p className="text-[11px] text-muted-foreground">
                        Recebido {formatDate(validation.holder_document_received_at)}
                      </p>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell>
                  <span className="text-sm text-muted-foreground">
                    {holderProcessingLabel(validation.holder_document_processing_state as never)}
                  </span>
                  {validation.holder_document_verified_at !== null ? (
                    <p className="text-[11px] text-muted-foreground">
                      Verificado {formatDate(validation.holder_document_verified_at)}
                    </p>
                  ) : null}
                  {validation.holder_document_expires_at !== null ? (
                    <p className="text-[11px] text-muted-foreground">
                      Expira {formatDate(validation.holder_document_expires_at)}
                    </p>
                  ) : null}
                </TableCell>
                <TableCell>
                  <Badge variant={badge.variant}>{badge.label}</Badge>
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>

      {/* O paginador permanece visível quando há offset > 0, mesmo com
      pageCount = 1, para permitir voltar à página 1 após excluir todos os
      itens da página atual. */}
      {pageCount > 1 || offset > 0 ? (
        <div className="mt-4 flex items-center justify-between">
          <Button
            variant="outline"
            size="sm"
            disabled={prevOffset === null}
            onClick={() => prevOffset !== null && setOffset(prevOffset)}
          >
            Anterior
          </Button>
          <span className="text-xs text-muted-foreground">
            {offset + 1}–{Math.min(offset + PAGE_SIZE, total)} de {total}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={nextOffset === null}
            onClick={() => nextOffset !== null && setOffset(nextOffset)}
          >
            Próxima
          </Button>
        </div>
      ) : null}
    </>
  )
}

/**
 * Listagem paginada de validações da organização ativa (Relay Connection).
 *
 * O `tenantId` é contexto de consulta: a autorização é da sessão validada por
 * membership no backend (`requireSessionOrM2MVerify`), nunca do browser.
 *
 * A paginação usa cursores opacos (`first`/`after`). O componente recebe
 * `offset` do pai (`App`) e converte internamente para cursor. A navegação
 * anterior/próxima atualiza o offset via callback do pai.
 */
export function ValidationsPage({
  activeOrgId,
  onSelectValidation,
  offset,
  setOffset,
}: ValidationsPageProps) {
  const { first, after } = useMemo(() => offsetToCursorArgs(offset, PAGE_SIZE), [offset])

  const data = useLazyLoadQuery<ValidationsListQueryOperation>(ValidationsListQuery, {
    tenantId: activeOrgId!,
    first,
    after,
  })

  const connection = data.validations
  const edges = connection.edges
  const total = connection.totalCount
  const pageInfo = connection.pageInfo

  // Converte edges para o formato esperado pela tabela (mesmo shape do REST)
  const validations = useMemo((): ValidationListItem[] => {
    return edges.map((edge) => ({
      validation_id: edge.node.id,
      status: edge.node.status,
      verdict: edge.node.verdict,
      score: edge.node.score,
      confidence: edge.node.confidence,
      has_customer_document: edge.node.hasCustomerDocument,
      document_processing: edge.node.documentProcessing,
      holder_external_reference: edge.node.holderExternalReference,
      consent_granted: edge.node.consentGranted,
      holder_request_id: edge.node.holderRequestId,
      holder_request_state: edge.node.holderRequestState,
      holder_request_created_at: edge.node.holderRequestCreatedAt,
      holder_request_expires_at: edge.node.holderRequestExpiresAt,
      holder_consent_accepted_at: edge.node.holderConsentAcceptedAt,
      holder_documents_received: edge.node.holderDocumentsReceived,
      holder_document_processing_state: edge.node.holderDocumentProcessingState,
      holder_document_issued_at: edge.node.holderDocumentIssuedAt,
      holder_document_received_at: edge.node.holderDocumentReceivedAt,
      holder_document_verified_at: edge.node.holderDocumentVerifiedAt,
      holder_document_expires_at: edge.node.holderDocumentExpiresAt,
      created_at: edge.node.createdAt,
      expires_at: edge.node.expiresAt,
    }))
  }, [edges])

  // Item 7.3: se o offset ficou além do total após atualização/exclusão,
  // retrocede para a última página válida em vez de mostrar página vazia.
  useEffect(() => {
    if (!activeOrgId || data === undefined) return
    if (total === 0 && offset > 0) {
      setOffset(0)
    } else if (offset > 0 && offset >= total && total > 0) {
      const lastPageOffset = Math.max(0, Math.ceil(total / PAGE_SIZE) * PAGE_SIZE - PAGE_SIZE)
      setOffset(lastPageOffset)
    }
  }, [activeOrgId, offset, total, data, setOffset])

  if (!activeOrgId) {
    return (
      <div className="max-w-md mx-auto">
        <Card>
          <CardContent className="text-center p-10">
            <p className="text-sm text-muted-foreground">
              Selecione uma organização no menu lateral para visualizar as validações.
            </p>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <RelayQueryBoundary fallback={<LoadingState />} errorFallback={<ErrorState onRetry={() => window.location.reload()} />}>
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-semibold">Validações</h1>
          <p className="text-sm text-muted-foreground">
            Acompanhe as comprovações de endereço da organização e seus resultados.
          </p>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FileSearch className="h-4 w-4" /> Comprovações
            </CardTitle>
            <CardDescription>
              {total} validação(ões) · página {Math.floor(offset / PAGE_SIZE) + 1} de {Math.max(1, Math.ceil(total / PAGE_SIZE))}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {validations.length === 0 ? (
              <EmptyState />
            ) : (
              <ValidationsTable
                validations={validations}
                total={total}
                pageInfo={pageInfo}
                offset={offset}
                onSelectValidation={onSelectValidation}
                setOffset={setOffset}
              />
            )}
          </CardContent>
        </Card>
      </div>
    </RelayQueryBoundary>
  )
}
