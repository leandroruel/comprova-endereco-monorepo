import { useCallback, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { RiPulseLine, RiSearchLine } from '@remixicon/react'
import type { DebugTraceEventDto } from '@/api/client'
import { Button } from '@/components/base/buttons/button'
import { Kbd } from '@/components/base/kbd/kbd'
import { ScrollFade, useScrollFade } from '@/components/foundations/scroll-fade/scroll-fade'
import { TraceFilters } from './TraceFilters'
import { TraceStepDetail } from './TraceStepDetail'
import { TraceSummary } from './TraceSummary'
import { TraceTimeline } from './TraceTimeline'
import {
  copyText,
  countByLevel,
  eventToJson,
  matchesQuery,
  traceToJson,
  type TraceEntry,
  type TraceExpansion,
  type TraceLevel,
} from './meta'

const isTypingTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target.isContentEditable
  )
}

export function TraceSkeleton() {
  return (
    <section
      aria-busy="true"
      aria-label="Carregando trace de execução"
      className="rounded-3xl border border-border-button-default bg-background-primary-default shadow-xs"
    >
      <div className="border-b border-separator-border p-5">
        <div className="flex items-center gap-2">
          <RiPulseLine className="size-4 text-foreground-icon-secondary" aria-hidden />
          <span className="text-headline-semibold text-text-primary">Trace de execução</span>
        </div>
        <div className="mt-3 h-4 w-72 animate-pulse rounded bg-background-secondary-default" />
      </div>
      <div className="grid lg:grid-cols-[minmax(0,23rem)_minmax(0,1fr)]">
        <div className="space-y-2 border-b border-separator-border p-3 lg:border-b-0 lg:border-e">
          {[0, 1, 2, 3, 4].map((row) => (
            <div key={row} className="flex items-start gap-3 px-3 py-3">
              <span className="mt-0.5 size-7 shrink-0 animate-pulse rounded-full bg-background-secondary-default" />
              <span className="flex-1 space-y-2">
                <span className="block h-4 w-2/3 animate-pulse rounded bg-background-secondary-default" />
                <span className="block h-3 w-full animate-pulse rounded bg-background-secondary-default" />
              </span>
            </div>
          ))}
        </div>
        <div className="hidden space-y-3 p-5 lg:block">
          <span className="block h-4 w-24 animate-pulse rounded bg-background-secondary-default" />
          <span className="block h-5 w-1/3 animate-pulse rounded bg-background-secondary-default" />
          <span className="block h-24 w-full animate-pulse rounded bg-background-secondary-default" />
          <span className="block h-40 w-full animate-pulse rounded bg-background-secondary-default" />
        </div>
      </div>
    </section>
  )
}

export interface ExecutionTraceProps {
  readonly events: readonly DebugTraceEventDto[]
  readonly loading?: boolean
  readonly elapsedMs?: number
}

