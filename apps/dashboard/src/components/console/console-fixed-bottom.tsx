'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  RiContractUpDownLine,
  RiExpandUpDownLine,
  RiFileCopyLine,
  RiPlayLine,
  RiTerminalLine,
} from '@remixicon/react'
import { Chip, type ChipColor } from '@/components/base/badges/chip'
import { Button } from '@/components/base/buttons/button'
import { IconButton } from '@/components/base/buttons/icon-button'
import { ScrollFade, useScrollFade } from '@/components/foundations/scroll-fade/scroll-fade'
import { cx } from '@/utils/cx'
import { useConsole } from './console-context'

export interface ConsoleLog {
  readonly id: string
  readonly time: string
  readonly level: 'INFO' | 'SYS' | 'RES' | 'ERROR' | 'WARN' | 'API' | 'STORAGE'
  readonly message: string
  readonly payload?: string
  readonly response?: string
}

const levelStyles: Record<ConsoleLog['level'], string> = {
  INFO: 'text-status-blue-text',
  SYS: 'text-status-purple-text',
  RES: 'text-status-lime-text',
  ERROR: 'text-status-rose-text',
  WARN: 'text-status-yellow-text',
  API: 'text-status-cyan-text',
  STORAGE: 'text-status-orange-text',
}

const statusColors: Record<string, ChipColor> = {
  idle: 'neutral',
  running: 'blue',
  success: 'lime',
  error: 'rose',
}

const statusLabels: Record<string, string> = {
  idle: 'Idle',
  running: 'Running',
  success: 'Success',
  error: 'Error',
}

interface ConsoleFixedBottomProps {
  readonly className?: string
}

export function ConsoleFixedBottom({ className }: ConsoleFixedBottomProps) {
  const { logs, setStatus, status } = useConsole()
  const [isExpanded, setIsExpanded] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const { reset: resetFade, ...fade } = useScrollFade()

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [])

  useEffect(() => {
    scrollToBottom()
  }, [logs, scrollToBottom])

  const copyLogs = useCallback(() => {
    const text = logs.map((l) => `[${l.time} ${l.level}] ${l.message}`).join('\n')
    navigator.clipboard.writeText(text)
  }, [logs])

  const toggleExpand = useCallback(() => {
    setIsExpanded((prev) => !prev)
    resetFade()
  }, [resetFade])

  const headerHeight = 44
  const expandedHeight = 340

  return (
    <div
      className={cx(
        'absolute inset-x-0 bottom-0 z-50 flex flex-col overflow-hidden transition-[height] duration-300 ease-in-out',
        className,
      )}
      style={{ height: isExpanded ? expandedHeight : headerHeight }}
    >
      {/* Header do console */}
      <div className="flex min-h-11 items-center border-t border-separator-border bg-background-secondary-default pe-2">
        <Button
          variant="ghost"
          size="small"
          onClick={toggleExpand}
          aria-expanded={isExpanded}
          className="h-11 min-w-0 flex-1 justify-start rounded-none px-4 py-2 [&>span]:min-w-0 [&>span]:justify-start"
        >
          <span className="flex min-w-0 items-center gap-2">
            <RiTerminalLine className="size-4 shrink-0" aria-hidden />
            <span className="text-caption-1-medium text-text-primary">Console de Operações</span>
            <Chip
              variant="caption"
              color={statusColors[status]}
              className={cx('ms-auto rounded-full', status === 'running' && 'animate-pulse')}
            >
              {statusLabels[status]}
            </Chip>
          </span>
        </Button>
        <div className="flex items-center gap-1.5">
          <IconButton size="small" icon={RiFileCopyLine} onClick={copyLogs} aria-label="Copiar logs" />
          <IconButton
            size="small"
            icon={isExpanded ? RiContractUpDownLine : RiExpandUpDownLine}
            onClick={toggleExpand}
            aria-label={isExpanded ? 'Minimizar' : 'Expandir'}
          />
        </div>
      </div>

      {/* Área de logs expandida */}
      {isExpanded && (
        <div className="relative min-h-0 flex-1 border-t border-separator-border bg-background-primary-default">
          <div className="h-full overflow-y-auto p-3" ref={scrollRef} onScroll={fade.onScroll}>
            <div className="space-y-1.5">
              {logs.length === 0 ? (
                <p className="py-4 text-center text-caption-1-regular text-text-tertiary italic">
                  Nenhum log registrado. Os logs da execução aparecerão aqui.
                </p>
              ) : (
                logs.map((log) => (
                  <div
                    key={log.id}
                    className="group flex gap-2 rounded-md border border-transparent p-1.5 font-mono text-caption-1-regular transition-colors hover:border-border-button-default"
                  >
                    <span className={cx('shrink-0 text-caption-1-medium', levelStyles[log.level])}>
                      [{log.time} {log.level}]
                    </span>
                    <span className="truncate text-text-secondary">{log.message}</span>
                    {log.payload && (
                      <Button
                        iconOnly
                        variant="ghost"
                        size="xs"
                        leadingIcon={RiTerminalLine}
                        onClick={(event) => {
                          event.stopPropagation()
                          alert(`Payload:\n${log.payload}`)
                        }}
                        className="ms-auto opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                        aria-label="Ver payload"
                      />
                    )}
                  </div>
                ))
              )}
            </div>
            <div className="mt-2 flex items-center justify-between border-t border-separator-border pt-2">
              <Button
                size="small"
                leadingIcon={RiPlayLine}
                disabled={status === 'running'}
                onClick={() => setStatus('running')}
              >
                {status === 'running' ? 'Processando...' : 'Executar Validação'}
              </Button>
            </div>
          </div>
          <ScrollFade progress={fade.progress} />
        </div>
      )}
    </div>
  )
}
