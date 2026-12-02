'use client'

import { useTemplateCopy } from '@/components/foundations/template-copy/template-copy'

import { useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import type { Key } from 'react-aria-components'
import {
  RiCloseLine,
  RiCustomerServiceLine,
  RiSearchLine,
  RiSettings4Line,
  RiSideBarFill,
} from '@remixicon/react'
import { SettingsModal } from '@/components/application/settings/settings-modal'
import { Badge } from '@/components/base/badges/badge'
import { CloseButton } from '@/components/base/buttons/close-button'
import { Kbd } from '@/components/base/kbd/kbd'
import { TreeView, TreeViewItem } from '@/components/base/tree-view/tree-view'
import { cx } from '@/utils/cx'
import { DashboardTeamMenu, type SidebarUser } from './dashboard-team-menu'
import { DashboardUserMenu, type SidebarWorkspace } from './dashboard-user-menu'

/**
 * Figma sources:
 *   expanded  → Board UI → dashboard 1 → Sidebar (node 3731:2934)
 *   collapsed → Board UI → Sidebar (node 3768:3382)
 *
 * Floating sidebar panel. Expanded: 260px wide, p 12, radius/3xl (24px),
 * white 1px border, "Background/Sidebar Elevation" shadow, bg
 * background/secondary-default. Collapsed: 60px wide (36px icon items + 12px
 * padding); collapse button sits centered above the workspace avatar, quick
 * search becomes a 36px neutral-200 square, nav items become icon-only
 * squares, the team card reduces to its avatar.
 *
 * The two states morph into each other: the panel width animates while
 * labels / badges / kbd collapse via max-width + opacity.
 */

type IconComponent = ComponentType<{
  className?: string
  'aria-hidden'?: boolean | 'true' | 'false'
}>

/**
 * Collapsible text/badge slot: blurs + fades + shrinks away when the rail
 * closes, and blurs back in on expand. The icons/rows themselves stay pinned
 * in place — only these label/badge slots animate — so nothing jumps to center.
 */
function Collapsible({
  collapsed,
  children,
  className,
}: {
  collapsed: boolean
  children: ReactNode
  className?: string
}) {
  const localize = useTemplateCopy()
  return localize(
    <span
      className={cx(
        'flex min-w-0 items-center overflow-hidden transition-[max-width,opacity,filter] duration-300 ease-in-out',
        collapsed ? 'max-w-0 opacity-0 blur-[3px]' : 'max-w-full opacity-100 blur-0',
        className,
      )}
    >
      {children}
    </span>,
  )
}

function NavItem({
  icon: Icon,
  label,
  badge,
  isSelected = false,
  collapsed = false,
  href = '#',
  onSelect,
}: {
  icon: IconComponent
  label: string
  badge?: ReactNode
  isSelected?: boolean
  collapsed?: boolean
  href?: string
  /** SPA action for the row: renders a button instead of an anchor. */
  onSelect?: () => void
}) {
  const localize = useTemplateCopy()
  const className = cx(
    'flex items-center justify-between overflow-hidden rounded-2lg p-2',
    'transition-[width,background-color] duration-300 ease-in-out',
    collapsed ? 'w-9' : 'w-full',
    isSelected
      ? 'bg-linear-to-b from-accent-500 to-accent-600 shadow-nav-selected'
      : 'hover:bg-background-secondary-hover',
  )
  const content = (
    <>
      <span className="flex min-w-0 items-center gap-2">
        <Icon
          className={cx('size-5 shrink-0', isSelected ? 'text-text-white' : 'text-foreground-icon-secondary')}
          aria-hidden
        />
        <Collapsible collapsed={collapsed}>
          <span
            className={cx(
              'text-body-medium whitespace-nowrap',
              isSelected ? 'text-text-white' : 'text-text-secondary',
            )}
          >
            {label}
          </span>
        </Collapsible>
      </span>
      {badge && <Collapsible collapsed={collapsed}>{badge}</Collapsible>}
    </>
  )

  return localize(
    onSelect ? (
      <button
        type="button"
        onClick={onSelect}
        aria-current={isSelected ? 'page' : undefined}
        aria-label={label}
        title={collapsed ? label : undefined}
        className={className}
      >
        {content}
      </button>
    ) : (
      <a
        href={href}
        aria-current={isSelected ? 'page' : undefined}
        aria-label={label}
        title={collapsed ? label : undefined}
        className={className}
      >
        {content}
      </a>
    ),
  )
}

/** A primary navigation row. Rows without an `href` are decoration only. */
export interface DashboardNavItem {
  key: string
  label: string
  icon: IconComponent
  href?: string
  badge?: string | number
  /** SPA action for the row; renders a button instead of an anchor. */
  onSelect?: () => void
}

export interface DashboardNavSection {
  key: string
  label: string
  icon: IconComponent
  expandedIcon?: IconComponent
  items: readonly DashboardNavItem[]
}

/** Kept as a name for callers that typed their `selected` prop; any key works. */
export type DashboardNavKey = string

/** Comprov a admin's navigation. The default set is empty; the host passes
 *  its own items via the `items` prop. */
export const DASHBOARD_NAV: DashboardNavItem[] = []

/**
 * The primary rows. A component of its own so the closures over `collapsed`
 * and the search query live here: built inline in the sidebar, the compiler
 * could not tell they leave `mobile` untouched and dropped the sidebar's
 * manual memoization.
 */
function NavRows({
  items,
  sections,
  query,
  selected,
  collapsed,
  secondaryMatch,
  onSelect,
}: {
  items: readonly DashboardNavItem[]
  sections: readonly DashboardNavSection[]
  query: string
  selected: string
  collapsed: boolean
  /** Whether Suporte or Configurações matches, so "Nenhum resultado" only shows when nothing does. */
  secondaryMatch: boolean
  /** Called when any nav row is selected: used to dismiss the quick search overlay. */
  onSelect?: (key: string) => void
}) {
  const localize = useTemplateCopy()
  const seenSectionKeys = useRef<Set<Key>>(new Set(sections.map((section) => section.key)))
  const [expandedKeys, setExpandedKeys] = useState<Set<Key>>(
    () => new Set(sections.map((section) => section.key)),
  )

  useEffect(() => {
    const addedKeys = sections
      .map((section) => section.key)
      .filter((key) => !seenSectionKeys.current.has(key))
    if (addedKeys.length === 0) return

    for (const key of addedKeys) seenSectionKeys.current.add(key)
    setExpandedKeys((current) => new Set([...current, ...addedKeys]))
  }, [sections])

  const shown = items.filter((item) => item.label.toLocaleLowerCase().includes(query))
  const shownSections = sections
    .map((section) => {
      const sectionMatches = section.label.toLocaleLowerCase().includes(query)
      return {
        ...section,
        items: sectionMatches
          ? section.items
          : section.items.filter((item) => item.label.toLocaleLowerCase().includes(query)),
      }
    })
    .filter((section) => section.items.length > 0)
  const selectItem = (item: DashboardNavItem) => {
    onSelect?.(item.key)
    item.onSelect?.()
  }
  const renderItem = (item: DashboardNavItem) => {
    const isSelected = selected === item.key
    return (
      <NavItem
        key={item.key}
        icon={item.icon}
        label={item.label}
        href={item.href}
        onSelect={() => selectItem(item)}
        isSelected={isSelected}
        collapsed={collapsed}
        badge={
          item.badge !== undefined ? (
            <Badge color={isSelected ? 'primary' : 'neutral'}>{item.badge}</Badge>
          ) : undefined
        }
      />
    )
  }

  if (shown.length === 0 && shownSections.length === 0 && !secondaryMatch && !collapsed) {
    return localize(<p className="px-2 py-3 text-body-regular text-text-tertiary">Nenhum resultado</p>)
  }

  if (collapsed) {
    return (
      <>
        {shown.map(renderItem)}
        {shownSections.flatMap((section) => section.items.map(renderItem))}
      </>
    )
  }

  return (
    <>
      {shown.map(renderItem)}
      {shownSections.length > 0 && (
        <TreeView
          aria-label="Seções da navegação"
          selectionMode="none"
          size="sm"
          expandedKeys={query ? new Set(shownSections.map((section) => section.key)) : expandedKeys}
          onExpandedChange={setExpandedKeys}
          className="rounded-none border-0 bg-transparent p-0 shadow-none"
        >
          {shownSections.map((section) => (
            <TreeViewItem
              key={section.key}
              id={section.key}
              label={section.label}
              icon={section.icon}
              expandedIcon={section.expandedIcon}
            >
              {section.items.map((item) => {
                const isSelected = selected === item.key
                return (
                  <TreeViewItem
                    key={item.key}
                    id={item.key}
                    label={item.label}
                    textValue={item.label}
                    icon={item.icon}
                    iconClassName={cx(isSelected && 'text-text-white opacity-100')}
                    aria-current={isSelected ? 'page' : undefined}
                    className={() =>
                      cx(
                        'text-body-medium',
                        isSelected &&
                          'bg-linear-to-b from-accent-500 to-accent-600 text-text-white shadow-nav-selected',
                      )
                    }
                    onAction={() => selectItem(item)}
                    trailingContent={
                      item.badge !== undefined ? (
                        <Badge color={isSelected ? 'primary' : 'neutral'}>{item.badge}</Badge>
                      ) : undefined
                    }
                  />
                )
              })}
            </TreeViewItem>
          ))}
        </TreeView>
      )}
    </>
  )
}

export function DashboardSidebar({
  mobile = false,
  onClose,
  fluid = false,
  selected = 'home',
  items = DASHBOARD_NAV,
  sections = [],
  flat = false,
  className,
  user = {},
  workspace,
  onNavigate,
  onSignOut,
}: {
  /** Rendered inside the mobile drawer: always expanded, close button instead of collapse. */
  mobile?: boolean
  onClose?: () => void
  /** Expanded width fills its container below `lg` instead of the fixed
   *  260px (e.g. the landing page, where the sidebar isn't in a drawer).
   *  Collapsed width stays the fixed 60px rail at every breakpoint — the
   *  whole point of collapsing is to shrink, so it must never get
   *  overridden back to full width. */
  fluid?: boolean
  /** Which nav item shows the selected (filled blue) state. */
  selected?: DashboardNavKey
  /** Primary navigation rows. The host passes its own set. */
  items?: readonly DashboardNavItem[]
  /** Collapsible groups rendered as a BoardUI tree below the primary rows. */
  sections?: readonly DashboardNavSection[]
  /** Removes the floating panel treatment for a sidebar revealed beneath mobile content. */
  flat?: boolean
  className?: string
  /** Signed-in user shown at the bottom of the rail. */
  user?: SidebarUser
  /** Tenant/workspace shown at the top of the rail. */
  workspace?: SidebarWorkspace
  /** SPA navigation callback shared by the nav rows and the account menus. */
  onNavigate?: (page: string) => void
  /** Connects the account menu's sign-out row. */
  onSignOut?: () => void
} = {}) {
  const localize = useTemplateCopy()
  const [collapsedState, setCollapsed] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [suppressUserHover, setSuppressUserHover] = useState(false)
  const [searchActive, setSearchActive] = useState(false)
  const [query, setQuery] = useState('')
  const searchTriggerRef = useRef<HTMLButtonElement>(null)
  const searchFieldRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const collapsed = mobile ? false : collapsedState
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const matches = (label: string) => label.toLocaleLowerCase().includes(normalizedQuery)
  const secondaryLabels = ['Suporte', 'Configurações']
  const secondaryMatch = secondaryLabels.some(matches)

  const activateSearch = useCallback(() => {
    if (!mobile) setCollapsed(false)
    setSearchActive(true)
  }, [mobile])

  const deactivateSearch = useCallback((restoreFocus: boolean) => {
    setQuery('')
    setSearchActive(false)
    if (restoreFocus) {
      window.requestAnimationFrame(() => searchTriggerRef.current?.focus())
    }
  }, [])

  useEffect(() => {
    if (!searchActive) return
    const frame = window.requestAnimationFrame(() => searchInputRef.current?.focus())
    return () => window.cancelAnimationFrame(frame)
  }, [searchActive])

  useEffect(() => {
    if (!searchActive) return

    const onOutsideClick = (event: MouseEvent) => {
      const target = event.target
      if (target instanceof Node && searchFieldRef.current?.contains(target)) return
      deactivateSearch(false)
    }

    document.addEventListener('click', onOutsideClick)
    return () => document.removeEventListener('click', onOutsideClick)
  }, [deactivateSearch, searchActive])

  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if (event.key.toLocaleLowerCase() === 'l' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        activateSearch()
      }
    }

    window.addEventListener('keydown', onShortcut)
    return () => window.removeEventListener('keydown', onShortcut)
  }, [activateSearch])

  return localize(
    <aside
      className={cx(
        'flex h-full shrink-0 flex-col justify-between overflow-hidden',
        flat
          ? 'bg-background-full'
          : 'rounded-3xl border border-border-button-white bg-background-secondary-default shadow-sidebar',
        'transition-[width] duration-300 ease-in-out',
        // Collapsed rail keeps the 60px spec: 1px border + 11px padding on each
        // side leaves an exactly 36px column so the w-9 (36px) icon items center.
        collapsed ? 'w-15 px-2.75 py-3' : fluid ? 'w-full p-3 lg:w-65' : 'w-65 p-3',
        className,
      )}
    >
      {/* `overflow-y: auto` forces the x axis to clip too, and this box hugs
          its contents on every side — so the selected item's 1px ring, the
          profile's hover pill (which outsets 6px) and focus rings all landed
          outside it. Padding moves the clip edge out; the matching negative
          margin borrows that space back from the rail's own padding, leaving
          every child exactly where it was. */}
      <div className="-m-2 flex min-h-0 w-[calc(100%+16px)] flex-col gap-3 overflow-y-auto p-2 scrollbar-none">
        {/* Workspace switcher / collapse control */}
        <div
          className={cx(
            'flex w-full transition-[gap] duration-300 ease-in-out',
            collapsed
              ? 'flex-col-reverse items-start justify-center gap-2.5'
              : 'flex-row items-center justify-between',
          )}
        >
          {/* The clip is here to hide the label as `max-width` animates shut,
              but it also cropped the trigger's hover pill down to four corner
              arcs. Same trick as the scroller: pad the clip box out by the
              pill's 8px reach and pull it back with a negative margin, so the
              widths below are 16px larger than the footprint they produce. */}
          <div
            className={cx(
              '-m-2 min-w-0 overflow-hidden p-2 transition-[max-width,opacity,transform] duration-300 ease-in-out',
              mobile && flat && searchActive
                ? 'max-w-0 scale-95 opacity-0'
                : 'max-w-51.5 scale-100 opacity-100',
            )}
          >
            <DashboardUserMenu
              collapsed={collapsed}
              suppressHover={suppressUserHover}
              onHoverSuppressionEnd={() => setSuppressUserHover(false)}
              workspace={workspace}
              onNavigate={onNavigate}
              onOpenSettings={() => setSettingsOpen(true)}
              avatarClassName={
                flat ? 'bg-background-tertiary-default dark:bg-background-secondary-default' : undefined
              }
            />
          </div>
          {mobile && flat ? (
            <div
              ref={searchFieldRef}
              className={cx(
                'flex h-9 items-center overflow-hidden rounded-full bg-background-tertiary-default transition-[width,box-shadow] duration-300 ease-in-out',
                searchActive
                  ? 'w-full gap-2 pe-2.5 ps-2 ring-2 ring-inset ring-border-button-active'
                  : 'w-9 gap-0 px-2',
              )}
            >
              <button
                ref={searchTriggerRef}
                type="button"
                aria-label="Busca"
                onClick={activateSearch}
                className="flex size-5 shrink-0 cursor-pointer items-center justify-center text-foreground-icon-secondary"
              >
                <RiSearchLine className="size-5" aria-hidden />
              </button>
              <input
                ref={searchInputRef}
                type="search"
                aria-label="Filtrar navegação"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    deactivateSearch(true)
                  }
                }}
                placeholder="Buscar..."
                tabIndex={searchActive ? 0 : -1}
                className={cx(
                  'min-w-0 bg-transparent text-body-medium tracking-[-0.015em] text-text-primary outline-none placeholder:text-text-tertiary',
                  'transition-[width,opacity] duration-200 ease-in-out',
                  searchActive
                    ? 'w-full flex-1 opacity-100 delay-100'
                    : 'pointer-events-none w-0 flex-none opacity-0 delay-0',
                )}
              />
              <CloseButton
                size="2xs"
                aria-label="Limpar busca"
                onClick={() => deactivateSearch(true)}
                className={cx(
                  'shrink-0 bg-background-tertiary-hover transition-opacity duration-150',
                  searchActive ? 'opacity-100 delay-150' : 'pointer-events-none opacity-0 delay-0',
                )}
              />
            </div>
          ) : mobile ? (
            <button
              type="button"
              aria-label="Fechar menu"
              onClick={onClose}
              className="cursor-pointer text-foreground-icon-secondary"
            >
              <RiCloseLine className="size-5" aria-hidden />
            </button>
          ) : (
            <button
              type="button"
              aria-label={collapsed ? 'Expandir menu' : 'Recolher menu'}
              aria-expanded={!collapsed}
              onClick={() => {
                const isExpanding = collapsedState
                if (!isExpanding) deactivateSearch(false)
                setCollapsed(!collapsedState)
                setSuppressUserHover(isExpanding)
              }}
              className={cx(
                'cursor-pointer text-foreground-icon-secondary transition-transform duration-300 ease-in-out',
                collapsed && 'flex w-9 items-center justify-center',
              )}
            >
              <RiSideBarFill
                className={cx(
                  'size-5 transition-transform duration-300 ease-in-out',
                  collapsed ? 'rtl:-scale-x-100' : '-scale-x-100 rtl:scale-x-100',
                )}
                aria-hidden
              />
            </button>
          )}
        </div>

        <div className="flex w-full flex-col gap-3">
          {/* Quick search */}
          {!flat &&
            (searchActive && !collapsed ? (
              <div
                ref={searchFieldRef}
                className="flex w-full items-center gap-2 rounded-full bg-background-tertiary-default py-2 pe-2.5 ps-2 ring-2 ring-inset ring-border-button-active transition-[background-color,box-shadow] duration-(--input-transition-ms) ease"
              >
                <RiSearchLine className="size-5 shrink-0 text-foreground-icon-secondary" aria-hidden />
                <input
                  ref={searchInputRef}
                  type="search"
                  aria-label="Filtrar navegação"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault()
                      deactivateSearch(true)
                    }
                  }}
                  placeholder="Buscar na navegação…"
                  className="min-w-0 flex-1 bg-transparent text-body-medium text-text-primary outline-none placeholder:text-text-tertiary"
                />
                <CloseButton
                  size="2xs"
                  aria-label="Limpar busca"
                  onClick={() => deactivateSearch(true)}
                  className="bg-background-tertiary-hover"
                />
              </div>
            ) : (
              <button
                ref={searchTriggerRef}
                type="button"
                aria-label="Busca rápida"
                title={collapsed ? 'Busca rápida' : undefined}
                onClick={activateSearch}
                className={cx(
                  'flex cursor-pointer items-center gap-2 p-2 hover:bg-background-tertiary-hover/55',
                  'transition-[width,border-radius,background-color] duration-300 ease-in-out',
                  collapsed
                    ? 'w-9 rounded-full bg-background-tertiary-default'
                    : 'w-full rounded-full bg-background-tertiary-default',
                )}
              >
                <span className={cx('flex min-w-0 items-center gap-2', !collapsed && 'flex-1')}>
                  <RiSearchLine className="size-5 shrink-0 text-foreground-icon-secondary" aria-hidden />
                  <Collapsible collapsed={collapsed}>
                    <span className="text-body-medium whitespace-nowrap text-text-secondary">
                      Busca rápida
                    </span>
                  </Collapsible>
                </span>
                <Collapsible collapsed={collapsed}>
                  <Kbd>⌘L</Kbd>
                </Collapsible>
              </button>
            ))}

          {/* Primary nav. The 2px inset is for the expanded rail only: the
              collapsed column is exactly as wide as a 36px item, so padding
              here pushes every item 2px right and the rail's own clip shaves
              that much off its selected fill and hover state. */}
          <nav className={cx('flex w-full flex-col gap-1', !collapsed && 'px-0.5')}>
            <NavRows
              items={items}
              sections={sections}
              query={normalizedQuery}
              selected={selected}
              collapsed={collapsed}
              secondaryMatch={secondaryMatch}
              onSelect={() => {
                deactivateSearch(false)
              }}
            />
          </nav>
        </div>
      </div>

      <div className="flex w-full shrink-0 flex-col gap-3">
        {/* Secondary nav */}
        <nav className="flex w-full flex-col gap-1">
          {matches('Suporte') && (
            <NavItem
              icon={RiCustomerServiceLine}
              label="Suporte"
              href="mailto:suporte@comprova.com.br"
              collapsed={collapsed}
            />
          )}
          {matches('Configurações') && (
            <NavItem
              icon={RiSettings4Line}
              label="Configurações"
              collapsed={collapsed}
              onSelect={() => setSettingsOpen(true)}
            />
          )}
        </nav>

        {/* Team card → opens the profile menu next to the sidebar */}
        <DashboardTeamMenu
          collapsed={collapsed}
          user={user}
          onNavigate={onNavigate}
          onOpenSettings={() => setSettingsOpen(true)}
          onSignOut={onSignOut}
          className={flat ? 'bg-background-secondary-default!' : undefined}
        />
      </div>

      <SettingsModal isOpen={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </aside>,
  )
}
