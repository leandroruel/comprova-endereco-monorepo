import type { ValidationDto } from '@/api/client'
import { Chip } from '@/components/base/badges/chip'
import { Button } from '@/components/base/buttons/button'
import { cx } from '@/utils/cx'
import {
  RiAlertLine,
  RiCheckLine,
  RiCheckboxCircleLine,
  RiCloseCircleLine,
  RiExpandUpDownLine,
  RiFileCopyLine,
  RiInformationLine,
  RiQuestionLine,
  RiShieldFlashLine,
  RiShieldCheckLine,
  RiShieldCrossLine,
  RiSubtractLine,
} from '@remixicon/react'
import { useMemo, useState, type ReactNode } from 'react'
import { EvidenceSections } from './evidence-sections'
import {
  buildSnapshot,
  countStances,
  describeSignal,
  groupViews,
  type SignalView,
  type StanceCounts,
} from './humanize'
import {
  CLAIM_LABELS,
  FALLBACK_VERDICT,
  STANCES,
  VERDICTS,
  confidenceLevel,
  formatDate,
  formatPercent,
  formatRelative,
  formatTtl,
  type Stance,
  type Tone,
} from './meta'

interface ToneStyle {
  readonly hero: string
  readonly text: string
  readonly icon: string
  readonly fill: string
  readonly stroke: string
  readonly chip: string
}

const TONES: Readonly<Record<Tone, ToneStyle>> = {
  success: {
    hero: 'border-notification-success-background bg-notification-success-background',
    text: 'text-notification-success-foreground',
    icon: 'text-notification-success-foreground',
    fill: 'bg-notification-success-foreground',
    stroke: 'stroke-notification-success-foreground',
    chip: 'bg-status-lime-background text-status-lime-text',
  },
  warning: {
    hero: 'border-status-yellow-background bg-status-yellow-background',
    text: 'text-status-yellow-text',
    icon: 'text-status-yellow-text',
    fill: 'bg-status-yellow-text',
    stroke: 'stroke-status-yellow-text',
    chip: 'bg-status-yellow-background text-status-yellow-text',
  },
  danger: {
    hero: 'border-notification-error-background bg-notification-error-background',
    text: 'text-notification-error-foreground',
    icon: 'text-notification-error-foreground',
    fill: 'bg-notification-error-foreground',
    stroke: 'stroke-notification-error-foreground',
    chip: 'bg-status-rose-background text-status-rose-text',
  },
  info: {
    hero: 'border-status-cyan-background bg-status-cyan-background',
    text: 'text-status-cyan-text',
    icon: 'text-status-cyan-text',
    fill: 'bg-status-cyan-text',
    stroke: 'stroke-status-cyan-text',
    chip: 'bg-status-cyan-background text-status-cyan-text',
  },
  neutral: {
    hero: 'border-border-button-default bg-background-secondary-default',
    text: 'text-text-primary',
    icon: 'text-foreground-icon-secondary',
    fill: 'bg-foreground-icon-quaternary',
    stroke: 'stroke-foreground-icon-quaternary',
    chip: 'bg-status-neutral-background text-status-neutral-text',
  },
}

const STANCE_ICON: Readonly<Record<Stance, typeof RiCheckboxCircleLine>> = {
  supports: RiCheckboxCircleLine,
  contradicts: RiCloseCircleLine,
  neutral: RiSubtractLine,
  unknown: RiQuestionLine,
}

const HERO_ICON: Readonly<Record<Tone, typeof RiShieldCheckLine>> = {
  success: RiShieldCheckLine,
  warning: RiShieldFlashLine,
  danger: RiShieldCrossLine,
  info: RiInformationLine,
  neutral: RiQuestionLine,
}

const rowId = (validationId: string, checker: string): string => `sig-${validationId}-${checker}`
const panelClass =
  'overflow-hidden rounded-3xl border border-border-button-default bg-background-primary-default text-text-primary shadow-xs'

