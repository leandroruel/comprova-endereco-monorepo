import { type SessionUser } from '@/api/auth'
import { resolveAuthorizedPage, type PageKey } from '@/lib/navigation'
import HomePage from '@/pages/Home'
import { BulkSearchPage } from '@/pages/BulkSearch'
import { DebugNf3eQrCodePage } from '@/pages/DebugNf3eQrCode'
import OrganizationsPage from '@/pages/Organizations'
import OrganizationDetailPage from '@/pages/OrganizationDetail'
import Validations from '@/pages/Validations'
import ServicesPage from '@/pages/Services'
import PlansPage from '@/pages/Plans'

interface DashboardProps {
  page: PageKey
  organizationId?: string | null
  user?: SessionUser
  onNavigate?: (page: string, organizationId?: string) => void
}

export default function Dashboard({ page, organizationId, user, onNavigate }: DashboardProps) {
  // A URL é redirecionada pelo App; esta derivação síncrona também impede que o
  // conteúdo administrativo apareça durante qualquer transição de sessão/rota.
  const authorizedPage = resolveAuthorizedPage(page, user?.role)

  switch (authorizedPage) {
    case 'home':
      return <HomePage user={user} onNavigate={onNavigate} />
    case 'validations':
      return <Validations user={user} onNavigate={onNavigate} />
    case 'bulk':
      return <BulkSearchPage onNavigate={onNavigate} user={user} />
    case 'organizations':
      return <OrganizationsPage onNavigate={onNavigate} user={user} />
    case 'organization-detail':
      return organizationId ? (
        <OrganizationDetailPage tenantId={organizationId} onNavigate={onNavigate} user={user} />
      ) : (
        <OrganizationsPage onNavigate={onNavigate} user={user} />
      )
    case 'debug-nf3e-qrcode':
      return <DebugNf3eQrCodePage onNavigate={onNavigate} user={user} />
    case 'services':
      return <ServicesPage onNavigate={onNavigate} user={user} />
    case 'plans':
      return <PlansPage user={user} onNavigate={onNavigate} />
    default:
      return <HomePage user={user} onNavigate={onNavigate} />
  }
}
