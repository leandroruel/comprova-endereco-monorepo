import { Chip } from '@/components/base/badges/chip'
import { Button } from '@/components/base/buttons/button'
import { cx } from '@/utils/cx'
import { LEVEL_META, type TraceEntry } from './meta'
import { TRACE_LEVEL_CHIP_COLORS, TRACE_LEVEL_ICON_CLASSES, TRACE_LEVEL_ICONS } from './trace-boardui'

export function TraceStepItem({
  entry,
  position,
  total,
  selected,
  isLast,
  onSelect,
}: {
  readonly entry: TraceEntry
  readonly position: number
  readonly total: number
  readonly selected: boolean
  readonly isLast: boolean
  readonly onSelect: () => void
}) {
  const meta = LEVEL_META[entry.event.level]
  const Icon = TRACE_LEVEL_ICONS[entry.event.level]

  return (
    <li role="none" className="relative">
      <span
        aria-hidden
        className={cx(
          'absolute start-[26px] top-0 z-10 w-px -translate-x-1/2 bg-separator-border',
          isLast ? 'h-7' : 'h-full',
        )}
      />
      <Button
        variant="ghost"
        role="tab"
        id={`trace-step-${entry.index}`}
        aria-selected={selected}
        aria-controls="trace-detail"
        tabIndex={selected ? 0 : -1}
        onClick={onSelect}
        className={cx(
          'relative h-auto w-full items-start justify-start gap-3 rounded-xl px-3 py-3 text-start whitespace-normal',
          '[&>span]:min-w-0 [&>span]:w-full [&>span]:shrink [&>span]:items-start [&>span]:justify-start',
          selected && 'bg-background-secondary-hover',
        )}
      >
        <span className="flex w-full items-start gap-3">
          <span
            data-testid="trace-step-icon"
            className={cx(
              'relative z-20 mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border bg-background-primary-default',
              selected ? 'border-border-button-default' : 'border-transparent',
            )}
          >
            <Icon className={cx('size-4', TRACE_LEVEL_ICON_CLASSES[entry.event.level])} aria-hidden />
          </span>

          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="break-all font-mono text-headline-semibold text-text-primary">
                {entry.event.code}
              </span>
              <Chip variant="caption" color={TRACE_LEVEL_CHIP_COLORS[entry.event.level]}>
                {meta.label}
              </Chip>
            </span>
            <span className="mt-1 block truncate text-body-regular text-text-secondary">
              {entry.event.message}
            </span>
            <span className="mt-1 block text-body-2-regular text-text-tertiary">
              Passo {position} de {total}
            </span>
          </span>

          <span
            className="ms-2 shrink-0 pt-0.5 font-mono text-body-2-regular tabular-nums text-text-tertiary"
            aria-hidden
          >
            #{position}
          </span>
        </span>
      </Button>
    </li>
  )
}
