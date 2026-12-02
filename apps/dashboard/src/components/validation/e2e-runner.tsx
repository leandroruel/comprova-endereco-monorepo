import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { RiFileUploadLine, RiSearchLine } from '@remixicon/react'
import {
  createValidation,
  getAddressByCep,
  getValidation,
  uploadEvidence,
  type AddressInput,
  type CepAddressLookup,
  type ValidationDto,
  type ValidationProgressDto,
} from '@/api/client'
import { Alert } from '@/components/base/alert/alert'
import { Button } from '@/components/base/buttons/button'
import { Input } from '@/components/base/input/input'
import { Spinner } from '@/components/base/spinner/spinner'
import { ValidationCard } from '@/components/validation-card'
import { ValidationProgress } from '@/components/validation/validation-progress'
import { useConsole } from '@/components/console/console-context'

/**
 * Vertical slice: executar UMA validação real de ponta a ponta pelo dashboard.
 *
 *   CNPJ/CPF + comprovante (PDF/imagem com QR NF3e)
 *     → POST /validations (mode 'fast' — 'auto'/'deep' exigem VLM_ENABLED,
 *       e a reavaliação do tick fiscal roda o deep enrichment de qualquer forma)
 *     → POST /validations/:id/evidence (upload do artefato)
 *     → polling GET /validations/:id até o resultado estabilizar
 *
 * A referência NF3e não é digitada: ela é extraída do QR do próprio comprovante
 * pelo backend (F1.2) e consultada pelo worker (F2.2b) — o browser nunca envia
 * dados fiscais como se fossem confiáveis.
 *
 * O polling não para no primeiro `completed`: o fast path conclui antes de o
 * worker processar o comprovante. Ele para quando as evidências chegaram E o
 * resultado parou de mudar entre duas leituras E não há reavaliação fiscal
 * pendente — `fiscal_reference = found` exige `fiscal_reassessment = completed`
 * (estado durável: o tick fiscal materializa a consulta ANTES de reavaliar, e
 * só `completed` garante que o veredito já reflete a evidência fiscal) — ou no
 * teto de tempo. Comprovante sem QR (`fiscal_reference` ≠ found) conclui
 * normalmente, sem esperar uma consulta que não vai acontecer.
 */

/** Teto de acompanhamento: uma validação `partial` pode não estabilizar nunca. */
const MAX_WATCH_MS = 120_000
const POLL_INTERVAL_MS = 2_000

/**
 * Estado inicial real do fluxo: o upload acabou de ser aceito e o worker ainda
 * não devolveu a primeira leitura. Não é uma animação — assim que o GET traz
 * `progress`, esta representação é substituída pelo estado durável.
 */
const INITIAL_PROGRESS: ValidationProgressDto = {
  status: 'in_progress',
  steps: [
    { stage: 'reading_document', status: 'in_progress' },
    { stage: 'reading_qr', status: 'pending' },
    { stage: 'consulting_provider', status: 'pending' },
    { stage: 'verifying_authenticity', status: 'pending' },
    { stage: 'comparing_evidence', status: 'pending' },
  ],
}

const evidenceArrived = (v: ValidationDto): boolean =>
  v.evidence_verification != null || v.fiscal_verification != null

/** Reavaliação fiscal esperada e ainda não concluída (estado durável do GET). */
const fiscalPending = (v: ValidationDto): boolean =>
  v.fiscal_reference === 'found' && v.fiscal_reassessment !== 'completed'

/**
 * Estados terminais da validação: quando o backend já concluiu a validação
 * (`completed`) ou ela falhou/expirou, não há mais motivo para continuar o
 * polling. `completed` inclui vereditos definitivos como
 * `INSUFFICIENT_EVIDENCE`.
 */
const hardTerminal = (v: ValidationDto): boolean =>
  v.status === 'completed' || v.status === 'failed' || v.status === 'expired'

