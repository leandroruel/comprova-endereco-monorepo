'use client'

import React from 'react'
import { RiCurrencyLine, RiPlayLine, RiTimeLine, RiToolsLine } from '@remixicon/react'
import type { DebugAnalysisDto, DebugTraceEventDto } from '@/api/client'
import { cx } from '@/utils/cx'
import { formatDuration } from './meta'

export interface TraceMetricsCardProps {
  readonly events: readonly DebugTraceEventDto[]
  readonly elapsedMs?: number
  readonly provenance?: DebugAnalysisDto['provenance']
}

/**
 * Error boundary para evitar que falhas no card de métricas derrubem
 * todo o componente de debug. O trace é best-effort: nunca deve impedir
 * o usuário de ver o resultado da análise.
 */
class TraceMetricsErrorBoundary extends React.Component<
  { readonly children: React.ReactNode },
  { readonly hasError: boolean }
> {
  constructor(props: { readonly children: React.ReactNode }) {
    super(props)
    this.state = { hasError: false }
  }

  static getDerivedStateFromError(): { readonly hasError: boolean } {
    return { hasError: true }
  }

  render() {
    if (this.state.hasError) return null
    return this.props.children
  }
}

const STEP_KIND_COLORS: Readonly<Record<string, string>> = {
  'pdf.open': 'bg-chart-neutral',
  'pdf.text': 'bg-chart-6',
  'text.reference': 'bg-chart-5',
  'fiscal.reference': 'bg-chart-5',
  'text.local': 'bg-chart-7',
  'text.marker': 'bg-chart-9',
  'marker.call': 'bg-chart-9',
  'marker.fallback': 'bg-chart-8',
  'text.fallback': 'bg-chart-8',
  'fields.merge': 'bg-chart-1',
  'document.fields': 'bg-chart-1',
  'analysis.result': 'bg-chart-neutral',
} as const

const STEP_KIND_LABELS: Readonly<Record<string, string>> = {
  'pdf.open': 'Abrir PDF',
  'pdf.text': 'Extrair texto local',
  'text.reference': 'Referência (texto)',
  'fiscal.reference': 'Referência (QR Code)',
  'text.local': 'Camada local',
  'text.marker': 'Chamar Marker',
  'marker.call': 'Inferência Marker',
  'marker.fallback': 'Fallback Marker',
  'text.fallback': 'Fallback local',
  'fields.merge': 'Combinar campos',
  'document.fields': 'Extração de campos',
  'analysis.result': 'Resultado',
} as const

const stepOrder = new Map(Object.keys(STEP_KIND_LABELS).map((code, index) => [code, index]))

function fmtMs(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return `${Math.round(ms)} ms`
  const s = ms / 1000
  return s >= 10 ? `${Math.round(s)} ms` : `${s.toFixed(1)} ms`
}

function computeStepTimes(
  events: readonly DebugTraceEventDto[],
  elapsedMs: number | undefined,
  markerProcessingMs: number | undefined,
): {
  readonly code: string
  readonly label: string
  readonly durationMs: number | null
}[] {
  const total = elapsedMs ?? 0
  const markerTime = markerProcessingMs ?? 0
  const localTime = Math.max(0, total - markerTime)

  const occurred = events
    .map((event) => ({
      code: event.code,
      label: STEP_KIND_LABELS[event.code] ?? event.code,
    }))
    .filter((step, index, arr) => arr.findIndex((s) => s.code === step.code) === index)
    .sort((a, b) => (stepOrder.get(a.code) ?? 999) - (stepOrder.get(b.code) ?? 999))

  if (occurred.length === 0) return []

  const markerIndex = occurred.findIndex((s) => s.code === 'marker.call' || s.code === 'text.marker')
  const nonMarkerCount = occurred.length - (markerIndex >= 0 ? 1 : 0)

  return occurred.map((step) => {
    if (markerIndex >= 0 && step.code === occurred[markerIndex]?.code) {
      return {
        code: step.code,
        label: step.label,
        durationMs: markerTime > 0 ? markerTime : null,
      }
    }
    if (nonMarkerCount > 0 && localTime > 0) {
      return {
        code: step.code,
        label: step.label,
        durationMs: localTime / nonMarkerCount,
      }
    }
    return { code: step.code, label: step.label, durationMs: null }
  })
}