function ConfidenceRing({ value, tone }: { value: number; tone: Tone }) {
  const radius = 22
  const circumference = 2 * Math.PI * radius
  const level = confidenceLevel(value)
  return (
    <div
      className="relative size-14 shrink-0"
      role="img"
      aria-label={`Confiança ${level.label}: ${formatPercent(value)}`}
    >
      <svg viewBox="0 0 56 56" className="size-14 -rotate-90">
        <circle cx="28" cy="28" r={radius} fill="none" strokeWidth="5" className="stroke-separator-border" />
        <circle
          cx="28"
          cy="28"
          r={radius}
          fill="none"
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - Math.max(0, Math.min(1, value)))}
          className={TONES[tone].stroke}
        />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center font-mono text-caption-1-semibold tabular-nums">
        {Math.round(value * 100)}
      </span>
    </div>
  )
}

function EvidenceBar({ counts }: { counts: StanceCounts }) {
  const total = counts.supports + counts.contradicts + counts.neutral + counts.unknown
  const segments: readonly { key: Stance; value: number; className: string }[] = [
    { key: 'supports', value: counts.supports, className: 'bg-notification-success-foreground' },
    { key: 'neutral', value: counts.neutral, className: 'bg-status-yellow-text' },
    { key: 'contradicts', value: counts.contradicts, className: 'bg-notification-error-foreground' },
    { key: 'unknown', value: counts.unknown, className: 'bg-foreground-icon-quaternary' },
  ]
  return (
    <div>
      <div
        className="flex h-2 gap-0.5 overflow-hidden rounded-full"
        role="img"
        aria-label={segments.map((s) => `${s.value} ${STANCES[s.key].label.toLowerCase()}`).join(', ')}
      >
        {total === 0 ? (
          <div className="h-full w-full bg-background-tertiary-default" />
        ) : (
          segments
            .filter((s) => s.value > 0)
            .map((s) => (
              <div key={s.key} className={cx('h-full', s.className)} style={{ flexGrow: s.value }} />
            ))
        )}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-caption-1-regular text-text-secondary">
        {segments.map((s) => (
          <li key={s.key} className="flex items-center gap-1.5">
            <span className={cx('size-2 rounded-full', s.className)} aria-hidden />
            <span className="font-mono text-caption-1-semibold tabular-nums text-text-primary">
              {s.value}
            </span>
            {STANCES[s.key].label.toLowerCase()}
          </li>
        ))}
      </ul>
    </div>
  )
}

