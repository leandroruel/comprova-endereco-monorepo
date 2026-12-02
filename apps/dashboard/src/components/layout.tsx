import { type ReactNode, useMemo } from 'react'
import { isAdminRole } from '@/api/auth'
import { DashboardSidebar } from '@/components/application/dashboard/dashboard-sidebar'
import type {
  DashboardNavItem,
  DashboardNavSection,
} from '@/components/application/dashboard/dashboard-sidebar'
import { Alerts } from '@/components/base/alert/alert'
import {
  RiBankCardLine,
  RiBuildingLine,
  RiChatAiLine,
  RiFileSearchLine,
  RiHomeLine,
  RiQrCodeLine,
  RiStackLine,
  RiTerminalBoxLine,
  RiToolsLine,
  RiSettings2Line,
} from '@remixicon/react'

/** Itens de navegação da SPA. */
const homeNavItem: DashboardNavItem = { key: 'home', label: 'Principal', icon: RiHomeLine }

const sandboxNavItems: readonly DashboardNavItem[] = [
  { key: 'validations', label: 'Validations', icon: RiFileSearchLine },
  { key: 'bulk', label: 'Bulk Search', icon: RiChatAiLine },
]

const adminToolsNavItems: readonly DashboardNavItem[] = [
  { key: 'debug-nf3e-qrcode', label: 'NF3 QRCode Debugger', icon: RiQrCodeLine },
]

const administrationNavItems: readonly DashboardNavItem[] = [
  { key: 'services', label: 'Services', icon: RiStackLine },
  { key: 'plans', label: 'Plans & Billing', icon: RiBankCardLine },
  { key: 'organizations', label: 'Organizations', icon: RiBuildingLine },
]

export function DashboardLayout({
  children,
  onLogout,
  userName,
  userEmail,
  userRole,
  onNavigate,
  activePage: _activePage,
}: {
  children: ReactNode
  onLogout?: () => void
  userName?: string
  userEmail?: string
  userRole?: string
  onNavigate?: (page: string) => void
  activePage?: string
}) {
  const navigate = (page: string) => {
    onNavigate?.(page)
  }

  const navItems = useMemo<readonly DashboardNavItem[]>(
    () => [{ ...homeNavItem, onSelect: () => navigate(homeNavItem.key) }],
    [navigate],
  )

  const navSections = useMemo<readonly DashboardNavSection[]>(() => {
    const sections: DashboardNavSection[] = [
      ...(isAdminRole(userRole)
        ? [
            { key: 'admin-tools', label: 'Admin tools', icon: RiToolsLine, items: adminToolsNavItems },
            {
              key: 'administration',
              label: 'Administration',
              icon: RiSettings2Line,
              items: administrationNavItems,
            },
          ]
        : []),
      { key: 'sandbox', label: 'Sandbox', icon: RiTerminalBoxLine, items: sandboxNavItems },
    ]
    return sections.map((section) => ({
      ...section,
      items: section.items.map((item) => ({
        ...item,
        onSelect: () => navigate(item.key),
      })),
    }))
  }, [navigate, userRole])

  const workspace = {
    name: 'comprova',
    email: 'painel administrativo',
    initials: 'C',
  }

  const user = useMemo(
    () => ({
      name: userName,
      email: userEmail,
      role: userRole,
    }),
    [userName, userEmail, userRole],
  )

  return (
    <div className="flex min-h-screen w-full bg-background-full">
      <DashboardSidebar
        className="sticky top-3 m-3 hidden h-[calc(100vh-24px)] shrink-0 lg:flex"
        items={navItems}
        sections={navSections}
        user={user}
        workspace={workspace}
        onSignOut={onLogout}
      />

      <div className="min-w-0 flex-1 relative">
        <div className="flex w-full pt-10 pb-14 px-6 sm:px-10">
          <main className="w-full min-w-0 flex-col gap-3">
            <Alerts className="mb-3" />
            {children}
          </main>
        </div>
      </div>
    </div>
  )
}
