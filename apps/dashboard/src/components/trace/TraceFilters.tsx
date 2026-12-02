import {
  RiCheckLine,
  RiContractUpDownLine,
  RiExpandUpDownLine,
  RiFileCopyLine,
  RiSearchLine,
} from '@remixicon/react'
import { Button } from '@/components/base/buttons/button'
import { CloseButton } from '@/components/base/buttons/close-button'
import { Input } from '@/components/base/input/input'
import { LEVELS, LEVEL_META, type TraceLevel } from './meta'
import { TRACE_LEVEL_ICONS } from './trace-boardui'

export function TraceFilters({
  query,
  onQueryChange,
  activeLevels,
  onToggleLevel,
  onClearLevels,
  counts,
  visibleCount,
  totalCount,
  onExpandAll,
  onCollapseAll,
  onCopyTrace,
  copyState,
}: {
  readonly query: string
  readonly onQueryChange: (value: string) => void
  readonly activeLevels: ReadonlySet<TraceLevel>
  readonly onToggleLevel: (level: TraceLevel) => void
  readonly onClearLevels: () => void
  readonly counts: Readonly<Record<TraceLevel, number>>
  readonly visibleCount: number
  readonly totalCount: number
  readonly onExpandAll: () => void
  readonly onCollapseAll: () => void
  readonly onCopyTrace: () => void
  readonly copyState: 'idle' | 'copied' | 'failed'
}) {
  const hasFilters = activeLevels.size > 0 || query.trim().length > 0

  return (
    <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72">
          <Input
            type="search"
            size="small"
            value={query}
            onChange={onQueryChange}
            placeholder="Buscar evento, mensagem ou JSON"
            aria-label="Buscar no trace"
            leadingIcon={RiSearchLine}
            fieldClassName="pe-8"
          />
          {query.length > 0 && (
            <CloseButton
              size="sm"
              onClick={() => onQueryChange('')}
              aria-label="Limpar busca"
              className="absolute end-1 top-1/2 -translate-y-1/2 bg-transparent"
            />
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filtrar por status">
          {LEVELS.map((level) => {
            const meta = LEVEL_META[level]
            const active = activeLevels.has(level)
            return (
              <Button
                key={level}
                variant={active ? 'secondary' : 'ghost'}
                size="xs"
                aria-pressed={active}
                onClick={() => onToggleLevel(level)}
                leadingIcon={TRACE_LEVEL_ICONS[level]}
                className="rounded-full"
              >
                <span className="flex items-center gap-1.5">
                  {meta.label}
                  <span className="tabular-nums text-text-secondary">{counts[level]}</span>
                </span>
              </Button>
            )
          })}
          {hasFilters && (
            <Button variant="ghost" size="xs" onClick={onClearLevels} className="rounded-full">
              Limpar filtros
            </Button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="me-1 text-body-2-regular tabular-nums text-text-secondary" aria-live="polite">
          {visibleCount} de {totalCount}
        </span>
        <Button
          variant="secondary"
          size="small"
          onClick={onExpandAll}
          aria-label="Expandir tudo (seções do JSON do passo selecionado)"
          leadingIcon={RiExpandUpDownLine}
        >
          Expandir tudo
        </Button>
        <Button
          variant="secondary"
          size="small"
          onClick={onCollapseAll}
          aria-label="Recolher tudo (seções do JSON do passo selecionado)"
          leadingIcon={RiContractUpDownLine}
        >
          Recolher tudo
        </Button>
        <Button
          variant="secondary"
          size="small"
          onClick={onCopyTrace}
          aria-label="Copiar trace completo (JSON)"
          leadingIcon={copyState === 'copied' ? RiCheckLine : RiFileCopyLine}
        >
          {copyState === 'copied' ? 'Trace copiado' : copyState === 'failed' ? 'Falhou' : 'Copiar trace'}
        </Button>
      </div>
    </div>
  )
}
