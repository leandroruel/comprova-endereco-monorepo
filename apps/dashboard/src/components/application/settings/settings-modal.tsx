'use client'

import { useEffect, useRef, useState, type ComponentType } from 'react'
import { RiCheckboxCircleFill, RiLockPasswordLine, RiPaletteLine, RiSchoolLine } from '@remixicon/react'
import { CloseButton } from '@/components/base/buttons/close-button'
import { Modal } from '@/components/base/modal/modal'
import { ScrollFade, useScrollFade } from '@/components/foundations/scroll-fade/scroll-fade'
import { cx } from '@/utils/cx'
import { SettingsAppearance } from './settings-appearance'
import { SettingsProfile } from './settings-profile'
import { SettingsSecurity } from './settings-security'

/**
 * Figma sources: Board UI → "Settings/Profile" (node 4081:13943).
 *
 * The app-wide settings modal, opened from any sidebar's "Settings" item.
 *
 * Shell (1:1 with Figma):
 *   backdrop  color/bg_separator — black at 20%.
 *   panel     871×614 (max-height 614), radius/3xl (24px), white, shadow/xs.
 *   rail      240px desktop / 192px compact, bg background/secondary, 1px right border, p 10.
 *   content   px 32, title row fixed; the page scrolls when taller than the shell.
 *
 * Open/close animation: fade + blur + scale, reversed on close.
 */

export type SettingsPage = 'profile' | 'security' | 'appearance'

export interface SettingsModalProps {
  /** Controlled open state, owned by the host page, sidebar, or menu. */
  isOpen: boolean
  /** Called by the backdrop, close button, and Escape key. */
  onClose: () => void
  /** Page selected each time the modal opens. */
  defaultPage?: SettingsPage
}

type IconComponent = ComponentType<{
  className?: string
  'aria-hidden'?: boolean | 'true' | 'false'
}>

interface NavEntry {
  label: string
  icon: IconComponent
  /** Only pages that exist are navigable; the rest render as static rows. */
  page?: SettingsPage
}

const NAV_GROUPS: { label: string; items: NavEntry[] }[] = [
  {
    label: 'Configurações',
    items: [
      { label: 'Perfil', icon: RiSchoolLine, page: 'profile' },
      { label: 'Segurança', icon: RiLockPasswordLine, page: 'security' },
      { label: 'Aparência', icon: RiPaletteLine, page: 'appearance' },
    ],
  },
]

const PAGE_TITLES: Record<SettingsPage, string> = {
  profile: 'Perfil',
  security: 'Segurança',
  appearance: 'Aparência',
}

