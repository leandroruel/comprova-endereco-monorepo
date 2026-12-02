import { RiFileCodeLine } from '@remixicon/react'
import { Chip } from '@/components/base/badges/chip'
import { JsonViewer } from './JsonViewer'
import { LEVEL_META, type TraceEntry, type TraceExpansion } from './meta'
import { TRACE_LEVEL_CHIP_COLORS, TRACE_LEVEL_ICONS } from './trace-boardui'

const initialExpansion = (mode: TraceExpansion): 'auto' | 'expanded' | 'collapsed' => {
  if (mode === 'all') return 'expanded'
  if (mode === 'none') return 'collapsed'
  return 'auto'
}

export function TraceStepDetail({
  entry,
  total,
  expansion,
  expansionVersion = 0,
  panelId = 'trace-detail',
}: {
  readonly entry: TraceEntry
  readonly total: number
  readonly expansion: TraceExpansion
  readonly expansionVersion?: number
  readonly panelId?: string
}) {
  const meta = LEVEL_META[entry.event.level]
  const Icon = TRACE_LEVEL_ICONS[entry.event.level]

  return (
    <section
      id={panelId}
      data-testid={panelId}
      role="tabpanel"
      aria-labelledby={`trace-step-${entry.index}`}
      tabIndex={0}
      className="min-w-0 animate-fade-in p-5 motion-reduce:animate-none"
    >
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Chip variant="caption" color={TRACE_LEVEL_CHIP_COLORS[entry.event.level]}>
            <span className="flex items-center gap-1">
              <Icon className="size-3.5" aria-hidden />
              {meta.label}
            </span>
          </Chip>
          <span className="text-body-2-regular text-text-secondary">
            Passo {entry.index + 1} de {total}
          </span>
        </div>

        <h3 className="break-all font-mono text-headline-semibold text-text-primary">{entry.event.code}</h3>

        <p className="text-body-regular text-text-primary">{entry.event.message}</p>
      </header>

      <div className="mt-4">
        {entry.event.details === undefined ? (
          <div className="flex items-center gap-2 rounded-xl border border-dashed border-border-button-default p-4 text-body-regular text-text-secondary">
            <RiFileCodeLine className="size-4 shrink-0 text-foreground-icon-tertiary" aria-hidden />
            Este passo não registrou payload de detalhes.
          </div>
        ) : (
          <JsonViewer
            key={`${entry.index}:${expansion}:${expansionVersion}`}
            value={entry.event.details}
            initialExpansion={initialExpansion(expansion)}
          />
        )}
      </div>
    </section>
  )
}