function SignalItem({
  view,
  id,
  open,
  onToggle,
  now,
}: {
  view: SignalView
  id: string
  open: boolean
  onToggle: () => void
  now: Date
}) {
  const stance = STANCES[view.stance]
  const tone = TONES[stance.tone]
  const Icon = STANCE_ICON[view.stance]
  const { signal } = view
  const observed = new Date(signal.observed_at)
  return (
    <li id={id} className="scroll-mt-24">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={`${id}-panel`}
        className="group flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-start transition-colors hover:bg-background-secondary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
      >
        <Icon className={cx('mt-0.5 size-4 shrink-0', tone.icon)} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-body-medium text-text-primary">{view.label}</span>
            <span className={cx('text-caption-1-medium', tone.icon)}>{stance.label}</span>
          </span>
          <span className="mt-0.5 block text-caption-1-regular leading-snug text-text-secondary">
            {view.summary}
          </span>
        </span>
        <span
          className="mt-1 hidden w-24 shrink-0 sm:block"
          title={`Força ${formatPercent(signal.strength)} × confiança ${formatPercent(signal.confidence)}`}
        >
          <span className="flex items-center justify-between text-caption-2-regular text-text-secondary">
            <span>peso</span>
            <span className="font-mono tabular-nums">{formatPercent(view.impact)}</span>
          </span>
          <span className="mt-0.5 block h-1 overflow-hidden rounded-full bg-background-tertiary-default">
            <span
              className={cx('block h-full rounded-full', tone.fill)}
              style={{ width: `${view.impact * 100}%` }}
            />
          </span>
        </span>
        <RiExpandUpDownLine
          className={cx(
            'mt-0.5 size-4 shrink-0 text-foreground-icon-secondary transition-transform motion-reduce:transition-none',
            open && 'rotate-180',
          )}
          aria-hidden
        />
      </button>

      {open && (
        <div
          id={`${id}-panel`}
          className="mb-1 me-3 ms-10 space-y-3 rounded-xl bg-background-secondary-default p-3"
        >
          {view.facts.length > 0 ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-caption-1-regular">
              {view.facts.map((fact) => (
                <div key={fact.label} className="contents">
                  <dt className="text-text-secondary">{fact.label}</dt>
                  <dd className="break-words font-mono text-text-primary">{fact.value}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-caption-1-regular text-text-secondary">
              Sem detalhes adicionais para esta verificação.
            </p>
          )}
          <p className="border-t border-separator-border pt-2 text-caption-2-regular leading-relaxed text-text-secondary">
            Fonte <span className="font-mono">{signal.source}</span> · v{signal.checker_version} · força{' '}
            {formatPercent(signal.strength)} × confiança {formatPercent(signal.confidence)} · observado{' '}
            {formatRelative(observed, now)} · válido por {formatTtl(signal.ttl_seconds)}
          </p>
        </div>
      )}
    </li>
  )
}

function CopyButton({ label, value }: { label: string; value: string }) {
  const [done, setDone] = useState(false)
  return (
    <Button
      type="button"
      variant="ghost"
      size="small"
      onClick={() => {
        void navigator.clipboard
          ?.writeText(value)
          .then(() => {
            setDone(true)
            window.setTimeout(() => setDone(false), 1500)
          })
          .catch(() => undefined)
      }}
    >
      {done ? (
        <RiCheckLine className="size-3.5 text-notification-success-foreground" aria-hidden />
      ) : (
        <RiFileCopyLine className="size-3.5" aria-hidden />
      )}
      {done ? 'Copiado' : label}
    </Button>
  )
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <h4 className="text-caption-1-semibold text-text-secondary">{title}</h4>
        {action}
      </div>
      {children}
    </section>
  )
}

export function ValidationResult({
  validation,
  defaultCollapsed = false,
  defaultExpanded = false,
}: {
  validation: ValidationDto
  /** Começa só com o cabeçalho visível (útil para resultados antigos no histórico). */
  defaultCollapsed?: boolean
  /** Começa com todas as evidências abertas. */
  defaultExpanded?: boolean
}) {
  const [now] = useState(() => new Date())
  const [collapsed, setCollapsed] = useState(defaultCollapsed)
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(
    () => new Set(defaultExpanded ? validation.signals.map((s) => s.checker) : []),
  )

  const verdict = VERDICTS[validation.verdict ?? 'INSUFFICIENT_EVIDENCE'] ?? FALLBACK_VERDICT
  const tone = TONES[verdict.tone]
  const HeroIcon = HERO_ICON[verdict.tone]
  const confidence = validation.confidence ?? 0
  const level = confidenceLevel(confidence)
  const score = validation.score ?? 0

  const views = useMemo(
    () => validation.signals.map((s) => describeSignal(s, now)),
    [validation.signals, now],
  )
  const counts = useMemo(() => countStances(views), [views])
  const groups = useMemo(() => groupViews(views), [views])
  const snapshot = useMemo(() => buildSnapshot(views, now), [views, now])
  const attention = views.filter((v) => v.attention !== null)

  const registryMissing =
    validation.address_unavailable_reason === 'cnpj_not_in_snapshot' ||
    validation.signals.some(
      (s) => s.checker === 'registry_status' && s.detail['reason'] === 'not_in_registry',
    )
  const partial = validation.status !== 'completed'
  const message = validation.explanation_detail?.message ?? validation.explanation ?? verdict.description
  const allOpen = openIds.size === views.length && views.length > 0

  const toggle = (checker: string): void =>
    setOpenIds((prev) => {
      const next = new Set(prev)
      if (next.has(checker)) next.delete(checker)
      else next.add(checker)
      return next
    })

  const reveal = (checker: string): void => {
    setOpenIds((prev) => new Set(prev).add(checker))
    window.setTimeout(() => {
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      document
        .getElementById(rowId(validation.validation_id, checker))
        ?.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' })
    }, 0)
  }

  const created = new Date(validation.created_at)
  const shortId = validation.validation_id.slice(0, 8)

  return (
    <section className={panelClass}>
      <header
        className={cx(
          'flex flex-wrap items-center gap-x-5 gap-y-3 border-b border-separator-border px-6 py-5',
          tone.hero,
        )}
      >
        <div
          className={cx(
            'flex size-11 shrink-0 items-center justify-center rounded-xl bg-background-primary-default ring-1 ring-separator-border',
            tone.icon,
          )}
        >
          <HeroIcon className="size-6" aria-hidden />
        </div>
        <div className="min-w-0 flex-1 basis-64">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className={cx('text-title-3-semibold leading-tight', tone.text)}>{verdict.label}</h3>
            {validation.claim && (
              <Chip variant="caption" color="neutral">
                {CLAIM_LABELS[validation.claim.type] ?? validation.claim.type}
              </Chip>
            )}
            {partial && (
              <Chip variant="caption" color="yellow">
                resultado parcial
              </Chip>
            )}
          </div>
          <p className="mt-1 text-body-regular leading-snug text-text-secondary">{message}</p>
        </div>
        <div className="flex items-center gap-5">
          <div className="flex items-center gap-3">
            <ConfidenceRing value={confidence} tone={verdict.tone} />
            <div className="leading-tight">
              <p className="text-caption-1-medium text-text-secondary">Confiança</p>
              <p className={cx('text-body-medium capitalize', tone.text)}>{level.label}</p>
            </div>
          </div>
          <div
            className="border-s border-separator-border ps-5 leading-tight"
            title="Resultado ponderado das evidências, de −1 (contra) a +1 (a favor)"
          >
            <p className="text-caption-1-medium text-text-secondary">Score</p>
            <p className="font-mono text-title-3-semibold tabular-nums">
              {score > 0 ? '+' : ''}
              {score.toFixed(2)}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            iconOnly
            leadingIcon={RiExpandUpDownLine}
            aria-expanded={!collapsed}
            aria-label={collapsed ? 'Expandir resultado' : 'Recolher resultado'}
            onClick={() => setCollapsed((c) => !c)}
          />
        </div>
      </header>

      {!collapsed && (
        <>
          {(registryMissing || partial) && (
            <div className="flex items-start gap-3 border-b border-separator-border bg-status-yellow-background px-6 py-3 text-body-regular text-status-yellow-text">
              <RiAlertLine className="mt-0.5 size-4 shrink-0" aria-hidden />
              <p>
                {registryMissing
                  ? 'Este CNPJ não está na competência carregada da Receita. As verificações que dependem do cadastro ficam sem dados até a próxima carga.'
                  : 'O enriquecimento ainda pode alterar este veredito.'}
              </p>
            </div>
          )}

          <div className="grid gap-px bg-separator-border lg:grid-cols-[minmax(0,1fr)_320px]">
            <div className="flex flex-col gap-7 bg-background-primary-default p-6">
              <Section title="Resumo das evidências">
                <EvidenceBar counts={counts} />
              </Section>

              {(validation.evidence_verification != null || validation.fiscal_verification != null) && (
                <Section title="Comprovante e consulta fiscal">
                  <EvidenceSections
                    evidenceVerification={validation.evidence_verification}
                    fiscalVerification={validation.fiscal_verification}
                  />
                </Section>
              )}

              <Section title={`Pontos de atenção${attention.length > 0 ? ` (${attention.length})` : ''}`}>
                {attention.length === 0 ? (
                  <p className="flex items-center gap-2 text-body-regular text-text-secondary">
                    <RiCheckboxCircleLine
                      className="size-4 text-notification-success-foreground"
                      aria-hidden
                    />
                    Nenhuma evidência contrária ou ponto a verificar.
                  </p>
                ) : (
                  <ul className="flex flex-col gap-1.5">
                    {attention.map((view) => {
                      const danger = view.stance === 'contradicts'
                      return (
                        <li key={view.checker}>
                          <button
                            type="button"
                            onClick={() => reveal(view.checker)}
                            className={cx(
                              'flex w-full items-start gap-2.5 rounded-xl border px-3 py-2 text-start text-caption-1-regular leading-snug transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring',
                              danger
                                ? 'border-notification-error-background bg-notification-error-background text-notification-error-foreground hover:bg-notification-error-foreground/5'
                                : 'border-status-yellow-background bg-status-yellow-background text-status-yellow-text hover:bg-status-yellow-text/5',
                            )}
                          >
                            <RiAlertLine className="mt-0.5 size-4 shrink-0" aria-hidden />
                            <span className="flex-1">
                              <span className="text-body-medium">{view.label}.</span> {view.attention}
                            </span>
                            <span className="shrink-0 text-caption-2-regular underline-offset-2 hover:underline">
                              ver evidência
                            </span>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </Section>

              <Section
                title="Evidências por categoria"
                action={
                  <Button
                    type="button"
                    variant="ghost"
                    size="small"
                    onClick={() => setOpenIds(allOpen ? new Set() : new Set(views.map((v) => v.checker)))}
                  >
                    <RiExpandUpDownLine className="size-3.5" aria-hidden />
                    {allOpen ? 'Recolher tudo' : 'Expandir tudo'}
                  </Button>
                }
              >
                <div className="flex flex-col gap-5">
                  {groups.map((group) => {
                    const supports = group.views.filter((v) => v.stance === 'supports').length
                    return (
                      <div key={group.id} role="group" aria-label={group.title}>
                        <div className="mb-1 flex items-center justify-between px-3">
                          <h5 className="text-body-medium text-text-primary">{group.title}</h5>
                          <span className="flex items-center gap-2 text-caption-2-regular text-text-secondary">
                            <span className="flex gap-1" aria-hidden>
                              {group.views.map((v) => (
                                <span
                                  key={v.checker}
                                  className={cx('size-1.5 rounded-full', TONES[STANCES[v.stance].tone].fill)}
                                />
                              ))}
                            </span>
                            {supports} de {group.views.length} a favor
                          </span>
                        </div>
                        <ul className="divide-y divide-separator-border">
                          {group.views.map((view) => (
                            <SignalItem
                              key={view.checker}
                              view={view}
                              id={rowId(validation.validation_id, view.checker)}
                              open={openIds.has(view.checker)}
                              onToggle={() => toggle(view.checker)}
                              now={now}
                            />
                          ))}
                        </ul>
                      </div>
                    )
                  })}
                </div>
              </Section>
            </div>

            <aside className="flex flex-col gap-7 bg-background-primary-default p-6">
              <Section title="Resumo do cadastro">
                <dl className="flex flex-col gap-3">
                  {snapshot.map((item) => (
                    <div key={item.label}>
                      <dt className="text-caption-2-regular text-text-secondary">{item.label}</dt>
                      <dd
                        className={cx(
                          'mt-0.5 flex items-start gap-1.5 text-body-medium leading-snug',
                          item.value === null ? 'text-text-placeholder' : 'text-text-primary',
                        )}
                      >
                        {item.value !== null && item.tone === 'warn' && (
                          <RiAlertLine
                            className="mt-0.5 size-3.5 shrink-0 text-status-yellow-text"
                            aria-label="Atenção"
                          />
                        )}
                        {item.value ?? 'Sem dados'}
                      </dd>
                    </div>
                  ))}
                </dl>
              </Section>

              <Section title="Sobre esta avaliação">
                <dl className="flex flex-col gap-2 text-caption-1-regular">
                  <div className="flex justify-between gap-3">
                    <dt className="text-text-secondary">Criada</dt>
                    <dd className="text-right" title={created.toLocaleString('pt-BR')}>
                      {formatRelative(created, now)}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-text-secondary">Expira em</dt>
                    <dd className="text-right">{formatDate(validation.expires_at)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-text-secondary">Política</dt>
                    <dd className="font-mono">{validation.policy_version ?? '—'}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-text-secondary">Local</dt>
                    <dd>
                      {validation.address
                        ? `${validation.address.uf ?? '—'}${validation.address.geo_precision === 'NONE' ? ' · sem coordenadas' : ` · ${validation.address.geo_precision.toLowerCase()}`}`
                        : 'endereço não resolvido'}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-text-secondary">ID</dt>
                    <dd className="font-mono" title={validation.validation_id}>
                      {shortId}
                    </dd>
                  </div>
                </dl>
                <div className="-ms-2 flex flex-wrap gap-1">
                  <CopyButton label="Copiar ID" value={validation.validation_id} />
                  <CopyButton label="Copiar JSON" value={JSON.stringify(validation, null, 2)} />
                </div>
              </Section>
            </aside>
          </div>
        </>
      )}
    </section>
  )
}