const snapshotOf = (v: ValidationDto): string =>
  JSON.stringify([
    v.status,
    v.verdict,
    v.score,
    v.confidence,
    v.evidence_summary,
    v.evidence_verification != null,
    v.fiscal_verification != null,
  ])

/**
 * Campos do endereço capturados no dashboard quando o documento é um CPF.
 * `bairro` é opcional; os demais são exigidos pelo fluxo do CNEFE
 * (`logradouro`, `numero`, `municipio`, `uf` e `cep`).
 */
interface AddressForm {
  readonly logradouro: string
  readonly numero: string
  readonly bairro: string
  readonly municipio: string
  readonly uf: string
  readonly cep: string
}

const emptyAddress: AddressForm = {
  logradouro: '',
  numero: '',
  bairro: '',
  municipio: '',
  uf: '',
  cep: '',
}

/** Rótulos exibidos quando o CPF ainda não tem endereço completo. */
const ADDRESS_FIELD_LABELS: Readonly<Record<keyof AddressForm, string>> = {
  logradouro: 'Logradouro',
  numero: 'Número',
  bairro: 'Bairro',
  municipio: 'Município',
  uf: 'UF',
  cep: 'CEP',
}

const isCpfDocument = (document: string): boolean => document.replace(/\D+/g, '').length === 11

export interface E2eRunnerDeps {
  readonly create?: (document: string, address?: AddressInput | null) => Promise<ValidationDto>
  readonly upload?: (validationId: string, file: File) => Promise<unknown>
  readonly poll?: (validationId: string) => Promise<ValidationDto>
  readonly lookupCep?: (cep: string, signal?: AbortSignal) => Promise<CepAddressLookup | null>
  /** Intervalo de polling; testes usam valores curtos. */
  readonly pollIntervalMs?: number
}

/**
 * Executa o fluxo de validação de ponta a ponta pelo dashboard.
 *
 * Para CPF, exige o endereço informado pelo usuário antes de habilitar o envio;
 * para CNPJ, o endereço continua vindo do snapshot da Receita Federal no backend.
 */
