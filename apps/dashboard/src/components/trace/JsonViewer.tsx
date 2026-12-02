import { useRef, useState } from 'react'
import {
  RiArrowDownSLine,
  RiArrowRightSLine,
  RiBracesLine,
  RiCheckLine,
  RiContractUpDownLine,
  RiExpandUpDownLine,
  RiFileCopyLine,
  RiTextWrap,
} from '@remixicon/react'
import { Button } from '@/components/base/buttons/button'
import { SegmentedControl, SegmentedControlItem } from '@/components/base/segmented-control/segmented-control'
import { cx } from '@/utils/cx'
import { copyText } from './meta'

type JsonValue = unknown

const isContainer = (value: JsonValue): value is Record<string, JsonValue> | JsonValue[] =>
  typeof value === 'object' && value !== null

const entriesOf = (
  value: Record<string, JsonValue> | JsonValue[],
): ReadonlyArray<readonly [string, JsonValue]> =>
  Array.isArray(value) ? value.map((item, index) => [String(index), item] as const) : Object.entries(value)

const collectContainerPaths = (
  value: JsonValue,
  path = '$',
  depth = 0,
  paths: string[] = [],
  minDepth = 1,
): string[] => {
  if (!isContainer(value)) return paths
  // O nó raiz fica aberto no modo auto; os filhos containers entram recolhidos.
  if (depth >= minDepth) paths.push(path)
  for (const [key, child] of entriesOf(value)) {
    collectContainerPaths(child, `${path}.${key}`, depth + 1, paths, minDepth)
  }
  return paths
}

const primitiveText = (value: JsonValue): string => {
  if (typeof value === 'string') return JSON.stringify(value)
  if (value === null) return 'null'
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value) ?? 'null'
}

const primitiveClass = (value: JsonValue): string => {
  if (typeof value === 'string') return 'text-status-lime-text'
  if (value === null) return 'text-status-rose-text'
  if (typeof value === 'number') return 'text-status-yellow-text'
  if (typeof value === 'boolean') return 'text-status-purple-text'
  return 'text-text-secondary'
}

type TokenKind = 'plain' | 'key' | 'string' | 'number' | 'boolean' | 'null'

interface JsonToken {
  readonly text: string
  readonly kind: TokenKind
}

