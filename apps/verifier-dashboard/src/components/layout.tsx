import { useState, type ComponentType } from 'react'
import {
  RiLogoutBoxRLine as LogOut,
  RiDashboardLine as LayoutDashboard,
  RiTeamLine as Users,
  RiShieldCheckLine as ShieldCheck,
  RiFileSearchLine as FileSearch,
  RiWallet3Line as Wallet,
  RiMenuLine as Menu,
  RiCloseLine as X,
} from '@remixicon/react'
import { Avatar } from '@/components/base/avatar/avatar'
import { Select, SelectItem } from '@/components/base/select/select'
import { Button, Separator } from '@/components/ui'

interface LayoutProps {
  user: { id: string; email: string; name: string; role: string }
  onLogout: () => void
  currentRoute: Route
  setRoute: (route: Route) => void
  organizations: Array<{ tenantId: string; name: string; onboardingStatus: string; role: string | null }>
  activeOrgId: string | null
  setActiveOrgId: (id: string | null) => void
  children: React.ReactNode
}

type Route =
  'login' | 'onboarding' | 'terms' | 'dashboard' | 'members' | 'integrations' | 'validations' | 'wallet'
type NavIcon = ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>

const navItems: Array<{ label: string; route: Route; icon: NavIcon }> = [
  { label: 'Visão geral', route: 'dashboard', icon: LayoutDashboard },
  { label: 'Validações', route: 'validations', icon: FileSearch },
  { label: 'Wallet', route: 'wallet', icon: Wallet },
  { label: 'Membros', route: 'members', icon: Users },
  { label: 'Integrações', route: 'integrations', icon: ShieldCheck },
]

export function Layout({
  user,
  onLogout,
  currentRoute,
  setRoute,
  organizations,
  activeOrgId,
  setActiveOrgId,
  children,
}: LayoutProps) {
  const [sidebarOpen, setSidebarOpen] = useState(false)

  return (
    <div className="h-screen bg-background lg:flex">
      <nav
        className={`fixed inset-y-0 left-0 w-64 bg-card border-r border-border z-20 transform transition-transform duration-200 md:translate-x-0 lg:static lg:inset-0 ${sidebarOpen ? 'translate-x-0' : 'translate-x-[-100%]'}`}
      >
        <div className="flex items-center justify-between h-14 px-6 border-b border-background">
          <div className="flex items-center gap-2">
            <span className="text-xl font-bold tracking-tight">comprova</span>
            <span className="ml-1 text-sm text-muted-foreground">.endereco</span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Fechar menu"
            onClick={() => setSidebarOpen(false)}
            className="md:hidden"
            leadingIcon={X}
          ></Button>
        </div>
        <div className="flex h-full flex-col py-6 overflow-y-auto">
          <div className="px-4 space-y-2">
            <p className="px-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Organização
            </p>
            <Select
              aria-label="Organização ativa"
              placeholder="Selecionar organização"
              selectedKey={activeOrgId ?? null}
              onSelectionChange={(key) => setActiveOrgId(key === null ? null : String(key))}
              className="w-full"
            >
              {organizations.map((org) => (
                <SelectItem key={org.tenantId} id={org.tenantId}>
                  {org.name} ({org.role})
                </SelectItem>
              ))}
            </Select>
            {navItems.map((item) => (
              <Button
                key={item.route}
                type="button"
                variant={currentRoute === item.route ? 'secondary' : 'ghost'}
                onClick={() => {
                  setRoute(item.route)
                  setSidebarOpen(false)
                }}
                aria-current={currentRoute === item.route ? 'page' : undefined}
                className="w-full justify-start gap-3 rounded-lg px-3 py-2"
                leadingIcon={item.icon}
              >
                {item.label}
              </Button>
            ))}
          </div>
          <div className="mt-auto px-4 pb-6 space-y-2">
            <Separator />
            <p className="px-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Conta
            </p>
            <Button
              type="button"
              variant="destructive"
              onClick={onLogout}
              className="w-full justify-start gap-3 rounded-lg px-3 py-2"
              leadingIcon={LogOut}
            >
              Sair
            </Button>
          </div>
        </div>
      </nav>

      {/* Overlay para mobile */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-10 bg-black/50 md:hidden" onClick={() => setSidebarOpen(false)} />
      )}

      {/* Conteúdo principal */}
      <div
        className={`flex-1 min-w-0 h-full sm:${sidebarOpen ? 'translate-x-[256px]' : ''} transition-transform duration-200 md:pl-64 lg:pl-0`}
      >
        {/* Header mobile */}
        <div className="lg:hidden flex items-center justify-between h-14 px-4 border-b border-background">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Abrir menu"
            onClick={() => setSidebarOpen(true)}
            className="lg:hidden"
            leadingIcon={Menu}
          ></Button>
          <div className="flex items-center gap-2">
            <Avatar initials={user.name.charAt(0).toUpperCase()} aria-label={user.name} />
            <div className="hidden md:flex flex-col items-end">
              <span className="text-sm font-medium">{user.name}</span>
              <span className="text-xs text-muted-foreground">{user.email}</span>
            </div>
          </div>
        </div>

        <main className="p-6 lg:p-8 h-full overflow-y-auto">{children}</main>
      </div>
    </div>
  )
}
