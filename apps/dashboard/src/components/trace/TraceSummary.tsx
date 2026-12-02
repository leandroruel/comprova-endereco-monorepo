import { RiNodeTree, RiTimeLine } from '@remixicon/react'
import type { DebugTraceEventDto } from '@/api/client'
import { cx } from '@/utils/cx'
import { LEVELS, LEVEL_META, countByLevel, formatDuration } from './meta'
import { TRACE_LEVEL_ICON_CLASSES, TRACE_LEVEL_ICONS } from './trace-boardui'

export function TraceSummary({
  events,
  elapsedMs,
}: {
  readonly events: readonly DebugTraceEventDto[]
  readonly elapsedMs?: number
}) {
  const counts = countByLevel(events)
  const duration = formatDuration(elapsedMs)
  const summaryLabel = [
    `${events.length} ${events.length === 1 ? 'passo' : 'passos'}`,
    ...LEVELS.filter((level) => counts[level] > 0).map(
      (level) => `${counts[level]} ${LEVEL_META[level].label.toLowerCase()}`,
    ),
    `tempo total ${duration ?? 'não informado'}`,
  ].join(', ')

  return (
    <div
      data-testid="trace-summary"
      role="group"
      aria-label={summaryLabel}
      className="flex flex-wrap items-center gap-x-4 gap-y-2 text-body-2-regular text-text-secondary"
    >
      <span className="inline-flex items-center gap-1.5">
        <RiNodeTree className="size-4 text-foreground-icon-secondary" aria-hidden />
        <strong className="text-body-2-semibold text-text-primary">{events.length}</strong>{' '}
        {events.length === 1 ? 'passo' : 'passos'}{' '}
      </span>

      {LEVELS.map((level) => {
        const meta = LEVEL_META[level]
        const Icon = TRACE_LEVEL_ICONS[level]
        return (
          <span key={level} className="inline-flex items-center gap-1.5">
            <Icon className={cx('size-4', TRACE_LEVEL_ICON_CLASSES[level])} aria-hidden />
            <strong className="text-body-2-semibold text-text-primary">{counts[level]}</strong>{' '}
            {meta.label.toLowerCase()}{' '}
          </span>
        )
      })}

      <span
        className="inline-flex items-center gap-1.5"
        title={
          duration === null
            ? 'O trace não inclui timestamps por passo; o tempo total é o da requisição de análise.'
            : 'Tempo total da requisição de análise.'
        }
      >
        <RiTimeLine className="size-4 text-foreground-icon-secondary" aria-hidden />
        Tempo total: <strong className="text-body-2-semibold text-text-primary">{duration ?? '—'}</strong>
      </span>
    </div>
  )
}