export function TraceMetricsCard({ events, elapsedMs, provenance }: TraceMetricsCardProps) {
  const totalDuration = formatDuration(elapsedMs)
  const markerMs = provenance?.processingTimeMs ?? undefined

  const stepTimes = computeStepTimes(events, elapsedMs, markerMs)

  const totalSteps = stepTimes.length
  const totalDurationNum = elapsedMs ?? 0

  return (
    <TraceMetricsErrorBoundary>
      <section className="rounded-3xl border border-border-button-default bg-background-primary-default text-text-primary shadow-xs">
        <div className="flex flex-row items-center justify-between gap-3 border-b border-separator-border p-4 pb-3">
          <div className="flex items-center gap-2">
            <RiToolsLine className="size-4 text-foreground-icon-secondary" aria-hidden />
            <h3 className="text-headline-semibold text-text-primary">Trace de execução</h3>
          </div>
          <div className="flex items-center gap-2 text-caption-1-regular text-text-tertiary">
            <RiPlayLine className="size-3" aria-hidden />
            {totalSteps} etapa{totalSteps !== 1 ? 's' : ''}
          </div>
        </div>
        <div className="p-4">
          {/* Métricas resumo */}
          <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <div className="rounded-xl border border-border-button-default bg-background-secondary-default p-3">
              <div className="mb-1 flex items-center gap-2">
                <RiTimeLine className="size-3.5 text-foreground-icon-tertiary" aria-hidden />
                <span className="text-caption-2-medium uppercase tracking-wider text-text-tertiary">
                  Duração
                </span>
              </div>
              <div className="font-mono text-title-3-semibold text-text-primary">{totalDuration ?? '—'}</div>
            </div>
            <div className="rounded-xl border border-border-button-default bg-background-secondary-default p-3">
              <div className="mb-1 flex items-center gap-2">
                <RiCurrencyLine className="size-3.5 text-foreground-icon-tertiary" aria-hidden />
                <span className="text-caption-2-medium uppercase tracking-wider text-text-tertiary">
                  Custo
                </span>
              </div>
              <div className="font-mono text-title-3-semibold text-text-primary">$0,00</div>
            </div>
            <div className="rounded-xl border border-border-button-default bg-background-secondary-default p-3">
              <div className="mb-1 flex items-center gap-2">
                <span className="flex size-3.5 items-center justify-center rounded bg-background-tertiary-default text-text-tertiary">
                  <span className="text-caption-2-bold">T</span>
                </span>
                <span className="text-caption-2-medium uppercase tracking-wider text-text-tertiary">
                  Tokens
                </span>
              </div>
              <div className="font-mono text-title-3-semibold text-text-primary">—</div>
            </div>
            <div className="rounded-xl border border-border-button-default bg-background-secondary-default p-3">
              <div className="mb-1 flex items-center gap-2">
                <span className="text-caption-2-medium uppercase tracking-wider text-text-tertiary">
                  Chamadas LLM
                </span>
              </div>
              <div className="font-mono text-title-3-semibold text-text-primary">—</div>
            </div>
            <div className="rounded-xl border border-border-button-default bg-background-secondary-default p-3">
              <div className="mb-1 flex items-center gap-2">
                <span className="text-caption-2-medium uppercase tracking-wider text-text-tertiary">
                  Chamadas ferramenta
                </span>
              </div>
              <div className="font-mono text-title-3-semibold text-text-primary">—</div>
            </div>
            <div className="rounded-xl border border-border-button-default bg-background-secondary-default p-3">
              <div className="mb-1 flex items-center gap-2">
                <span className="text-caption-2-medium uppercase tracking-wider text-text-tertiary">
                  Erros
                </span>
              </div>
              <div className="font-mono text-title-3-semibold text-text-primary">0</div>
            </div>
          </div>

          {/* Linha do tempo */}
          <div className="space-y-1">
            <div className="mb-2 flex items-center gap-2 text-caption-2-medium uppercase tracking-wider text-text-tertiary">
              <span className="flex-1 shrink-0 truncate">Etapa</span>
              <span className="flex-1">Duração</span>
              <span className="w-16 shrink-0 text-end">% do total</span>
            </div>
            {stepTimes.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border-button-default p-4 text-body-regular text-text-tertiary">
                Nenhuma etapa de tempo registrada no trace.
              </div>
            ) : (
              stepTimes.map((step) => {
                const pct =
                  step.durationMs !== null && totalDurationNum > 0
                    ? Math.round((step.durationMs / totalDurationNum) * 100)
                    : null
                const color = STEP_KIND_COLORS[step.code] ?? 'bg-chart-neutral'
                return (
                  <div
                    key={`${step.code}-${step.label}`}
                    className="flex items-center gap-2 rounded-xl border border-separator-border bg-background-secondary-default p-2"
                  >
                    <span className="w-20 shrink-0 truncate text-caption-2-medium text-text-primary">
                      {step.label}
                    </span>
                    <span className="min-w-0 flex-1">
                      <div className="h-2 w-full overflow-hidden rounded-full bg-chart-track">
                        <div
                          className={cx('h-full rounded-full', color)}
                          style={{
                            width:
                              step.durationMs !== null
                                ? Math.min((step.durationMs / (totalDurationNum ?? 1)) * 100, 100)
                                : 0,
                          }}
                        />
                      </div>
                      <div className="mt-1 flex items-baseline gap-1">
                        <span className="font-mono text-caption-2-semibold text-text-primary">
                          {fmtMs(step.durationMs ?? undefined)}
                        </span>
                        {pct !== null && (
                          <span className="text-caption-2-regular text-text-tertiary">({pct}%)</span>
                        )}
                      </div>
                    </span>
                    <span className="w-16 shrink-0 text-end font-mono text-caption-2-regular text-text-tertiary">
                      {pct !== null ? `${pct}%` : '—'}
                    </span>
                  </div>
                )
              })
            )}
          </div>

          {/* Legenda */}
          <div className="mt-4 flex flex-wrap items-center gap-3 text-caption-2-regular text-text-tertiary">
            <span className="flex items-center gap-1">
              <span className="size-1.5 rounded-full bg-chart-neutral" aria-hidden />
              Carregamento
            </span>
            <span className="flex items-center gap-1">
              <span className="size-1.5 rounded-full bg-chart-6" aria-hidden />
              Texto local
            </span>
            <span className="flex items-center gap-1">
              <span className="size-1.5 rounded-full bg-chart-9" aria-hidden />
              Marker
            </span>
            <span className="flex items-center gap-1">
              <span className="size-1.5 rounded-full bg-chart-8" aria-hidden />
              Fallback
            </span>
            <span className="flex items-center gap-1">
              <span className="size-1.5 rounded-full bg-chart-1" aria-hidden />
              Combinação
            </span>
          </div>
        </div>
      </section>
    </TraceMetricsErrorBoundary>
  )
}