const TOKEN_PATTERN =
  /("(?:\\u[\da-fA-F]{4}|\\[^u]|[^\\"])*"\s*:|"(?:\\u[\da-fA-F]{4}|\\[^u]|[^\\"])*"|true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g

const KIND_CLASS: Readonly<Record<TokenKind, string>> = {
  plain: 'text-text-secondary',
  key: 'text-status-blue-text',
  string: 'text-status-lime-text',
  number: 'text-status-yellow-text',
  boolean: 'text-status-purple-text',
  null: 'text-status-rose-text',
}

const classify = (token: string): TokenKind => {
  if (token.endsWith(':')) return 'key'
  if (token.startsWith('"')) return 'string'
  if (token === 'true' || token === 'false') return 'boolean'
  if (token === 'null') return 'null'
  return 'number'
}

/** Tokeniza uma linha de JSON sem dependência externa. */
const tokenizeLine = (line: string): JsonToken[] => {
  const tokens: JsonToken[] = []
  let cursor = 0
  for (const match of line.matchAll(TOKEN_PATTERN)) {
    const index = match.index ?? 0
    if (index > cursor) tokens.push({ text: line.slice(cursor, index), kind: 'plain' })
    tokens.push({ text: match[0], kind: classify(match[0]) })
    cursor = index + match[0].length
  }
  if (cursor < line.length) tokens.push({ text: line.slice(cursor), kind: 'plain' })
  return tokens
}

function JsonNode({
  label,
  value,
  path,
  depth,
  collapsed,
  onToggle,
}: {
  readonly label: string | null
  readonly value: JsonValue
  readonly path: string
  readonly depth: number
  readonly collapsed: ReadonlySet<string>
  readonly onToggle: (path: string) => void
}) {
  const container = isContainer(value)
  const entries = container ? entriesOf(value) : []
  const open = container && !collapsed.has(path)

  return (
    <div>
      <div
        className="flex items-start gap-1.5 py-0.5 font-mono text-body-2-regular"
        style={{ paddingLeft: depth * 16 }}
      >
        {container ? (
          <Button
            iconOnly
            variant="ghost"
            size="xs"
            leadingIcon={open ? RiArrowDownSLine : RiArrowRightSLine}
            onClick={() => onToggle(path)}
            aria-expanded={open}
            aria-label={`${open ? 'Recolher' : 'Expandir'} ${label ?? 'nó raiz'}`}
            className="-ms-1 mt-0.5"
          />
        ) : (
          <span aria-hidden className="mt-0.5 w-4 shrink-0" />
        )}

        {label !== null && (
          <>
            <span className="shrink-0 text-status-blue-text">{label}</span>
            <span className="shrink-0 text-text-tertiary">:</span>
          </>
        )}

        {container ? (
          <span className="text-text-secondary">
            {Array.isArray(value) ? `[${entries.length}]` : `{${entries.length}}`}
          </span>
        ) : (
          <span className={cx('break-all', primitiveClass(value))}>{primitiveText(value)}</span>
        )}
      </div>

      {open &&
        entries.map(([key, child]) => (
          <JsonNode
            key={`${path}.${key}`}
            label={Array.isArray(value) ? `${key}` : key}
            value={child}
            path={`${path}.${key}`}
            depth={depth + 1}
            collapsed={collapsed}
            onToggle={onToggle}
          />
        ))}
    </div>
  )
}

export interface JsonViewerProps {
  readonly value: JsonValue
  readonly initialExpansion?: 'auto' | 'expanded' | 'collapsed'
  readonly className?: string
}

export function JsonViewer({ value, initialExpansion = 'auto', className }: JsonViewerProps) {
  const pretty = JSON.stringify(value, null, 2) ?? 'null'
  const lines = pretty.split('\n')
  const [view, setView] = useState<'tree' | 'raw'>('tree')
  const [wrap, setWrap] = useState(false)
  const [showLineNumbers, setShowLineNumbers] = useState(true)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        initialExpansion === 'expanded'
          ? []
          : collectContainerPaths(value, '$', 0, [], initialExpansion === 'collapsed' ? 0 : 1),
      ),
  )
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const toggleNode = (path: string): void => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const expandAll = (): void => {
    setCollapsed(new Set())
  }

  const collapseAll = (): void => {
    setCollapsed(new Set(collectContainerPaths(value, '$', 0)))
  }

  const handleCopy = async (): Promise<void> => {
    const ok = await copyText(pretty)
    setCopyState(ok ? 'copied' : 'failed')
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopyState('idle'), 1600)
  }

  const linesWithNumbers = String(lines.length).length

  return (
    <div
      className={cx(
        'overflow-hidden rounded-xl border border-border-button-default bg-background-primary-default',
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-separator-border bg-background-secondary-default px-3 py-2">
        <SegmentedControl
          aria-label="Modo de visualização do JSON"
          selectedKeys={[view]}
          onSelectionChange={(keys) => {
            const next = Array.from(keys)[0]
            if (next === 'tree' || next === 'raw') setView(next)
          }}
        >
          <SegmentedControlItem id="tree" className="gap-1.5">
            <RiBracesLine className="size-3.5" aria-hidden />
            Árvore
          </SegmentedControlItem>
          <SegmentedControlItem id="raw" className="gap-1.5">
            <RiTextWrap className="size-3.5" aria-hidden />
            Bruto
          </SegmentedControlItem>
        </SegmentedControl>

        <div className="flex flex-wrap items-center gap-1">
          {view === 'tree' ? (
            <>
              <Button variant="ghost" size="xs" onClick={expandAll} leadingIcon={RiExpandUpDownLine}>
                Expandir JSON
              </Button>
              <Button variant="ghost" size="xs" onClick={collapseAll} leadingIcon={RiContractUpDownLine}>
                Recolher JSON
              </Button>
            </>
          ) : (
            <Button
              variant="ghost"
              size="xs"
              aria-pressed={wrap}
              onClick={() => setWrap((current) => !current)}
              leadingIcon={RiTextWrap}
            >
              Quebrar linha
            </Button>
          )}
          {view === 'raw' && (
            <Button
              variant="ghost"
              size="xs"
              aria-pressed={showLineNumbers}
              onClick={() => setShowLineNumbers((current) => !current)}
            >
              Números
            </Button>
          )}
          <Button
            variant="secondary"
            size="xs"
            onClick={() => void handleCopy()}
            aria-label="Copiar JSON"
            leadingIcon={copyState === 'copied' ? RiCheckLine : RiFileCopyLine}
          >
            {copyState === 'copied' ? 'Copiado' : copyState === 'failed' ? 'Falhou' : 'Copiar'}
          </Button>
        </div>
      </div>

      {view === 'tree' ? (
        <div className="p-3" dir="ltr">
          <JsonNode
            label={null}
            value={value}
            path="$"
            depth={0}
            collapsed={collapsed}
            onToggle={toggleNode}
          />
        </div>
      ) : (
        <div
          className={cx('bg-background-secondary-default', wrap ? 'overflow-x-hidden' : 'overflow-x-auto')}
        >
          <pre className="min-w-full p-4 font-mono text-body-2-regular" dir="ltr">
            <code>
              {lines.map((line, index) => (
                <span key={index} className="flex">
                  {showLineNumbers && (
                    <span
                      aria-hidden
                      className="me-3 inline-block shrink-0 text-end text-text-placeholder select-none"
                      style={{ width: `${linesWithNumbers}ch` }}
                    >
                      {index + 1}
                    </span>
                  )}
                  <span className={cx('flex-1', wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre')}>
                    {tokenizeLine(line).map((token, tokenIndex) => (
                      <span key={tokenIndex} className={KIND_CLASS[token.kind]}>
                        {token.text}
                      </span>
                    ))}
                  </span>
                </span>
              ))}
            </code>
          </pre>
        </div>
      )}
    </div>
  )
}