export function ExecutionTrace({ events, loading = false, elapsedMs }: ExecutionTraceProps) {
  const [query, setQuery] = useState('')
  const [activeLevels, setActiveLevels] = useState<ReadonlySet<TraceLevel>>(new Set())
  const [selected, setSelected] = useState<number | null>(null)
  const [expansion, setExpansion] = useState<TraceExpansion>('auto')
  const [expansionVersion, setExpansionVersion] = useState(0)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [announcement, setAnnouncement] = useState('')
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const { sync: syncTimelineFade, ...timelineFade } = useScrollFade()
  const { sync: syncDetailFade, ...detailFade } = useScrollFade()
  const setTimelineScrollElement = useCallback(
    (element: HTMLDivElement | null) => {
      if (element) syncTimelineFade(element.scrollTop)
    },
    [syncTimelineFade],
  )
  const setDetailScrollElement = useCallback(
    (element: HTMLDivElement | null) => {
      if (element) syncDetailFade(element.scrollTop)
    },
    [syncDetailFade],
  )

  const entries = useMemo<TraceEntry[]>(() => events.map((event, index) => ({ event, index })), [events])
  const counts = useMemo(() => countByLevel(events), [events])
  const filtered = useMemo(
    () =>
      entries.filter(
        ({ event }) =>
          (activeLevels.size === 0 || activeLevels.has(event.level)) && matchesQuery(event, query),
      ),
    [entries, activeLevels, query],
  )

  const activeIndex = filtered.some((entry) => entry.index === selected)
    ? selected
    : (filtered[0]?.index ?? null)
  const activeEntry = filtered.find((entry) => entry.index === activeIndex) ?? null

  const toggleLevel = (level: TraceLevel): void => {
    setActiveLevels((current) => {
      const next = new Set(current)
      if (next.has(level)) next.delete(level)
      else next.add(level)
      return next
    })
  }

  const clearFilters = (): void => {
    setActiveLevels(new Set())
    setQuery('')
  }

  const moveSelection = (delta: number): void => {
    if (filtered.length === 0) return
    const currentPosition = filtered.findIndex((entry) => entry.index === activeIndex)
    const nextPosition = Math.min(Math.max(currentPosition + delta, 0), filtered.length - 1)
    const next = filtered[nextPosition]
    if (next === undefined) return
    setSelected(next.index)
    requestAnimationFrame(() => {
      document.getElementById(`trace-step-${next.index}`)?.scrollIntoView({ block: 'nearest' })
    })
  }

  const copySelected = async (): Promise<void> => {
    if (activeEntry === null || activeIndex === null) return
    const ok = await copyText(eventToJson(activeEntry.event))
    setAnnouncement(ok ? `JSON do passo ${activeIndex + 1} copiado.` : 'Não foi possível copiar o JSON.')
  }

  const handleCopyTrace = async (): Promise<void> => {
    const ok = await copyText(traceToJson(events))
    setCopyState(ok ? 'copied' : 'failed')
    if (copyTimer.current !== null) clearTimeout(copyTimer.current)
    copyTimer.current = setTimeout(() => setCopyState('idle'), 1600)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (isTypingTarget(event.target) || event.metaKey || event.ctrlKey || event.altKey) return

    switch (event.key) {
      case 'ArrowDown':
      case 'j':
      case 'J':
        event.preventDefault()
        moveSelection(1)
        break
      case 'ArrowUp':
      case 'k':
      case 'K':
        event.preventDefault()
        moveSelection(-1)
        break
      case 'Enter':
        if (!(event.target instanceof HTMLElement) || event.target.closest('[role="tablist"]') === null) {
          return
        }
        event.preventDefault()
        setExpansion((current) => (current === 'all' ? 'none' : 'all'))
        break
      case 'c':
      case 'C':
        event.preventDefault()
        void copySelected()
        break
      default:
        break
    }
  }

  if (loading) return <TraceSkeleton />

  const header = (
    <div
      data-testid="trace-header"
      className="z-30 rounded-t-3xl border-b border-separator-border bg-background-primary-default px-5 pt-4 pb-4 lg:sticky lg:top-14"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-headline-semibold text-text-primary">
            <RiPulseLine className="size-4 text-foreground-icon-secondary" aria-hidden />
            Trace de execução
          </h2>
          <p className="mt-1 hidden text-body-2-regular text-text-secondary sm:block">
            Clique em um passo para inspecionar. Atalhos: <Kbd>↑</Kbd>/<Kbd>↓</Kbd> ou <Kbd>j</Kbd>/
            <Kbd>k</Kbd> navegam, <Kbd>Enter</Kbd> expande e <Kbd>c</Kbd> copia o JSON.
          </p>
        </div>
      </div>

      {events.length > 0 && (
        <>
          <div className="mt-2.5 sm:mt-3">
            <TraceSummary events={events} elapsedMs={elapsedMs} />
          </div>
          <div className="mt-2.5 sm:mt-3">
            <TraceFilters
              query={query}
              onQueryChange={setQuery}
              activeLevels={activeLevels}
              onToggleLevel={toggleLevel}
              onClearLevels={clearFilters}
              counts={counts}
              visibleCount={filtered.length}
              totalCount={entries.length}
              onExpandAll={() => {
                setExpansion('all')
                setExpansionVersion((current) => current + 1)
              }}
              onCollapseAll={() => {
                setExpansion('none')
                setExpansionVersion((current) => current + 1)
              }}
              onCopyTrace={() => void handleCopyTrace()}
              copyState={copyState}
            />
          </div>
        </>
      )}
    </div>
  )

  if (events.length === 0) {
    return (
      <section className="rounded-3xl border border-border-button-default bg-background-primary-default shadow-xs">
        {header}
        <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
          <RiSearchLine className="mb-3 size-8 text-foreground-icon-quaternary" aria-hidden />
          <p className="text-headline-medium text-text-primary">Nenhum evento registrado</p>
          <p className="mt-1 text-body-regular text-text-secondary">
            Envie um documento para acompanhar cada passo do pipeline.
          </p>
        </div>
      </section>
    )
  }

  return (
    <section
      onKeyDown={handleKeyDown}
      aria-keyshortcuts="ArrowUp ArrowDown j k Enter c"
      className="relative rounded-3xl border border-border-button-default bg-background-primary-default shadow-xs"
    >
      {header}

      <p className="sr-only" role="status">
        {announcement}
      </p>

      {filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
          <RiSearchLine className="mb-3 size-8 text-foreground-icon-quaternary" aria-hidden />
          <p className="text-headline-medium text-text-primary">Nenhum passo corresponde aos filtros</p>
          <p className="mt-1 text-body-regular text-text-secondary">
            Ajuste a busca ou os status selecionados.
          </p>
          <Button variant="secondary" size="small" onClick={clearFilters} className="mt-4">
            Limpar filtros
          </Button>
        </div>
      ) : (
        <div className="grid lg:grid-cols-[minmax(0,23rem)_minmax(0,1fr)]">
          {/* Cada coluna rola por conta própria: a lista não empurra o painel
              de resultado para fora da tela. Altura = viewport menos o header
              do app, o header sticky do card e a folga inferior. */}
          <div className="relative min-w-0 border-b border-separator-border lg:border-b-0 lg:border-e">
            <div
              ref={setTimelineScrollElement}
              data-testid="trace-timeline-scroll"
              onScroll={timelineFade.onScroll}
              className="min-w-0 lg:max-h-[calc(100dvh-15rem)] lg:overflow-y-auto lg:overscroll-contain"
            >
              <TraceTimeline
                entries={filtered}
                selectedIndex={activeIndex}
                total={entries.length}
                onSelect={setSelected}
                mobileDetail={
                  activeEntry === null ? undefined : (
                    <TraceStepDetail
                      entry={activeEntry}
                      total={entries.length}
                      expansion={expansion}
                      expansionVersion={expansionVersion}
                      panelId="trace-detail-mobile"
                    />
                  )
                }
              />
            </div>
            <ScrollFade progress={timelineFade.progress} className="hidden lg:block" />
          </div>

          <div className="relative hidden min-w-0 lg:block">
            <div
              ref={setDetailScrollElement}
              data-testid="trace-detail-scroll"
              onScroll={detailFade.onScroll}
              className="min-w-0 lg:max-h-[calc(100dvh-15rem)] lg:overflow-y-auto lg:overscroll-contain"
            >
              {activeEntry !== null && (
                <TraceStepDetail
                  entry={activeEntry}
                  total={entries.length}
                  expansion={expansion}
                  expansionVersion={expansionVersion}
                />
              )}
            </div>
            <ScrollFade progress={detailFade.progress} className="hidden lg:block" />
          </div>
        </div>
      )}
    </section>
  )
}
