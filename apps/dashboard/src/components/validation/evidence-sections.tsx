import {
  RiAlertLine,
  RiBankLine,
  RiCheckboxCircleLine,
  RiCloseCircleLine,
  RiFileTextLine,
  RiQuestionLine,
} from '@remixicon/react'
import type { EvidenceVerificationDto, FiscalVerificationDto } from '@/api/client'
import { Chip, type ChipColor } from '@/components/base/badges/chip'
import { cx } from '@/utils/cx'

/**
 * Evidências que não vêm de `signal` — verificação do comprovante enviado
 * (F1.3) e consulta fiscal (F2) — lidas de `claim_evidence` pelo GET. A
 * taxonomia do backend é preservada: `unavailable`/`inconclusive`/`unsupported`
 * significam "a consulta não pôde ser concluída", nunca "endereço falso".
 */

const MATCH_LABELS: Readonly<Record<string, string>> = {
  matches: 'compatível com o endereço da validação',
  differs: 'diverge do endereço da validação',
  not_extracted: 'não extraído do documento',
}

const DOCUMENT_LABELS: Readonly<Record<string, string>> = {
  authentic: 'autenticado pela fonte',
  not_found: 'não localizado na fonte',
  invalid: 'inválido',
  inconclusive: 'inconclusivo',
  unavailable: 'fonte indisponível',
  unsupported: 'não suportado',
}

const FISCAL_STATUS: Readonly<Record<string, { label: string; tone: 'ok' | 'warn' | 'muted' }>> = {
  completed: { label: 'consulta concluída', tone: 'ok' },
  not_found: { label: 'documento não localizado no autorizador', tone: 'warn' },
  invalid: { label: 'documento inválido segundo o autorizador', tone: 'warn' },
  inconclusive: { label: 'consulta inconclusiva — sem efeito no resultado', tone: 'muted' },
  unsupported: { label: 'referência fora da cobertura atual (autorizador/UF)', tone: 'muted' },
  unavailable: {
    label: 'a consulta fiscal não pôde ser concluída — autorizador indisponível',
    tone: 'muted',
  },
}

const humanizeCode = (code: string): string => code.replaceAll('_', ' ').toLowerCase()

const TONE_CHIP: Readonly<Record<'ok' | 'warn' | 'muted', { color: ChipColor; Icon: typeof RiAlertLine }>> = {
  ok: { color: 'lime', Icon: RiCheckboxCircleLine },
  warn: { color: 'yellow', Icon: RiAlertLine },
  muted: { color: 'neutral', Icon: RiQuestionLine },
}

const sectionClass =
  'flex flex-col gap-2 rounded-3xl border border-dashed border-border-button-default bg-background-primary-default p-4 text-text-primary shadow-xs'

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="shrink-0 text-caption-1-regular text-text-secondary">{label}</dt>
      <dd className="text-right text-body-medium leading-snug text-text-primary">{value}</dd>
    </div>
  )
}

function Limitations({ codes }: { codes: readonly string[] }) {
  if (codes.length === 0) return null
  return (
    <p className="mt-2 border-t border-separator-border pt-2 text-caption-2-regular leading-relaxed text-text-secondary">
      Limitações: {codes.map(humanizeCode).join(', ')}
    </p>
  )
}

function StatusChip({ tone, label }: { tone: 'ok' | 'warn' | 'muted'; label: string }) {
  const { color, Icon } = TONE_CHIP[tone]
  return (
    <Chip variant="caption" color={color}>
      <Icon className="size-3.5" aria-hidden />
      {label}
    </Chip>
  )
}

export function DocumentEvidenceSection({ verification }: { verification: EvidenceVerificationDto }) {
  const addressTone = verification.address === 'differs' ? 'warn' : 'ok'
  const tone = addressTone === 'warn' ? 'warn' : verification.status === 'completed' ? 'ok' : 'muted'
  const label =
    verification.status === 'completed'
      ? 'verificação concluída'
      : verification.status === 'invalid'
        ? 'documento inválido'
        : verification.status === 'unavailable'
          ? 'análise indisponível'
          : 'verificação inconclusiva'

  return (
    <section className={sectionClass}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <RiFileTextLine className="size-4 shrink-0 text-foreground-icon-secondary" aria-hidden />
        <h5 className="text-body-medium text-text-primary">Comprovante enviado</h5>
        <StatusChip tone={tone} label={label} />
      </div>
      <dl className="flex flex-col gap-1.5">
        <Row label="Documento" value={DOCUMENT_LABELS[verification.document] ?? verification.document} />
        <Row label="Endereço" value={MATCH_LABELS[verification.address] ?? verification.address} />
        <Row label="Titular" value={MATCH_LABELS[verification.holder] ?? verification.holder} />
      </dl>
      <Limitations codes={[...verification.limitations, ...verification.error_codes]} />
    </section>
  )
}

export function FiscalEvidenceSection({ verification }: { verification: FiscalVerificationDto }) {
  const status = FISCAL_STATUS[verification.status] ?? {
    label: verification.status,
    tone: 'muted' as const,
  }

  return (
    <section className={sectionClass}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <RiBankLine className="size-4 shrink-0 text-foreground-icon-secondary" aria-hidden />
        <h5 className="text-body-medium text-text-primary">Consulta fiscal NF3e</h5>
        <StatusChip tone={status.tone} label={status.label} />
      </div>
      <dl className="flex flex-col gap-1.5">
        <Row
          label="Autorizador"
          value={`${verification.source.authority ?? verification.source.id} · ${verification.source.environment}`}
        />
        <Row label="Autenticidade" value={DOCUMENT_LABELS[verification.document] ?? verification.document} />
        <Row label="Endereço" value={MATCH_LABELS[verification.address] ?? verification.address} />
        <Row label="Titular" value={MATCH_LABELS[verification.holder] ?? verification.holder} />
      </dl>
      <Limitations codes={[...verification.limitations, ...verification.error_codes]} />
      {verification.address === 'differs' && (
        <p className="flex items-start gap-1.5 text-caption-1-regular text-text-error-primary">
          <RiCloseCircleLine className="mt-0.5 size-3.5 shrink-0" aria-hidden />O endereço do documento fiscal
          diverge do endereço validado.
        </p>
      )}
    </section>
  )
}

/** Seção combinada: só existe quando há comprovante ou consulta fiscal. */
export function EvidenceSections({
  evidenceVerification,
  fiscalVerification,
}: {
  evidenceVerification?: EvidenceVerificationDto | null
  fiscalVerification?: FiscalVerificationDto | null
}) {
  if (evidenceVerification == null && fiscalVerification == null) return null
  return (
    <div className={cx('grid gap-3 sm:grid-cols-2')}>
      {evidenceVerification != null && <DocumentEvidenceSection verification={evidenceVerification} />}
      {fiscalVerification != null && <FiscalEvidenceSection verification={fiscalVerification} />}
    </div>
  )
}