export function E2eRunner({ deps }: { deps?: E2eRunnerDeps }) {
  const queryClient = useQueryClient()
  const create =
    deps?.create ?? ((document: string, address?: AddressInput | null) => createValidation(document, address))
  const upload = deps?.upload ?? uploadEvidence
  const poll = deps?.poll ?? getValidation
  const lookupCep = deps?.lookupCep ?? getAddressByCep
  const pollIntervalMs = deps?.pollIntervalMs ?? POLL_INTERVAL_MS
  const { addLog, setStatus } = useConsole()

  const [document, setDocument] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [address, setAddress] = useState<AddressForm>(emptyAddress)
  const [touchedAddressFields, setTouchedAddressFields] = useState<ReadonlySet<keyof AddressForm>>(
    () => new Set(),
  )
  const [activeId, setActiveId] = useState<string | null>(null)
  /** Acompanhamento encerrado. Definido SÓ pela regra de parada do polling/timeout. */
  const [stopped, setStopped] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const startedAtRef = useRef(0)
  const snapshotRef = useRef<string | null>(null)
  /** Quando true, o `refetchInterval` deve retornar `false` para parar o polling de vez. */
  const pollingStoppedRef = useRef(false)

  const isCpf = isCpfDocument(document)
  const cepDigits = address.cep.replace(/\D+/g, '')
  const cepLookup = useQuery({
    queryKey: ['address-by-cep', cepDigits],
    queryFn: ({ signal }) => lookupCep(cepDigits, signal),
    enabled: isCpf && cepDigits.length === 8,
    staleTime: 5 * 60_000,
    retry: false,
  })
  const lookup = cepLookup.data
  const resolvedAddress: AddressForm = {
    ...address,
    logradouro:
      touchedAddressFields.has('logradouro') || address.logradouro !== ''
        ? address.logradouro
        : (lookup?.logradouro ?? ''),
    bairro:
      touchedAddressFields.has('bairro') || address.bairro !== '' ? address.bairro : (lookup?.bairro ?? ''),
    municipio:
      touchedAddressFields.has('municipio') || address.municipio !== ''
        ? address.municipio
        : (lookup?.municipio ?? ''),
    uf: touchedAddressFields.has('uf') || address.uf !== '' ? address.uf : (lookup?.uf ?? ''),
  }
  const addressReady =
    resolvedAddress.logradouro.trim() !== '' &&
    resolvedAddress.numero.trim() !== '' &&
    resolvedAddress.municipio.trim() !== '' &&
    resolvedAddress.uf.trim() !== '' &&
    resolvedAddress.cep.trim() !== ''

  /**
   * Campos de endereço ainda não preenchidos. Usado apenas para orientar o
   * usuário enquanto o CPF não tem endereço completo para enviar.
   */
  const missingAddressFields: readonly string[] = isCpf
    ? (
        [
          ['logradouro', resolvedAddress.logradouro],
          ['numero', resolvedAddress.numero],
          ['municipio', resolvedAddress.municipio],
          ['uf', resolvedAddress.uf],
          ['cep', resolvedAddress.cep],
        ] as const
      )
        .filter(([, value]) => value.trim() === '')
        .map(([field]) => ADDRESS_FIELD_LABELS[field])
    : []

  /**
   * Só envia `address` quando o documento é um CPF e o usuário preencheu os
   * campos que o CNEFE consegue consumir. Sem isso, a API continuaria devolvendo
   * `ADDRESS_REQUIRED_FOR_CPF` (regra preservada no backend).
   */
  const addressPayload: AddressInput | null =
    isCpf && addressReady
      ? {
          logradouro: resolvedAddress.logradouro.trim(),
          numero: resolvedAddress.numero.trim(),
          ...(resolvedAddress.bairro.trim() !== '' ? { bairro: resolvedAddress.bairro.trim() } : {}),
          municipio: resolvedAddress.municipio.trim(),
          uf: resolvedAddress.uf.trim(),
          cep: resolvedAddress.cep.trim(),
        }
      : null

  const canSubmit = document.trim() !== '' && file !== null && (!isCpf || addressReady)

  const setAddressField = (field: keyof AddressForm, value: string): void => {
    setTouchedAddressFields((prev) => new Set(prev).add(field))
    setAddress((prev) => ({ ...prev, [field]: value }))
  }

  const formatCep = (value: string): string => {
    const digits = value.replace(/\D+/g, '').slice(0, 8)
    return digits.length > 5 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : digits
  }

  const mutation = useMutation({
    mutationFn: async () => {
      const created = await create(document.trim(), addressPayload)
      if (file !== null) await upload(created.validation_id, file)
      return created
    },
    onSuccess: (created) => {
      setActiveId(created.validation_id)
      startedAtRef.current = Date.now()
      snapshotRef.current = null
      pollingStoppedRef.current = false
      setStopped(false)
      setDocument('')
      setFile(null)
      setAddress(emptyAddress)
      setTouchedAddressFields(new Set())
      setStatus('running')
      addLog('INFO', `Validação iniciada para documento: ${created.validation_id}`)
      if (file !== null) {
        addLog('SYS', `Anexo de evidência recebido: ${file.name} (${file.size} bytes)`)
      }
    },
  })

  const validation = useQuery({
    queryKey: ['e2e-validation', activeId],
    enabled: activeId !== null,
    initialData: mutation.data ?? undefined,
    refetchInterval: (query) => {
      // Se a rede de segurança já decidiu parar, não retoma o polling.
      if (pollingStoppedRef.current) return false
      const data = query.state.data as ValidationDto | undefined
      if (data === undefined) return pollIntervalMs
      // Única regra de parada (fonte da verdade, também para o estado `stopped`):
      // terminal duro, teto de tempo, ou evidências chegaram + leitura inalterada
      // + reavaliação fiscal (quando esperada) já concluída. Enquanto
      // `fiscal_reference = found` sem `fiscal_reassessment = completed`, não
      // encerra: a consulta e o assessment novo ainda estão no ar — o GET expõe
      // a evidência fiscal antes de o deepEnrich commitar, com o veredito antigo.
      const stop =
        hardTerminal(data) ||
        Date.now() - startedAtRef.current > MAX_WATCH_MS ||
        (evidenceArrived(data) && !fiscalPending(data) && snapshotRef.current === snapshotOf(data))
      snapshotRef.current = snapshotOf(data)
      if (stop) {
        pollingStoppedRef.current = true
        setStopped(true)
        return false
      }
      return pollIntervalMs
    },
    queryFn: () => (activeId === null ? Promise.reject(new Error('no active validation')) : poll(activeId)),
    retry: false,
  })

  // Garante que o acompanhamento encerre assim que o backend já concluiu a
  // validação (status 'completed'), independentemente do progresso exposto.
  // O `refetchInterval` pode não ser reavaliado quando o dado chega completo
  // na primeira leitura; este efeito é a rede de segurança.
  useEffect(() => {
    if (activeId === null || validation.data?.status !== 'completed') return
    pollingStoppedRef.current = true
    // eslint-disable-next-line react/set-state-in-effect
    setStopped(true)
    void queryClient.cancelQueries({ queryKey: ['e2e-validation', activeId] })
  }, [validation.data?.status, activeId, queryClient])

  useEffect(() => {
    if (activeId === null) return
    const timer = setTimeout(() => {
      pollingStoppedRef.current = true
      setStopped(true)
    }, MAX_WATCH_MS)
    return () => clearTimeout(timer)
  }, [activeId])

  const running = mutation.isPending
  const active = validation.data as ValidationDto | undefined

  // Registra logs quando a validação atinge um estado terminal.
  const lastTerminalRef = useRef<string | null>(null)
  useEffect(() => {
    if (!active || lastTerminalRef.current === active.validation_id) return
    if (!hardTerminal(active)) return
    lastTerminalRef.current = active.validation_id
    const confidencePct = active.confidence != null ? (active.confidence * 100).toFixed(0) : '—'
    if (active.status === 'failed' || active.status === 'expired') {
      setStatus('error')
      addLog('ERROR', `Validação ${active.validation_id} falhou com status ${active.status}`)
    } else if (active.verdict === 'CONFIRMED_COMMERCIAL') {
      setStatus('success')
      addLog('RES', `Validação ${active.validation_id} concluída: APROVADO (confiança ${confidencePct}%)`)
    } else if (active.verdict === 'INSUFFICIENT_EVIDENCE') {
      setStatus('error')
      addLog(
        'RES',
        `Validação ${active.validation_id} concluída: EVIDÊNCIA INSUFICIENTE (confiança ${confidencePct}%)`,
      )
    } else if (active.verdict === 'DIVERGENT') {
      setStatus('error')
      addLog('WARN', `Validação ${active.validation_id} concluída: DIVERGENTE (confiança ${confidencePct}%)`)
    } else {
      setStatus('success')
      addLog('RES', `Validação ${active.validation_id} concluída: veredito ${active.verdict}`)
    }
  }, [active, addLog, setStatus])

  return (
    <div className="space-y-4 rounded-3xl border border-border-button-default bg-background-primary-default p-4 text-text-primary shadow-xs">
      <div>
        <h3 className="text-body-semibold text-text-primary">Validação completa — comprovante + NF3e</h3>
        <p className="mt-0.5 text-caption-1-regular text-text-secondary">
          Envia o comprovante (PDF/imagem). A referência NF3e é lida do QR do próprio documento e consultada
          pelo worker; o resultado aparece abaixo sozinho.
        </p>
      </div>

      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (canSubmit) mutation.mutate()
        }}
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <Input
            aria-label="CPF ou CNPJ do endereço a validar"
            placeholder="CPF ou CNPJ do endereço a validar"
            value={document}
            onChange={setDocument}
            leadingIcon={RiSearchLine}
            inputClassName="font-mono"
            className="flex-1"
          />
          <input
            ref={fileInputRef}
            type="file"
            aria-label="Escolher comprovante"
            accept="application/pdf,image/png,image/jpeg"
            className="sr-only"
            tabIndex={-1}
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
          <Button
            variant="secondary"
            leadingIcon={RiFileUploadLine}
            onClick={() => fileInputRef.current?.click()}
          >
            {file === null ? 'Escolher comprovante' : file.name}
          </Button>
        </div>
        {isCpf && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Input
              className="col-span-2"
              placeholder="Logradouro"
              aria-label="Logradouro"
              value={resolvedAddress.logradouro}
              onChange={(value) => setAddressField('logradouro', value)}
            />
            <Input
              placeholder="Número"
              aria-label="Número"
              value={resolvedAddress.numero}
              onChange={(value) => setAddressField('numero', value)}
            />
            <Input
              placeholder="Bairro (opcional)"
              aria-label="Bairro"
              value={resolvedAddress.bairro}
              onChange={(value) => setAddressField('bairro', value)}
            />
            <Input
              placeholder="Município"
              aria-label="Município"
              value={resolvedAddress.municipio}
              onChange={(value) => setAddressField('municipio', value)}
            />
            <Input
              placeholder="UF"
              aria-label="UF"
              value={resolvedAddress.uf}
              onChange={(value) => setAddressField('uf', value)}
            />
            <Input
              placeholder="CEP"
              aria-label="CEP"
              inputMode="numeric"
              maxLength={9}
              value={address.cep}
              onChange={(value) => setAddressField('cep', formatCep(value))}
            />
          </div>
        )}
        {isCpf && cepLookup.isFetching && (
          <p className="text-caption-1-regular text-text-secondary" role="status">
            Buscando endereço pelo CEP…
          </p>
        )}
        {isCpf && cepLookup.isError && (
          <p className="text-caption-1-regular text-text-secondary" role="status">
            Não foi possível buscar o CEP. Preencha o endereço manualmente.
          </p>
        )}
        {isCpf && !addressReady && missingAddressFields.length > 0 && (
          <p className="text-caption-1-regular text-text-secondary">
            Preencha: {missingAddressFields.join(', ')}.
          </p>
        )}
        <div className="flex justify-end">
          <Button
            type="submit"
            aria-label={running ? 'Iniciando validação…' : undefined}
            disabled={running || !canSubmit}
          >
            {running ? <Spinner size="sm" aria-hidden className="text-text-white" /> : 'Iniciar validação'}
          </Button>
        </div>
      </form>

      {mutation.isError && (
        <Alert
          variant="error"
          closable={false}
          message={mutation.error instanceof Error ? mutation.error.message : 'Erro desconhecido'}
        />
      )}

      {!stopped && active !== undefined && (
        <ValidationProgress progress={active.progress ?? INITIAL_PROGRESS} validation={active} />
      )}

      {stopped && active !== undefined && (
        <div className="space-y-3">
          {active.progress != null && active.progress.status !== 'completed' && (
            <ValidationProgress progress={active.progress} validation={active} compact />
          )}
          {active.status !== 'completed' && (
            <p className="text-caption-1-regular text-text-secondary">
              {hardTerminal(active)
                ? `Validação terminou com status "${active.status}".`
                : 'Acompanhamento encerrado; o resultado abaixo é a leitura mais recente (a validação pode continuar evoluindo no worker).'}
            </p>
          )}
          <ValidationCard validation={active} defaultExpanded={false} />
        </div>
      )}
    </div>
  )
}