export function SettingsModal({ isOpen, onClose, defaultPage = 'profile' }: SettingsModalProps) {
  const [page, setPage] = useState<SettingsPage>(defaultPage)
  const contentRef = useRef<HTMLDivElement>(null)
  const { reset: resetContentFade, ...contentFade } = useScrollFade()
  const { reset: resetNavFade, ...navFade } = useScrollFade()

  // "Saved" toast — floats above the panel's bottom edge for ~2s whenever a
  // profile field commits a change (Enter / blur).
  const [savedPhase, setSavedPhase] = useState<'hidden' | 'shown' | 'leaving'>('hidden')
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const showSavedToast = () => {
    if (savedTimer.current) clearTimeout(savedTimer.current)
    setSavedPhase('shown')
    savedTimer.current = setTimeout(() => {
      setSavedPhase('leaving')
      savedTimer.current = setTimeout(() => setSavedPhase('hidden'), 220)
    }, 2000)
  }

  useEffect(() => {
    if (isOpen) {
      setPage(defaultPage)
      setSavedPhase('hidden')
      resetContentFade()
      resetNavFade()
    }
  }, [isOpen, defaultPage, resetContentFade, resetNavFade])

  useEffect(
    () => () => {
      if (savedTimer.current) clearTimeout(savedTimer.current)
    },
    [],
  )

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      size="xl"
      aria-label="Settings"
      overlayClassName="[&>div:last-child]:max-w-[871px]"
      className="h-[614px] max-h-[calc(100dvh-32px)] w-full gap-0 py-0"
    >
      <div className="flex min-h-0 flex-1">
        {/* Nav rail — the board-team dropdown group/item recipe */}
        <div className="relative w-14 shrink-0 border-e border-separator-border bg-background-secondary-default sm:w-48 lg:w-60">
          <nav
            aria-label="Settings sections"
            onScroll={navFade.onScroll}
            className="flex h-full flex-col gap-5 overflow-y-auto p-2.5"
          >
            {NAV_GROUPS.map((group) => (
              <div key={group.label} className="flex w-full flex-col gap-1.5 pt-1">
                <span className="hidden ps-2 text-body-medium text-text-secondary sm:block">
                  {group.label}
                </span>
                <div className="flex w-full flex-col gap-1">
                  {group.items.map((item) => {
                    const selected = item.page !== undefined && item.page === page
                    const Icon = item.icon
                    return (
                      // Plain <button>, not the ghost Button variant: ghost is
                      // the accent-tinted action style (accent-100 background /
                      // accent-700 label), while the settings rail is a neutral
                      // navigation list. This is the official settings-modal
                      // row recipe, so the rail stays neutral in light and dark.
                      <button
                        key={`${group.label}:${item.label}`}
                        type="button"
                        aria-label={item.label}
                        title={item.label}
                        aria-current={selected ? 'page' : undefined}
                        onClick={() => {
                          if (!item.page) return
                          setPage(item.page)
                          if (contentRef.current) contentRef.current.scrollTop = 0
                          resetContentFade()
                        }}
                        className={cx(
                          'flex w-full cursor-pointer items-center gap-2 rounded-2lg p-2 text-start',
                          'outline-none transition-colors duration-150 ease focus-visible:ring-2 focus-visible:ring-border-focus-ring',
                          selected
                            ? 'bg-background-secondary-hover'
                            : 'hover:bg-background-secondary-hover/60',
                        )}
                      >
                        <Icon className="size-5 shrink-0 text-foreground-icon-secondary" aria-hidden />
                        <span
                          className={cx(
                            'hidden truncate text-body-medium sm:block',
                            selected ? 'text-text-primary' : 'text-text-secondary',
                          )}
                        >
                          {item.label}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            ))}
          </nav>
          <ScrollFade progress={navFade.progress} surfaceClassName="from-background-secondary-default" />
        </div>

        {/* Content pane — fixed title row, scrollable page below */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center justify-between px-8 pt-8 pb-3">
            <h2 className="text-title-3-medium text-text-primary">{PAGE_TITLES[page]}</h2>
            <CloseButton size="sm" aria-label="Close settings" onClick={onClose} />
          </div>
          <div className="relative min-h-0 flex-1">
            <div
              ref={contentRef}
              className="h-full overflow-y-auto px-8 pb-8"
              onScroll={contentFade.onScroll}
            >
              {page === 'profile' ? (
                <SettingsProfile onSaved={showSavedToast} />
              ) : page === 'security' ? (
                <SettingsSecurity />
              ) : (
                <SettingsAppearance />
              )}
            </div>
            <ScrollFade progress={contentFade.progress} surfaceClassName="from-background-full" />
          </div>
        </div>
      </div>

      {/* Saved toast — rises above the panel's bottom edge after a save. */}
      <div
        aria-live="polite"
        className={cx(
          'pointer-events-none absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1',
          'rounded-full border border-border-button-default bg-background-primary-default py-1 ps-1.5 pe-2.5 shadow-dropdown',
          'transition-[opacity,transform,filter] duration-200 ease-out',
          savedPhase === 'shown' && 'translate-y-0 scale-100 opacity-100 blur-0',
          savedPhase === 'hidden' && 'translate-y-3 scale-90 opacity-0 blur-[2px]',
          savedPhase === 'leaving' && '-translate-y-2.5 scale-90 opacity-0 blur-[2px]',
        )}
      >
        <RiCheckboxCircleFill className="size-4 shrink-0 text-notification-success-foreground" aria-hidden />
        <span className="text-body-2-medium whitespace-nowrap text-text-primary">Saved</span>
      </div>
    </Modal>
  )
}
